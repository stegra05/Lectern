import { parse, stringify } from 'yaml'
import { two, type Card, type CardKind, type Goal, type Slots } from './cards/model.ts'
import { EngineError } from './errors.ts'
import type { Store } from './ports.ts'

export interface Fact {
  text: string
  slide: number
  items?: number
  worth?: number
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
  kind: CardKind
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

export const paths = {
  course: (c: string) => `${c}/course.json`,
  slides: (c: string) => `${c}/slides`,
  lecture: (c: string, n: number) => `${c}/lectures/${two(n)}/lecture.json`,
  cards: (c: string, n: number) => `${c}/lectures/${two(n)}/cards.yaml`,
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

export async function readCards(store: Store, course: string, lecture: number): Promise<Card[]> {
  const path = paths.cards(course, lecture)
  const text = await store.read(path)
  if (text === null) return []
  let cards: (Omit<Card, 'slots'> & { slots: Partial<Slots> & { kind: CardKind } })[]
  try {
    cards = (parse(text) as typeof cards | null) ?? []
  } catch {
    throw damaged(path)
  }
  return cards.map((card) => ({
    ...card,
    slots: {
      kind: card.slots.kind ?? 'qa',
      front: card.slots.front ?? '',
      back: card.slots.back ?? '',
      extra: card.slots.extra ?? '',
      ...(card.slots.code ? { code: card.slots.code } : {}),
      ...(card.slots.showSlide ? { showSlide: true } : {}),
    },
  }))
}

export function writeCards(
  store: Store,
  course: string,
  lecture: number,
  cards: Card[],
): Promise<void> {
  const inFile = cards.map((card) => {
    const { kind, front, back, extra, code, showSlide } = card.slots
    return {
      ...card,
      slots: {
        kind,
        front,
        ...(back ? { back } : {}),
        ...(extra ? { extra } : {}),
        ...(code ? { code } : {}),
        ...(showSlide ? { showSlide: true } : {}),
      },
    }
  })
  return store.write(paths.cards(course, lecture), stringify(inFile, { lineWidth: 0 }))
}

export const titleFromFile = (file: string, number: number) =>
  file
    .replace(/\.pdf$/i, '')
    .replace(/^[\d\s._-]+/, '')
    .replace(/_+/g, ' ') || `Lecture ${number}`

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
