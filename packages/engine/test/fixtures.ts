/** Shared course fixture and scripted models for build/library/checks tests. */

import type { Answer, DecisionRequest, ModelRequest, Question } from '../src/ports.ts'

export const SLIDES: Record<string, string[][]> = {
  '01 Risk.pdf': [
    ['Entrepreneurship', 'Lecture 1: Risk and uncertainty'],
    [
      'Risk (Knight 1921)',
      'An outcome whose probability can be calculated or known',
      'Example: opening a hairdresser shop',
    ],
    [
      'Uncertainty (Knight 1921)',
      'An outcome whose probability cannot be calculated',
      'Example: a radically new product on a new market',
    ],
    ['Agenda', 'Risk', 'Uncertainty'],
    [
      'Risk versus uncertainty in practice',
      'Risk can be insured because insurers can price it',
      'Uncertainty cannot be insured because nobody can price it',
    ],
  ],
  '02 Effectuation.pdf': [
    ['Effectuation', 'Lecture 2'],
    [
      'Effectual principles (Sarasvathy)',
      'Bird in hand',
      'Affordable loss',
      'Crazy quilt',
      'Lemonade',
      'Pilot in the plane',
      'Five principles for acting under uncertainty',
    ],
    [
      'Bird in hand',
      'Start from who you are, what you know and whom you know',
      'Means come first, goals follow from the means at hand',
    ],
    [
      'Risk revisited',
      'Risk: an outcome whose probability can be calculated',
      'Effectuation avoids predicting risk and controls what it can',
    ],
  ],
  '03 Lean startup.pdf': [
    ['Lean startup', 'Build, measure, learn'],
    [
      'The build measure learn loop',
      'Build a minimum viable product',
      'Measure how customers react',
      'Learn, then pivot or persevere',
      'Repeat the loop quickly and cheaply',
    ],
  ],
  '04 Pivot.pdf': [
    ['Pivot or persevere', 'Lecture 4'],
    ['Organisation', 'The exam takes place on 11 February', 'Bring a pen'],
    [
      'Pivot',
      'A pivot changes the strategy and keeps the vision',
      'Persevere when the numbers improve',
    ],
  ],
}

const F = {
  riskIs: 'Risk is an outcome whose probability can be calculated or known.',
  riskTerm: 'An outcome with a calculable probability is called risk.',
  riskCase: 'Opening a hairdresser shop is an example of risk.',
  uncertaintyIs: 'Uncertainty is an outcome whose probability cannot be calculated.',
  insurable: 'Risk can be insured, uncertainty cannot.',
  principles:
    'The five effectual principles are bird in hand, affordable loss, crazy quilt, lemonade and pilot in the plane.',
  birdIs: 'Bird in hand means starting from who you are, what you know and whom you know.',
  birdMeans: 'Under bird in hand, means come first and goals follow.',
  riskAgain: 'Risk is an outcome whose probability can be calculated.',
  loop: 'The loop runs build, then measure, then learn.',
  mvp: 'The build step produces a minimum viable product.',
  early: 'Lean startup lowers risk by testing early.',
  examDate: 'The exam takes place on 11 February.',
  pivotIs: 'A pivot changes the strategy and keeps the vision.',
  persevere: 'A venture perseveres when its numbers improve.',
}

const fact = (text: string, slide: number, items = 0) => ({ text, slide, items })

const MAPS: Record<
  string,
  {
    title: string
    topics: {
      name: string
      concepts: { name: string; facts: { text: string; slide: number; items: number }[] }[]
    }[]
  }
