import { slug, type Card, type Goal } from './cards/model.ts'
import {
  assignNumbers,
  inCourseOrder,
  paths,
  readCards,
  readJson,
  sha256,
  titleFromFile,
  writeJson,
  type Concept,
  type CourseFile,
  type Lecture,
} from './course.ts'
import { sentCards } from './deliver.ts'
import { cannotRead, EngineError, orUnreadable, type Unreadable } from './errors.ts'
import type { Ports, SlideImage, Store } from './ports.ts'

export interface CourseSummary {
  id: string
  name: string
  goal: Goal
  built: number[]
  pending: number[]
  cards: number
}
export interface LectureState extends Omit<Lecture, 'topics'> {
  cards: number
  sent: number
  topics: { name: string; concepts: (Concept & { cards: number })[] }[]
}
export interface PendingLecture {
  file: string
  number: number
  title: string
  slides: number
  unreadable?: Unreadable
}
export interface CourseState extends Omit<CourseFile, 'format' | 'lectures'> {
  id: string
  lectures: LectureState[]
  pending: PendingLecture[]
}
export interface Added {
  added: string[]
  skipped: number
}

const JUNK = new Set(['node_modules', 'build', 'dist', 'out', 'target', '__pycache__'])
const isJunkPath = (path: string) =>
  path
    .split(/[\\/]/)
    .slice(0, -1)
    .some((p) => p.startsWith('.') || JUNK.has(p))

async function courseFile(store: Store, course: string): Promise<CourseFile> {
  const file = await readJson<CourseFile>(store, paths.course(course))
  if (!file) throw new EngineError(`No course found in ${course}.`, 'Create the course first.')
  return file
}

async function pendingFiles(store: Store, course: string, file: CourseFile) {
  const built = new Set(file.lectures.map((l) => l.file))
  const files = inCourseOrder(await store.list(paths.slides(course))).filter((f) => !built.has(f))
  const numbers = assignNumbers(
    file.lectures.map((l) => l.number),
    files,
  )
  return files.map((name, i) => ({ file: name, number: numbers[i]! }))
}

export async function listCourses(store: Store): Promise<CourseSummary[]> {
  const out: CourseSummary[] = []
  for (const id of (await store.list('')).sort()) {
    let file: CourseFile | null
    try {
      file = await readJson<CourseFile>(store, paths.course(id))
    } catch (error) {
      if (!(error instanceof EngineError)) throw error
      out.push({ id, name: id, goal: 'good', built: [], pending: [], cards: 0 })
      continue
    }
    if (!file) continue
    let cards = 0
    for (const { number } of file.lectures)
      cards += (await readCards(store, id, number).catch(() => [])).length
    out.push({
      id,
      name: file.name,
      goal: file.goal,
      built: file.lectures.map((l) => l.number),
      pending: (await pendingFiles(store, id, file)).map((p) => p.number),
      cards,
    })
  }
  return out
}

export async function readCourse({ store, pdf }: Ports, course: string): Promise<CourseState> {
  const file = await courseFile(store, course)
  const inAnki = await sentCards(store, course)
  const lectures: LectureState[] = await Promise.all(
    file.lectures.map(async ({ number }) => {
      const lecture = (await readJson<Lecture>(store, paths.lecture(course, number)))!
      const cards = await readCards(store, course, number)
      return {
        ...lecture,
        cards: cards.length,
        sent: cards.filter((c) => inAnki.has(c.id)).length,
        topics: lecture.topics.map((t) => ({
          name: t.name,
          concepts: t.concepts.map((c) => ({
            ...c,
            cards: cards.filter((x) => x.concept.id === c.id).length,
          })),
        })),
      }
    }),
  )
  const pending: PendingLecture[] = []
  for (const { file: name, number } of await pendingFiles(store, course, file)) {
    const slides = await orUnreadable(
      pdf.readSlides(await store.readBytes(`${paths.slides(course)}/${name}`)),
    )
    pending.push(
      typeof slides === 'string'
        ? { file: name, number, title: titleFromFile(name, number), slides: 0, unreadable: slides }
        : { file: name, number, title: titleFromFile(name, number), slides: slides.length },
    )
  }
  return { id: course, name: file.name, goal: file.goal, lectures, pending }
}

export async function readLectureCards(
  store: Store,
  course: string,
  lecture: number,
): Promise<Card[]> {
  await courseFile(store, course)
  return readCards(store, course, lecture)
}

