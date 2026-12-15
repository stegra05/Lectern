/** Course library queries and mutations (list, read, create, delete, goal, slides, add/move PDFs). */

import { slug, type Card } from './cards/model.ts'
import type { Goal } from './cards/roles.ts'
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
  type Decision,
  type Lecture,
  type Run,
} from './course.ts'
import { sentCards } from './deliver.ts'
import { cannotRead, EngineError, orUnreadable, type Unreadable } from './errors.ts'
import type { ExamsFile } from './exams.ts'
import type { PdfPort, Ports, SlideImage, Store } from './ports.ts'
import { entersCourse, isJunkPath, sortFiles, type FileKind } from './sort.ts'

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

export interface PaperState {
  file: string
  questions: number | null
  unreadable?: Unreadable
}

export interface CourseState extends Omit<CourseFile, 'format' | 'lectures'> {
  id: string
  lectures: LectureState[]
  pending: PendingLecture[]
  exams: PaperState[]
  decisions: Decision[]
  runs: Run[]
}

export type Shelf = 'slides' | 'exams'

export interface LeftOut {
  path: string
  why: 'kind' | 'unsure' | 'already' | Unreadable
  kind: FileKind | null
}

export interface Added {
  added: { file: string; to: Shelf }[]
  left: LeftOut[]
}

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
    for (const { number } of file.lectures) {
      cards += (await readCards(store, id, number).catch(() => [])).length
    }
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

async function papers(store: Store, pdf: PdfPort, course: string): Promise<PaperState[]> {
  const read = (await readJson<ExamsFile>(store, paths.examsFile(course)))?.papers ?? []
  const files = (await store.list(paths.exams(course))).filter((f) => /\.pdf$/i.test(f)).sort()
  const out: PaperState[] = []
  for (const file of files) {
    const questions = read.find((p) => p.file === file)?.questions.length ?? null
    if (questions !== null) {
      out.push({ file, questions })
      continue
    }
    const pages = await orUnreadable(
      pdf.readSlides(await store.readBytes(`${paths.exams(course)}/${file}`)),
    )
    out.push(
      typeof pages === 'string' ? { file, questions, unreadable: pages } : { file, questions },
    )
  }
  return out
}

