import { describe, expect, it } from 'vitest'
import { words as countWords } from '../src/cards/model.ts'
import { ROLE_SPECS, type Draft } from '../src/cards/roles.ts'
import {
  isYesNo,
  leansOnSlides,
  saysNothing,
  tooLong,
  validateDraft,
  type Source,
} from '../src/cards/validate.ts'

const slides: Record<number, string> = {
  14: 'Risk (Knight 1921)\nAn outcome whose probability can be calculated or known',
  20: 'Effectual principles\nBird in hand\nAffordable loss\nCrazy quilt\nLemonade\nPilot in the plane',
  25: 'Causation: expected return\nEffectuation: affordable loss',
}
const source: Source = {
  slides: [14, 20, 25, 30],
  slideText: (n) => slides[n],
  seenAsImage: (n) => n === 30,
}

const draft = (over: Partial<Draft>): Draft => ({
  concept: 'risk',
  role: 'definition',
  slide: 14,
  front: 'Knight (1921): what is risk?',
  answers: ['An outcome whose ==probability can be calculated or known==.'],
  labels: [],
  extra: '',
  code: '',
  ...over,
})
const problems = (over: Partial<Draft>) => validateDraft(draft(over), source)
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

describe('valid drafts across all roles', () => {
  it.each<[string, Partial<Draft>]>([
    ['definition', {}],
    [
      'reverse',
      { role: 'reverse', front: 'Which outcome has a known probability?', answers: ['risk'] },
    ],
    [
      'contrast',
      {
        role: 'contrast',
        slide: 25,
        front: 'Causation vs effectuation?',
        labels: ['Causation', 'Effectuation'],
        answers: ['expected return', 'affordable loss'],
      },
    ],
    [
      'chain',
      {
        role: 'chain',
        slide: 20,
        front: 'Which two follow bird in hand?',
        labels: ['Bird in hand'],
        answers: ['Affordable loss', 'Crazy quilt'],
      },
    ],
    [
      'name-two',
      {
        role: 'name-two',
        slide: 20,
        front: 'Name two effectual principles.',
        answers: ['Lemonade', 'Crazy quilt'],
      },
    ],
    [
      'why (two steps)',
      {
        role: 'why',
        front: 'Why can risk be insured?',
        answers: ['Its ==probability== can be calculated.', 'So a premium can be priced.'],
      },
    ],
    [
      'why (one step)',
      {
        role: 'why',
        front: 'Why can risk be insured?',
        answers: ['Its ==probability== can be calculated.'],
      },
    ],
    ['case', { role: 'case', front: 'Opening a hairdresser shop: which kind?', answers: ['risk'] }],
    [
      'formula',
      {
        role: 'formula',
        front: 'State the expected value of X.',
        answers: ['E[X] = \\sum_i p_i x_i', 'For a discrete X.'],
      },
    ],
    [
      'cloze',
      {
        role: 'cloze',
        front: 'Risk is an outcome whose {{c1::probability}} can be {{c2::calculated}}.',
        answers: [],
      },
    ],
    [
      'cloze-list',
      {
        role: 'cloze-list',
        slide: 20,
        front: "Sarasvathy's effectual principles:",
        answers: [
          'bird in hand',
          'affordable loss',
          'crazy quilt',
          'lemonade',
          'pilot in the plane',
        ],
      },
    ],
  ])('passes as %s', (_, over) => expect(problems(over)).toEqual([]))
})