export async function renderSlide(
  { store, pdf }: Ports,
  course: string,
  lecture: number,
  slide: number,
): Promise<SlideImage> {
  const file = await courseFile(store, course)
  const name =
    file.lectures.find((l) => l.number === lecture)?.file ??
    (await pendingFiles(store, course, file)).find((p) => p.number === lecture)?.file
  if (!name)
    throw new EngineError(
      `The course has no lecture ${lecture}.`,
      'Open a lecture from the course.',
    )
  const bytes = await store.readBytes(`${paths.slides(course)}/${name}`)
  const slides = await orUnreadable(pdf.readSlides(bytes))
  if (typeof slides === 'string') throw cannotRead(name, slides)
  if (slide > slides.length)
    throw new EngineError(
      `Lecture ${lecture} has no slide ${slide}.`,
      'Open a slide the lecture has.',
    )
  return (await pdf.renderSlides(bytes, [slide]))[0]!
}

export async function createCourse(store: Store, name: string, goal: Goal): Promise<string> {
  const spelling = (folder: string) => folder.normalize('NFC').toLowerCase()
  const taken = new Set((await store.list('')).map(spelling))
  const base = slug(name) || 'course'
  let id = base
  for (let n = 2; taken.has(spelling(id)); n++) id = `${base}-${n}`
  await writeJson(store, paths.course(id), {
    format: 1,
    name: name.trim(),
    goal,
    lectures: [],
  } satisfies CourseFile)
  return id
}

export async function setGoal(store: Store, course: string, goal: Goal): Promise<void> {
  await writeJson(store, paths.course(course), { ...(await courseFile(store, course)), goal })
}

export async function deleteCourse(store: Store, course: string): Promise<void> {
  if (course === '' || course === '.' || course.includes('..') || /[\\/]/.test(course)) {
    throw new EngineError(
      `"${course}" is not the name of a course.`,
      'Delete a course from the list.',
    )
  }
  if ((await store.read(paths.course(course))) === null) {
    throw new EngineError(`No course found in ${course}.`, 'Delete a course from the list.')
  }
  await store.remove(course)
}

const looksLikePdf = (name: string, bytes: Uint8Array) =>
  name.toLowerCase().endsWith('.pdf') && String.fromCharCode(...bytes.slice(0, 4)) === '%PDF'

export async function addFiles(
  { store, pdf }: Ports,
  course: string,
  files: { name: string; data: Uint8Array }[],
): Promise<Added> {
  await courseFile(store, course)
  const present = new Set(await store.list(paths.slides(course)))
  const held = new Set<string>()
  for (const name of present)
    held.add(await sha256(await store.readBytes(`${paths.slides(course)}/${name}`)))

  const parts = files.map((f) => f.name.normalize('NFC').split(/[\\/]/).filter(Boolean))
  const own = parts.map((p) => p.at(-1)!)
  let shared = 0
  while (parts.every((p) => p.length - 1 > shared && p[shared] === parts[0]![shared])) shared += 1

  const added: string[] = []
  let skipped = 0
  for (const [i, file] of files.entries()) {
    if (isJunkPath(file.name)) {
      skipped++
      continue
    }
    const name =
      own.filter((n) => n === own[i]).length > 1 ? parts[i]!.slice(shared).join(' ') : own[i]!
    const content = await sha256(file.data)
    if (present.has(name) || held.has(content) || !looksLikePdf(name, file.data)) {
      skipped++
      continue
    }
    const pages = await orUnreadable(pdf.readSlides(file.data))
    if (typeof pages === 'string' || pages.length === 0) {
      if (files.length === 1 && typeof pages === 'string') throw cannotRead(name, pages)
      skipped++
      continue
    }
    present.add(name)
    held.add(content)
    await store.writeBytes(`${paths.slides(course)}/${name}`, file.data)
    added.push(name)
  }
  return { added, skipped }
}

export async function removeFile(store: Store, course: string, file: string): Promise<void> {
  const state = await courseFile(store, course)
  if (!(await store.list(paths.slides(course))).includes(file)) {
    throw new EngineError(
      `The course has no lecture named ${file}.`,
      'Remove a file the course has.',
    )
  }
  if (state.lectures.some((l) => l.file === file)) {
    throw new EngineError(
      `${file} has cards already, so it stays in the course.`,
      'Only a file without cards can be taken out.',
    )
  }
  await store.remove(`${paths.slides(course)}/${file}`)
}
