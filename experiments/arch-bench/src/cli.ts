#!/usr/bin/env node
/**
 * Unified CLI for universal architecture builds, drop-in model mixes, matrix sweeps & B1-B5 benchmarks.
 *
 * Commands:
 *   models [--models-file <yaml|json>]
 *   prep <ent|ent-mini|gdb-core>
 *   build <arch-a|arch-b|arch-c|arch-d> <dataset> <run-name> [--goal top|good|pass] [--model <id>] [--models <role=id,...>] [--embed-model <id>] [--models-file <path>] [--config '<json>'] [--cap 5]
 *   init-rubrics
 *   batches <b1|b1-test|b2|b3|b4> <run-dir> [--size 20] [--sample 60]
 *   judge <b1|b1-test|b2|b3|b4> <run-dir> --judge-model <id> [--models-file <path>] [--size 20] [--sample 60] [--cap 3] [--force]
 *   report <b1|b1-test|b2|b3|b4|b4-auto> <run-dir> [--embed-model <id>]
 *   matrix <spec.yaml|json> [--dry-run] [--force] [--cap 20]
 *   scoreboard <out.md> <label=dir> [<label=dir> ...]
 *   ledger
 */

import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runArchA, type ArchAConfig } from './archs/arch-a-four-pass.ts'
import { runArchB, type ArchBConfig } from './archs/arch-b-evidence-synthesis.ts'
import { runArchC, type ArchCConfig } from './archs/arch-c-agent-harness.ts'
import { runArchD, type ArchDConfig } from './archs/arch-d-hybrid.ts'
import {
  preparePrecisionBatches,
  runAutomatedPrecision,
  scorePrecisionRun,
} from './bench/b4-precision.ts'
import { loadRunScore, writeScoreboard } from './bench/b5-efficiency.ts'
import { runPrecisionJudge, runRubricJudge } from './bench/judge.ts'
import { loadMatrixSpec, planMatrix, resolveArchConfig, runMatrix, type ArchId } from './bench/matrix.ts'
import {
  ensureEntBenchDir,
  ensureFigureRubric,
  ensureGdbRubric,
  prepareRubricBatches,
  scoreRubricRun,
} from './bench/rubrics.ts'
import { DATASETS, type DatasetId } from './datasets.ts'
import { exportRun } from './export.ts'
import {
  DEFAULT_LEDGER_PATH,
  GLOBAL_CAP_USD,
  MAIN_EVAL_ROOT,
  MeteredLLM,
  ModelRegistry,
  readLedgerTotal,
} from './llm.ts'
import { parseRoleModelsFlag } from './models.ts'
import { prepCourse } from './prep.ts'
import type { Goal } from './types.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    goal: { type: 'string' },
    config: { type: 'string' },
    model: { type: 'string' },
    models: { type: 'string' },
    'embed-model': { type: 'string' },
    'models-file': { type: 'string' },
    'judge-model': { type: 'string' },
    'dry-run': { type: 'boolean' },
    force: { type: 'boolean' },
    cap: { type: 'string' },
    size: { type: 'string' },
    sample: { type: 'string' },
  },
})

const [cmd, ...rest] = positionals

async function makeRegistry(): Promise<ModelRegistry> {
  const reg = new ModelRegistry()
  if (values['models-file']) {
    await reg.loadFile(resolve(values['models-file']))
  }
  return reg
}

async function resolveRubricTarget(bench: string): Promise<{ rubricPath: string; subDirName: string }> {
  if (bench === 'b1') return { ...(await ensureEntBenchDir('dev')), subDirName: 'b1-ent-dev' }
  if (bench === 'b1-test') return { ...(await ensureEntBenchDir('test')), subDirName: 'b1-ent-test' }
  if (bench === 'b2') {
    return {
      rubricPath: join(MAIN_EVAL_ROOT, 'rubric-gdb-core/rubric-gdb-core.json'),
      subDirName: 'b2-gdb',
    }
  }
  if (bench === 'b3') return { ...(await ensureFigureRubric()), subDirName: 'b3-figures' }
  throw new Error(`Unknown benchmark: ${bench}`)
}