describe('hard limits, yes/no, roles and markup', () => {
  it('enforces word, bullet, and extra limits', () => {
    expect(problems({ front: `What ${words(19)}` })).toEqual([])
    expect(problems({ front: `What ${words(20)}` })).toEqual([
      'front has 21 words; the limit is 20',
    ])
    expect(problems({ answers: [`==probability== ${words(24)}`] })).toEqual([])
    expect(problems({ answers: [`==probability== ${words(25)}`] })).toEqual([
      'the answer has 26 words; the limit is 25',
    ])
    expect(problems({ role: 'why', answers: [`probability ${words(13)}`, words(13)] })).toEqual([
      'the answer has 27 words; the limit is 25',
    ])
    expect(problems({ role: 'name-two', slide: 20, answers: ['A', 'B', 'C'] })).toEqual([
      'this role takes exactly 2 answers, got 3',
      'the answer has 3 bullets; the limit is 2',
    ])
    expect(
      problems({ role: 'chain', slide: 20, labels: ['A'], answers: ['B', 'C', 'D'] }),
    ).toContain('the answer has 3 bullets; the limit is 2')
    expect(problems({ extra: words(40) })).toEqual([])
    expect(problems({ extra: words(41) })).toEqual(['extra has 41 words; the limit is 40'])
    expect(problems({ front: `What is H<sub>2</sub>O ${words(17)}` })).toEqual([])
  })

  it.each([
    'Is risk calculable?',
    'Does Knight define risk?',
    'Can risk be insured?',
    '"Are" risks known?',
    'Ist Risiko berechenbar?',
  ])('rejects yes/no %s', (front) => {
    expect(isYesNo(front)).toBe(true)
    expect(problems({ front })).toContain('front is a yes/no question; ask what, which, why or how')
  })

  it.each([
    'What is risk?',
    'Which outcome is calculable?',
    'Why is risk insurable?',
    'Was ist Risiko?',
    'Knight: what is risk?',
  ])('allows %s', (front) => expect(isYesNo(front)).toBe(false))

  it('checks role shapes, marks, labels, and field contract bounds', () => {
    expect(problems({ role: 'essay' })[0]).toMatch(/^role "essay" does not exist/)
    expect(
      problems({ role: 'contrast', slide: 25, labels: ['A', 'B'], answers: ['only one'] }),
    ).toEqual(['this role takes exactly 2 answers, got 1'])
    expect(problems({ role: 'contrast', slide: 25, labels: [], answers: ['a', 'b'] })).toEqual([
      'this role takes exactly 2 labels, got 0',
    ])
    expect(problems({ labels: ['Risk'] })).toEqual(['this role takes none labels, got 1'])
    expect(problems({ answers: ['An outcome whose probability can be calculated.'] })).toEqual([
      'wrap the key term of the answer as ==term==',
    ])
    expect(problems({ answers: ['An ==outcome== whose ==probability== is known.'] })).toEqual([
      'mark at most one key term per answer, as ==term==',
    ])
    expect(
      problems({ role: 'reverse', answers: ['the risk that an outcome is calculable'] }),
    ).toEqual(['the answer must be one term of at most 5 words'])
    expect(
      problems({
        role: 'contrast',
        slide: 25,
        labels: ['Causation as taught in class', 'Effectuation'],
        answers: ['a', 'b'],
      }),
    ).toEqual(['a label has more than 4 words'])
    expect(
      problems({
        role: 'chain',
        slide: 20,
        labels: ['A', 'B', 'C', 'D', 'E'],
        answers: ['Lemonade'],
      }),
    ).toEqual(['this role takes 1 to 4 labels, got 5'])
    for (const [role, spec] of Object.entries(ROLE_SPECS)) {
      expect(spec.labels[1] + (role === 'chain' ? spec.answers[1] : 0)).toBeLessThanOrEqual(6)
      if (spec.back === 'list') expect(spec.answers[1]).toBeLessThanOrEqual(2)
    }
  })

  it('allows bare < / > and rejects model-written markup', () => {
    expect(
      problems({ front: 'When is \\(a<b\\) true?', answers: ['When ==\\(c>d\\)== holds.'] }),
    ).toEqual([])
    expect(countWords('Is a<b and c>d true')).toBe(5)
    expect(countWords('What is <b class="x">risk</b>?')).toBe(3)
    expect(problems({ front: 'What is <b>risk</b>?' })).toEqual([
      'no HTML tags except <sub> and <sup>',
    ])
    expect(problems({ answers: ['An outcome with **known** ==probability==.'] })).toEqual([
      'no Markdown; mark the key term as ==term==',
    ])
    expect(problems({ answers: ['An outcome\nwith known ==probability==.'] })).toEqual([
      'no line breaks; one slot holds one line',
    ])
    expect(problems({ extra: 'With $p_i$ known.' })).toEqual([
      'write inline maths as \\( \\), not with $',
    ])
    expect(problems({ front: 'What is {{c1::risk}}?' })).toEqual([
      'cloze deletions belong to the roles cloze and cloze-list',
    ])
  })
})

