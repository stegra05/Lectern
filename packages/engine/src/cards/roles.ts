/** Closed set of card roles and goal presets. */

export const ROLES = [
  'definition',
  'reverse',
  'contrast',
  'chain',
  'name-two',
  'why',
  'case',
  'formula',
  'code',
  'diagram',
  'cloze',
  'cloze-list',
] as const

export type Role = (typeof ROLES)[number]
export const isRole = (value: string): value is Role => (ROLES as readonly string[]).includes(value)

export interface Draft {
  concept: string
  role: string
  slide: number
  front: string
  answers: string[]
  labels: string[]
  extra: string
  code: string
}

export interface RoleSpec {
  note: 'qa' | 'cloze'
  answers: readonly [number, number]
  labels: readonly [number, number]
  back: 'sentence' | 'term' | 'list' | 'steps' | 'formula' | 'none'
  markRequired: boolean
  markWhole: boolean
  use: string
}

const s = (
  note: RoleSpec['note'],
  answers: readonly [number, number],
  labels: readonly [number, number],
  back: RoleSpec['back'],
  use: string,
  markRequired = false,
  markWhole = false,
): RoleSpec => ({ note, answers, labels, back, markRequired, markWhole, use })

export const ROLE_SPECS: Record<Role, RoleSpec> = {
  definition: s(
    'qa',
    [1, 1],
    [0, 0],
    'sentence',
    'What a term means. answers: one sentence that gives the meaning and does not start with the term asked about. Wrap the words to recall as ==words==.',
    true,
  ),
  reverse: s(
    'qa',
    [1, 1],
    [0, 0],
    'term',
    'From a description to its term. answers: the term alone, written as it appears mid-sentence.',
    false,
    true,
  ),
  contrast: s(
    'qa',
    [2, 2],
    [2, 2],
    'list',
    'Two sides on one dimension. labels: the two sides. answers: one short value per side, same order.',
    false,
    true,
  ),
  chain: s(
    'qa',
    [1, 2],
    [1, 4],
    'list',
    'What comes next in a sequence. labels: the steps given in the question, in order. answers: the one or two steps that follow.',
    false,
    true,
  ),
  'name-two': s(
    'qa',
    [2, 2],
    [0, 0],
    'list',
    'Two items the exam asks to name. answers: exactly two items.',
  ),
  why: s(
    'qa',
    [1, 2],
    [0, 0],
    'steps',
    'A reason, a condition or a consequence. answers: one sentence; a second step only when the reasoning needs it.',
  ),
  case: s(
    'qa',
    [1, 1],
    [0, 0],
    'term',
    'A case or example from the lecture, named in the question. answers: the term it stands for.',
    false,
    true,
  ),
  formula: s(
    'qa',
    [2, 2],
    [0, 0],
    'formula',
    'A formula to state. answers: first the formula in TeX without delimiters, then one sentence with its condition.',
  ),
  code: s(
    'qa',
    [1, 2],
    [1, 2],
    'list',
    'What a listing does. code: the listing as on the slide, at most 16 lines. labels: one per question part, such as "Returns" and "Time". answers: one per label.',
  ),
  diagram: s(
    'qa',
    [1, 1],
    [0, 0],
    'sentence',
    'A framework to draw from memory. front: one sentence that asks to draw it. answers: one sentence that says what the drawing shows. The card shows the slide image.',
  ),
  cloze: s(
    'cloze',
    [0, 0],
    [0, 0],
    'none',
    'One sentence with one to five hidden items. front: the sentence with {{c1::item}}, {{c2::item}}, numbered from 1. answers: empty.',
  ),
  'cloze-list': s(
    'cloze',
    [2, 5],
    [0, 0],
    'none',
    'A list the exam asks to name. front: the lead-in, such as "The five Cs of lending:". answers: the two to five items in their fixed order.',
  ),
}

export const GOALS = ['pass', 'good', 'top'] as const
export type Goal = (typeof GOALS)[number]

export interface GoalPreset {
  label: string
  cardsPerSlide: number
}

export const GOAL_PRESETS: Record<Goal, GoalPreset> = {
  pass: { label: 'pass', cardsPerSlide: 0.5 },
  good: { label: 'good grade', cardsPerSlide: 1 },
  top: { label: 'top grade', cardsPerSlide: 1.8 },
}

export const RECURRING_CARDS = 1

export const LIMITS = {
  frontWords: 20,
  answerWords: 25,
  bullets: 2,
  extraWords: 40,
  termWords: 5,
  clozeWords: 45,
  deletions: 5,
  deletionWords: 8,
  slotWords: 4,
  codeLines: 16,
  codeChars: 60,
} as const

// "was" is omitted because in German it means "what".
const YES_NO = new Set(
  (
    'is are were do does did can could should would will has have had ' +
    'ist sind war waren kann können hat haben wird werden gibt darf muss soll sollte'
  ).split(' '),
)

export function isYesNo(front: string): boolean {
  const first = front.trim().split(/\s+/)[0] ?? ''
  return YES_NO.has(first.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))
}
