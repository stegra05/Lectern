/** Exam benchmark arithmetic: shortlisting, pair verdict cache, mark tallies, bootstrap CI. */

import { createHash } from 'node:crypto'
import MiniSearch from 'minisearch'
import { z } from 'zod'

export const PointSchema = z.object({
  id: z.string().min(1),
  paper: z.string().min(1),
  question: z.string().min(1),
  asks: z.string().min(1),
  knows: z.string().min(1),
  marks: z.number().positive(),
  questionMarks: z.number().positive(),
  choice: z.string().nullable(),
  pick: z.number().int().positive().nullable(),
  kind: z.enum(['recall', 'apply']),
  basis: z.enum(['solution', 'slides', 'notes', 'own']),
})
export type Point = z.infer<typeof PointSchema>

export const RubricSchema = z.object({
  course: z.string().min(1),
  papers: z.array(z.string().min(1)).min(1),
  points: z.array(PointSchema).min(1),
})
export type Rubric = z.infer<typeof RubricSchema>

export interface Card {
  id: string
  question: string
  answer: string
}

export const VERDICTS = ['same', 'partial', 'no'] as const
export type Verdict = (typeof VERDICTS)[number]
export type Verdicts = Record<string, Verdict>

export const pairKey = (point: Point, card: Card): string =>
  createHash('sha256')
    .update(JSON.stringify([point.knows, card.question, card.answer]))
    .digest('hex')
    .slice(0, 20)

export function shortlist(points: Point[], cards: Card[], k: number): Map<string, Card[]> {
  const index = new MiniSearch<Card>({ fields: ['question', 'answer'], idField: 'id' })
  index.addAll(cards)
  const byId = new Map(cards.map((c) => [c.id, c]))
  return new Map(
    points.map((point) => [
      point.id,
      index
        .search(point.knows, { combineWith: 'OR', prefix: true, fuzzy: 0.2 })
        .slice(0, k)
        .map((hit) => byId.get(hit.id as string)!),
    ]),
  )
}

export interface Standing {
  point: Point
  verdict: Verdict
  card: string | null
}

const RANK: Record<Verdict, number> = { no: 0, partial: 1, same: 2 }

export function considered(
  points: Point[],
  cards: Card[],
  short: Map<string, Card[]>,
  labels: Label[],
): Map<string, Card[]> {
  const cardOf = new Map(cards.map((c) => [c.id, c]))
  const factOf = new Map(points.map((p) => [p.id, p.knows]))
  const found = new Map<string, Set<string>>()
  for (const label of labels) {
    const fact = factOf.get(label.point)
    if (fact !== undefined) found.set(fact, (found.get(fact) ?? new Set()).add(label.card))
  }
  return new Map(
    points.map((point) => {
      const ids = new Set((short.get(point.id) ?? []).map((c) => c.id))
      for (const id of found.get(point.knows) ?? []) ids.add(id)
      return [point.id, [...ids].flatMap((id) => cardOf.get(id) ?? [])]
    }),
  )
}

export function standings(
  points: Point[],
  cards: Map<string, Card[]>,
  verdicts: Verdicts,
): Standing[] {
  return points.map((point) => {
    const standing: Standing = { point, verdict: 'no', card: null }
    for (const card of cards.get(point.id) ?? []) {
      const verdict = verdicts[pairKey(point, card)]
      if (verdict && RANK[verdict] > RANK[standing.verdict]) {
        standing.verdict = verdict
        standing.card = card.id
      }
    }
    return standing
  })
}

export function open(
  points: Point[],
  short: Map<string, Card[]>,
  verdicts: Verdicts,
): { point: Point; cards: Card[] }[] {
  const asked = new Set<string>()
  return points
    .map((point) => ({
      point,
      cards: (short.get(point.id) ?? []).filter((card) => {
        const key = pairKey(point, card)
        if (key in verdicts || asked.has(key)) return false
        asked.add(key)
        return true
      }),
    }))
    .filter((entry) => entry.cards.length > 0)
}

const unitOf = (s: Standing) =>
  `${s.point.paper}\n${s.point.choice ?? `question ${s.point.question}`}`

