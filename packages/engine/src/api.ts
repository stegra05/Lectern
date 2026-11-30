import PQueue from 'p-queue'
import { z } from 'zod'
import { build, estimateCourse } from './build.ts'
import {
  CARD_KINDS,
  GOALS,
  withFields,
  type Goal,
  type ShownCard,
  type Slots,
} from './cards/model.ts'
import type { Problem } from './cards/validate.ts'
import { send, sentCards } from './deliver.ts'
import { edit, remove, slots, write } from './edit.ts'
import { EngineError, fileFailure, ProviderError, type Unreadable } from './errors.ts'
import {
  addFiles,
  createCourse,
  deleteCourse,
  listCourses,
  readCourse,
  readLectureCards,
  removeFile,
  renderSlide,
  setGoal,
  type Added,
  type CourseState,
  type CourseSummary,
} from './library.ts'
import type { Ports } from './ports.ts'

const course = z.string().min(1),
  goal = z.enum(GOALS).optional(),
  lecture = z.number().int().positive()
const slotsSchema = z.object({
  kind: z.enum(CARD_KINDS),
  front: z.string(),
  back: z.string(),
  extra: z.string(),
  code: z.string().optional(),
  showSlide: z.boolean().optional(),
})

export const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('build'), course, goal, capUsd: z.number().positive().optional() }),
  z.object({ type: z.literal('estimate'), course, goal }),
  z.object({ type: z.literal('courses') }),
  z.object({ type: z.literal('course'), course }),
  z.object({ type: z.literal('cards'), course, lecture }),
  z.object({ type: z.literal('goal'), course, goal: z.enum(GOALS) }),
  z.object({ type: z.literal('delete'), course }),
  z.object({ type: z.literal('create'), name: z.string().trim().min(1), goal }),
  z.object({ type: z.literal('slide'), course, lecture, slide: z.number().int().positive() }),
  z.object({
    type: z.literal('add'),
    course,
    files: z.array(z.object({ name: z.string().min(1), data: z.instanceof(Uint8Array) })).min(1),
  }),
  z.object({ type: z.literal('removeFile'), course, file: z.string().min(1) }),
  z.object({ type: z.literal('send'), course }),
  z.object({
    type: z.literal('slots'),
    course,
    lecture,
    card: z.string().optional(),
    kind: z.enum(CARD_KINDS).optional(),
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
  | { type: 'deleted'; course: string }
  | ({ type: 'added'; course: string } & Added)
  | { type: 'removedFile'; course: string; file: string }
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
export interface Engine {
  run(command: unknown, emit: Emit, signal?: AbortSignal): Promise<void>
}

const WRITES = new Set<string>([
  'build',
  'add',
  'removeFile',
  'send',
  'edit',
  'remove',
  'write',
  'goal',
  'delete',
])
const queues = new Map<string, PQueue>()
const building = new Set<string>()

export function createEngine(ports: Ports): Engine {
  const runDirect = async (command: unknown, emit: Emit, signal?: AbortSignal) => {
    try {
      const parsed = CommandSchema.safeParse(command)
      if (!parsed.success)
        throw new EngineError(
          'Lectern did not understand this command.',
          z.prettifyError(parsed.error),
        )
      const k = parsed.data
      const { store } = ports
      switch (k.type) {
        case 'build':
          return await build(ports, k, emit, signal)
        case 'estimate':
          return await estimateCourse(ports, k, emit)
        case 'courses':
          return emit({ type: 'courses', courses: await listCourses(store) })
        case 'course':
          return emit({ type: 'course', course: await readCourse(ports, k.course) })
        case 'cards': {
          const cards = await readLectureCards(store, k.course, k.lecture)
          const inAnki = await sentCards(store, k.course)
          return emit({
            type: 'cards',
            lecture: k.lecture,
            cards: cards.map(withFields),
            sent: cards.map((c) => c.id).filter((id) => inAnki.has(id)),
          })
        }
        case 'slide':
          return emit({
            type: 'slide',
            lecture: k.lecture,
            slide: k.slide,
            png: (await renderSlide(ports, k.course, k.lecture, k.slide)).png,
          })
        case 'create':
          return emit({
            type: 'created',
            course: await createCourse(store, k.name, k.goal ?? 'good'),
          })
        case 'goal':
          await setGoal(store, k.course, k.goal)
          return emit({ type: 'goal', course: k.course, goal: k.goal })
        case 'delete':
          await deleteCourse(store, k.course)
          return emit({ type: 'deleted', course: k.course })
        case 'add':
          return emit({
            type: 'added',
            course: k.course,
            ...(await addFiles(ports, k.course, k.files)),
          })
        case 'removeFile':
          await removeFile(store, k.course, k.file)
          return emit({ type: 'removedFile', course: k.course, file: k.file })
        case 'send':
          return await send(ports, k, emit, signal)
        case 'slots':
          return await slots(ports, k, emit)
        case 'edit':
          return await edit(ports, k, emit)
        case 'remove':
          return await remove(ports, k, emit)
        case 'write':
          return await write(ports, k, emit)
      }
    } catch (error) {
      const known = error instanceof EngineError ? error : fileFailure(error)
      if (known) {
        const reason = known instanceof ProviderError ? known.reason : undefined
        return emit({
          type: 'failed',
          message: known.message,
          fix: known.fix,
          ...(reason && { reason }),
        })
      }
      emit({
        type: 'failed',
        message: error instanceof Error ? error.message : String(error),
        fix: 'Try again. If it keeps failing, start Lectern again.',
      })
    }
  }

  return {
    async run(command, emit, signal) {
      const { type, course } = (command ?? {}) as { type?: unknown; course?: unknown }
      if (typeof type !== 'string' || !WRITES.has(type) || typeof course !== 'string')
        return runDirect(command, emit, signal)
      if (building.has(course))
        return emit({
          type: 'failed',
          message: 'Lectern is making the cards of this course.',
          fix: 'Wait until they are made, then try again.',
        })
      if (type === 'build') building.add(course)
      let queue = queues.get(course)
      if (!queue) queues.set(course, (queue = new PQueue({ concurrency: 1 })))
      try {
        await queue.add(() => runDirect(command, emit, signal))
      } finally {
        if (type === 'build') building.delete(course)
      }
    },
  }
}

export { EngineError, type Unreadable } from './errors.ts'
export type * from './ports.ts'
export type { Card, CardKind, Goal, ShownCard, Slots } from './cards/model.ts'
export type { Problem } from './cards/validate.ts'
export type { CourseFile, Lecture } from './course.ts'
export type { Added, CourseState, CourseSummary, LectureState, PendingLecture } from './library.ts'
