import type {
  CardKind,
  Command,
  CourseState,
  CourseSummary,
  Event,
  Goal,
  LectureState,
  PendingLecture,
  Problem,
  ShownCard,
  Slots,
  Unreadable,
} from '@lectern/engine'

export type { CardKind, Command, CourseSummary, Event, Goal, Problem, Slots, Unreadable }

export type Phase = Extract<Event, { type: 'phase' }>['phase']
export const PHASES: readonly Phase[] = ['read', 'map', 'write', 'check']
export type Estimate = Extract<Event, { type: 'estimate' }>
export type Card = ShownCard
export type Topic = LectureState['topics'][number]
export type Concept = Topic['concepts'][number]

export interface Lecture extends Omit<LectureState, 'cards'> {
  cards: Card[]
  inAnki: string[]
}

export type Limits = Extract<Event, { type: 'slots' }>['limits']
export type Pending = PendingLecture

export interface CourseView extends Omit<CourseState, 'lectures'> {
  lectures: Lecture[]
}

export interface Settings {
  provider: 'openai'
  hasKey: boolean
}

export type KeyResult = { ok: true } | { ok: false; message: string; fix: string }

export interface Bridge {
  run(command: Command, onEvent: (event: Event) => void): Promise<void>
  settings(): Promise<Settings>
  saveKey(key: string): Promise<KeyResult>
  platform: string
}
