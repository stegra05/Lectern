/** The one store of the interface. Screens read it and call its actions; only this file talks to `window.lectern`. */

import { create } from 'zustand'
import type {
  AccountState,
  AuthResult,
  Bridge,
  Card,
  Command,
  CourseSummary,
  CourseView,
  Estimate,
  Event,
  Goal,
  LeftFile,
  Lecture,
  Limits,
  Phase,
  Problem,
  Slots,
} from '../../shared/contract.ts'
import { CREDITS_PER_USD, PHASES } from '../../shared/contract.ts'
import type { Picked } from './picked.ts'

const NOT_PDF = /\.(pptx?|key|odp|docx?|odt|pages|rtf|png|jpe?g|heic)$/i

declare global {
  interface Window {
    lectern: Bridge
  }
}

export type Screen = 'loading' | 'first-run' | 'courses' | 'course' | 'settings'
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
export type Panel = null | 'setup' | 'run' | 'cards' | 'details'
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
export type LeftEntry = LeftFile & { picked: Picked }

interface State {
  screen: Screen
  back: Screen
  account: AccountState | null
  courses: CourseSummary[]
  course: CourseView | null
  goal: Goal
  estimate: Estimate | null
  run: RunState | null
  sending: SendState | null
  editor: Editor | null
  drafts: Record<string, Editor>
  failure: Failure | null
  kept: Record<string, Failure>
  addProblem: Failure | null
  adding: string | null
  leftOut: Record<string, LeftEntry[]>
  view: View
  panel: Panel
  detailsTab: 'decisions' | 'statistics'

  start: () => Promise<void>
  refreshAccount: () => Promise<void>
  requestCode: (email: string, inviteCode?: string) => Promise<AuthResult>
  verifyCode: (email: string, code: string, inviteCode?: string) => Promise<AuthResult>
  signOut: () => Promise<void>
  deleteAccount: () => Promise<AuthResult>
  openCourses: () => Promise<void>
  createCourse: (name: string) => Promise<void>
  openCourse: (course: string) => Promise<void>
  addFiles: (files: Picked[]) => Promise<void>
  addExams: (files: Picked[]) => Promise<void>
  addLeftOut: (path: string, to: 'slides' | 'exams') => Promise<void>
  moveFile: (file: string, to: 'slides' | 'exams' | 'out') => Promise<void>
  setGoal: (goal: Goal) => Promise<void>
  renameCourse: (name: string) => Promise<boolean>
  deleteCourse: () => Promise<void>
  build: () => Promise<void>
  send: () => Promise<void>
  editCard: (card: Card) => Promise<void>
  writeCard: (concept: string) => Promise<void>
  setEditor: (changes: Partial<Pick<Editor, 'slots' | 'concept'>>) => void
  setEditorKind: (role: 'definition' | 'cloze') => Promise<void>
  saveCard: () => Promise<void>
  removeCard: () => Promise<void>
  closeEditor: () => void
  showCourse: () => void
  openLecture: (lecture: number) => void
  selectTopic: (topic: number) => void
  selectConcept: (concept: string) => void
  jumpTo: (lecture: number, concept?: string) => void
  openDetails: (tab?: 'decisions' | 'statistics') => void
  openPanel: (panel: Panel) => void
  closePanel: () => void
  openSettings: () => void
  closeSettings: () => void
}

