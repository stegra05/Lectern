#!/usr/bin/env node
/**
 * Unified CLI for standalone architecture builds & benchmarks (B1-B5).
 *
 * Commands:
 *   prep <ent|ent-mini|gdb-core>
 *   build <arch-a|arch-b|arch-c> <dataset> <run-name> [--goal top|good|pass] [--config '<json>'] [--cap 5]
 *   init-rubrics
 *   batches <b1|b1-test|b2|b3|b4> <run-dir> [--size 35]
 *   report <b1|b1-test|b2|b3|b4|b4-auto> <run-dir>
 *   scoreboard <out.md> <label=dir> [<label=dir> ...]
 *   ledger
 */

import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runArchA, type ArchAConfig } from './archs/arch-a-four-pass.ts'
import { runArchB, type ArchBConfig } from './archs/arch-b-evidence-synthesis.ts'
import { runArchC, type ArchCConfig } from './archs/arch-c-agent-harness.ts'
import {
  preparePrecisionBatches,
  runAutomatedPrecision,
  scorePrecisionRun,
} from './bench/b4-precision.ts'
import { loadRunScore, writeScoreboard } from './bench/b5-efficiency.ts'
import {
  ensureEntBenchDir,
  ensureFigureRubric,
  ensureGdbRubric,
  prepareRubricBatches,
  scoreRubricRun,
} from './bench/rubrics.ts'
import { DATASETS, type DatasetId } from './datasets.ts'
import { exportRun } from './export.ts'
import { DEFAULT_LEDGER_PATH, GLOBAL_CAP_USD, MAIN_EVAL_ROOT, MeteredLLM, readLedgerTotal } from './llm.ts'
import { prepCourse } from './prep.ts'
import type { Goal } from './types.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    goal: { type: 'string' },
    config: { type: 'string' },
    cap: { type: 'string' },
    size: { type: 'string' },
    sample: { type: 'string' },
  },
})

const [cmd, ...rest] = positionals

async function main() {
  if (cmd === 'ledger') {
    const total = await readLedgerTotal(DEFAULT_LEDGER_PATH)
    console.log(`Cumulative OpenAI spend: $${total.toFixed(4)} / $${GLOBAL_CAP_USD.toFixed(2)} hard cap ($50.00 budget)`)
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
      throw new Error('Usage: cli.ts build <arch-a|arch-b|arch-c> <ent|ent-mini|gdb-core> <run-name>')
    }
    const goal = (values.goal ?? 'top') as Goal
    const cfg = values.config ? (JSON.parse(values.config) as Record<string, unknown>) : {}
    const validKeys: Record<string, Set<string>> = {
      'arch-a': new Set([
        'windowSize',
        'readerModel',
        'graphModel',
        'offSlideModel',
        'writerModel',
        'writerEffort',
        'enableVerifier',
        'semanticDedupThreshold',
      ]),
      'arch-b': new Set([
        'indexModel',
        'mapModel',
        'writerModel',
        'writerEffort',
        'semanticDedupThreshold',
        'maxPngsPerConcept',
      ]),
      'arch-c': new Set([
        'initModel',
        'agentModel',
        'agentEffort',
        'maxTurns',
        'perLectureCapUsd',
        'semanticDedupThreshold',
        'keepImageTurns',
        'maxSlidesPerWorker',
        'enableExamGapSweep',
      ]),
    }
    const allowed = validKeys[arch]
    if (allowed) {
      for (const k of Object.keys(cfg)) {
        if (!allowed.has(k)) throw new Error(`Unknown config key "${k}" for ${arch}. Allowed: ${[...allowed].join(', ')}`)
      }
    }
    const runCapUsd = values.cap ? Number(values.cap) : 8.0
    const course = await prepCourse(DATASETS[datasetId as DatasetId])
    const llm = new MeteredLLM({ runId: runName, arch, runCapUsd })
    console.log(`Building ${runName} (${arch} on ${datasetId}, goal=${goal}, config=${JSON.stringify(cfg)})...`)

    const result =
      arch === 'arch-a'
        ? await runArchA(course, goal, llm, cfg as ArchAConfig)
        : arch === 'arch-b'
          ? await runArchB(course, goal, llm, cfg as ArchBConfig)
          : arch === 'arch-c'
            ? await runArchC(course, goal, llm, cfg as ArchCConfig)
            : (() => {
                throw new Error(`Unknown arch: ${arch}`)
              })()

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
            : bench === 'b3'
              ? { ...(await ensureFigureRubric()), subDirName: 'b3-figures' }
              : (() => {
                  throw new Error(`Unknown benchmark: ${bench}`)
                })()
    const res = await prepareRubricBatches({
      rubricPath: rubricInfo.rubricPath,
      runDir,
      subDirName: rubricInfo.subDirName,
      batchSize: Number(values.size ?? 35),
    })
    console.log(`Prepared ${bench} batches for ${runDir}:`, res)
    return
  }

  if (cmd === 'report') {
    const [bench, runArg] = rest
    if (!bench || !runArg) throw new Error('Usage: cli.ts report <b1|b1-test|b2|b3|b4|b4-auto> <run-dir>')
    const runDir = resolve(runArg)
    if (bench === 'b4-auto') {
      const llm = new MeteredLLM({ runId: `b4-auto:${runDir.split('/').at(-1)}`, arch: 'b4-auto', runCapUsd: 0.5 })
      const res = await runAutomatedPrecision(runDir, llm)
      console.log(`B4 Automated Precision (${runDir.split('/').at(-1)}):`, JSON.stringify(res, null, 2))
      return
    }
    if (bench === 'b4') {
      const res = await scorePrecisionRun(runDir)
      console.log(`B4 Judge Precision (${runDir.split('/').at(-1)}):`, JSON.stringify(res, null, 2))
      return
    }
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
            : bench === 'b3'
              ? { ...(await ensureFigureRubric()), subDirName: 'b3-figures' }
              : (() => {
                  throw new Error(`Unknown benchmark: ${bench}`)
                })()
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