export async function readCourse({ store, pdf }: Ports, course: string): Promise<CourseState> {
  const file = await courseFile(store, course)
  const lectures: LectureState[] = []
  const inAnki = await sentCards(store, course)
  for (const { number } of file.lectures) {
    const lecture = (await readJson<Lecture>(store, paths.lecture(course, number)))!
    const cards = await readCards(store, course, number)
    const count = (concept: string) => cards.filter((c) => c.concept.id === concept).length
    lectures.push({
      ...lecture,
      cards: cards.length,
      sent: cards.filter((c) => inAnki.has(c.id)).length,
      topics: lecture.topics.map((t) => ({
        name: t.name,
        concepts: t.concepts.map((c) => ({ ...c, cards: count(c.id) })),
      })),
    })
  }
  const pending: PendingLecture[] = []
  for (const { file: name, number } of await pendingFiles(store, course, file)) {
    const title = titleFromFile(name, number)
    const slides = await orUnreadable(
      pdf.readSlides(await store.readBytes(`${paths.slides(course)}/${name}`)),
    )
    pending.push(
      typeof slides === 'string'
        ? { file: name, number, title, slides: 0, unreadable: slides }
        : { file: name, number, title, slides: slides.length },
    )
  }
  const runs: Run[] = []
  for (const name of (await store.list(paths.runs(course))).sort()) {
    runs.push((await readJson<Run>(store, `${paths.runs(course)}/${name}`))!)
  }
  return {
    id: course,
    name: file.name,
    goal: file.goal,
    lectures,
    pending,
    exams: await papers(store, pdf, course),
    decisions: (await readJson<Decision[]>(store, paths.decisions(course))) ?? [],
    runs,
  }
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
  if (!name) {
    throw new EngineError(
      `The course has no lecture ${lecture}.`,
      'Open a lecture from the course.',
    )
  }
  const bytes = await store.readBytes(`${paths.slides(course)}/${name}`)
  const slides = await orUnreadable(pdf.readSlides(bytes))
  if (typeof slides === 'string') throw cannotRead(name, slides)
  if (slide > slides.length) {
    throw new EngineError(
      `Lecture ${lecture} has no slide ${slide}.`,
      'Open a slide the lecture has.',
    )
  }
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

export async function renameCourse(store: Store, course: string, name: string): Promise<string> {
  const trimmed = name.trim()
  if (trimmed === '') {
    throw new EngineError('Give the course a name.', 'Write at least one word, then save.')
  }
  await writeJson(store, paths.course(course), {
    ...(await courseFile(store, course)),
    name: trimmed,
  })
  return trimmed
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

function fileNames(rawPaths: string[]): string[] {
  const parts = rawPaths.map((p) => p.normalize('NFC').split(/[\\/]/).filter(Boolean))
  const own = parts.map((p) => p.at(-1)!)
  let shared = 0
  while (parts.every((p) => p.length - 1 > shared && p[shared] === parts[0]![shared])) shared += 1
  return parts.map((p, i) =>
    own.filter((name) => name === own[i]).length > 1 ? p.slice(shared).join(' ') : own[i]!,
  )
}

export async function addFiles(
  { store, pdf, decisions }: Ports,
  course: string,
  files: { name: string; data: Uint8Array }[],
  to?: Shelf,
): Promise<Added> {
  await courseFile(store, course)
  const present = new Set([
    ...(await store.list(paths.slides(course))),
    ...(await store.list(paths.exams(course))),
  ])
  const names = fileNames(files.map((f) => f.name))
  const pdfs = files.map(({ name, data }, i) => ({ path: name, name: names[i]!, bytes: data }))
  const taken = (name: string, i: number) =>
    present.has(name) || pdfs.findIndex((other) => other.name === name) !== i

  if (to) {
    for (const [i, { name, bytes }] of pdfs.entries()) {
      if (!looksLikePdf(name, bytes)) {
        const what = to === 'exams' ? 'the exam paper' : 'the slides'
        throw new EngineError(`${name} is not a PDF.`, `Export ${what} as PDF and add that file.`)
      }
      if (taken(name, i)) {
        throw new EngineError(
          `The course already has a file named ${name}.`,
          'Rename the new file, then add it again.',
        )
      }
      const pages = await orUnreadable(pdf.readSlides(bytes))
      if (typeof pages === 'string') throw cannotRead(name, pages)
    }
    for (const { name, bytes } of pdfs)
      await store.writeBytes(`${paths[to](course)}/${name}`, bytes)
    return { added: pdfs.map(({ name }) => ({ file: name, to })), left: [] }
  }

  const courseFiles = pdfs.filter(({ path }) => !isJunkPath(path))
  const held = new Set<string>()
  for (const shelf of ['slides', 'exams'] as const) {
    for (const name of await store.list(paths[shelf](course)))
      held.add(await sha256(await store.readBytes(`${paths[shelf](course)}/${name}`)))
  }
  const left: LeftOut[] = []
  const readable: ((typeof pdfs)[number] & { pages: string[][] })[] = []
  for (const file of courseFiles) {
    const content = await sha256(file.bytes)
    if (taken(file.name, pdfs.indexOf(file)) || held.has(content)) {
      left.push({ path: file.path, why: 'already', kind: null })
      continue
    }
    held.add(content)
    const pages = looksLikePdf(file.name, file.bytes)
      ? await orUnreadable(pdf.readSlides(file.bytes))
      : 'damaged'
    if (typeof pages === 'string') left.push({ path: file.path, why: pages, kind: null })
    else if (pages.length === 0) left.push({ path: file.path, why: 'damaged', kind: null })
    else readable.push({ ...file, pages })
  }
  const kinds = await sortFiles({ pdf, decisions }, readable)
  const added: Added['added'] = []
  for (const [i, { path, name, bytes }] of readable.entries()) {
    const kind = kinds[i]!
    if (!kind || !entersCourse(kind)) {
      left.push({ path, why: kind ? 'kind' : 'unsure', kind })
      continue
    }
    const shelf: Shelf = kind === 'slides' ? 'slides' : 'exams'
    await store.writeBytes(`${paths[shelf](course)}/${name}`, bytes)
    added.push({ file: name, to: shelf })
  }
  return { added, left }
}

export async function moveFile(
  store: Store,
  course: string,
  file: string,
  to: Shelf | 'out',
): Promise<void> {
  const state = await courseFile(store, course)
  const shelves: Shelf[] =
    to === 'out' ? ['slides', 'exams'] : [to === 'exams' ? 'slides' : 'exams']
  const from = (
    await Promise.all(
      shelves.map(async (s) =>
        (await store.list(paths[s](course))).includes(file) ? s : undefined,
      ),
    )
  ).find((s) => s !== undefined)
  if (!from) {
    const what = to === 'out' ? 'file' : to === 'slides' ? 'past exam' : 'lecture'
    throw new EngineError(`The course has no ${what} named ${file}.`, 'Move a file the course has.')
  }
  const read = (await readJson<ExamsFile>(store, paths.examsFile(course)))?.papers ?? []
  if (state.lectures.some((l) => l.file === file) || read.some((p) => p.file === file)) {
    throw new EngineError(
      `${file} has cards already, so it ${to === 'out' ? 'stays in the course' : 'cannot move'}.`,
      `Only a file without cards can be ${to === 'out' ? 'taken out' : 'moved'}.`,
    )
  }
  if (to === 'out') await store.remove(`${paths[from](course)}/${file}`)
  else await store.move(`${paths[from](course)}/${file}`, `${paths[to](course)}/${file}`)
}
