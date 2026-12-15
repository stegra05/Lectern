/** Single engine boundary: commands in, events out, serialized per course for writes. */

import PQueue from 'p-queue'
import { z } from 'zod'
import { build, estimateCourse } from './build.ts'
import { withFields } from './cards/model.ts'
import { CommandSchema, type Command, type Emit } from './commands.ts'
import { send, sentCards } from './deliver.ts'
import { courseHasExams } from './course.ts'
import { edit, remove, slots, write } from './edit.ts'
import { EngineError, fileFailure, ProviderError } from './errors.ts'
import {
  addFiles,
  createCourse,
  deleteCourse,
  listCourses,
  moveFile,
  readCourse,
  readLectureCards,
  renameCourse,
  renderSlide,
  setGoal,
} from './library.ts'
import type { Ports } from './ports.ts'

export interface Engine {
  run(command: unknown, emit: Emit, signal?: AbortSignal): Promise<void>
}

const WRITES: ReadonlySet<string> = new Set([
  'build',
  'add',
  'move',
  'send',
  'edit',
  'remove',
  'write',
  'goal',
  'rename',
  'delete',
] satisfies Command['type'][])

const queues = new Map<string, PQueue>()
const building = new Set<string>()

function writesTo(command: unknown): string | null {
  const { type, course } = (command ?? {}) as { type?: unknown; course?: unknown }
  return typeof type === 'string' && WRITES.has(type) && typeof course === 'string' ? course : null
}

export function createEngine(ports: Ports): Engine {
  const engine = direct(ports)
  return {
    async run(command, emit, signal) {
      const course = writesTo(command)
      if (course === null) return engine.run(command, emit, signal)
      if (building.has(course)) {
        return emit({
          type: 'failed',
          message: 'Lectern is making the cards of this course.',
          fix: 'Wait until they are made, then try again.',
        })
      }
      const isBuild = (command as { type: string }).type === 'build'
      if (isBuild) building.add(course)
      let queue = queues.get(course)
      if (!queue) queues.set(course, (queue = new PQueue({ concurrency: 1 })))
      try {
        await queue.add(() => engine.run(command, emit, signal))
      } finally {
        if (isBuild) building.delete(course)
      }
    },
  }
}

function direct(ports: Ports): Engine {
  return {
    async run(command, emit, signal) {
      try {
        const parsed = CommandSchema.safeParse(command)
        if (!parsed.success) {
          throw new EngineError(
            'Lectern did not understand this command.',
            z.prettifyError(parsed.error),
          )
        }
        const known = parsed.data
        const { store } = ports
        switch (known.type) {
          case 'build':
            return await build(ports, known, emit, signal)
          case 'estimate':
            return await estimateCourse(ports, known, emit)
          case 'courses':
            return emit({ type: 'courses', courses: await listCourses(store) })
          case 'course':
            return emit({ type: 'course', course: await readCourse(ports, known.course) })
          case 'cards': {
            const [cards, inAnki, hasExams] = await Promise.all([
              readLectureCards(store, known.course, known.lecture),
              sentCards(store, known.course),
              courseHasExams(store, known.course),
            ])
            return emit({
              type: 'cards',
              lecture: known.lecture,
              cards: cards.map((card) => withFields(card, { hasExams })),
              sent: cards.map((c) => c.id).filter((id) => inAnki.has(id)),
            })
          }
          case 'slide': {
            const { png } = await renderSlide(ports, known.course, known.lecture, known.slide)
            return emit({ type: 'slide', lecture: known.lecture, slide: known.slide, png })
          }
          case 'create':
            return emit({
              type: 'created',
              course: await createCourse(store, known.name, known.goal ?? 'good'),
            })
          case 'goal':
            await setGoal(store, known.course, known.goal)
            return emit({ type: 'goal', course: known.course, goal: known.goal })
          case 'rename':
            return emit({
              type: 'renamed',
              course: known.course,
              name: await renameCourse(store, known.course, known.name),
            })
          case 'delete':
            await deleteCourse(store, known.course)
            return emit({ type: 'deleted', course: known.course })
          case 'add':
            return emit({
              type: 'added',
              course: known.course,
              ...(await addFiles(ports, known.course, known.files, known.to)),
            })
          case 'move':
            await moveFile(store, known.course, known.file, known.to)
            return emit({ type: 'moved', course: known.course, file: known.file, to: known.to })
          case 'send':
            return await send(ports, known, emit, signal)
          case 'slots':
            return await slots(ports, known, emit)
          case 'edit':
            return await edit(ports, known, emit)
          case 'remove':
            return await remove(ports, known, emit)
          case 'write':
            return await write(ports, known, emit)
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
    },
  }
}

export type { BuildCommand, Command, Emit, EstimateCommand, Event } from './commands.ts'
export { CREDITS_PER_USD, shownCredits, usdToCredits } from './cost.ts'
export { EngineError, ProviderError, type Unreadable } from './errors.ts'
export type * from './ports.ts'
export type { Card, ShownCard } from './cards/model.ts'
export type { Problem, Slots } from './cards/slots.ts'
export type { CourseFile, Decision, Lecture, Run } from './course.ts'
export type {
  Added,
  CourseState,
  CourseSummary,
  LectureState,
  LeftOut,
  PaperState,
  PendingLecture,
  Shelf,
} from './library.ts'
export type { FileKind } from './sort.ts'
