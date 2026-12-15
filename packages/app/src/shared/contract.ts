/**
 * What crosses between the interface and the rest: the engine's commands and events (plain
 * JSON, the engine's one boundary, with the engine's own types) and the few things only the
 * shell can do (hosted account, session token, settings).
 */

import type {
  Command,
  CourseState,
  CourseSummary,
  Decision,
  Event,
  FileKind,
  LeftOut,
  LectureState,
  PendingLecture,
  Problem,
  Run,
  ShownCard,
  Slots,
  Unreadable,
} from '@lectern/engine'

export type { Command, CourseSummary, Decision, Event, FileKind, Problem, Run, Slots, Unreadable }

export type Goal = CourseState['goal']
export type Phase = Extract<Event, { type: 'phase' }>['phase']
export const PHASES: readonly Phase[] = ['read', 'map', 'write', 'check']
export type Estimate = Extract<Event, { type: 'estimate' }>

/** One card: its slots, where it comes from, and every field of `design/cards/FIELDS.md`. */
export type Card = ShownCard
export type Topic = LectureState['topics'][number]
export type Concept = Topic['concepts'][number]

/** A lecture as the interface holds it: the engine's state of it, with its cards loaded. */
export interface Lecture extends Omit<LectureState, 'cards'> {
  cards: Card[]
  /** The ids of its cards that are in Anki. */
  inAnki: string[]
}

/** The word limits a card form shows next to its fields. */
export type Limits = Extract<Event, { type: 'slots' }>['limits']

/**
 * A file of the last add that stayed out of the course: the engine's reasons, and `format` for
 * a slide deck, document or photo that is not a PDF.
 */
export interface LeftFile {
  path: string
  why: LeftOut['why'] | 'format'
  kind: FileKind | null
}

/** A lecture PDF that is in the course but has no cards yet. */
export type Pending = PendingLecture

/** One course as the screens read it: the engine's course state with the cards loaded. */
export interface CourseView extends Omit<CourseState, 'lectures'> {
  lectures: Lecture[]
}

export const CREDITS_PER_USD = 90
export function creditsFromUsd(costUsd: number): number {
  return costUsd <= 0 ? 0 : Math.ceil(costUsd * CREDITS_PER_USD)
}

export interface AccountState {
  signedIn: boolean
  email: string | null
  creditsRemaining: number | null
  creditsInitial: number | null
  microcreditsRemaining: number | null
  suspended: boolean
  offline?: boolean
  sessionExpired?: boolean
}

export type AuthResult =
  { ok: true; isNewUser?: boolean } | { ok: false; message: string; fix: string; code?: string }

/** `window.lectern`, put there by the preload script. */
export interface Bridge {
  /** Runs one engine command. Resolves after its last event. */
  run(command: Command, onEvent: (event: Event) => void): Promise<void>
  account(): Promise<AccountState>
  requestCode(email: string, inviteCode?: string): Promise<AuthResult>
  verifyCode(email: string, code: string, inviteCode?: string): Promise<AuthResult>
  signOut(): Promise<void>
  deleteAccount(): Promise<AuthResult>
  platform: string
}
