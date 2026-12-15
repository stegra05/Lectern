/** Engine boundary protocol: command schemas and event union. */

import { z } from 'zod'
import type { ShownCard } from './cards/model.ts'
import { GOALS, ROLES, type Goal } from './cards/roles.ts'
import { OWN_ROLES, type Problem, type Slots } from './cards/slots.ts'
import type { ProviderError, Unreadable } from './errors.ts'
import type { Added, CourseState, CourseSummary, Shelf } from './library.ts'

const course = z.string().min(1)
const goal = z.enum(GOALS).optional()
const lecture = z.number().int().positive()
const slotsSchema = z.object({
  role: z.enum(ROLES),
  front: z.string(),
  answers: z.array(z.object({ text: z.string(), key: z.string() })),
  labels: z.array(z.string()),
  hidden: z.array(z.string()),
  at: z.array(z.number().int()),
  extra: z.string(),
  code: z.string(),
})

export const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('build'), course, goal, capUsd: z.number().positive().optional() }),
  z.object({ type: z.literal('estimate'), course, goal }),
  z.object({ type: z.literal('courses') }),
  z.object({ type: z.literal('course'), course }),
  z.object({ type: z.literal('cards'), course, lecture }),
  z.object({ type: z.literal('goal'), course, goal: z.enum(GOALS) }),
  z.object({ type: z.literal('rename'), course, name: z.string().trim().min(1) }),
  z.object({ type: z.literal('delete'), course }),
  z.object({ type: z.literal('create'), name: z.string().trim().min(1), goal }),
  z.object({ type: z.literal('slide'), course, lecture, slide: z.number().int().positive() }),
  z.object({
    type: z.literal('add'),
    course,
    files: z.array(z.object({ name: z.string().min(1), data: z.instanceof(Uint8Array) })).min(1),
    to: z.enum(['slides', 'exams']).optional(),
  }),
  z.object({
    type: z.literal('move'),
    course,
    file: z.string().min(1),
    to: z.enum(['slides', 'exams', 'out']),
  }),
  z.object({ type: z.literal('send'), course }),
  z.object({
    type: z.literal('slots'),
    course,
    lecture,
    card: z.string().optional(),
    role: z.enum(OWN_ROLES).optional(),
  }),
  z.object({ type: z.literal('edit'), course, lecture, card: z.string(), slots: slotsSchema }),
  z.object({ type: z.literal('remove'), course, lecture, card: z.string() }),
  z.object({ type: z.literal('write'), course, lecture, concept: z.string(), slots: slotsSchema }),
])

export type Command = z.infer<typeof CommandSchema>
export type BuildCommand = Extract<Command, { type: 'build' }>
export type EstimateCommand = Extract<Command, { type: 'estimate' }>

type Phase = 'read' | 'map' | 'write' | 'check'

export type Event =
  | { type: 'phase'; phase: Phase; status: 'started' | 'done'; total: number }
  | { type: 'progress'; phase: Phase; done: number; total: number; lecture?: number }
  | {
      type: 'estimate'
      lectures: number
      slides: number
      cards: number
      costUsd: number
      costEur: number
      credits: number
      capUsd: number
      unreadable: { file: string; why: Unreadable }[]
    }
  | {
      type: 'built'
      lectures: { number: number; title: string; concepts: number; cards: number }[]
      cards: number
      dropped: number
      costUsd: number
      durationMs: number
    }
  | { type: 'courses'; courses: CourseSummary[] }
  | { type: 'course'; course: CourseState }
  | { type: 'cards'; lecture: number; cards: ShownCard[]; sent: string[] }
  | { type: 'slide'; lecture: number; slide: number; png: string }
  | { type: 'created'; course: string }
  | { type: 'goal'; course: string; goal: Goal }
  | { type: 'renamed'; course: string; name: string }
  | { type: 'deleted'; course: string }
  | ({ type: 'added'; course: string } & Added)
  | { type: 'moved'; course: string; file: string; to: Shelf | 'out' }
  | { type: 'sending'; lecture: number; done: number; total: number }
  | { type: 'sent'; deck: string; cards: number; lectures: number[] }
  | {
      type: 'slots'
      card?: string
      slots: Slots
      limits: { front: number; answer: number; extra: number; gapSentence: number }
    }
  | { type: 'edited'; card: ShownCard }
  | { type: 'removed'; card: string }
  | { type: 'written'; card: ShownCard }
  | { type: 'refused'; problems: Problem[] }
  | { type: 'failed'; message: string; fix: string; reason?: ProviderError['reason'] }

export type Emit = (event: Event) => void