describe('cloze, provenance, code, tooLong, saysNothing and leansOnSlides', () => {
  const cloze = (front: string) => problems({ role: 'cloze', front, answers: [] })

  it('validates cloze deletions and cloze-list items', () => {
    expect(cloze('Risk is an outcome.')).toEqual([
      'a cloze needs at least one deletion written as {{c1::item}}',
    ])
    const nDel = (n: number) =>
      `List: ${Array.from({ length: n }, (_, i) => `{{c${i + 1}::probability ${i}}}`).join(', ')}.`
    expect(cloze(nDel(5))).toEqual([])
    expect(cloze(nDel(6))).toEqual(['the cloze has 6 deletions; the limit is 5'])
    expect(cloze('Risk has a {{c1::probability}} that is {{c1::calculated}}.')).toEqual([
      'number the deletions c1, c2, c3 in order and use each number once',
    ])
    expect(cloze('Risk has a {{c2::probability}} that is known.')).toEqual([
      'number the deletions c1, c2, c3 in order and use each number once',
    ])
    expect(cloze(`Risk is an outcome whose {{c1::probability ${words(7)}}}.`)).toEqual([])
    expect(cloze(`Risk is an outcome whose {{c1::probability ${words(8)}}}.`)).toHaveLength(1)
    expect(cloze('Risk has a {{c1::probability::hint}} that is known.')).toEqual([
      'no hints inside a deletion; write {{c1::item}}',
    ])
    expect(cloze('Risk has a {{c1::}} that is known.')).toContain('a deletion is empty')
    expect(cloze('Risk has a {{c1::probability}} and {{c2::known.')).toContain(
      'a deletion is not closed properly; write {{c1::item}}',
    )
    expect(cloze('{{c1::probability}} known')).toEqual([
      'the sentence around the deletions is too short to be a cue',
    ])

    const list = { role: 'cloze-list', slide: 20, front: 'The effectual principles:' }
    expect(problems({ ...list, answers: ['bird in hand'] })).toEqual([
      'this role takes 2 to 5 answers, got 1',
    ])
    expect(problems({ ...list, answers: ['{{c1::bird in hand}}', 'lemonade'] })).toEqual([
      'write the list items as plain text; code adds the deletions',
    ])
    expect(problems({ ...list, answers: ['lemonade', `bird in hand ${words(6)}`] })).toHaveLength(1)
    expect(problems({ ...list, answers: ['std::vector', 'lemonade'] })).toEqual([
      'the item "std::vector" holds "::", which Anki reads as a hint; write it without "::"',
    ])
    expect(problems({ slide: 99 })).toEqual([
      'slide 99 is not a slide of this concept; use one of: 14, 20, 25, 30',
    ])
  })

  it('validates code cards and slide listing copying', () => {
    const listing = 'def find(xs, target):\n    lo, hi = 0, len(xs) - 1\n    return -1'
    const withCode: Source = {
      slides: [40, 41],
      slideText: (n) =>
        n === 40
          ? 'Binary search\ndef find(xs, target):\nlo, hi = 0, len(xs) - 1\nreturn -1'
          : undefined,
      seenAsImage: (n) => n === 41,
    }
    const check = (over: Partial<Draft> = {}) =>
      validateDraft(
        draft({
          role: 'code',
          slide: 40,
          front: 'What does this return?',
          labels: ['Returns'],
          answers: ['index or -1'],
          code: listing,
          ...over,
        }),
        withCode,
      )
    expect(check()).toEqual([])
    expect(check({ code: '' })).toEqual(['a code card needs the listing in the code slot'])
    expect(problems({ code: 'x = 1' })).toEqual([
      'only the role code takes a listing; leave code empty',
    ])
    expect(check({ code: 'while True:\n    pass' })).toEqual([
      'copy the listing from slide 40 line by line; a line is not on the slide',
    ])
    expect(check({ slide: 41, code: 'while True:\n    pass' })).toEqual([])
    const lines = (n: number) => Array.from({ length: n }, () => 'return -1').join('\n')
    expect(check({ code: lines(16) })).toEqual([])
    expect(check({ code: lines(17) })).toEqual(['the listing has 17 lines; the limit is 16'])
    expect(check({ slide: 41, code: 'x'.repeat(61) })).toEqual([
      'a line of the listing has more than 60 characters',
    ])
    expect(check({ labels: ['Returns', 'Time'] })).toEqual([
      'give one label per answer: 2 labels, 1 answers',
    ])
  })

  it('flags tooLong and saysNothing', () => {
    expect(tooLong(draft({}))).toBe(false)
    expect(tooLong(draft({ front: `What ${words(20)}` }))).toBe(true)
    expect(tooLong(draft({ answers: [words(26)] }))).toBe(true)
    expect(tooLong(draft({ role: 'cloze-list', answers: ['a', 'b', 'c', 'd', 'e', 'f'] }))).toBe(
      true,
    )
    expect(
      tooLong(draft({ role: 'cloze', front: `Risk is {{c1::known}} ${words(45)}.`, answers: [] })),
    ).toBe(true)
    expect(tooLong(draft({ front: 'Is risk known?' }))).toBe(false)
    expect(tooLong(draft({ role: 'reverse', answers: ['one two three four five six'] }))).toBe(
      false,
    )

    const nothing = (over: Partial<Draft>) => saysNothing(draft(over))
    expect(
      nothing({ role: 'case', front: 'Kickstarter: for whom?', answers: ['Kickstarter'] }),
    ).toEqual(['the question already contains its answer "Kickstarter"; ask without naming it'])
    expect(
      nothing({
        role: 'reverse',
        front: 'Which growth strategy sells new products?',
        answers: ['product development strategy'],
      }),
    ).toEqual([])
    expect(
      nothing({
        front: 'What role does education play?',
        answers: ['==Education== is important.'],
      }),
    ).toEqual(['the answer only repeats the question; say what the slide adds'])
    expect(
      nothing({
        front: 'What can clustering lead to?',
        answers: ['Clustering can lead to ==inequality==.'],
      }),
    ).toEqual([])
    expect(
      nothing({
        role: 'why',
        front: 'Why do most ventures fail within five years?',
        answers: ['50 to 80 percent fail.'],
      }),
    ).toEqual([])
    expect(
      nothing({
        front: 'What is venture capital?',
        answers: ['==Venture capital== is a professionally managed pool of equity capital.'],
      }),
    ).toEqual([
      '"Venture capital" is marked but the question already names it; mark the words that answer the question',
    ])
    expect(
      nothing({
        front: 'What is venture capital?',
        answers: ['A ==professionally managed pool== of equity capital.'],
      }),
    ).toEqual([])
    expect(
      nothing({
        front: 'Bird in hand: what does a founder start from?',
        answers: ['From ==who you are==, what you know.'],
      }),
    ).toEqual([])
    expect(
      nothing({
        role: 'contrast',
        slide: 25,
        front: 'How do they differ?',
        labels: ['Buying', 'Building'],
        answers: ['Buying', 'Building it'],
      }),
    ).toEqual([
      'the value of "Buying" only repeats its label; say what holds for that side',
      'the value of "Building" only repeats its label; say what holds for that side',
    ])
    expect(
      nothing({
        role: 'contrast',
        slide: 25,
        front: 'Overdone?',
        labels: ['Overdone', 'Not overdone'],
        answers: ['some', 'Not stated'],
      }),
    ).toEqual(['the side "Not overdone" has no value; a contrast needs what holds for each side'])
    expect(
      nothing({
        role: 'contrast',
        slide: 25,
        front: 'Correlated?',
        labels: ['A', 'B'],
        answers: ['not correlated', 'Not correlated'],
      }),
    ).toEqual(['both sides have the same value; a contrast needs two different values'])
    expect(
      nothing({
        role: 'contrast',
        slide: 25,
        front: 'Collateral?',
        labels: ['Debt', 'Equity'],
        answers: ['requires collateral', 'requires no collateral'],
      }),
    ).toEqual([])
  })

  it.each([
    ['What does slide 16 invite students to do?', true],
    ['What does the lecture prioritize first when generating ideas?', true],
    ['Last session: what was covered?', true],
    ['Today’s topics:', true],
    ['What does the wrap-up say about basic growth strategies?', true],
    ['What did the lecture say about risk?', true],
    ['What was covered in class?', true],
    ['Welche Begriffe nennt die Folie zur Relationenalgebra?', true],
    ['Knight (1921): what is risk?', false],
    ['Which brainstorming session rule defers judgement?', false],
    ['What does the class constructor initialise?', false],
    ['How does the session token expire?', false],
    ['Which methods are overridden in class B?', false],
    ['HIGGS case: what was the start-up trying to find?', false],
  ])('leansOnSlides(%s) -> %s', (front, rejected) => {
    expect(leansOnSlides(draft({ front, role: 'definition' })).length > 0).toBe(rejected)
    expect(
      leansOnSlides(draft({ front: 'Draw the framework on the slide.', role: 'diagram' })),
    ).toEqual([])
  })
})
