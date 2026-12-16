/**
 * B5: Efficiency, Cost & Budget-Scaling Pareto Aggregator across all runs, architectures & model combos.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { formatModelCombo } from '../models.ts'
import type { AutomatedPrecisionReport, JudgePrecisionReport } from './b4-precision.ts'
import type { RubricReport } from './rubrics.ts'

export interface RunScoreRow {
  label: string
  runDir: string
  arch: string
  models?: string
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

function extractModelsSummary(config: Record<string, unknown> | undefined): string {
  if (!config) return '-'
  const roleKeys = [
    ['index', 'indexModel'],
    ['reader', 'readerModel'],
    ['init', 'initModel'],
    ['map', 'mapModel'],
    ['writer', 'writerModel'],
    ['agent', 'agentModel'],
    ['repair', 'repairModel'],
    ['gap', 'gapModel'],
    ['embed', 'embedModel'],
  ] as const
  const picked: Record<string, string | undefined> = {}
  for (const [short, key] of roleKeys) {
    const v = config[key]
    if (typeof v === 'string' && v.trim()) picked[short] = v.trim()
  }
  return formatModelCombo(picked)
}

export async function loadRunScore(label: string, runDir: string): Promise<RunScoreRow> {
  const meta =
    (await readOpt<{
      arch?: string
      config?: Record<string, unknown>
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
    models: extractModelsSummary(meta.config),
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
    '# Lectern Architecture & Model Benchmark Scoreboard (B1-B5)',
    '',
    '| Run | Arch | Models | Course | Goal | Cards | Cost | Time | Calls | B1 Test | B1 Dev | B2 GDB | B3 Figures | B4 Clear / Defect-Free | B4 Dup88 | Marks / 100c | Marks / $ |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |',
  ]

  for (const r of rows) {
    const primaryCov = r.b1EntTest?.coverage ?? r.b1EntDev?.coverage ?? r.b2Gdb?.coverage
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
      `| ${r.label} | ${r.arch} | ${r.models ?? '-'} | ${r.course} | ${r.goal} | ${r.cards} | $${r.costUsd.toFixed(2)} | ${r.minutes.toFixed(1)}m | ${r.calls} | ${pct(r.b1EntTest?.coverage)} | ${pct(r.b1EntDev?.coverage)} | ${pct(r.b2Gdb?.coverage)} | ${pct(r.b3Figures?.coverage)} | ${b4Str} | ${pct(r.b4Auto?.semanticDupRate88)} | ${marksPer100} | ${marksPerDollar} |`,
    )
  }
  lines.push('')
  return `${lines.join('\n')}\n`
}

function meanAndSd(vals: number[]): { mean: number; sd: number } {
  if (vals.length === 0) return { mean: 0, sd: 0 }
  const mean = vals.reduce((s, x) => s + x, 0) / vals.length
  if (vals.length === 1) return { mean, sd: 0 }
  const variance = vals.reduce((s, x) => s + (x - mean) ** 2, 0) / (vals.length - 1)
  return { mean, sd: Math.sqrt(variance) }
}

function fmtPctMeanSd(vals: number[]): string {
  if (vals.length === 0) return '-'
  const { mean, sd } = meanAndSd(vals.map((v) => v * 100))
  return vals.length === 1 ? `${mean.toFixed(1)}%` : `${mean.toFixed(1)}% +- ${sd.toFixed(1)}pp`
}

export function formatAggregatedScoreboardMarkdown(rows: RunScoreRow[]): string {
  const groups = new Map<string, RunScoreRow[]>()
  for (const r of rows) {
    const base = r.label.replace(/-r\d+$/, '')
    const key = `${base}::${r.course}::${r.goal}`
    const list = groups.get(key) ?? []
    list.push(r)
    groups.set(key, list)
  }

  const hasRepeats = [...groups.values()].some((g) => g.length > 1)
  const lines: string[] = []

  if (hasRepeats) {
    lines.push('## Aggregated Mean +- SD Across Repeats', '')
    lines.push(
      '| Variant | Arch | Models | Course | Goal | N | Cost (mean) | B1 Test | B1 Dev | B2 GDB | B3 Figures | B4 Clear |',
    )
    lines.push('| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')

    for (const [key, grp] of groups) {
      const base = key.split('::')[0]!
      const first = grp[0]!
      const avgCost = grp.reduce((s, x) => s + x.costUsd, 0) / grp.length
      const b1t = grp.map((x) => x.b1EntTest?.coverage).filter((x): x is number => x !== undefined)
      const b1d = grp.map((x) => x.b1EntDev?.coverage).filter((x): x is number => x !== undefined)
      const b2 = grp.map((x) => x.b2Gdb?.coverage).filter((x): x is number => x !== undefined)
      const b3 = grp.map((x) => x.b3Figures?.coverage).filter((x): x is number => x !== undefined)
      const b4c = grp.map((x) => x.b4Judge?.clearRate).filter((x): x is number => x !== undefined)
      lines.push(
        `| ${base} | ${first.arch} | ${first.models ?? '-'} | ${first.course} | ${first.goal} | ${grp.length} | $${avgCost.toFixed(2)} | ${fmtPctMeanSd(b1t)} | ${fmtPctMeanSd(b1d)} | ${fmtPctMeanSd(b2)} | ${fmtPctMeanSd(b3)} | ${fmtPctMeanSd(b4c)} |`,
      )
    }
    lines.push('')
  }

  // Pareto Winners Summary
  const withCov = rows.filter((r) => (r.b1EntTest?.coverage ?? r.b1EntDev?.coverage ?? r.b2Gdb?.coverage) !== undefined)
  if (withCov.length > 0) {
    lines.push('## Leaders by Axis')
    const bestCov = withCov.reduce((a, b) => {
      const ca = a.b1EntTest?.coverage ?? a.b1EntDev?.coverage ?? a.b2Gdb?.coverage ?? 0
      const cb = b.b1EntTest?.coverage ?? b.b1EntDev?.coverage ?? b.b2Gdb?.coverage ?? 0
      return cb > ca ? b : a
    })
    const bestCovVal = bestCov.b1EntTest?.coverage ?? bestCov.b1EntDev?.coverage ?? bestCov.b2Gdb?.coverage ?? 0
    lines.push(`- Highest Exam Coverage: ${bestCov.label} (${(bestCovVal * 100).toFixed(1)}%, $${bestCov.costUsd.toFixed(2)})`)

    const paid = withCov.filter((r) => r.costUsd > 0)
    if (paid.length > 0) {
      const bestVal = paid.reduce((a, b) => {
        const va = ((a.b1EntTest?.coverage ?? a.b1EntDev?.coverage ?? a.b2Gdb?.coverage ?? 0) * 100) / a.costUsd
        const vb = ((b.b1EntTest?.coverage ?? b.b1EntDev?.coverage ?? b.b2Gdb?.coverage ?? 0) * 100) / b.costUsd
        return vb > va ? b : a
      })
      const val = (((bestVal.b1EntTest?.coverage ?? bestVal.b1EntDev?.coverage ?? bestVal.b2Gdb?.coverage ?? 0) * 100) / bestVal.costUsd).toFixed(1)
      lines.push(`- Best Value (Marks / $): ${bestVal.label} (${val} marks/$, $${bestVal.costUsd.toFixed(2)})`)
    }
  }

  const withFig = rows.filter((r) => r.b3Figures !== undefined)
  if (withFig.length > 0) {
    const bestFig = withFig.reduce((a, b) => (b.b3Figures!.coverage > a.b3Figures!.coverage ? b : a))
    lines.push(`- Highest B3 Figures: ${bestFig.label} (${(bestFig.b3Figures!.coverage * 100).toFixed(1)}%)`)
  }

  const withB4 = rows.filter((r) => r.b4Judge !== undefined)
  if (withB4.length > 0) {
    const bestB4 = withB4.reduce((a, b) =>
      b.b4Judge!.clearRate + b.b4Judge!.defectFreeRate > a.b4Judge!.clearRate + a.b4Judge!.defectFreeRate ? b : a,
    )
    lines.push(
      `- Highest B4 Precision: ${bestB4.label} (${(bestB4.b4Judge!.clearRate * 100).toFixed(1)}% clear / ${(bestB4.b4Judge!.defectFreeRate * 100).toFixed(1)}% defect-free)`,
    )
  }

  lines.push('')
  return lines.join('\n')
}

export async function writeScoreboard(outPath: string, rows: RunScoreRow[]): Promise<string> {
  const md = `${formatScoreboardMarkdown(rows)}${formatAggregatedScoreboardMarkdown(rows)}`
  await writeFile(outPath, md)
  await writeFile(outPath.replace(/\.md$/, '.json'), `${JSON.stringify(rows, null, 2)}\n`)
  return md
}