> = {
  '01 Risk.pdf': {
    title: 'Risk and uncertainty',
    topics: [
      {
        name: 'Knight',
        concepts: [
          { name: 'risk', facts: [fact(F.riskIs, 2), fact(F.riskTerm, 2), fact(F.riskCase, 2)] },
          { name: 'uncertainty', facts: [fact(F.uncertaintyIs, 3), fact(F.insurable, 5)] },
        ],
      },
    ],
  },
  '02 Effectuation.pdf': {
    title: 'Effectuation',
    topics: [
      {
        name: 'Principles',
        concepts: [
          { name: 'effectual principles', facts: [fact(F.principles, 2, 5)] },
          { name: 'bird in hand', facts: [fact(F.birdIs, 3), fact(F.birdMeans, 3)] },
          { name: 'Risk', facts: [fact(F.riskAgain, 4)] },
        ],
      },
    ],
  },
  '03 Lean startup.pdf': {
    title: 'Lean startup',
    topics: [
      {
        name: 'Loop',
        concepts: [
          { name: 'build measure learn', facts: [fact(F.loop, 2), fact(F.mvp, 2)] },
          { name: 'entrepreneurial risk', facts: [fact(F.early, 2)] },
        ],
      },
    ],
  },
  '04 Pivot.pdf': {
    title: 'Pivot or persevere',
    topics: [
      {
        name: 'Deciding',
        concepts: [
          { name: 'exam', facts: [fact(F.examDate, 2)] },
          { name: 'pivot', facts: [fact(F.pivotIs, 3)] },
          { name: 'persevere', facts: [fact(F.persevere, 3)] },
        ],
      },
    ],
  },
}

const KINDS: Record<string, string> = {
  [F.riskCase]: 'case',
  [F.insurable]: 'contrast',
  [F.principles]: 'list',
  [F.loop]: 'sequence',
}
const LONG =
  'It means to ==start from who you are==, from what you know and from whom you know, and to let the means come first while the goals follow from the means at hand.'

export const EXAM = ['Exam Winter 2025/26', '1) What is risk according to Knight (1921)?']
export const EXAM_ANSWER = 'Knight (1921): risk is an outcome whose probability can be calculated.'
export const EXAM_GAP = 'Kickstarter funds a project only when it reaches its goal.'

const FILLS: Record<string, unknown> = {
  [EXAM_ANSWER]: {
    question: 'Knight (1921): how is risk defined?',
    answer: 'An outcome whose ==probability can be calculated==.',
    extra: '',
  },
  [EXAM_GAP]: {
    question: 'Kickstarter: when does a project get its money?',
    answer: 'Only when it ==reaches its funding goal==.',
    extra: '',
  },
  [F.riskIs]: {
    question: 'Knight (1921): what is risk?',
    answer: 'An outcome with a ==probability that is known== or can be worked out.',
    extra: '',
  },
  [F.riskTerm]: {
    question: 'Knight: which kind of outcome has a probability that can be calculated?',
    term: 'Risk',
    extra: '',
  },
  [F.riskCase]: {
    question: 'Opening a hairdresser shop: which kind of outcome?',
    term: 'risk',
    extra: '',
  },
  [F.uncertaintyIs]: {
    question: 'Is uncertainty an outcome whose probability cannot be calculated?',
    answer: 'An outcome whose ==probability cannot be calculated==.',
    extra: '',
  },
  [F.insurable]: {
    question: 'Risk versus uncertainty: how insurable is each?',
    sideA: 'Risk',
    valueA: 'can be insured',
    sideB: 'Uncertainty',
    valueB: 'cannot be insured',
    extra: '',
  },
  [F.principles]: {
    leadIn: "Sarasvathy's effectual principles:",
    items: ['bird in hand', 'affordable loss', 'crazy quilt', 'lemonade', 'pilot in the plane'],
    extra: '',
  },
  [F.birdIs]: {
    question: 'What does the bird in hand principle tell a founder?',
    answer: LONG,
    extra: '',
  },
  [F.birdMeans]: {
    question: 'Which principle puts means before goals?',
    term: 'the principle that the means come before the goals',
    extra: '',
  },
  [F.riskAgain]: {
    question: 'Knight (1921): what is risk?',
    answer: 'An outcome whose ==probability can be calculated==.',
    extra: '',
  },
  [F.loop]: {
    question: 'Lean loop: which step follows build?',
    givenSteps: ['Build'],
    nextSteps: ['Measure'],
    extra: '',
  },
  [F.mvp]: {
    question: 'Knight (1921): what is uncertainty exactly?',
    answer: 'A ==minimum viable product== is built.',
    extra: '',
  },
  [F.early]: {
    question: 'Lean startup: how does it lower risk?',
    answer: 'By ==trying ideas out== before spending much.',
    extra: '',
  },
  [F.examDate]: {
    question: 'When does the exam take place?',
    answer: 'On ==11 February==.',
    extra: '',
  },
  [F.pivotIs]: {
    question: 'What does the slide say about a pivot?',
    answer: 'It changes the ==strategy== and keeps the vision.',
    extra: '',
  },
  [F.persevere]: {
    question: 'When does a venture persevere?',
    answer: 'A venture ==perseveres==.',
    extra: '',
  },
}

