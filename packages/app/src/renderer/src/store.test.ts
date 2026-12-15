import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Command, Event } from '../../shared/contract.ts'
import { timeLeft } from './course/panels/RunPanel.tsx'
import { useStore } from './store.ts'

type Handler = (command: Command, emit: (event: Event) => void) => Event[] | Promise<Event[]>
const handlers: Partial<Record<Command['type'], Handler>> = {}
const initial = useStore.getState()

function gate<T>() {
  let release!: (value: T) => void
  return { promise: new Promise<T>((resolve) => (release = resolve)), release }
}

const pendingLecture = { file: '01.pdf', number: 1, title: 'One', slides: 3 }
const courseEvent = (id: string): Event => ({
  type: 'course',
  course: {
    id,
    name: id,
    goal: 'good',
    lectures: [],
    pending: [pendingLecture],
    exams: [],
    decisions: [],
    runs: [],
  },
})
const lectureEvent = (): Event => {
  const event = courseEvent('a') as Extract<Event, { type: 'course' }>
  return {
    ...event,
    course: { ...event.course, lectures: [{ number: 1, title: 'One', topics: [] }] },
  } as unknown as Event
}
const failed = (message: string): Event => ({ type: 'failed', message, fix: `Fix for ${message}` })
let listed = 'before'

beforeEach(() => {
  useStore.setState(initial, true)
  for (const key of Object.keys(handlers)) delete handlers[key as Command['type']]
  listed = 'before'
  handlers.courses = () =>
    [{ type: 'courses', courses: [{ id: 'a', name: listed }] }] as unknown as Event[]
  handlers.course = (c) => [courseEvent((c as { course: string }).course)]
  Object.assign(globalThis, {
    window: {
      lectern: {
        run: async (command: Command, onEvent: (event: Event) => void) => {
          for (const event of (await handlers[command.type]?.(command, onEvent)) ?? [])
            onEvent(event)
        },
      },
    },
  })
})

describe('a build that ends while the student is elsewhere', () => {
  async function failWhile(elsewhere: () => Promise<void>) {
    const end = gate<Event[]>()
    handlers.build = () => end.promise
    await useStore.getState().openCourse('a')
    const building = useStore.getState().build()
    await elsewhere()
    listed = 'after'
    end.release([failed('The key was refused.')])
    await building
  }

  it.each([
    [
      'while the list is open',
      () => useStore.getState().openCourses(),
      'message',
      'The key was refused.',
    ],
    [
      'while another course is open',
      () => useStore.getState().openCourse('b'),
      'fix',
      'Fix for The key was refused.',
    ],
  ] as const)(
    'updates the Courses list and keeps its failure %s',
    async (_, leave, field, expected) => {
      await failWhile(leave)
      expect(useStore.getState().courses).toMatchObject([{ name: 'after' }])
      expect(useStore.getState().failure).toBeNull()
      await useStore.getState().openCourse('a')
      expect(useStore.getState().failure?.[field]).toBe(expected)
      expect(useStore.getState().kept).toEqual({})
    },
  )
})

describe('a save that answers late', () => {
  const cards = [
    { id: 'c1', concept: { id: 'k1' } },
    { id: 'c2', concept: { id: 'k2' } },
  ]
  async function saveThenOpenOther(answer: Event[]) {
    const end = gate<Event[]>()
    handlers.cards = () => [{ type: 'cards', cards, sent: [] }] as unknown as Event[]
    handlers.slots = () =>
      [{ type: 'slots', slots: { front: '' }, limits: {} }] as unknown as Event[]
    handlers.edit = () => end.promise
    handlers.course = () => [lectureEvent()]
    const store = useStore.getState()
    await store.openCourse('a')
    store.openLecture(1)
    await store.editCard(cards[0] as never)
    const saving = store.saveCard()
    await store.editCard(cards[1] as never)
    useStore.getState().setEditor({ slots: { front: 'my draft' } as never })
    end.release(answer)
    await saving
  }

  it('leaves another open form with its draft and keeps refused problems out', async () => {
    await saveThenOpenOther([])
    expect(useStore.getState().editor).toMatchObject({ card: 'c2', slots: { front: 'my draft' } })
    await saveThenOpenOther([
      { type: 'refused', problems: [{ field: 'front', message: 'Too long.' }] },
    ] as unknown as Event[])
    expect(useStore.getState().editor).toMatchObject({ card: 'c2', problems: [] })
  })
})

