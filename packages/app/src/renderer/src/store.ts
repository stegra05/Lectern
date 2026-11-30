import { create } from 'zustand'
import type {
  Bridge,
  Card,
  CardKind,
  Command,
  CourseSummary,
  CourseView,
  Estimate,
  Event,
  Goal,
  KeyResult,
  Lecture,
  Limits,
  Phase,
  Problem,
  Settings,
  Slots,
} from '../../shared/contract.ts'
import { PHASES } from '../../shared/contract.ts'
import type { Picked } from './picked.ts'

declare global {
  interface Window {
    lectern: Bridge
  }
}

export type Screen = 'loading' | 'first-run' | 'courses' | 'course' | 'settings'
export type CardFilter = 'all' | 'unsent' | 'qa' | 'cloze' | 'own'
export interface PhaseState {
  status: 'waiting' | 'started' | 'done'
  done: number
  total: number
}
export interface RunState {
  course: string
  phases: Record<Phase, PhaseState>
  startedAt: number
  phaseStartedAt: Partial<Record<Phase, number>>
  lecture: number | null
}
export type View =
  { level: 'course' } | { level: 'lecture'; lecture: number; topic?: number; concept?: string }
export type Panel = null | 'course' | 'run' | 'cards'
export type Stage = 'empty' | 'setup' | 'running' | 'ready'
export interface SendState {
  course: string
  done: number
  total: number
  lecture: number | null
}
export interface Editor {
  lecture: number
  card: string | null
  concept: string
  slots: Slots
  start: string
  limits: Limits
  problems: Problem[]
  busy: boolean
}
export interface Failure {
  message: string
  fix: string
}

interface State {
  screen: Screen
  back: Screen
  settings: Settings | null
  courses: CourseSummary[]
  course: CourseView | null
  goal: Goal
  estimate: Estimate | null
  run: RunState | null
  sending: SendState | null
  editor: Editor | null
  drafts: Record<string, Editor>
  failure: Failure | null
  addProblem: Failure | null
  adding: string | null
  view: View
  panel: Panel
  query: string
  filter: CardFilter

  start: () => Promise<void>
  saveKey: (key: string) => Promise<KeyResult>
  openCourses: () => Promise<void>
  createCourse: (name: string) => Promise<void>
  openCourse: (course: string) => Promise<void>
  addFiles: (files: Picked[]) => Promise<void>
  removeFile: (file: string) => Promise<void>
  setGoal: (goal: Goal) => Promise<void>
  deleteCourse: () => Promise<void>
  build: () => Promise<void>
  send: () => Promise<void>
  editCard: (card: Card) => Promise<void>
  writeCard: (concept: string) => Promise<void>
  setEditor: (changes: Partial<Pick<Editor, 'slots' | 'concept'>>) => void
  setEditorKind: (kind: CardKind) => Promise<void>
  saveCard: () => Promise<void>
  removeCard: () => Promise<void>
  closeEditor: () => void
  showCourse: () => void
  openLecture: (lecture: number) => void
  selectTopic: (topic: number) => void
  selectConcept: (concept: string) => void
  openPanel: (panel: Panel) => void
  closePanel: () => void
  openSettings: () => void
  closeSettings: () => void
  setQuery: (query: string) => void
  setFilter: (filter: CardFilter) => void
  openSearchCard: (lecture: number, card: Card) => Promise<void>
}

async function ask(command: Command, onEvent?: (event: Event) => void): Promise<Event[]> {
  const events: Event[] = []
  try {
    await window.lectern.run(command, (event) => {
      events.push(event)
      onEvent?.(event)
    })
  } catch {
    events.push({
      type: 'failed',
      message: 'Lectern could not run this step.',
      fix: 'Run it again. If it keeps failing, restart Lectern.',
    })
  }
  return events
}

const failureOf = (events: Event[]): Failure | null => {
  const failed = events.find((e) => e.type === 'failed')
  return failed ? { message: failed.message, fix: failed.fix } : null
}

