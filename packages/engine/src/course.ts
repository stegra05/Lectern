/** Course folder layout, JSON/YAML storage helpers, and lecture file ordering. */

import { parse, stringify } from 'yaml'
import { two, type Card } from './cards/model.ts'
import type { Goal, Role } from './cards/roles.ts'
import type { Slots } from './cards/slots.ts'
import type { FactKind } from './decide.ts'
import { EngineError } from './errors.ts'
import type { Store } from './ports.ts'

export interface ExamFact {
  question: string
  papers: number
  fromSlides: boolean
}
export interface Fact {
  text: string
  slide: number
  kind: FactKind
  items?: number
  worth?: number
  exam?: ExamFact
}
export interface Concept {
  id: string
  name: string
  slides: number[]
  since?: number
  facts: Fact[]
}
export interface Topic {
  name: string
  concepts: Concept[]
}
export interface LeftOut {
  slide: number
  reason: string
}
export interface Dropped {
  concept: string
  role: string
  front: string
  problems: string[]
}
export interface Lecture {
  number: number
  title: string
  file: string
  slides: number
  topics: Topic[]
  leftOut: LeftOut[]
  dropped: Dropped[]
}
export interface CourseFile {
  format: 1
  name: string
  goal: Goal
  lectures: { number: number; title: string; file: string; sha256: string; slides: number }[]
}
export interface Decision {
  lecture: number | null
  kind: 'goal' | 'exams' | 'left-out' | 'beyond-goal' | 'recurring' | 'no-card' | 'dropped'
  text: string
}
export interface StepTime {
  ms: number
  calls: number
  callMs: number
  slowestMs: number
}
export interface Run {
  run: number
  startedAt: string
  model: string
  decisionModel: string
  failed?: true
  goal: Goal
  lectures: number[]
  cards: number
  dropped: number
  calls: number
  decisions: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  estimateUsd: number
  costUsd: number
  costEur: number
  durationMs: number
  phaseMs: Record<'read' | 'map' | 'write' | 'check', number>
  steps: Record<string, StepTime>
}

export const paths = {
  course: (c: string) => `${c}/course.json`,
  slides: (c: string) => `${c}/slides`,
  exams: (c: string) => `${c}/exams`,
  examsFile: (c: string) => `${c}/exams.json`,
  lecture: (c: string, n: number) => `${c}/lectures/${two(n)}/lecture.json`,
  cards: (c: string, n: number) => `${c}/lectures/${two(n)}/cards.yaml`,
  decisions: (c: string) => `${c}/decisions.json`,
  runs: (c: string) => `${c}/runs`,
  anki: (c: string) => `${c}/anki.json`,
}

export const damaged = (path: string) =>
  new EngineError(
    `The file ${path} in your course library is damaged and cannot be read.`,
    'Restore the file from a backup, then open the course again.',
  )

export async function readJson<T>(store: Store, path: string): Promise<T | null> {
  const text = await store.read(path)
  if (text === null) return null
  try {
    return JSON.parse(text) as T
  } catch {
    throw damaged(path)
  }
}

export const writeJson = (store: Store, path: string, value: unknown) =>
  store.write(path, `${JSON.stringify(value, null, 2)}\n`)

export async function courseHasExams(store: Store, course: string): Promise<boolean> {
  const files = await store.list(paths.exams(course))
  return files.some((name) => /\.pdf$/i.test(name))
}

type CardInFile = Omit<Card, 'slots'> & {
  slots: Partial<Omit<Slots, 'answers'>> & {
    role: Role
    answers?: { text: string; key?: string }[]
  }
}

export async function readCards(store: Store, course: string, lecture: number): Promise<Card[]> {
  const path = paths.cards(course, lecture)
  const text = await store.read(path)
  if (text === null) return []
  let cards: CardInFile[]
  try {
    cards = (parse(text) as CardInFile[] | null) ?? []
  } catch {
    throw damaged(path)
  }
  return cards.map((card) => ({
    ...card,
    slots: {
      role: card.slots.role,
      front: card.slots.front ?? '',
      answers: (card.slots.answers ?? []).map(({ text, key = '' }) => ({ text, key })),
      labels: card.slots.labels ?? [],
      hidden: card.slots.hidden ?? [],
      at: card.slots.at ?? [],
      extra: card.slots.extra ?? '',
      code: card.slots.code ?? '',
    },
  }))
}

const empty = (value: unknown) => value === '' || (Array.isArray(value) && value.length === 0)

export function writeCards(
  store: Store,
  course: string,
  lecture: number,
  cards: Card[],
): Promise<void> {
  const inFile = cards.map((card) => {
    const answers = card.slots.answers.map(({ text, key }) =>
      key === '' ? { text } : { text, key },
    )
    return {
      ...card,
      slots: Object.fromEntries(
        Object.entries({ ...card.slots, answers }).filter(([, v]) => !empty(v)),
      ),
    }
  })
  return store.write(paths.cards(course, lecture), stringify(inFile, { lineWidth: 0 }))
}

export function titleFromFile(file: string, number: number): string {
  return (
    file
      .replace(/\.pdf$/i, '')
      .replace(/^[\d\s._-]+/, '')
      .replace(/_+/g, ' ') || `Lecture ${number}`
  )
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const inCourseOrder = (files: string[]) =>
  files
    .filter((f) => f.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

export function assignNumbers(taken: number[], files: string[]): number[] {
  const used = new Set(taken)
  return files.map((file) => {
    const leading = Number(/^\d{1,3}(?!\d|[-./]\d)/.exec(file)?.[0] ?? 0)
    const number = leading > 0 && !used.has(leading) ? leading : Math.max(0, ...used) + 1
    used.add(number)
    return number
  })
}