async function main() {
  if (cmd === 'ledger') {
    const total = await readLedgerTotal(DEFAULT_LEDGER_PATH)
    console.log(
      `Cumulative OpenAI spend: $${total.toFixed(4)} / $${GLOBAL_CAP_USD.toFixed(2)} hard cap ($50.00 budget)`,
    )
    return
  }

  if (cmd === 'models') {
    const reg = await makeRegistry()
    const specs = reg.listAll()
    console.log('| Model ID | Provider | API Model | Price ($/1M in / cached / out) | Vision | Tools | Key Env |')
    console.log('| --- | --- | --- | --- | --- | --- | --- |')
    for (const s of specs) {
      const p = s.price
        ? `$${s.price.input} / $${s.price.cachedInput} / $${s.price.output}`
        : 'unknown (tracked tokens only)'
      const env = reg.checkEnvAvailable(s)
      const envStr = env.envVar ? `${env.envVar} (${env.ok ? 'set' : 'missing'})` : 'none needed'
      console.log(
        `| ${s.id} | ${s.provider} | ${s.apiModel} | ${p} | ${s.supportsVision ? 'yes' : 'no'} | ${s.supportsTools ? 'yes' : 'no'} | ${envStr} |`,
      )
    }
    console.log('\nYou can also pass any model inline as <provider>:<apiModel>, e.g.:')
    console.log('  gemini:gemini-2.5-flash, anthropic:claude-sonnet-4-5, openrouter:qwen/qwen-2.5-72b-instruct, ollama:qwen3:14b, fake:default')
    return
  }

  if (cmd === 'prep') {
    const id = rest[0] as DatasetId
    if (!id || !(id in DATASETS)) throw new Error(`Unknown dataset: ${id}`)
    const course = await prepCourse(DATASETS[id])
    console.log(
      `Prepped ${course.id}: ${course.lectures.length} lectures (${course.totalSlides} slides), ${course.exams.length} exams`,
    )
    return
  }

  if (cmd === 'init-rubrics') {
    const ent = await ensureEntBenchDir('dev')
    const fig = await ensureFigureRubric()
    const llm = new MeteredLLM({ runId: 'init-gdb-rubric', arch: 'rubric-gen', runCapUsd: 2.0 })
    const gdb = await ensureGdbRubric(llm)
    console.log('Initialized rubrics:', {
      entDev: ent.rubricPath,
      figures: `${fig.rubricPath} (${fig.count} points)`,
      gdbCore: `${gdb.rubricPath} (${gdb.count} points, gen cost $${llm.spentUsd.toFixed(4)})`,
    })
    return
  }

  if (cmd === 'build') {
    const [arch, datasetId, runName] = rest
    if (!arch || !datasetId || !runName || !(datasetId in DATASETS)) {
      throw new Error(
        'Usage: cli.ts build <arch-a|arch-b|arch-c|arch-d> <ent|ent-mini|gdb-core> <run-name>',
      )
    }
    const goal = (values.goal ?? 'top') as Goal
    const registry = await makeRegistry()
    const rawCfg = values.config ? (JSON.parse(values.config) as Record<string, unknown>) : {}
    const roleModels = values.models ? parseRoleModelsFlag(values.models) : {}
    if (values['embed-model']) roleModels.embed = values['embed-model']

    const validKeys: Record<string, Set<string>> = {
      'arch-a': new Set([
        'windowSize',
        'readerModel',
        'graphModel',
        'offSlideModel',
        'writerModel',
        'examModel',
        'repairModel',
        'embedModel',
        'writerEffort',
        'enableVerifier',
        'semanticDedupThreshold',
      ]),
      'arch-b': new Set([
        'indexModel',
        'mapModel',
        'writerModel',
        'examModel',
        'repairModel',
        'embedModel',
        'writerEffort',
        'semanticDedupThreshold',
        'maxPngsPerConcept',
      ]),
      'arch-c': new Set([
        'initModel',
        'agentModel',
        'examModel',
        'repairModel',
        'gapModel',
        'embedModel',
        'agentEffort',
        'maxTurns',
        'perLectureCapUsd',
        'semanticDedupThreshold',
        'keepImageTurns',
        'maxSlidesPerWorker',
        'enableExamGapSweep',
      ]),
      'arch-d': new Set([
        'indexModel',
        'mapModel',
        'writerModel',
        'repairModel',
        'gapModel',
        'examModel',
        'embedModel',
        'writerEffort',
        'maxSlidesPerDossier',
        'enableSecondTurnRefinement',
        'enableExamGapSweep',
        'semanticDedupThreshold',
        'budgetOverfill',
      ]),
    }

    const cfg = resolveArchConfig(arch as ArchId, {
      model: values.model,
      roles: roleModels,
      config: rawCfg,
    })

    const allowed = validKeys[arch]
    if (!allowed) throw new Error(`Unknown arch: ${arch}`)
    for (const k of Object.keys(cfg)) {
      if (!allowed.has(k)) {
        throw new Error(`Unknown config key "${k}" for ${arch}. Allowed: ${[...allowed].join(', ')}`)
      }
    }

    const defaultEmbed =
      typeof cfg.embedModel === 'string'
        ? cfg.embedModel
        : values.model?.startsWith('fake:')
          ? 'local:bow'
          : 'text-embedding-3-small'
    const runCapUsd = values.cap ? Number(values.cap) : 8.0
    const course = await prepCourse(DATASETS[datasetId as DatasetId])
    const llm = new MeteredLLM({
      runId: runName,
      arch,
      runCapUsd,
      registry,
      defaultEmbedModel: defaultEmbed,
    })
    console.log(`Building ${runName} (${arch} on ${datasetId}, goal=${goal}, config=${JSON.stringify(cfg)})...`)

    const result =
      arch === 'arch-a'
        ? await runArchA(course, goal, llm, cfg as ArchAConfig)
        : arch === 'arch-b'
          ? await runArchB(course, goal, llm, cfg as ArchBConfig)
          : arch === 'arch-c'
            ? await runArchC(course, goal, llm, cfg as ArchCConfig)
            : await runArchD(course, goal, llm, cfg as ArchDConfig)

    const outDir = join(MAIN_EVAL_ROOT, 'runs', runName)
    await exportRun(outDir, result, course)
    console.log(
      `Done ${runName}: ${result.cards.length} cards (${result.dropped.length} dropped), ${result.effort.calls} calls, $${result.effort.costUsd.toFixed(4)}, ${result.effort.minutes.toFixed(2)}m | Global spend: $${llm.totalGlobalUsd.toFixed(4)}`,
    )
    console.log('Artifacts:', JSON.stringify(result.artifacts))
    return
  }

  if (cmd === 'batches') {
    const [bench, runArg] = rest
    if (!bench || !runArg) throw new Error('Usage: cli.ts batches <b1|b1-test|b2|b3|b4> <run-dir>')
    const runDir = resolve(runArg)
    if (bench === 'b4') {
      const res = await preparePrecisionBatches(
        runDir,
        Number(values.sample ?? 60),
        Number(values.size ?? 30),
      )
      console.log(`Prepared B4 precision batches for ${runDir}:`, res)
      return
    }
    const rubricInfo = await resolveRubricTarget(bench)
    const res = await prepareRubricBatches({
      rubricPath: rubricInfo.rubricPath,
      runDir,
      subDirName: rubricInfo.subDirName,
      batchSize: Number(values.size ?? 20),
    })
    console.log(`Prepared ${bench} batches for ${runDir}:`, res)
    return
  }

  if (cmd === 'judge') {
    const [bench, runArg] = rest
    const judgeModel = values['judge-model']
    if (!bench || !runArg || !judgeModel) {
      throw new Error(
        'Usage: cli.ts judge <b1|b1-test|b2|b3|b4> <run-dir> --judge-model <model-id> [--size 20] [--sample 60] [--cap 3] [--force]',
      )
    }
    const runDir = resolve(runArg)
    const registry = await makeRegistry()
    const runCapUsd = values.cap ? Number(values.cap) : 3.0
    const llm = new MeteredLLM({
      runId: `judge:${bench}:${runDir.split('/').at(-1)}`,
      arch: `judge-${bench}`,
      runCapUsd,
      registry,
    })

    if (bench === 'b4') {
      const rep = await runPrecisionJudge({
        runDir,
        llm,
        judgeModel,
        sampleSize: Number(values.sample ?? 60),
        batchSize: Number(values.size ?? 20),
        force: Boolean(values.force),
      })
      console.log(
        `B4 Judge (${runDir.split('/').at(-1)}, ${judgeModel}): clear=${(rep.clearRate * 100).toFixed(1)}%, defectFree=${(rep.defectFreeRate * 100).toFixed(1)}%, cost=$${llm.spentUsd.toFixed(4)}`,
      )
      return
    }

    const rubricInfo = await resolveRubricTarget(bench)
    const rep = await runRubricJudge({
      rubricPath: rubricInfo.rubricPath,
      runDir,
      subDirName: rubricInfo.subDirName,
      llm,
      judgeModel,
      batchSize: Number(values.size ?? 20),
      force: Boolean(values.force),
    })
    console.log(
      `${bench} Judge (${runDir.split('/').at(-1)}, ${judgeModel}): ${(rep.coverage * 100).toFixed(1)}% marks (${rep.heldPoints}/${rep.totalPoints} pts, partial=${rep.partialPoints}, cost=$${llm.spentUsd.toFixed(4)})`,
    )
    return
  }

  if (cmd === 'report') {
    const [bench, runArg] = rest
    if (!bench || !runArg) throw new Error('Usage: cli.ts report <b1|b1-test|b2|b3|b4|b4-auto> <run-dir>')
    const runDir = resolve(runArg)
    const registry = await makeRegistry()
    if (bench === 'b4-auto') {
      const llm = new MeteredLLM({
        runId: `b4-auto:${runDir.split('/').at(-1)}`,
        arch: 'b4-auto',
        runCapUsd: 0.5,
        registry,
        defaultEmbedModel: values['embed-model'] ?? 'text-embedding-3-small',
      })
      const res = await runAutomatedPrecision(runDir, llm)
      console.log(`B4 Automated Precision (${runDir.split('/').at(-1)}):`, JSON.stringify(res, null, 2))
      return
    }
    if (bench === 'b4') {
      const res = await scorePrecisionRun(runDir)
      console.log(`B4 Judge Precision (${runDir.split('/').at(-1)}):`, JSON.stringify(res, null, 2))
      return
    }
    const rubricInfo = await resolveRubricTarget(bench)
    const rep = await scoreRubricRun({
      rubricPath: rubricInfo.rubricPath,
      runDir,
      subDirName: rubricInfo.subDirName,
    })
    console.log(
      `${bench} (${runDir.split('/').at(-1)}): ${(rep.coverage * 100).toFixed(1)}% marks (${rep.heldPoints}/${rep.totalPoints} pts, partial=${rep.partialPoints}, cards=${rep.cards}, ansWords=${rep.answerWordsMean.toFixed(1)}/p90=${rep.answerWordsP90.toFixed(1)})`,
    )
    return
  }

  if (cmd === 'matrix') {
    const specPath = rest[0]
    if (!specPath) {
      throw new Error('Usage: cli.ts matrix <spec.yaml|json> [--dry-run] [--force] [--cap 20]')
    }
    const { spec, registry } = await loadMatrixSpec(specPath)
    if (values['dry-run']) {
      const plan = planMatrix(spec, registry)
      console.log(`Matrix "${spec.name}" dry-run (${plan.length} runs, courses=${spec.courses.join(',')}, goals=${spec.goals.join(',')}, repeats=${spec.repeats}, judge=${spec.judgeModel ?? 'none'}):`)
      console.log('| Run Label | Arch | Course | Goal | Models | Missing Env Keys |')
      console.log('| --- | --- | --- | --- | --- | --- |')
      for (const row of plan) {
        console.log(
          `| ${row.runLabel} | ${row.entry.arch} | ${row.course} | ${row.goal} | ${row.modelSummary} | ${row.missingEnv.join(', ') || 'OK'} |`,
        )
      }
      return
    }

    const res = await runMatrix(spec, registry, {
      force: Boolean(values.force),
      capUsd: values.cap ? Number(values.cap) : undefined,
    })
    console.log(`Matrix "${spec.name}" complete. Spend: $${res.totalRunCostUsd.toFixed(4)}`)
    console.log(`Scoreboard written to: ${res.scoreboardPath}`)
    return
  }

  if (cmd === 'scoreboard') {
    const [outPath, ...pairs] = rest
    if (!outPath || pairs.length === 0) {
      throw new Error('Usage: cli.ts scoreboard <out.md> <label=dir> ...')
    }
    const rows = await Promise.all(
      pairs.map((p) => {
        const eq = p.indexOf('=')
        if (eq < 0) throw new Error(`Expected label=dir, got ${p}`)
        return loadRunScore(p.slice(0, eq), resolve(p.slice(eq + 1)))
      }),
    )
    const md = await writeScoreboard(resolve(outPath), rows)
    console.log(md)
    return
  }

  throw new Error(`Unknown command: ${cmd}`)
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
