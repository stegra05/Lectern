/**
 * Declarative multi-provider, cross-model benchmark matrix runner for Architecture D (arch-d-hybrid).
 * Supports YAML or JSON matrix specs, custom model drops, idempotent resume, and B1-B5 scoring.
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { runArchD, type ArchDConfig } from '../archs/arch-d-hybrid.ts'
import { DATASETS, type DatasetId } from '../datasets.ts'
import { exportRun } from '../export.ts'
import {
  DEFAULT_LEDGER_PATH,
  GLOBAL_CAP_USD,
  MAIN_EVAL_ROOT,
  MeteredLLM,
  type FetchLike,
} from '../llm.ts'
import {
  CustomModelEntrySchema,
  formatModelCombo,
  ModelRegistry,
  type RoleModels,
} from '../models.ts'
import { prepCourse } from '../prep.ts'
import type { Goal, PreppedCourse } from '../types.ts'
import { runAutomatedPrecision } from './b4-precision.ts'
import { loadRunScore, writeScoreboard, type RunScoreRow } from './b5-efficiency.ts'
import { runPrecisionJudge, runRubricJudge } from './judge.ts'
import { ensureEntBenchDir, ensureFigureRubric, prepareRubricBatches } from './rubrics.ts'

export type ArchId = 'arch-d'
export type BenchId = 'b1' | 'b1-test' | 'b2' | 'b3' | 'b4-auto' | 'b4'

const RoleModelsSchema = z
  .object({
    index: z.string().optional(),
    map: z.string().optional(),
    writer: z.string().optional(),
    repair: z.string().optional(),
    gap: z.string().optional(),
    embed: z.string().optional(),
    judge: z.string().optional(),
  })
  .optional()

export const MatrixEntrySchema = z.object({
  name: z.string().min(1),
  arch: z.literal('arch-d').default('arch-d'),
  model: z.string().optional(),
  roles: RoleModelsSchema,
  config: z.record(z.string(), z.unknown()).optional(),
})

export type MatrixEntry = z.infer<typeof MatrixEntrySchema>

export const MatrixSpecSchema = z.object({
  name: z.string().min(1),
  outputDir: z.string().optional(),
  ledgerPath: z.string().optional(),
  modelsFile: z.string().optional(),
  customModels: z.array(CustomModelEntrySchema).optional(),
  budgetCapUsd: z.number().positive().optional(),
  perRunCapUsd: z.number().positive().optional(),
  courses: z.array(z.enum(['ent', 'ent-mini', 'gdb-core'])).default(['ent']),
  goals: z.array(z.enum(['pass', 'good', 'top'])).default(['top']),
  repeats: z.number().int().min(1).max(10).default(1),
  benchmarks: z
    .array(z.enum(['b1', 'b1-test', 'b2', 'b3', 'b4-auto', 'b4']))
    .default(['b1', 'b3', 'b4-auto', 'b4']),
  judgeModel: z.string().optional(),
  judgeBatchSize: z.number().int().min(5).max(80).default(20),
  b4SampleSize: z.number().int().min(5).max(200).default(60),
  entries: z.array(MatrixEntrySchema).min(1),
})

export type MatrixSpec = z.infer<typeof MatrixSpecSchema>

export interface ResolvedModelCheck {
  role: string
  modelId: string
  provider: string
  apiModel: string
  envOk: boolean
  envVar: string | null
  priceKnown: boolean
}

export interface MatrixPlanRow {
  runLabel: string
  runName: string
  entry: MatrixEntry
  course: DatasetId
  goal: Goal
  repeat: number
  resolvedConfig: ArchDConfig
  modelSummary: string
  modelChecks: ResolvedModelCheck[]
  missingEnv: string[]
}

export function resolveArchConfig(
  _arch: ArchId,
  input: { model?: string; roles?: RoleModels; config?: Record<string, unknown> },
): ArchDConfig {
  const m = input.model
  const r = input.roles ?? {}
  const cfg: ArchDConfig = { ...(input.config as ArchDConfig | undefined) }

  if (r.index) {
    cfg.indexModel = r.index
    cfg.examModel ??= r.index
    cfg.mapModel ??= r.index
  }
  if (r.map) cfg.mapModel = r.map
  if (r.writer) {
    cfg.writerModel = r.writer
    cfg.repairModel ??= r.writer
    cfg.gapModel ??= r.writer
  }
  if (r.repair) cfg.repairModel = r.repair
  if (r.gap) cfg.gapModel = r.gap
  if (r.embed) cfg.embedModel = r.embed

  if (m) {
    cfg.indexModel ??= m
    cfg.mapModel ??= m
    cfg.writerModel ??= m
    cfg.repairModel ??= m
    cfg.gapModel ??= m
    cfg.examModel ??= m
  }
  return cfg
}

export async function loadMatrixSpec(
  filePath: string,
): Promise<{ spec: MatrixSpec; registry: ModelRegistry }> {
  const absPath = resolve(filePath)
  const raw = await readFile(absPath, 'utf8')
  const parsedRaw: unknown = absPath.endsWith('.json') ? JSON.parse(raw) : parseYaml(raw)
  const spec = MatrixSpecSchema.parse(parsedRaw)

  const registry = new ModelRegistry(spec.customModels ?? [])
  if (spec.modelsFile) {
    const modelsPath = resolve(dirname(absPath), spec.modelsFile)
    await registry.loadFile(modelsPath)
  }
  return { spec, registry }
}

function defaultRolesFor(resolvedConfig: ArchDConfig): Record<string, string> {
  const index = resolvedConfig.indexModel ?? 'gpt-6-luna'
  const writer = resolvedConfig.writerModel ?? 'gpt-6.1-terra'
  return {
    index,
    map: resolvedConfig.mapModel ?? index,
    writer,
    repair: resolvedConfig.repairModel ?? writer,
    gap: resolvedConfig.gapModel ?? writer,
    embed: resolvedConfig.embedModel ?? 'text-embedding-3-small',
  }
}

export function planMatrix(spec: MatrixSpec, registry: ModelRegistry): MatrixPlanRow[] {
  const rows: MatrixPlanRow[] = []
  for (const entry of spec.entries) {
    const resolvedConfig = resolveArchConfig(entry.arch, entry)
    const roleMap = defaultRolesFor(resolvedConfig)
    const modelChecks: ResolvedModelCheck[] = []

    for (const [role, modelId] of Object.entries(roleMap)) {
      if (role === 'embed') {
        const espec = registry.resolveEmbed(modelId)
        const env = registry.checkEnvAvailable(espec)
        modelChecks.push({
          role,
          modelId,
          provider: espec.provider,
          apiModel: espec.apiModel,
          envOk: env.ok,
          envVar: env.envVar,
          priceKnown: true,
        })
      } else {
        const mspec = registry.resolve(modelId)
        const env = registry.checkEnvAvailable(mspec)
        modelChecks.push({
          role,
          modelId,
          provider: mspec.provider,
          apiModel: mspec.apiModel,
          envOk: env.ok,
          envVar: env.envVar,
          priceKnown: mspec.price !== null,
        })
      }
    }

    const judgeId = entry.roles?.judge ?? spec.judgeModel
    if (judgeId && judgeId !== 'none') {
      const jspec = registry.resolve(judgeId)
      const env = registry.checkEnvAvailable(jspec)
      modelChecks.push({
        role: 'judge',
        modelId: judgeId,
        provider: jspec.provider,
        apiModel: jspec.apiModel,
        envOk: env.ok,
        envVar: env.envVar,
        priceKnown: jspec.price !== null,
      })
    }

    const missingEnv = [
      ...new Set(modelChecks.filter((c) => !c.envOk && c.envVar).map((c) => c.envVar!)),
    ]

    for (const course of spec.courses) {
      for (const goal of spec.goals) {
        for (let rep = 1; rep <= spec.repeats; rep++) {
          const repSuffix = spec.repeats > 1 ? `-r${rep}` : ''
          const goalSuffix = spec.goals.length > 1 || goal !== 'top' ? `-${goal}` : ''
          const courseSuffix = spec.courses.length > 1 ? `-${course}` : ''
          const runLabel = `${entry.name}${courseSuffix}${goalSuffix}${repSuffix}`
          rows.push({
            runLabel,
            runName: runLabel.replace(/[^a-zA-Z0-9._-]+/g, '-'),
            entry,
            course,
            goal,
            repeat: rep,
            resolvedConfig,
            modelSummary: formatModelCombo(roleMap),
            modelChecks,
            missingEnv,
          })
        }
      }
    }
  }
  return rows
}

export async function runMatrix(
  spec: MatrixSpec,
  registry: ModelRegistry,
  options: {
    dryRun?: boolean
    force?: boolean
    capUsd?: number
    fetchImpl?: FetchLike
    coursesOverride?: Map<DatasetId, PreppedCourse>
  } = {},
): Promise<{
  plan: MatrixPlanRow[]
  rows: RunScoreRow[]
  scoreboardPath: string
  totalRunCostUsd: number
}> {
  const plan = planMatrix(spec, registry)
  const outputDir = resolve(spec.outputDir ?? join(MAIN_EVAL_ROOT, 'matrices', spec.name))
  const scoreboardPath = join(outputDir, 'scoreboard.md')

  if (options.dryRun) {
    return { plan, rows: [], scoreboardPath, totalRunCostUsd: 0 }
  }

  const ledgerPath = spec.ledgerPath
    ? resolve(spec.ledgerPath)
    : spec.outputDir
      ? join(outputDir, 'ledger.jsonl')
      : DEFAULT_LEDGER_PATH
  const runsDir = join(outputDir, 'runs')
  await mkdir(runsDir, { recursive: true })

  // Prep unique courses once
  const courseMap = new Map<DatasetId, PreppedCourse>()
  for (const cId of new Set(plan.map((p) => p.course))) {
    const pre = options.coursesOverride?.get(cId)
    courseMap.set(cId, pre ?? (await prepCourse(DATASETS[cId])))
  }

  const matrixCapUsd = options.capUsd ?? spec.budgetCapUsd ?? 15.0
  const perRunCapUsd = spec.perRunCapUsd ?? 5.0
  let totalRunCostUsd = 0
  const scoreRows: RunScoreRow[] = []

  for (const item of plan) {
    if (totalRunCostUsd >= matrixCapUsd) {
      throw new Error(
        `Matrix spend cap reached ($${totalRunCostUsd.toFixed(4)} >= $${matrixCapUsd.toFixed(2)}).`,
      )
    }
    const remainingMatrixUsd = Math.max(0.01, matrixCapUsd - totalRunCostUsd)
    const runDir = join(runsDir, item.runName)
    const cardsPath = join(runDir, 'cards.json')
    const course = courseMap.get(item.course)!
    const defaultEmbed =
      typeof item.resolvedConfig.embedModel === 'string'
        ? item.resolvedConfig.embedModel
        : 'text-embedding-3-small'

    if (options.force || !existsSync(cardsPath)) {
      const llm = new MeteredLLM({
        runId: item.runName,
        arch: item.entry.arch,
        ledgerPath,
        globalCapUsd: GLOBAL_CAP_USD,
        runCapUsd: Math.min(perRunCapUsd, remainingMatrixUsd),
        registry,
        defaultEmbedModel: defaultEmbed,
        fetchImpl: options.fetchImpl,
      })

      const res = await runArchD(course, item.goal, llm, item.resolvedConfig)
      await exportRun(runDir, res, course)
      totalRunCostUsd += res.effort.costUsd
    }

    const judgeModel = item.entry.roles?.judge ?? spec.judgeModel

    for (const bench of spec.benchmarks) {
      if (bench === 'b4-auto') {
        const autoPath = join(runDir, 'b4-precision/auto.json')
        if (options.force || !existsSync(autoPath)) {
          const llm = new MeteredLLM({
            runId: `${item.runName}:b4-auto`,
            arch: 'b4-auto',
            ledgerPath,
            globalCapUsd: GLOBAL_CAP_USD,
            runCapUsd: Math.min(0.5, Math.max(0.01, matrixCapUsd - totalRunCostUsd)),
            registry,
            defaultEmbedModel: defaultEmbed,
            fetchImpl: options.fetchImpl,
          })
          await runAutomatedPrecision(runDir, llm)
          totalRunCostUsd += llm.spentUsd
        }
        continue
      }

      if (bench === 'b4') {
        const jrPath = join(runDir, 'b4-precision/judge-report.json')
        if ((options.force || !existsSync(jrPath)) && judgeModel && judgeModel !== 'none') {
          const llm = new MeteredLLM({
            runId: `${item.runName}:b4-judge`,
            arch: 'b4-judge',
            ledgerPath,
            globalCapUsd: GLOBAL_CAP_USD,
            runCapUsd: Math.min(2.0, Math.max(0.01, matrixCapUsd - totalRunCostUsd)),
            registry,
            defaultEmbedModel: defaultEmbed,
            fetchImpl: options.fetchImpl,
          })
          await runPrecisionJudge({
            runDir,
            llm,
            judgeModel,
            sampleSize: spec.b4SampleSize,
            batchSize: spec.judgeBatchSize,
            force: options.force,
          })
          totalRunCostUsd += llm.spentUsd
        }
        continue
      }

      if ((bench === 'b1' || bench === 'b1-test' || bench === 'b3') && item.course === 'gdb-core') {
        continue
      }
      if (bench === 'b2' && item.course !== 'gdb-core') continue

      const rubricInfo =
        bench === 'b1'
          ? { ...(await ensureEntBenchDir('dev')), subDirName: 'b1-ent-dev' }
          : bench === 'b1-test'
            ? { ...(await ensureEntBenchDir('test')), subDirName: 'b1-ent-test' }
            : bench === 'b2'
              ? {
                  rubricPath: join(MAIN_EVAL_ROOT, 'rubric-gdb-core/rubric-gdb-core.json'),
                  subDirName: 'b2-gdb',
                }
              : { ...(await ensureFigureRubric()), subDirName: 'b3-figures' }

      if (!existsSync(rubricInfo.rubricPath)) continue
      const reportPath = join(runDir, rubricInfo.subDirName, 'report.json')
      if (!options.force && existsSync(reportPath)) continue

      if (judgeModel && judgeModel !== 'none') {
        const llm = new MeteredLLM({
          runId: `${item.runName}:${bench}-judge`,
          arch: `${bench}-judge`,
          ledgerPath,
          globalCapUsd: GLOBAL_CAP_USD,
          runCapUsd: Math.min(3.0, Math.max(0.01, matrixCapUsd - totalRunCostUsd)),
          registry,
          defaultEmbedModel: defaultEmbed,
          fetchImpl: options.fetchImpl,
        })
        await runRubricJudge({
          rubricPath: rubricInfo.rubricPath,
          runDir,
          subDirName: rubricInfo.subDirName,
          llm,
          judgeModel,
          batchSize: spec.judgeBatchSize,
          force: options.force,
        })
        totalRunCostUsd += llm.spentUsd
      } else {
        await prepareRubricBatches({
          rubricPath: rubricInfo.rubricPath,
          runDir,
          subDirName: rubricInfo.subDirName,
          batchSize: spec.judgeBatchSize,
        })
      }
    }

    scoreRows.push(await loadRunScore(item.runLabel, runDir))
  }

  await writeScoreboard(scoreboardPath, scoreRows)
  return { plan, rows: scoreRows, scoreboardPath, totalRunCostUsd }
}