export const useStore = create<State>((set, get) => {
  let open: string | null = null

  async function refresh(course: string): Promise<CourseView | null> {
    const events = await ask({ type: 'course', course })
    if (open !== course) return null
    const state = events.find((e) => e.type === 'course')?.course
    if (!state) {
      set({ failure: failureOf(events) })
      return null
    }
    const lectures = await Promise.all(
      state.lectures.map(async (lecture) => {
        const found = (await ask({ type: 'cards', course, lecture: lecture.number })).find(
          (e) => e.type === 'cards',
        )
        return { ...lecture, cards: found?.cards ?? [], inAnki: found?.sent ?? [] }
      }),
    )
    if (open !== course) return null
    const view: CourseView = { ...state, lectures }
    set({ course: view })
    return view
  }

  async function estimate() {
    const { course, goal } = get()
    if (!course || course.pending.length === 0) return set({ estimate: null })
    const events = await ask({ type: 'estimate', course: course.id, goal })
    if (get().goal !== goal || get().course?.id !== course.id) return
    set({ estimate: events.find((e) => e.type === 'estimate') ?? null })
    const failure = failureOf(events)
    if (failure) set({ failure })
  }

  const draftKey = (e: Pick<Editor, 'lecture' | 'card' | 'concept'>) =>
    `${e.lecture}/${e.card ?? `new:${e.concept}`}`
  function parked(): Pick<State, 'drafts'> {
    const { editor, drafts } = get()
    if (!editor || editor.busy || JSON.stringify(editor.slots) === editor.start) return { drafts }
    return { drafts: { ...drafts, [draftKey(editor)]: { ...editor, busy: false } } }
  }
  function reopen(key: string) {
    const { [key]: editor, ...drafts } = get().drafts
    set({ editor: editor ?? null, drafts })
  }
  async function openEditor(concept: string, card: string | null) {
    const { view, course, drafts } = get()
    if (view.level !== 'lecture' || !course) return
    const key = draftKey({ lecture: view.lecture, card, concept })
    if (drafts[key]) return reopen(key)
    const events = await ask({
      type: 'slots',
      course: course.id,
      lecture: view.lecture,
      ...(card ? { card } : { kind: 'qa' }),
    })
    const found = events.find((e) => e.type === 'slots')
    if (!found) return set({ failure: failureOf(events) })
    set({
      editor: {
        lecture: view.lecture,
        card,
        concept,
        ...found,
        start: JSON.stringify(found.slots),
        problems: [],
        busy: false,
      },
    })
  }
  const moveView = (view: View, panel: Panel) => set({ view, panel, editor: null, ...parked() })

  async function submit(command: Command) {
    const { editor, course } = get()
    if (!editor || !course || editor.busy) return
    set({ editor: { ...editor, busy: true, problems: [] } })
    const events = await ask(command)
    const now = get().editor
    const mine =
      open === course.id &&
      now?.lecture === editor.lecture &&
      now.card === editor.card &&
      now.concept === editor.concept
        ? now
        : null
    const refused = events.find((e) => e.type === 'refused')?.problems
    const failure = failureOf(events)
    const problems =
      refused ??
      (failure ? [{ field: 'card' as const, message: `${failure.message} ${failure.fix}` }] : [])
    if (problems.length > 0) {
      if (mine) set({ editor: { ...mine, busy: false, problems } })
      return
    }
    await refresh(course.id)
    if (mine) set({ editor: null })
  }

  async function finishAway(course: string) {
    if (get().course?.id === course && get().screen !== 'courses') return false
    const found = (await ask({ type: 'courses' })).find((e) => e.type === 'courses')
    if (found) set({ courses: found.courses })
    return true
  }

  const RESET = { failure: null, addProblem: null, drafts: {}, query: '', filter: 'all' as const }

  return {
    screen: 'loading',
    back: 'courses',
    settings: null,
    courses: [],
    course: null,
    goal: 'good',
    estimate: null,
    run: null,
    sending: null,
    editor: null,
    adding: null,
    view: { level: 'course' },
    panel: null,
    ...RESET,

    async start() {
      try {
        const settings = await window.lectern.settings()
        set({ settings })
        if (settings.hasKey) await get().openCourses()
        else set({ screen: 'first-run' })
      } catch {
        await get().openCourses()
        set({
          failure: {
            message: 'Lectern could not read its settings.',
            fix: 'Restart Lectern. If it keeps failing, check that its data folder can be read.',
          },
        })
      }
    },

    async saveKey(key) {
      try {
        const result = await window.lectern.saveKey(key)
        if (result.ok) set({ settings: await window.lectern.settings() })
        return result
      } catch {
        return {
          ok: false,
          message: 'Lectern could not store the key.',
          fix: 'Save the key again. If it keeps failing, restart Lectern.',
        }
      }
    },

    async openCourses() {
      open = null
      const events = await ask({ type: 'courses' })
      set({
        screen: 'courses',
        courses: events.find((e) => e.type === 'courses')?.courses ?? [],
        course: null,
        ...RESET,
        failure: failureOf(events),
      })
    },

    async createCourse(name) {
      const events = await ask({ type: 'create', name })
      const created = events.find((e) => e.type === 'created')
      if (created) await get().openCourse(created.course)
      else set({ failure: failureOf(events) })
    },

    async openCourse(course) {
      open = course
      set({ ...RESET, estimate: null, view: { level: 'course' }, editor: null })
      const view = await refresh(course)
      if (!view) return
      const running = get().run?.course === course
      set({
        screen: 'course',
        goal: view.goal,
        panel: running ? 'run' : view.pending.length > 0 ? 'course' : null,
      })
      if (!running) await estimate()
    },

    async addFiles(files) {
      const { course, sending, adding } = get()
      if (!course || sending || adding) return
      const pdfs = files.filter(
        ({ file }) => !file.name.startsWith('.') && /\.pdf$/i.test(file.name),
      )
      if (pdfs.length === 0)
        return set({
          addProblem: {
            message: 'There is no PDF in what you added.',
            fix: 'Add the lectures as PDFs, or a folder that holds them.',
          },
        })
      set({ adding: course.id })
      try {
        const data = await Promise.all(
          pdfs.map(async ({ path, file }) => ({
            name: path,
            data: new Uint8Array(await file.arrayBuffer()),
          })),
        )
        const events = await ask({ type: 'add', course: course.id, files: data })
        if (open === course.id) set({ addProblem: failureOf(events) })
        const view = await refresh(course.id)
        if (view && view.pending.length > 0) set({ panel: 'course', view: { level: 'course' } })
      } finally {
        set({ adding: null })
      }
      if (open === course.id) await estimate()
    },

    async removeFile(file) {
      const { course, adding } = get()
      if (!course || adding) return
      set({ addProblem: failureOf(await ask({ type: 'removeFile', course: course.id, file })) })
      await refresh(course.id)
      await estimate()
    },

    async setGoal(goal) {
      const { course } = get()
      if (!course) return
      set({ goal })
      const failure = failureOf(await ask({ type: 'goal', course: course.id, goal }))
      const now = get().course
      if (open !== course.id || !now) return
      set(failure ? { failure, goal: now.goal } : { course: { ...now, goal } })
      await estimate()
    },

    async deleteCourse() {
      const { course } = get()
      if (!course) return
      const failure = failureOf(await ask({ type: 'delete', course: course.id }))
      if (failure) return void (open === course.id && set({ failure }))
      set({ panel: null })
      await get().openCourses()
    },

    async build() {
      const { course, goal, run, sending } = get()
      if (!course || sending) return
      if (run)
        return set({
          failure: {
            message: 'Lectern is still making the cards of another course.',
            fix: 'Wait until that course is ready, then make these cards.',
          },
        })
      const phases = Object.fromEntries(
        PHASES.map((p) => [p, { status: 'waiting', done: 0, total: 0 }]),
      ) as Record<Phase, PhaseState>
      set({
        run: {
          course: course.id,
          phases,
          startedAt: Date.now(),
          phaseStartedAt: {},
          lecture: null,
        },
        failure: null,
        addProblem: null,
        panel: 'run',
        view: { level: 'course' },
      })
      const events = await ask({ type: 'build', course: course.id, goal }, (event) => {
        const cur = get().run
        if (!cur) return
        if (event.type === 'estimate' && get().course?.id === course.id) set({ estimate: event })
        if (event.type === 'phase') {
          set({
            run: {
              ...cur,
              phases: {
                ...cur.phases,
                [event.phase]: {
                  status: event.status,
                  done: event.status === 'done' ? event.total : 0,
                  total: event.total,
                },
              },
              phaseStartedAt:
                event.status === 'started'
                  ? { ...cur.phaseStartedAt, [event.phase]: Date.now() }
                  : cur.phaseStartedAt,
              lecture: null,
            },
          })
        }
        if (event.type === 'progress') {
          set({
            run: {
              ...cur,
              phases: {
                ...cur.phases,
                [event.phase]: { status: 'started', done: event.done, total: event.total },
              },
              lecture: event.lecture ?? null,
            },
          })
        }
      })
      const failure = failureOf(events)
      set({ run: null })
      if (await finishAway(course.id)) return
      await refresh(course.id)
      set({ failure, addProblem: null, estimate: null, panel: failure ? 'run' : null })
      if (failure) await estimate()
    },

    async send() {
      const { course, sending } = get()
      if (!course || sending) return
      set({
        sending: { course: course.id, done: 0, total: unsentCount(course), lecture: null },
        failure: null,
        addProblem: null,
      })
      const events = await ask({ type: 'send', course: course.id }, (event) => {
        if (event.type === 'sending')
          set({
            sending: {
              course: course.id,
              done: event.done,
              total: event.total,
              lecture: event.lecture,
            },
          })
      })
      set({ sending: null })
      if (await finishAway(course.id)) return
      await refresh(course.id)
      set({ failure: failureOf(events), addProblem: null })
    },

    editCard: (card) => openEditor(card.concept.id, card.id),
    writeCard: (concept) => openEditor(concept, null),
    setEditor: (changes) => {
      const { editor } = get()
      if (editor) set({ editor: { ...editor, ...changes, problems: [] } })
    },

    async setEditorKind(kind) {
      const { editor, course } = get()
      if (!editor || !course || editor.card !== null || editor.slots.kind === kind) return
      const found = (
        await ask({ type: 'slots', course: course.id, lecture: editor.lecture, kind })
      ).find((e) => e.type === 'slots')
      const now = get().editor
      if (found && now)
        set({
          editor: {
            ...now,
            slots: { ...found.slots, front: now.slots.front, extra: now.slots.extra },
            problems: [],
          },
        })
    },

    async saveCard() {
      const { editor, course } = get()
      if (!editor || !course) return
      const place = { course: course.id, lecture: editor.lecture, slots: editor.slots }
      await submit(
        editor.card === null
          ? { type: 'write', ...place, concept: editor.concept }
          : { type: 'edit', ...place, card: editor.card },
      )
    },

    async removeCard() {
      const { editor, course } = get()
      if (!editor || !course || editor.card === null) return
      await submit({
        type: 'remove',
        course: course.id,
        lecture: editor.lecture,
        card: editor.card,
      })
    },

    closeEditor: () => set({ editor: null }),
    showCourse: () => moveView({ level: 'course' }, get().panel === 'cards' ? null : get().panel),
    openLecture: (lecture) => moveView({ level: 'lecture', lecture }, 'cards'),
    selectTopic(topic) {
      const { view } = get()
      if (view.level === 'lecture')
        moveView({ level: 'lecture', lecture: view.lecture, topic }, 'cards')
    },
    selectConcept(concept) {
      const { view } = get()
      if (view.level !== 'lecture') return
      moveView({ level: 'lecture', lecture: view.lecture, concept }, 'cards')
      const back = Object.entries(get().drafts).find(
        ([, d]) => d.lecture === view.lecture && d.concept === concept,
      )
      if (back) reopen(back[0])
    },
    openPanel: (panel) => set({ panel }),
    closePanel() {
      const { view } = get()
      moveView(view.level === 'lecture' ? { level: 'lecture', lecture: view.lecture } : view, null)
    },
    openSettings: () =>
      get().screen !== 'settings' && set({ screen: 'settings', back: get().screen }),
    closeSettings: () => set({ screen: get().back }),
    setQuery: (query) => set({ query }),
    setFilter: (filter) => set({ filter }),
    async openSearchCard(lecture, card) {
      moveView({ level: 'lecture', lecture, concept: card.concept.id }, 'cards')
      await get().editCard(card)
    },
  }
})

