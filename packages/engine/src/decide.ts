/** Closed-set judgements for the decision model: fact kinds, worth, and organisation check. */

import type { Answer, Level, Question } from './ports.ts'

export const FACT_KINDS = [
  'definition',
  'contrast',
  'list',
  'sequence',
  'formula',
  'code',
  'case',
  'diagram',
  'cause',
] as const
export type FactKind = (typeof FACT_KINDS)[number]

export const ORGANISATION_THRESHOLD = 0.2
export const WORTH_UNKNOWN = 2

export const cardInput = (question: string, answer: string) =>
  `A flashcard written from the slides of a university course.\nQuestion: ${question}\nAnswer: ${answer}`

export const factInput = (concept: string, fact: string) =>
  `One fact taken from the slides of a university lecture.\nConcept: ${concept}\nFact: ${fact}`

export const WORTH_LEVELS: readonly Level[] = [
  {
    label: 'not examinable',
    description:
      'About the organisation of the course, the slides or the session itself, or it says nothing specific.',
  },
  {
    label: 'detail',
    description:
      'True and on the subject, but an incidental detail, the trivia of an example, or obvious.',
  },
  { label: 'examinable', description: 'Subject matter an exam could ask.' },
  {
    label: 'core',
    description: 'A central concept, model, framework or distinction of the course.',
  },
]

export const ask = {
  worth: (): Question => ({
    type: 'score',
    ask: 'How much is this fact worth learning for the exam of the course?',
    levels: WORTH_LEVELS,
  }),
  factKind: (fact: string): Question => ({
    type: 'choice',
    ask: `What kind of knowledge is this fact: "${fact}"`,
    choices: FACT_KINDS,
  }),
  organisation: (): Question => ({
    type: 'predicate',
    statement:
      'This flashcard is about the organisation of the course: the lecturer, dates, grading, ' +
      'exam rules, assignments, reading lists, guest visits or instructions for a class exercise.',
  }),
}

export const probability = (answer: Answer | undefined): number | null =>
  answer?.type === 'predicate' ? answer.probability : null

export const score = (answer: Answer | undefined): number | null =>
  answer?.type === 'score' ? answer.score : null

export const chosen = <T extends string>(
  answer: Answer | undefined,
  allowed: readonly T[],
  fallback: T,
): T =>
  answer?.type === 'choice' && (allowed as readonly string[]).includes(answer.choice)
    ? (answer.choice as T)
    : fallback