describe('a form with unsaved text & jumpTo', () => {
  const cards = [
    { id: 'c1', concept: { id: 'k1' } },
    { id: 'c2', concept: { id: 'k2' } },
  ]
  async function open1() {
    handlers.cards = () => [{ type: 'cards', cards, sent: [] }] as unknown as Event[]
    handlers.slots = () =>
      [{ type: 'slots', slots: { front: '' }, limits: {} }] as unknown as Event[]
    handlers.course = () => [lectureEvent()]
    const store = useStore.getState()
    await store.openCourse('a')
    store.openLecture(1)
    await store.editCard(cards[0] as never)
  }

  it('parks drafts across concept switches, panel closes, and jumpTo, and drops on cancel/leave', async () => {
    await open1()
    useStore.getState().setEditor({ slots: { front: 'my draft' } as never })
    useStore.getState().selectConcept('k2')
    expect(useStore.getState().editor).toBeNull()
    useStore.getState().jumpTo(1, 'k1')
    expect(useStore.getState().view).toEqual({ level: 'lecture', lecture: 1, concept: 'k1' })
    expect(useStore.getState().panel).toBe('cards')
    expect(useStore.getState().editor?.slots.front).toBe('my draft')
    expect(useStore.getState().drafts).toEqual({})

    useStore.getState().closePanel()
    await useStore.getState().editCard(cards[0] as never)
    expect(useStore.getState().editor?.slots.front).toBe('my draft')

    useStore.getState().closeEditor()
    useStore.getState().selectConcept('k1')
    expect(useStore.getState().editor).toBeNull()

    await useStore.getState().editCard(cards[0] as never)
    useStore.getState().setEditor({ slots: { front: 'again' } as never })
    useStore.getState().selectConcept('k2')
    expect(Object.keys(useStore.getState().drafts)).toHaveLength(1)
    await useStore.getState().openCourses()
    expect(useStore.getState().drafts).toEqual({})
  })

  it('does not park unchanged forms', async () => {
    await open1()
    useStore.getState().selectConcept('k2')
    expect(useStore.getState().drafts).toEqual({})
  })
})