function groups<T>(list: T[], key: (item: T) => string): T[][] {
  const found = new Map<string, T[]>()
  for (const item of list) found.set(key(item), [...(found.get(key(item)) ?? []), item])
  return [...found.values()]
}

const marks = (part: Standing[]) => part.reduce((total, s) => total + s.point.marks, 0)
interface Tally {
  possible: number
  earned: number
}

function tallies(list: Standing[]): Tally[] {
  return groups(list, unitOf).map((unit) => {
    const questions = groups(unit, (s) => s.point.question).map((q) => {
      const cap = q[0]!.point.questionMarks
      return {
        possible: Math.min(cap, marks(q)),
        earned: Math.min(cap, marks(q.filter((s) => s.verdict === 'same'))),
      }
    })
    const pick = unit[0]!.point.pick ?? questions.length
    const best = (values: number[]) =>
      values
        .sort((x, y) => y - x)
        .slice(0, pick)
        .reduce((t, v) => t + v, 0)
    return {
      possible: best(questions.map((q) => q.possible)),
      earned: best(questions.map((q) => q.earned)),
    }
  })
}

function share(units: Tally[]): number {
  const possible = units.reduce((t, u) => t + u.possible, 0)
  const earned = units.reduce((t, u) => t + u.earned, 0)
  return possible === 0 ? 0 : earned / possible
}

export const coverage = (list: Standing[]) => share(tallies(list))

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function interval(
  units: number,
  figure: (drawn: number[]) => number,
  draws = 2000,
): [number, number] {
  const random = mulberry32(20261116)
  const results: number[] = []
  for (let d = 0; d < draws; d++)
    results.push(figure(Array.from({ length: units }, () => Math.floor(random() * units))))
  results.sort((x, y) => x - y)
  return [results[Math.floor(draws * 0.025)]!, results[Math.ceil(draws * 0.975) - 1]!]
}

export const LabelSchema = z.object({
  point: z.string(),
  card: z.string(),
  verdict: z.enum(VERDICTS),
})
export type Label = z.infer<typeof LabelSchema>

export function ingest(
  labels: Label[],
  points: Point[],
  cards: Card[],
  verdicts: Verdicts,
): { added: number; differing: number } {
  const pointOf = new Map(points.map((p) => [p.id, p]))
  const cardOf = new Map(cards.map((c) => [c.id, c]))
  let added = 0
  let differing = 0
  for (const label of labels) {
    const point = pointOf.get(label.point)
    const card = cardOf.get(label.card)
    if (!point) throw new Error(`A verdict names the point ${label.point}, which the rubric lacks.`)
    if (!card) throw new Error(`A verdict names the card ${label.card}, which the run lacks.`)
    const key = pairKey(point, card)
    if (!(key in verdicts)) {
      verdicts[key] = label.verdict
      added++
    } else if (verdicts[key] !== label.verdict) differing++
  }
  return { added, differing }
}

const ENOUGH_UNITS = 10
export interface Score {
  coverage: number
  interval: [number, number] | null
}

export function score(list: Standing[]): Score {
  const units = tallies(list)
  return {
    coverage: share(units),
    interval:
      units.length < ENOUGH_UNITS
        ? null
        : interval(units.length, (drawn) => share(drawn.map((i) => units[i]!))),
  }
}

export interface Comparison {
  difference: number
  interval: [number, number] | null
  gained: Point[]
  lost: Point[]
}

export function compare(first: Standing[], second: Standing[]): Comparison {
  if (first.length !== second.length || first.some((s, i) => s.point.id !== second[i]!.point.id)) {
    throw new Error('Two runs are compared on the same points in the same order.')
  }
  const a = tallies(first)
  const b = tallies(second)
  const held = (s: Standing) => s.verdict === 'same'
  return {
    difference: share(b) - share(a),
    interval:
      a.length < ENOUGH_UNITS
        ? null
        : interval(
            a.length,
            (drawn) => share(drawn.map((i) => b[i]!)) - share(drawn.map((i) => a[i]!)),
          ),
    gained: first.filter((s, i) => !held(s) && held(second[i]!)).map((s) => s.point),
    lost: first.filter((s, i) => held(s) && !held(second[i]!)).map((s) => s.point),
  }
}
