/**
 * B5: Efficiency, Cost & Budget-Scaling Pareto Aggregator across all runs & v3 baseline.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AutomatedPrecisionReport, JudgePrecisionReport } from './b4-precision.ts'
import type { RubricReport } from './rubrics.ts'

export interface RunScoreRow {
  label: string
  runDir: string
  arch: string
  course: string
  goal: string
  cards: number
  costUsd: number
  minutes: number
  calls: number
  outputTokens: number
  b1EntDev?: RubricReport
  b1EntTest?: RubricReport
  b2Gdb?: RubricReport
  b3Figures?: RubricReport
  b4Auto?: AutomatedPrecisionReport
  b4Judge?: JudgePrecisionReport
}

async function readOpt<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

export async function loadRunScore(label: string, runDir: string): Promise<RunScoreRow> {
  const meta = (await readOpt<{
    arch?: string
    course?: string
    goal?: string
    cards?: number
    effort?: {
      calls?: number
      outputTokens?: number
      minutes?: number
      costUsd?: number
    }
  }>(join(runDir, 'meta.json'))) ?? {}
  const cardsArr = (await readOpt<unknown[]>(join(runDir, 'cards.json'))) ?? []

  return {
    label,
    runDir,
    arch: meta.arch ?? 'v3-baseline',
    course: meta.course ?? 'unknown',
    goal: meta.goal ?? 'top',
    cards: meta.cards ?? cardsArr.length,
    costUsd: meta.effort?.costUsd ?? 0,
    minutes: meta.effort?.minutes ?? 0,
    calls: meta.effort?.calls ?? 0,
    outputTokens: meta.effort?.outputTokens ?? 0,
    b1EntDev: await readOpt<RubricReport>(join(runDir, 'b1-ent-dev/report.json')),
    b1EntTest: await readOpt<RubricReport>(join(runDir, 'b1-ent-test/report.json')),
    b2Gdb: await readOpt<RubricReport>(join(runDir, 'b2-gdb/report.json')),
    b3Figures: await readOpt<RubricReport>(join(runDir, 'b3-figures/report.json')),
    b4Auto: await readOpt<AutomatedPrecisionReport>(join(runDir, 'b4-precision/auto.json')),
    b4Judge: await readOpt<JudgePrecisionReport>(join(runDir, 'b4-precision/judge-report.json')),
  }
}

export function formatScoreboardMarkdown(rows: RunScoreRow[]): string {
  const pct = (x?: number) => (x === undefined ? '-' : `${(x * 100).toFixed(1)}%`)
  const lines: string[] = [
    '# Lectern Architecture Benchmark Scoreboard (B1–B5)',
    '',
    '| Run | Course | Goal | Cards | Cost | Time | Calls | B1 Ent Dev | B2 GDB | B3 Figures | B4 Clear / Defect-Free | B4 Dup88 | Marks / 100c | Marks / $ |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |',
  ]

  for (const r of rows) {
    const primaryCov = r.b1EntDev?.coverage ?? r.b2Gdb?.coverage
    const marksPer100 =
      primaryCov !== undefined && r.cards > 0
        ? ((primaryCov * 100) / (r.cards / 100)).toFixed(1)
        : '-'
    const marksPerDollar =
      primaryCov !== undefined && r.costUsd > 0
        ? ((primaryCov * 100) / r.costUsd).toFixed(1)
        : '-'
    const b4Str = r.b4Judge
      ? `${pct(r.b4Judge.clearRate)} / ${pct(r.b4Judge.defectFreeRate)}`
      : '-'
    lines.push(
      `| ${r.label} | ${r.course} | ${r.goal} | ${r.cards} | $${r.costUsd.toFixed(2)} | ${r.minutes.toFixed(1)}m | ${r.calls} | ${pct(r.b1EntDev?.coverage)} | ${pct(r.b2Gdb?.coverage)} | ${pct(r.b3Figures?.coverage)} | ${b4Str} | ${pct(r.b4Auto?.semanticDupRate88)} | ${marksPer100} | ${marksPerDollar} |`,
    )
  }
  lines.push('')
  return `${lines.join('\n')}\n`
}

export async function writeScoreboard(outPath: string, rows: RunScoreRow[]): Promise<string> {
  const md = formatScoreboardMarkdown(rows)
  await writeFile(outPath, md)
  await writeFile(outPath.replace(/\.md$/, '.json'), `${JSON.stringify(rows, null, 2)}\n`)
  return md
}
