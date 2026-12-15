/** RFD 14 engine-change gate: score bar (Student's t + spread floor) and anti-gaming guards. */

import { spread } from '../spread.ts'

export interface Build {
  coverage: number
  cards: number
  answerWords: number
  answerWordsP90: number
  calls: number
  outputTokens: number
}

export const LIMITS = {
  cards: 1.05,
  answerWords: 1.1,
  answerWordsP90: 1.1,
  calls: 1.1,
  outputTokens: 1.1,
} as const
export type Guard = keyof typeof LIMITS

export interface GuardResult {
  guard: Guard
  old: number
  new: number
  limit: number
  holds: boolean
}

export interface Verdict {
  verdict: 'better' | 'worse' | 'guard' | 'unclear'
  old: number
  new: number
  difference: number
  bar: number
  guards: GuardResult[]
}

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length
const LEAST_SPREAD = 0.026
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
]

function pooled(sides: number[][]): { sd: number; freedom: number } {
  const usable = sides.filter((side) => side.length >= 2)
  if (usable.length === 0) throw new Error('The gate needs at least two builds of one side.')
  const squares = usable.reduce((sum, side) => sum + spread(side).sd ** 2 * (side.length - 1), 0)
  const freedom = usable.reduce((sum, side) => sum + side.length - 1, 0)
  return { sd: Math.max(LEAST_SPREAD, Math.sqrt(squares / freedom)), freedom }
}

export function gate(old: Build[], next: Build[]): Verdict {
  if (old.length === 0 || next.length === 0) throw new Error('The gate needs builds of both sides.')
  const scores = [old, next].map((side) => side.map((b) => b.coverage))
  const [oldScore, newScore] = scores.map(mean) as [number, number]
  const { sd, freedom } = pooled(scores)
  const bar = (T95[freedom - 1] ?? 1.96) * sd * Math.sqrt(1 / old.length + 1 / next.length)
  const guards = (Object.keys(LIMITS) as Guard[]).map((guard) => {
    const before = mean(old.map((b) => b[guard]))
    const after = mean(next.map((b) => b[guard]))
    const limit = before * LIMITS[guard]
    return { guard, old: before, new: after, limit, holds: after <= limit }
  })
  const difference = newScore - oldScore
  const verdict = guards.some((g) => !g.holds)
    ? 'guard'
    : difference > 0 && difference >= bar
      ? 'better'
      : difference < 0 && difference <= -bar
        ? 'worse'
        : 'unclear'
  return { verdict, old: oldScore, new: newScore, difference, bar, guards }
}

export function answerLengths(answers: string[]): { mean: number; p90: number } {
  const words = answers.map((a) => a.trim().split(/\s+/).filter(Boolean).length)
  if (words.length === 0) return { mean: 0, p90: 0 }
  const sorted = [...words].sort((a, b) => a - b)
  return { mean: mean(words), p90: sorted[Math.ceil(sorted.length * 0.9) - 1]! }
}