const REPAIRS: Record<string, unknown> = {
  [F.uncertaintyIs]: {
    question: 'Knight (1921): what is uncertainty?',
    answer: 'An outcome whose ==probability cannot be calculated==.',
    extra: 'Example: a radically new product.',
  },
  [F.birdMeans]: FILLS[F.birdMeans],
  [F.pivotIs]: {
    question: 'Lean startup: what does a pivot change?',
    answer: 'The ==strategy==, while the vision stays.',
    extra: '',
  },
  [F.persevere]: FILLS[F.persevere],
}

const SPLITS: Record<string, unknown> = {
  [F.birdIs]: {
    cards: [
      {
        question: 'Bird in hand: what does a founder start from?',
        answer: 'From ==who you are==, what you know and whom you know.',
        extra: '',
      },
      {
        question: 'Bird in hand: what does a founder put first?',
        answer: 'The ==means==; goals follow from the means at hand.',
        extra: '',
      },
    ],
  },
}

export function script(request: ModelRequest): unknown {
  if (request.context.startsWith('Exam paper:')) {
    return {
      questions: [
        { number: '1', text: 'What is risk according to Knight (1921)?' },
        { number: '2', text: 'When does Kickstarter release the money?' },
      ],
    }
  }
  if (request.prompt.includes('Sort the questions into families')) {
    return {
      families: [
        {
          question: 'What is risk according to Knight (1921)?',
          members: ['Q1'],
          lecture: 1,
          concept: 'risk',
        },
        {
          question: 'When does Kickstarter release the money?',
          members: ['Q2'],
          lecture: 1,
          concept: 'Kickstarter',
        },
      ],
    }
  }
  if (request.prompt.startsWith('A question past exams')) {
    return request.prompt.includes('Kickstarter')
      ? { answer: EXAM_GAP, items: 0, slide: 0, fromSlides: false }
      : { answer: EXAM_ANSWER, items: 0, slide: 2, fromSlides: true }
  }
  const map = MAPS[/^Lecture file: (.+)$/m.exec(request.context)?.[1] ?? '']
  const concepts = map?.topics.flatMap((t) => t.concepts) ?? []
  if (request.task === 'read') {
    const slide = Number(/^Read slide (\d+) /.exec(request.prompt)![1])
    return {
      facts: concepts.flatMap((c) =>
        c.facts
          .filter((f) => f.slide === slide)
          .map(({ text, items }) => ({ concept: c.name, text, items })),
      ),
    }
  }
  if (request.task === 'map') {
    const ids = new Map(
      [...request.prompt.matchAll(/^(F\d+) \(slide \d+\) [^:]+: (.+)$/gm)].map((m) => [
        m[2]!,
        m[1]!,
      ]),
    )
    return {
      title: map!.title,
      topics: map!.topics.map((t) => ({
        name: t.name,
        concepts: t.concepts.map((c) => ({
          name: c.name,
          facts: c.facts.map((f) => ids.get(f.text)!),
        })),
      })),
      repeats: [],
    }
  }
  if (request.task === 'fill') {
    return {
      cards: request.prompt
        .split(/^Fact to test: /m)
        .slice(1)
        .map((block, i) => ({
          card: String(i + 1),
          cardType: /^Card type: ([^.]+)\./m.exec(block)![1]!,
          ...(FILLS[/^(.+) \(slide \d+\)$/m.exec(block)![1]!] as object),
        })),
    }
  }
  return { repair: REPAIRS, split: SPLITS }[request.task][
    /^Fact to test: (.+) \(slide \d+\)$/m.exec(request.prompt)![1]!
  ]
}

export function decisions(question: Question, request: DecisionRequest): Answer {
  if (question.type === 'choice') {
    const told = /^What kind of knowledge is this fact: "(.+)"$/.exec(question.ask)![1]!
    return { type: 'choice', choice: KINDS[told] ?? 'definition', probability: 1 }
  }
  if (question.type === 'score') return { type: 'score', score: 2 }
  if (question.statement.startsWith('This flashcard is about the organisation of the course')) {
    return {
      type: 'predicate',
      probability: request.context.includes('Question: When does the exam take place?')
        ? 0.97
        : 0.02,
    }
  }
  return { type: 'predicate', probability: 0.02 }
}
