/** Shared types for standalone architecture experiments and benchmarks. */

import type { Goal, Role } from '../../../packages/engine/src/cards/roles.ts'

export type { Goal, Role }

export const GOAL_DENSITY: Record<Goal, number> = {
  pass: 0.5,
  good: 1.0,
  top: 1.8,
}

export interface SlideAsset {
  slide: number
  lines: string[]
  text: string
  lowText: boolean
  /** Path on disk to cached PNG image (read lazily to avoid huge RAM usage). */
  pngPath: string
}

export interface PreppedLecture {
  number: number
  file: string
  titleHint: string
  slides: SlideAsset[]
}

export interface ExamPageAsset {
  page: number
  lines: string[]
  text: string
  hasVisual: boolean
  pngPath: string | null
}

export interface PreppedExam {
  file: string
  name: string
  pages: ExamPageAsset[]
}

export interface PreppedCourse {
  id: string
  language: 'en' | 'de'
  lectures: PreppedLecture[]
  exams: PreppedExam[]
  totalSlides: number
}

export interface DraftCard {
  id?: string
  lecture: number
  concept: string
  slide: number
  role: Role
  front: string
  /** Structured answers (1 for definition/why/term/cloze, 2 for contrast, 2-6 for list/chain). */
  answers: string[]
  labels?: string[]
  extra?: string
  code?: string
  exam?: {
    papers: number
    fromSlides: boolean
    question?: string
  }
}

export interface ExportedCard {
  id: string
  role: Role
  lecture: number
  concept: string
  slide: number
  question: string
  answer: string
  extra: string
  front: string
  answers: string[]
  labels: string[]
  code: string
  exam?: {
    papers: number
    fromSlides: boolean
  }
}

export interface EffortStats {
  calls: number
  decisions: number
  embeddings: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  minutes: number
  costUsd: number
}

export interface ArchResult {
  arch: string
  config: Record<string, unknown>
  courseId: string
  goal: Goal
  cards: ExportedCard[]
  dropped: { concept: string; role: string; front: string; problems: string[] }[]
  lectureTitles: Record<number, string>
  effort: EffortStats
  artifacts: Record<string, unknown>
  notes?: string[]
}
