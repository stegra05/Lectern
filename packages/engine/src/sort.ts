/** Sorts added PDFs into lecture slides, past exams, or kept-out materials. */

import PQueue from 'p-queue'
import { ProviderError } from './errors.ts'
import type { Answer, DecisionsPort, PdfPort, Question, SlideImage, Usage } from './ports.ts'

export const FILE_KINDS = [
  'slides',
  'notes',
  'exam',
  'exam-solution',
  'exercise',
  'exercise-solution',
  'reading',
  'organisation',
] as const
export type FileKind = (typeof FILE_KINDS)[number]

export const entersCourse = (kind: FileKind): boolean => kind === 'slides' || kind === 'exam'

export const KIND_DESCRIPTIONS: Record<FileKind, string> = {
  slides: 'The slide deck of a lecture.',
  notes: 'A script, notes or a summary of a lecture, written as running text.',
  exam: 'An exam paper: questions students had to answer in a test, without the answers.',
  'exam-solution': 'The solution of an exam: exam questions with their answers.',
  exercise: 'An exercise sheet: tasks for students to work on, without the answers.',
  'exercise-solution': 'The solution of an exercise sheet: tasks with their answers.',
  reading: 'A reading: a research paper, an article or a chapter of a book.',
  organisation: 'About the organisation of the course: dates, rules, grading or the syllabus.',
}

export const KIND_QUESTION: Question = {
  type: 'choice',
  ask: 'Which kind of document is this?',
  choices: FILE_KINDS,
  descriptions: KIND_DESCRIPTIONS,
}

export const SORT_THRESHOLD = 0.5
const PARALLEL = 4
const FIRST_PAGES = 3
const MAX_CHARACTERS = 2000

const has = (pattern: RegExp) => (segment: string) => pattern.test(segment)
const isSolution = has(/l(ö|oe)sung|\blsg\b|solution|answers?\b/i)
const isExam = has(/klausur|\bexams?\b|examination|pr(ü|ue)fung|endterm|\bmock\b/i)
const isNotes = has(
  /skript|\bscript\b|lecture notes|notizen|mitschrift|zusammenfassung|summary|cheat ?sheet|formelsammlung|formula sheet/i,
)
const isExercise = has(
  /midterm|(ü|ue)bung|exercise|tutorial|tutorium|\bblatt|\bsheet\b|homework|hausaufgabe|assignment|problem set|aufgaben|\btraining\b|\bquestions\b/i,
)
const isOrganisation = has(
  /syllabus|\borgani[sz]ation\b|\borga\b|modulbeschreibung|zeitplan|schedule|course info/i,
)
const isReading = has(/\breadings?\b|literatur/i)
const isSlides = has(/vorlesung|lecture|folien|slides|\bvl\b|\bweek\b|woche|lektion/i)
const JUNK_FOLDER = /^(\..*|venv|node_modules|site-packages|__pycache__|build|dist|target)$/i

export const isJunkPath = (path: string) =>
  path
    .split(/[\\/]/)
    .slice(0, -1)
    .some((folder) => JUNK_FOLDER.test(folder))

export function kindFromName(path: string): FileKind | null {
  const segments = path
    .normalize('NFC')
    .split(/[\\/]/)
    .filter(Boolean)
    .map((segment) => segment.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' '))
    .reverse()
  let solution = false
  for (const segment of segments) {
    solution ||= isSolution(segment)
    if (isExam(segment)) return solution ? 'exam-solution' : 'exam'
    if (isExercise(segment) && !isNotes(segment)) return solution ? 'exercise-solution' : 'exercise'
    if (solution) continue
    if (isNotes(segment)) return 'notes'
    if (isSlides(segment)) return 'slides'
    if (isOrganisation(segment)) return 'organisation'
    if (isReading(segment)) return 'reading'
  }
  return null
}

export function sortInput(path: string, pages: string[][]): string {
  const text = pages
    .slice(0, FIRST_PAGES)
    .map((lines) => lines.join('\n'))
    .join('\n\n')
    .slice(0, MAX_CHARACTERS)
  return `A PDF from the folder of a university course.\nFile: ${path}\nIts first pages:\n${text}`
}

export function kindFromAnswer(answer: Answer | undefined): FileKind | null {
  if (answer?.type !== 'choice' || answer.probability < SORT_THRESHOLD) return null
  return FILE_KINDS.find((kind) => kind === answer.choice) ?? null
}

export interface SortFile {
  path: string
  bytes: Uint8Array
  pages: string[][]
}

export async function askKind(
  { decisions, pdf }: { decisions: DecisionsPort; pdf: PdfPort },
  { path, bytes, pages }: SortFile,
  onUsage: (usage: Usage) => void = () => {},
): Promise<Answer | undefined> {
  const images: SlideImage[] = pages.slice(0, FIRST_PAGES).some((lines) => lines.length > 0)
    ? []
    : await pdf.renderSlides(bytes, [1])
  const [answer] = await decisions.decide({
    context: sortInput(path, pages),
    images,
    questions: [KIND_QUESTION],
    onUsage,
  })
  return answer
}

const ADD_AGAIN: Record<Exclude<ProviderError['reason'], 'rejected'>, string> = {
  key: 'Check the key in OPENAI_API_KEY, then add the files again.',
  auth: 'Sign in again in Settings, then add the files again.',
  allowance: 'Ask Steffen for more pilot credits, then add the files again.',
  credit: 'Add credit to the account, then add the files again.',
  limit: 'Wait a minute, then add the files again.',
  connection: 'Check the internet connection, then add the files again.',
  server: 'Wait a few minutes, then add the files again.',
}

export async function sortFiles(
  ports: { decisions: DecisionsPort; pdf: PdfPort },
  files: SortFile[],
): Promise<(FileKind | null)[]> {
  const queue = new PQueue({ concurrency: PARALLEL })
  const kinds = files.map((file) =>
    queue.add(async () => {
      const named = kindFromName(file.path)
      if (named && !entersCourse(named)) return named
      const answer = await askKind(ports, file).catch((error: unknown) => {
        if (!(error instanceof ProviderError)) throw error
        if (error.reason === 'rejected') return undefined
        throw new ProviderError(error.message, ADD_AGAIN[error.reason], error.reason)
      })
      return kindFromAnswer(answer)
    }),
  )
  return Promise.all(kinds).finally(() => queue.clear())
}