function freshRun(course: string, now: number): RunState {
  const phases = Object.fromEntries(
    PHASES.map((p) => [p, { status: 'waiting', done: 0, total: 0 }]),
  ) as Record<Phase, PhaseState>
  return { course, phases, startedAt: now, phaseStartedAt: {}, lecture: null }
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

function failureOf(events: Event[]): Failure | null {
  const failed = events.find((e) => e.type === 'failed')
  return failed ? { message: failed.message, fix: failed.fix } : null
}

export const useStore = create<State>((set, get) => {
  let open: string | null = null

  async function endedElsewhere(course: string, failure: Failure | null): Promise<void> {
    if (failure) set({ kept: { ...get().kept, [course]: failure } })
    const found = (await ask({ type: 'courses' })).find((e) => e.type === 'courses')
    if (found) set({ courses: found.courses })
  }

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

  async function estimate(): Promise<void> {
    const { course, goal } = get()
    if (!course || course.pending.length === 0) {
      set({ estimate: null })
      return
    }
    const events = await ask({ type: 'estimate', course: course.id, goal })
    if (get().goal !== goal || get().course?.id !== course.id) return
    set({ estimate: events.find((e) => e.type === 'estimate') ?? null })
    const failure = failureOf(events)
    if (failure) set({ failure })
  }

  async function addPdfs(files: Picked[], to?: 'slides' | 'exams'): Promise<void> {
    const { course, sending, adding } = get()
    if (!course || sending || adding) return
    const visible = files.filter(({ file }) => !file.name.startsWith('.'))
    const pdfs = visible.filter(({ file }) => /\.pdf$/i.test(file.name))
    const formats: LeftEntry[] = visible
      .filter(({ file }) => NOT_PDF.test(file.name))
      .map((picked) => ({ path: picked.path, why: 'format', kind: null, picked }))
    if (pdfs.length === 0 && formats.length === 0) {
      set({
        addProblem: {
          message: 'There is no PDF in what you added.',
          fix:
            to === 'exams'
              ? 'Add the exam paper as a PDF.'
              : 'Add the lectures as PDFs, or a folder that holds them.',
        },
      })
      return
    }
    set({ adding: course.id })
    try {
      let left = formats
      let problem: Failure | null = null
      if (pdfs.length > 0) {
        const data = await Promise.all(
          pdfs.map(async ({ path, file }) => ({
            name: path,
            data: new Uint8Array(await file.arrayBuffer()),
          })),
        )
        const events = await ask({ type: 'add', course: course.id, files: data, to })
        problem = failureOf(events)
        const picked = new Map(pdfs.map((p) => [p.path, p]))
        left = [
          ...(events.find((e) => e.type === 'added')?.left ?? []).map((l) => ({
            ...l,
            picked: picked.get(l.path)!,
          })),
          ...left,
        ]
      }
      const before = get().leftOut[course.id] ?? []
      const sent = new Set(visible.map((p) => p.path))
      const list = problem ? before : [...before.filter((l) => !sent.has(l.path)), ...left]
      set({
        addProblem: open === course.id ? problem : get().addProblem,
        leftOut: { ...get().leftOut, [course.id]: list },
      })
      const view = await refresh(course.id)
      if (view && (view.pending.length > 0 || list.length > 0))
        set({ panel: 'setup', view: { level: 'course' } })
    } finally {
      set({ adding: null })
    }
    if (open === course.id) await estimate()
    void get().refreshAccount()
  }

  const draftKey = (e: Pick<Editor, 'lecture' | 'card' | 'concept'>) =>
    `${e.lecture}/${e.card ?? `new:${e.concept}`}`
  function parked(): Pick<State, 'drafts'> {
    const { editor, drafts } = get()
    if (!editor || editor.busy || JSON.stringify(editor.slots) === editor.start) return { drafts }
    return { drafts: { ...drafts, [draftKey(editor)]: { ...editor, busy: false } } }
  }
  function reopen(key: string): void {
    const { [key]: editor, ...drafts } = get().drafts
    set({ editor: editor ?? null, drafts })
  }
  function reopenConceptDraft(lecture: number, concept: string): void {
    const back = Object.entries(get().drafts).find(
      ([, d]) => d.lecture === lecture && d.concept === concept,
    )
    if (back) reopen(back[0])
  }

  async function slotsFor(
    lecture: number,
    of: { card: string } | { role: 'definition' | 'cloze' },
  ) {
    const { course } = get()
    if (!course) return null
    const events = await ask({ type: 'slots', course: course.id, lecture, ...of })
    const found = events.find((e) => e.type === 'slots')
    if (!found) set({ failure: failureOf(events) })
    return found ?? null
  }

  async function submit(command: Command): Promise<void> {
    const { editor, course } = get()
    if (!editor || !course || editor.busy) return
    set({ editor: { ...editor, busy: true, problems: [] } })
    const events = await ask(command)
    const mine = () => {
      const now = get().editor
      return open === course.id &&
        now?.lecture === editor.lecture &&
        now.card === editor.card &&
        now.concept === editor.concept
        ? now
        : null
    }
    const refused = events.find((e) => e.type === 'refused')?.problems
    const failure = failureOf(events)
    const problems: Problem[] =
      refused ?? (failure ? [{ field: 'card', message: `${failure.message} ${failure.fix}` }] : [])
    if (problems.length > 0) {
      const now = mine()
      if (now) set({ editor: { ...now, busy: false, problems } })
      return
    }
    await refresh(course.id)
    if (mine()) set({ editor: null })
  }

  return {
    screen: 'loading',
    back: 'courses',
    account: null,
    courses: [],
    course: null,
    goal: 'good',
    estimate: null,
    run: null,
    sending: null,
    editor: null,
    drafts: {},
    failure: null,
    kept: {},
    addProblem: null,
    adding: null,
    leftOut: {},
    view: { level: 'course' },
    panel: null,
    detailsTab: 'decisions',

    async start() {
      let account: AccountState
      try {
        account = await window.lectern.account()
      } catch {
        await get().openCourses()
        set({
          failure: {
            message: 'Lectern could not read your account.',
            fix: 'Restart Lectern. If it keeps failing, check that its data folder can be read.',
          },
        })
        return
      }
      set({ account })
      if (account.signedIn) {
        await get().openCourses()
      } else {
        set({
          screen: 'first-run',
          failure: account.sessionExpired
            ? {
                message: 'Your sign-in expired.',
                fix: 'Sign in again with your email to continue.',
              }
            : null,
        })
      }
    },

    async refreshAccount() {
      try {
        set({ account: await window.lectern.account() })
      } catch {
        // Keep the existing account state when a background refresh fails.
      }
    },

    async requestCode(email, inviteCode) {
      try {
        return await window.lectern.requestCode(email, inviteCode)
      } catch {
        return {
          ok: false,
          message: 'Lectern could not send a sign-in code.',
          fix: 'Try again. If it keeps failing, restart Lectern.',
        }
      }
    },

    async verifyCode(email, code, inviteCode) {
      try {
        const result = await window.lectern.verifyCode(email, code, inviteCode)
        if (result.ok) set({ account: await window.lectern.account(), failure: null })
        return result
      } catch {
        return {
          ok: false,
          message: 'Lectern could not finish signing in.',
          fix: 'Try again. If it keeps failing, restart Lectern.',
        }
      }
    },

    async signOut() {
      try {
        await window.lectern.signOut()
      } finally {
        open = null
        set({
          account: {
            signedIn: false,
            email: null,
            creditsRemaining: null,
            creditsInitial: null,
            microcreditsRemaining: null,
            suspended: false,
          },
          screen: 'first-run',
          course: null,
          failure: null,
          panel: null,
        })
      }
    },

    async deleteAccount() {
      try {
        const result = await window.lectern.deleteAccount()
        if (!result.ok) return result
        open = null
        set({
          account: {
            signedIn: false,
            email: null,
            creditsRemaining: null,
            creditsInitial: null,
            microcreditsRemaining: null,
            suspended: false,
          },
          screen: 'first-run',
          course: null,
          failure: null,
          panel: null,
        })
        return result
      } catch {
        return {
          ok: false,
          message: 'Lectern could not delete your account.',
          fix: 'Try again, or email steffen.grabert@tum.de.',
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
        drafts: {},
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
      const { [course]: kept, ...rest } = get().kept
      set({
        failure: kept ?? null,
        kept: rest,
        addProblem: null,
        estimate: null,
        view: { level: 'course' },
        editor: null,
        drafts: {},
      })
      const view = await refresh(course)
      if (!view) return
      const running = get().run?.course === course
      set({
        screen: 'course',
        goal: view.goal,
        panel: running
          ? 'run'
          : view.pending.length > 0 || (get().leftOut[course]?.length ?? 0) > 0
            ? 'setup'
            : null,
      })
      if (!running) await estimate()
    },

    addFiles: (files) => addPdfs(files),
    addExams: (files) => addPdfs(files, 'exams'),

    async addLeftOut(path, to) {
      const { course, leftOut } = get()
      const left = course ? leftOut[course.id]?.find((l) => l.path === path) : undefined
      if (left) await addPdfs([left.picked], to)
    },

    async moveFile(file, to) {
      const { course, adding } = get()
      if (!course || adding) return
      set({ addProblem: failureOf(await ask({ type: 'move', course: course.id, file, to })) })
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

    async renameCourse(name) {
      const { course } = get()
      const trimmed = name.trim()
      if (!course || !trimmed) return false
      const events = await ask({ type: 'rename', course: course.id, name: trimmed })
      const failure = failureOf(events)
      const renamed = events.find((e) => e.type === 'renamed')
      const now = get().course
      if (open !== course.id || !now) return false
      if (failure || !renamed) {
        if (failure) set({ failure })
        return false
      }
      set({
        course: { ...now, name: renamed.name },
        courses: get().courses.map((c) => (c.id === course.id ? { ...c, name: renamed.name } : c)),
      })
      return true
    },

    async deleteCourse() {
      const { course } = get()
      if (!course) return
      const failure = failureOf(await ask({ type: 'delete', course: course.id }))
      if (failure) {
        if (open === course.id) set({ failure })
        return
      }
      const kept = { ...get().kept }
      const leftOut = { ...get().leftOut }
      delete kept[course.id]
      delete leftOut[course.id]
      set({ kept, leftOut, panel: null })
      await get().openCourses()
    },

    async build() {
      const { course, goal, run, sending, account, estimate: currentEstimate } = get()
      if (!course || sending) return
      if (run) {
        set({
          failure: {
            message: 'Lectern is still making the cards of another course.',
            fix: 'Wait until that course is ready, then make these cards.',
          },
        })
        return
      }
      if (
        account &&
        account.creditsRemaining !== null &&
        currentEstimate &&
        (account.creditsRemaining <= 0 || currentEstimate.credits > account.creditsRemaining)
      ) {
        set({
          failure: {
            message: 'Not enough credits left for this build.',
            fix: 'Ask Steffen for more pilot credits, or choose a lighter goal.',
          },
        })
        return
      }
      const remainingUsd =
        account?.microcreditsRemaining && account.microcreditsRemaining > 0
          ? account.microcreditsRemaining / (CREDITS_PER_USD * 1_000_000)
          : undefined
      const capUsd =
        remainingUsd !== undefined && currentEstimate && remainingUsd < currentEstimate.capUsd
          ? remainingUsd
          : undefined
      set({
        run: freshRun(course.id, Date.now()),
        failure: null,
        addProblem: null,
        panel: 'run',
        view: { level: 'course' },
      })
      const events = await ask(
        { type: 'build', course: course.id, goal, ...(capUsd !== undefined ? { capUsd } : {}) },
        (event) => {
          const current = get().run
          if (!current) return
          if (event.type === 'estimate' && get().course?.id === course.id) set({ estimate: event })
          if (event.type === 'phase') {
            const phase: PhaseState = {
              status: event.status,
              done: event.status === 'done' ? event.total : 0,
              total: event.total,
            }
            set({
              run: {
                ...current,
                phases: { ...current.phases, [event.phase]: phase },
                phaseStartedAt:
                  event.status === 'started'
                    ? { ...current.phaseStartedAt, [event.phase]: Date.now() }
                    : current.phaseStartedAt,
                lecture: null,
              },
            })
          }
          if (event.type === 'progress') {
            set({
              run: {
                ...current,
                phases: {
                  ...current.phases,
                  [event.phase]: { status: 'started', done: event.done, total: event.total },
                },
                lecture: event.lecture ?? null,
              },
            })
          }
        },
      )
      const failure = failureOf(events)
      set({ run: null })
      if (get().course?.id !== course.id || get().screen === 'courses') {
        await endedElsewhere(course.id, failure)
        return
      }
      await refresh(course.id)
      set({ failure, addProblem: null, estimate: null, panel: failure ? 'run' : null })
      if (failure) await estimate()
      void get().refreshAccount()
    },

    async send() {
      const { course, sending } = get()
      if (!course || sending) return
      set({
        sending: { course: course.id, done: 0, total: unsentCount(course), lecture: null },
        failure: null,
        addProblem: null,
      })
      const events = await ask({ type: 'send', course: course.id }, (e) => {
        if (e.type === 'sending')
          set({ sending: { course: course.id, done: e.done, total: e.total, lecture: e.lecture } })
      })
      set({ sending: null })
      if (get().course?.id !== course.id || get().screen === 'courses') {
        await endedElsewhere(course.id, failureOf(events))
        return
      }
      await refresh(course.id)
      set({ failure: failureOf(events), addProblem: null })
    },

    async editCard(card) {
      const { view } = get()
      if (view.level !== 'lecture') return
      const key = draftKey({ lecture: view.lecture, card: card.id, concept: card.concept.id })
      if (get().drafts[key]) return reopen(key)
      const found = await slotsFor(view.lecture, { card: card.id })
      if (found)
        set({
          editor: {
            lecture: view.lecture,
            card: card.id,
            concept: card.concept.id,
            ...found,
            start: JSON.stringify(found.slots),
            problems: [],
            busy: false,
          },
        })
    },

    async writeCard(concept) {
      const { view } = get()
      if (view.level !== 'lecture') return
      const key = draftKey({ lecture: view.lecture, card: null, concept })
      if (get().drafts[key]) return reopen(key)
      const found = await slotsFor(view.lecture, { role: 'definition' })
      if (found)
        set({
          editor: {
            lecture: view.lecture,
            card: null,
            concept,
            ...found,
            start: JSON.stringify(found.slots),
            problems: [],
            busy: false,
          },
        })
    },

    setEditor(changes) {
      const { editor } = get()
      if (editor) set({ editor: { ...editor, ...changes, problems: [] } })
    },

    async setEditorKind(role) {
      const { editor } = get()
      if (!editor || editor.card !== null || editor.slots.role === role) return
      const found = await slotsFor(editor.lecture, { role })
      const now = get().editor
      if (!found || !now) return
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

    showCourse() {
      const { panel } = get()
      set({
        view: { level: 'course' },
        panel: panel === 'cards' ? null : panel,
        editor: null,
        ...parked(),
      })
    },

    openLecture: (lecture) =>
      set({ view: { level: 'lecture', lecture }, panel: 'cards', editor: null, ...parked() }),

    selectTopic(topic) {
      const { view } = get()
      if (view.level === 'lecture')
        set({
          view: { level: 'lecture', lecture: view.lecture, topic },
          panel: 'cards',
          editor: null,
          ...parked(),
        })
    },

    selectConcept(concept) {
      const { view } = get()
      if (view.level !== 'lecture') return
      set({
        view: { level: 'lecture', lecture: view.lecture, concept },
        panel: 'cards',
        editor: null,
        ...parked(),
      })
      reopenConceptDraft(view.lecture, concept)
    },

    jumpTo(lecture, concept) {
      set({
        view: { level: 'lecture', lecture, ...(concept ? { concept } : {}) },
        panel: 'cards',
        editor: null,
        ...parked(),
      })
      if (concept) reopenConceptDraft(lecture, concept)
    },

    openDetails: (tab) =>
      set({ panel: 'details', detailsTab: tab ?? get().detailsTab, editor: null, ...parked() }),
    openPanel: (panel) => set({ panel }),
    closePanel() {
      const { view } = get()
      set({
        panel: null,
        editor: null,
        ...parked(),
        view: view.level === 'lecture' ? { level: 'lecture', lecture: view.lecture } : view,
      })
    },
    openSettings() {
      const { screen } = get()
      if (screen !== 'settings') set({ screen: 'settings', back: screen })
    },
    closeSettings: () => set({ screen: get().back }),
  }
})

export const currentPhase = (run: RunState): Phase | null =>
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