describe('account, adding files, goal, delete and timeLeft', () => {
  afterEach(() => vi.useRealTimers())

  it('turns requestCode and account rejections into user-facing failures', async () => {
    const { lectern } = (globalThis as unknown as { window: { lectern: object } }).window
    Object.assign(lectern, {
      requestCode: () => Promise.reject(new Error('EACCES')),
      account: () => Promise.reject(new Error('EACCES')),
    })
    const result = await useStore.getState().requestCode('student@tum.de')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.fix).not.toBe('')
    await useStore.getState().start()
    expect(useStore.getState().screen).toBe('courses')
    expect(useStore.getState().failure?.message).toBe('Lectern could not read your account.')
  })

  it('blocks starting a build when estimated credits exceed remaining allowance', async () => {
    let built = false
    handlers.build = () => {
      built = true
      return []
    }
    handlers.estimate = () => [
      {
        type: 'estimate',
        lectures: 1,
        slides: 10,
        cards: 10,
        costUsd: 0.2,
        costEur: 0.2,
        credits: 20,
        capUsd: 0.6,
        unreadable: [],
      },
    ]
    useStore.setState({
      account: {
        signedIn: true,
        email: 'student@tum.de',
        creditsRemaining: 5,
        creditsInitial: 500,
        microcreditsRemaining: 5_000_000,
        suspended: false,
      },
    })
    await useStore.getState().openCourse('a')
    await useStore.getState().build()
    expect(built).toBe(false)
    expect(useStore.getState().failure?.message).toBe('Not enough credits left for this build.')
  })

  it('scopes addProblem to the target course and clears on build or send', async () => {
    const bad = { path: 'bad.pdf', file: new File(['x'], 'bad.pdf') }
    const end = gate<Event[]>()
    handlers.add = () => [failed('bad.pdf is not a PDF.')]
    handlers.build = () => end.promise
    handlers.send = () => []
    await useStore.getState().openCourse('a')
    await useStore.getState().addFiles([bad])
    expect(useStore.getState().addProblem?.message).toBe('bad.pdf is not a PDF.')
    const building = useStore.getState().build()
    expect(useStore.getState().addProblem).toBeNull()
    end.release([])
    await building

    await useStore.getState().addFiles([bad])
    await useStore.getState().send()
    expect(useStore.getState().addProblem).toBeNull()

    const addEnd = gate<Event[]>()
    handlers.add = () => addEnd.promise
    const adding = useStore.getState().addFiles([bad])
    await useStore.getState().openCourse('b')
    addEnd.release([failed('bad.pdf is not a PDF.')])
    await adding
    expect(useStore.getState().addProblem).toBeNull()
    expect(useStore.getState().course?.id).toBe('b')
  })

  it('handles setGoal rollback and deleteCourse success/failure', async () => {
    const sent: unknown[] = []
    handlers.goal = (cmd) => {
      sent.push(cmd)
      return cmd.type === 'goal' && cmd.goal === 'top'
        ? [failed('The course file cannot be written.')]
        : [{ type: 'goal', course: 'a', goal: 'pass' }]
    }
    await useStore.getState().openCourse('a')
    await useStore.getState().setGoal('pass')
    expect(useStore.getState().goal).toBe('pass')
    expect(sent).toEqual([{ type: 'goal', course: 'a', goal: 'pass' }])
    await useStore.getState().setGoal('top')
    expect(useStore.getState().goal).toBe('pass')
    expect(useStore.getState().failure?.message).toBe('The course file cannot be written.')

    handlers.rename = (cmd) =>
      cmd.type === 'rename' && cmd.name === 'Bad'
        ? [failed('Lectern is making the cards of this course.')]
        : [{ type: 'renamed', course: 'a', name: 'Renamed' }]
    expect(await useStore.getState().renameCourse('Renamed')).toBe(true)
    expect(useStore.getState().course?.name).toBe('Renamed')
    expect(await useStore.getState().renameCourse('Bad')).toBe(false)
    expect(useStore.getState().course?.name).toBe('Renamed')
    expect(useStore.getState().failure?.message).toBe('Lectern is making the cards of this course.')

    handlers.delete = () => [failed('Lectern is making the cards of this course.')]
    await useStore.getState().deleteCourse()
    expect(useStore.getState().screen).toBe('course')
    expect(useStore.getState().failure?.message).toBe('Lectern is making the cards of this course.')
    handlers.delete = () => [{ type: 'deleted', course: 'a' }]
    listed = 'after'
    await useStore.getState().deleteCourse()
    expect(useStore.getState().screen).toBe('courses')
    expect(useStore.getState().course).toBeNull()
    expect(useStore.getState().courses).toMatchObject([{ name: 'after' }])
  })

  it('computes timeLeft from the phase start even when check overlaps write', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const end = gate<Event[]>()
    handlers.build = async (_, emit) => {
      emit({ type: 'phase', phase: 'write', status: 'started', total: 100 })
      vi.setSystemTime(100_000)
      emit({ type: 'progress', phase: 'write', done: 40, total: 100 })
      emit({ type: 'phase', phase: 'check', status: 'started', total: 100 })
      return end.promise
    }
    await useStore.getState().openCourse('a')
    const building = useStore.getState().build()
    await vi.waitFor(() => expect(useStore.getState().run?.phases.check.status).toBe('started'))
    expect(timeLeft(useStore.getState().run!)).toBe('About 3 minutes')
    end.release([])
    await building
  })
})