export const currentPhase = (run: RunState) =>
  PHASES.find((p) => run.phases[p].status === 'started') ?? null
export const stageOf = (course: CourseView, run: RunState | null): Stage =>
  run?.course === course.id
    ? 'running'
    : course.pending.length > 0
      ? 'setup'
      : course.lectures.length > 0
        ? 'ready'
        : 'empty'
export const cardCount = (course: CourseView) =>
  course.lectures.reduce((sum, l) => sum + l.cards.length, 0)
export const unsentCount = (course: CourseView) =>
  course.lectures.reduce((sum, l) => sum + l.cards.length - l.sent, 0)
export const conceptCount = (course: CourseView) =>
  course.lectures.reduce((sum, l) => sum + l.topics.reduce((n, t) => n + t.concepts.length, 0), 0)
export const cardsOfConcept = (lecture: Lecture, concept: string) =>
  lecture.cards.filter((c) => c.concept.id === concept)

export function selectedCards(lecture: Lecture, view: View): Card[] {
  if (view.level !== 'lecture') return []
  if (view.concept) return cardsOfConcept(lecture, view.concept)
  if (view.topic !== undefined) {
    const ids = new Set(lecture.topics[view.topic]?.concepts.map((c) => c.id))
    return lecture.cards.filter((c) => ids.has(c.concept.id))
  }
  return lecture.cards
}

export function searchCards(
  course: CourseView,
  query: string,
  filter: CardFilter,
): { lecture: Lecture; card: Card }[] {
  const q = query.trim().toLowerCase()
  const out: { lecture: Lecture; card: Card }[] = []
  for (const lecture of course.lectures) {
    const sent = new Set(lecture.inAnki)
    for (const card of lecture.cards) {
      if (filter === 'unsent' && sent.has(card.id)) continue
      if (filter === 'qa' && card.slots.kind !== 'qa') continue
      if (filter === 'cloze' && card.slots.kind !== 'cloze') continue
      if (filter === 'own' && !card.own) continue
      if (
        q &&
        ![card.slots.front, card.slots.back, card.slots.extra, card.concept.name, lecture.title]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
        continue
      out.push({ lecture, card })
    }
  }
  return out
}
