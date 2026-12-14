/** Past exam paper extraction, question family clustering, and lecture-context answering. */

import { z } from 'zod'
import type { AskModel } from './ask.ts'
import { SYSTEM } from './mapper.ts'

export interface ExamQuestion {
  paper: string
  number: string
  text: string
}

export interface ExamsFile {
  papers: { file: string; questions: ExamQuestion[] }[]
}

export interface Family {
  question: string
  papers: number
  lecture: number
  concept: string
}

const QuestionsSchema = z.object({
  questions: z.array(z.object({ number: z.string(), text: z.string() })),
})
const FamiliesSchema = z.object({
  families: z.array(
    z.object({
      question: z.string(),
      members: z.array(z.string()),
      lecture: z.number(),
      concept: z.string(),
    }),
  ),
})
const AnswerSchema = z.object({
  standalone: z.boolean(),
  answer: z.string(),
  items: z.number(),
  slide: z.number(),
  fromSlides: z.boolean(),
})
export type Answer = z.infer<typeof AnswerSchema>

export const questionId = (i: number) => `Q${i + 1}`

export const questionsPrompt = () =>
  [
    'This is a past exam paper of the course. List every question a student must answer.',
    '- number: the number of the question as the paper gives it, such as "3" or "2b".',
    '- text: the question in full, in one line. A multiple choice question with its options. A',
    '  question about a case or a text keeps what the student needs of it, in a few words.',
    'Leave out instructions, the cover page, point tables and blank answer space.',
  ].join('\n')

export async function askQuestions(
  ask: AskModel,
  paper: string,
  pages: string[][],
): Promise<ExamQuestion[]> {
  const text = pages.map((lines, i) => `[page ${i + 1}] ${lines.join(' / ')}`).join('\n')
  const reply = await ask(
    {
      task: 'read',
      system: SYSTEM,
      context: `Exam paper: ${paper}\n${text}`,
      images: [],
      prompt: questionsPrompt(),
      effort: 'low',
    },
    QuestionsSchema,
  )
  return reply.questions.map((q) => ({ paper, number: q.number.trim(), text: q.text.trim() }))
}

export function familiesPrompt(
  questions: ExamQuestion[],
  lectures: { number: number; title: string; concepts: string[] }[],
): string {
  return [
    'Questions from past exam papers of the course, one per line:',
    ...questions.map((q, i) => `${questionId(i)} (${q.paper}) ${q.text}`),
    '',
    'The lectures, each with its concepts:',
    ...lectures.map((l) => `Lecture ${l.number} ${l.title}: ${l.concepts.join('; ')}`),
    '',
    'Sort the questions into families: questions that ask for the same answer, in the same or in',
    'other words, form one family. A question that is asked once is a family of its own.',
    "- question: the family's question in the words its papers use most. A multiple choice",
    '  question with its options.',
    '- members: the ids of its questions, such as "Q12".',
    '- lecture: the number of the lecture that teaches the answer, or 0 when none of them does.',
    '- concept: the concept of that lecture the question is about, named exactly as above, or a',
    '  new name of at most 6 words when the lecture has no such concept.',
    'Every id appears in exactly one family. Leave out nothing. A family with lecture 0 is dropped.',
  ].join('\n')
}

export async function askFamilies(
  ask: AskModel,
  questions: ExamQuestion[],
  lectures: { number: number; title: string; concepts: string[] }[],
): Promise<Family[]> {
  const reply = await ask(
    {
      task: 'map',
      system: SYSTEM,
      context: 'Past exam papers of a university course.',
      images: [],
      prompt: familiesPrompt(questions, lectures),
      effort: 'medium',
      fast: true,
    },
    FamiliesSchema,
  )
  const known = new Set(lectures.map((l) => l.number))
  return reply.families.flatMap((family) => {
    const members = family.members
      .map((id) => questions[Number(/^Q(\d+)\b/.exec(id.trim())?.[1]) - 1])
      .filter((q) => q !== undefined)
    if (members.length === 0 || !known.has(family.lecture)) return []
    return [
      {
        question: family.question.trim(),
        papers: new Set(members.map((q) => q.paper)).size,
        lecture: family.lecture,
        concept: family.concept.trim(),
      },
    ]
  })
}

export const answerPrompt = (family: Family) =>
  [
    `A question past exams of this course asked, in ${family.papers === 1 ? 'one paper' : `${family.papers} papers`}:`,
    family.question,
    `It is about: ${family.concept}`,
    '',
    'Write the answer a student should learn, as one fact.',
    '- standalone: true when a student reading just the question and answer without the',
    '  original exam paper has everything needed to answer: a concept, definition, rule,',
    '  formula, method, a case, company, or person taught in the lecture slides, a',
    '  multiple-choice question whose options are included in the question, or a short',
    '  self-contained scenario or input stated in the question itself.',
    '  Set standalone to false and answer to "" ONLY when the question depends on missing',
    '  material printed only on the exam paper and not shown in the question or the lecture',
    '  slides: an unseen diagram, ER model, schema, table, SQL query or view, transaction',
    '  schedule, or unseen multiple-choice options (including "which X is NOT ..." when',
    '  the options are missing, or comparisons against an unnamed baseline).',
    '- answer: one or two sentences that answer the question on their own and name what it is',
    '  about. Never write an answer saying the diagram, query, schedule, options, or',
    '  information is missing or cannot be determined. For a multiple choice question, the right',
    '  option and why, in a few words. For a question that asks for several things, name them all.',
    '- items: how many things the answer lists, when it is a list to recite, otherwise 0.',
    '- fromSlides: true when the slides above hold the answer. Then slide is the slide that',
    '  holds it most.',
    '- When the slides do not hold the answer, answer from what you know of the subject, set',
    '  fromSlides to false and slide to 0.',
  ].join('\n')

export const askAnswer = (
  ask: AskModel,
  lecture: { context: string; images: { slide: number; png: string }[] },
  family: Family,
): Promise<Answer> =>
  ask(
    { task: 'fill', system: SYSTEM, ...lecture, prompt: answerPrompt(family), effort: 'low' },
    AnswerSchema,
  )

export const offSlideAnswerPrompt = (family: Family) =>
  [
    `A question past exams of this course asked, in ${family.papers === 1 ? 'one paper' : `${family.papers} papers`}:`,
    family.question,
    `It is about: ${family.concept}`,
    '',
    'The slides above did not answer this question. Answer it accurately from what you know of the subject.',
    '- standalone: true when a student reading just the question and answer without the original',
    '  exam paper has everything needed to answer.',
    '- answer: one or two accurate sentences that answer the question on their own and name what it',
    '  is about. Never invent slide details or claim the slides state it.',
    '- items: how many things the answer lists when it is a list to recite, otherwise 0.',
    '- fromSlides: false',
    '- slide: 0',
  ].join('\n')

export const askOffSlideAnswer = (
  ask: AskModel,
  lecture: { context: string },
  family: Family,
): Promise<Answer> =>
  ask(
    {
      task: 'fill',
      system: SYSTEM,
      context: lecture.context,
      images: [],
      prompt: offSlideAnswerPrompt(family),
      effort: 'low',
    },
    AnswerSchema,
  )
