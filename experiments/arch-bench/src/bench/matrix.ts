/**
 * Declarative multi-architecture, multi-provider, cross-model benchmark matrix runner.
 * Supports YAML or JSON matrix specs, custom model drops, idempotent resume, and B1-B5 scoring.
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { runArchA, type ArchAConfig } from '../archs/arch-a-four-pass.ts'
import { runArchB, type ArchBConfig } from '../archs/arch-b-evidence-synthesis.ts'
import { runArchC, type ArchCConfig } from '../archs/arch-c-agent-harness.ts'
import { runArchD, type ArchDConfig } from '../archs/arch-d-hybrid.ts'
import { DATASETS, type DatasetId } from '../datasets.ts'
import { exportRun } from '../export.ts'
import { DEFAULT_LEDGER_PATH, MAIN_EVAL_ROOT, MeteredLLM, type FetchLike } from '../llm.ts'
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

export type ArchId = 'arch-a' | 'arch-b' | 'arch-c' | 'arch-d'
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
  arch: z.enum(['arch-a', 'arch-b', 'arch-c', 'arch-d']),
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
  resolvedConfig: Record<string, unknown>
  modelSummary: string
  modelChecks: ResolvedModelCheck[]
  missingEnv: string[]
}

export function resolveArchConfig(
  arch: ArchId,
  input: { model?: string; roles?: RoleModels; config?: Record<string, unknown> },
): Record<string, unknown> {
  const m = input.model
  const r = input.roles ?? {}
  const cfg = { ...(input.config ?? {}) }

  if (arch === 'arch-a') {
    if (m) {
      cfg.readerModel ??= m
      cfg.graphModel ??= m
      cfg.offSlideModel ??= m
      cfg.writerModel ??= m
      cfg.examModel ??= m
      cfg.repairModel ??= m
    }
    if (r.index) {
      cfg.readerModel = r.index
      cfg.graphModel ??= r.index
      cfg.examModel ??= r.index
    }
    if (r.map) cfg.graphModel = r.map
    if (r.writer) {
      cfg.writerModel = r.writer
      cfg.offSlideModel ??= r.writer
    }
    if (r.repair) cfg.repairModel = r.repair
    if (r.embed) cfg.embedModel = r.embed
    return cfg
  }

  if (arch === 'arch-b') {
    if (m) {
      cfg.indexModel ??= m
      cfg.mapModel ??= m
      cfg.writerModel ??= m
      cfg.examModel ??= m
      cfg.repairModel ??= m
    }
    if (r.index) {
      cfg.indexModel = r.index
      cfg.examModel ??= r.index
    }
    if (r.map) cfg.mapModel = r.map
    if (r.writer) cfg.writerModel = r.writer
    if (r.repair) cfg.repairModel = r.repair
    if (r.embed) cfg.embedModel = r.embed
    return cfg
  }

  if (arch === 'arch-c') {
    if (m) {
      cfg.initModel ??= m
      cfg.agentModel ??= m
      cfg.examModel ??= m
      cfg.repairModel ??= m
      cfg.gapModel ??= m
    }
    if (r.index) {
      cfg.initModel = r.index
      cfg.examModel ??= r.index
    }
    if (r.writer) {
      cfg.agentModel = r.writer
      cfg.gapModel ??= r.writer
    }
    if (r.repair) cfg.repairModel = r.repair
    if (r.gap) cfg.gapModel = r.gap
    if (r.embed) cfg.embedModel = r.embed
    return cfg
  }

  // arch-d
  if (m) {
    cfg.indexModel ??= m
    cfg.mapModel ??= m
    cfg.writerModel ??= m
    cfg.repairModel ??= m
    cfg.gapModel ??= m
    cfg.examModel ??= m
  }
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
  return cfg
}

export async function loadMatrixSpec(filePath: string): Promise<{ spec: MatrixSpec; registry: ModelRegistry }> {
  const absPath = resolve(filePath)
  const raw = await readFile(absPath, 'utf8')
  const parsedRaw = absPath.endsWith('.json') ? JSON.parse(raw) : parseYaml(raw)
  const spec = MatrixSpecSchema.parse(parsedRaw)

  const registry = new ModelRegistry(spec.customModels ?? [])
  if (spec.modelsFile) {
    const modelsPath = resolve(dirname(absPath), spec.modelsFile)
    await registry.loadFile(modelsPath)
  }
  return { spec, registry }
}

function defaultRolesFor(arch: ArchId, resolvedConfig: Record<string, unknown>): Record<string, string> {
  if (arch === 'arch-a') {
    const reader = String(resolvedConfig.readerModel ?? 'gpt-6-luna')
    return {
      reader,
      graph: String(resolvedConfig.graphModel ?? reader),
      writer: String(resolvedConfig.writerModel ?? 'gpt-6.1-terra'),
      repair: String(resolvedConfig.repairModel ?? reader),
      embed: String(resolvedConfig.embedModel ?? 'text-embedding-3-small'),
    }
  }
  if (arch === 'arch-b') {
    const index = String(resolvedConfig.indexModel ?? 'gpt-6-luna')
    return {
      index,
      map: String(resolvedConfig.mapModel ?? 'gpt-6.1-terra'),
      writer: String(resolvedConfig.writerModel ?? 'gpt-6.1-terra'),
      repair: String(resolvedConfig.repairModel ?? index),
      embed: String(resolvedConfig.embedModel ?? 'text-embedding-3-small'),
    }
  }
  if (arch === 'arch-c') {
    const init = String(resolvedConfig.initModel ?? 'gpt-6.1-terra')
    const agent = String(resolvedConfig.agentModel ?? 'gpt-6.1-terra')
    const defAux = init.startsWith('gpt-6') ? 'gpt-6-luna' : init
    return {
      init,
      agent,
      repair: String(resolvedConfig.repairModel ?? defAux),
      gap: String(resolvedConfig.gapModel ?? agent),
      embed: String(resolvedConfig.embedModel ?? 'text-embedding-3-small'),
    }
  }
  const index = String(resolvedConfig.indexModel ?? 'gpt-6-luna')
  const writer = String(resolvedConfig.writerModel ?? 'gpt-6.1-terra')
  return {
    index,
    map: String(resolvedConfig.mapModel ?? index),
    writer,
    repair: String(resolvedConfig.repairModel ?? writer),
    gap: String(resolvedConfig.gapModel ?? writer),
    embed: String(resolvedConfig.embedModel ?? 'text-embedding-3-small'),
  }
}

export function planMatrix(spec: MatrixSpec, registry: ModelRegistry): MatrixPlanRow[] {
  const rows: MatrixPlanRow[] = []
  for (const entry of spec.entries) {
    const resolvedConfig = resolveArchConfig(entry.arch, entry)
    const roleMap = defaultRolesFor(entry.arch, resolvedConfig)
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

  const budgetCapUsd = options.capUsd ?? spec.budgetCapUsd ?? 15.0
  const perRunCapUsd = spec.perRunCapUsd ?? 5.0
  let totalRunCostUsd = 0
  const scoreRows: RunScoreRow[] = []

  for (const item of plan) {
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
        globalCapUsd: budgetCapUsd,
        runCapUsd: perRunCapUsd,
        registry,
        defaultEmbedModel: defaultEmbed,
        fetchImpl: options.fetchImpl,
      })

      const res =
        item.entry.arch === 'arch-a'
          ? await runArchA(course, item.goal, llm, item.resolvedConfig as ArchAConfig)
          : item.entry.arch === 'arch-b'
            ? await runArchB(course, item.goal, llm, item.resolvedConfig as ArchBConfig)
            : item.entry.arch === 'arch-c'
              ? await runArchC(course, item.goal, llm, item.resolvedConfig as ArchCConfig)
              : await runArchD(course, item.goal, llm, item.resolvedConfig as ArchDConfig)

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
            globalCapUsd: budgetCapUsd,
            runCapUsd: 0.5,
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
            globalCapUsd: budgetCapUsd,
            runCapUsd: 2.0,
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

      // Skip benchmarks that don't match this course
      if ((bench === 'b1' || bench === 'b1-test' || bench === 'b3') && item.course === 'gdb-core') continue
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
          globalCapUsd: budgetCapUsd,
          runCapUsd: 3.0,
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
