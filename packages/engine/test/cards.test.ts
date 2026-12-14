import { describe, expect, it } from 'vitest'
import {
  cardId,
  conceptId,
  excerpt,
  slideRange,
  slug,
  toCard,
  withFields,
  words,
  type Card,
  type Placement,
} from '../src/cards/model.ts'
import type { Draft } from '../src/cards/roles.ts'
import { fromDraft } from '../src/cards/slots.ts'

const QA_FIELDS = [
  'Front',
  'Back',
  'Role',
  'Slots',
  'Code',
  'Typed',
  'Lecture',
  'Topic',
  'Source',
  'Asked',
  'Part',
  'Extra',
  'Excerpt',
  'Slide',
  'Diagram',
  'Key',
]
const CLOZE_FIELDS = [
  'Text',
  'Role',
  'Typed',
  'Lecture',
  'Topic',
  'Source',
  'Asked',
  'Part',
  'Extra',
  'Excerpt',
  'Slide',
  'Diagram',
  'Key',
]

const place: Omit<Placement, 'slide'> = {
  id: '02-bird-in-hand-reverse-1',
  lecture: { number: 2, title: 'Effectuation' },
  concept: { id: 'bird-in-hand', name: 'bird in hand' },
  slideLines: ['Bird in hand', 'Start from who you are, what you know and whom you know'],
}
const draft = (over: Partial<Draft>): Draft => ({
  concept: 'bird in hand',
  role: 'reverse',
  slide: 21,
  front: 'Which effectual principle says to start from who you are?',
  answers: ['Bird in hand'],
  labels: [],
  extra: '',
  code: '',
  ...over,
})
const built = (d: Draft, at: Omit<Placement, 'slide'> = place) =>
  withFields(toCard(fromDraft(d), { ...at, slide: d.slide }))
const fields = (over: Partial<Draft>) => built(draft(over)).fields

describe('the fields of a stored card', () => {
  it('writes QA and cloze fields in exact contract order', () => {
    const qa = built(draft({}))
    expect(Object.keys(qa.fields)).toEqual(QA_FIELDS)
    expect(qa).toMatchObject({
      id: place.id,
      concept: { id: 'bird-in-hand', name: 'bird in hand' },
      slide: 21,
    })
    expect(qa.fields).toMatchObject({
      Front: 'Which effectual principle says to start from who you are?',
      Back: '<mark>Bird in hand</mark>',
      Role: 'reverse',
      Lecture: '02',
      Topic: 'Effectuation',
      Source: 'Lecture 2, slide 21',
      Asked: '',
      Part: '',
      Slide: '<img src="l02-s21.png">',
      Key: 'bird in hand',
    })
    const clz = built(
      draft({ role: 'cloze', front: 'Start from {{c1::who you are}}.', answers: [] }),
    )
    expect(Object.keys(clz.fields)).toEqual(CLOZE_FIELDS)
    expect(clz.fields.Text).toBe('Start from {{c1::who you are}}.')
  })

  it.each<[string, Partial<Draft>, Record<string, string>]>([
    [
      'contrast slots & list',
      {
        role: 'contrast',
        labels: ['Causation', 'Effectuation'],
        answers: ['expected return', 'affordable loss'],
      },
      {
        Slots: '<span>Causation</span><span>Effectuation</span>',
        Back: '<ul><li><mark>expected return</mark></li><li><mark>affordable loss</mark></li></ul>',
      },
    ],
    [
      'chain slots & list',
      {
        role: 'chain',
        labels: ['Segments', 'Value propositions'],
        answers: ['Channels', 'Relationships'],
      },
      {
        Slots: '<span>Segments</span><span>Value propositions</span><span></span><span></span>',
        Back: '<ul><li><mark>Channels</mark></li><li><mark>Relationships</mark></li></ul>',
      },
    ],
    [
      'cloze-list',
      { role: 'cloze-list', front: 'The five Cs:', answers: ['character', 'capacity', 'capital'] },
      {
        Text: 'The five Cs:<ul><li>{{c1::character}}</li><li>{{c2::capacity}}</li><li>{{c3::capital}}</li></ul>',
      },
    ],
    [
      'escaped mark & sub',
      { role: 'definition', answers: ['An outcome with ==p < 1== & H<sub>2</sub>O.'] },
      { Back: 'An outcome with <mark>p &lt; 1</mark> &amp; H<sub>2</sub>O.' },
    ],
    [
      'formula display maths',
      {
        role: 'formula',
        answers: [
          '|<u,v>| \\le \\|u\\|\\|v\\|',
          'Equality when u and v are ==linearly dependent==.',
        ],
      },
      {
        Back: '\\[ |&lt;u,v&gt;| \\le \\|u\\|\\|v\\| \\] Equality when u and v are <mark>linearly dependent</mark>.',
      },
    ],
    [
      'code listing & labels',
      {
        role: 'code',
        front: 'What does this return?',
        labels: ['Returns', 'Time'],
        answers: ['the index or -1', 'O(log n)'],
        code: 'if xs[mid] < target:\n    lo = mid + 1\n',
      },
      {
        Code: 'if xs[mid] &lt; target:\n    lo = mid + 1',
        Slots: '<span>Returns</span><span>Time</span>',
        Back: '<ul><li>the index or -1</li><li>O(log n)</li></ul>',
      },
    ],
    [
      'diagram image & empty Typed',
      { role: 'diagram', front: 'Draw the lean loop.', answers: ['It ==repeats==.'] },
      { Diagram: '<img src="l02-s21.png">', Typed: '' },
    ],
    [
      'name-two list',
      { role: 'name-two', answers: ['==Bird== in hand', 'Affordable loss'] },
      { Back: '<ul><li><mark>Bird</mark> in hand</li><li>Affordable loss</li></ul>' },
    ],
    [
      'term trims trailing period',
      { answers: ['Bird in hand .'] },
      { Back: '<mark>Bird in hand</mark>' },
    ],
    [
      'cloze renumbers left-to-right',
      {
        role: 'cloze',
        front: 'Start from {{c2::who you are}} and {{c1::what you know}}.',
        answers: [],
      },
      { Text: 'Start from {{c1::who you are}} and {{c2::what you know}}.' },
    ],
    [
      'whole-word key mark',
      { role: 'definition', answers: ['It separates costs by the ==rate== of change.'] },
      { Back: 'It separates costs by the <mark>rate</mark> of change.' },
    ],
    [
      'why single sentence',
      { role: 'why', answers: ['It protects ==the code, not the idea==.'] },
      { Back: 'It protects <mark>the code, not the idea</mark>.' },
    ],
    [
      'why two steps',
      { role: 'why', answers: ['It protects ==the code==.', 'So the idea can be rebuilt.'] },
      {
        Back: '<ul><li>It protects <mark>the code</mark>.</li><li>So the idea can be rebuilt.</li></ul>',
      },
    ],
  ])('formats %s', (_, over, expected) => expect(fields(over)).toMatchObject(expected))

  it('escapes topic & concept, omits Diagram on non-diagram cards, and quotes excerpt <= 30 words', () => {
    const f = built(draft({}), {
      ...place,
      lecture: { number: 2, title: 'T & <U>' },
      concept: { id: 'x', name: 'a < b & c' },
    }).fields
    expect(f).toMatchObject({ Topic: 'T &amp; &lt;U&gt;', Key: 'a &lt; b &amp; c', Diagram: '' })
    expect(fields({}).Excerpt).toBe(
      'Bird in hand Start from who you are, what you know and whom you know',
    )
    const long = Array.from({ length: 50 }, (_, i) => `w${i}`).join(' ')
    expect(words(excerpt(['Title', `${long} target`], 'target'))).toBe(30)
    expect(
      excerpt(['Agenda', 'Risk is calculable for insurers and banks alike'], 'calculable risk'),
    ).toBe('Risk is calculable for insurers and banks alike')
  })
})

describe('stored slots and ids', () => {
  it('stores plain slots, handles lone ==, and unwraps extra/lead-in marks', () => {
    expect(built(draft({ role: 'definition', answers: ['A ==known== risk.'] })).slots).toEqual({
      role: 'definition',
      front: 'Which effectual principle says to start from who you are?',
      answers: [{ text: 'A known risk.', key: 'known' }],
      labels: [],
      hidden: [],
      at: [],
      extra: '',
      code: '',
    })
    expect(
      built(draft({ role: 'cloze', front: 'Start {{c1::here}} & {{c2::now}}.', answers: [] }))
        .slots,
    ).toMatchObject({
      front: 'Start here & now.',
      hidden: ['here', 'now'],
      at: [6, 13],
    })
    const f = built(
      draft({
        role: 'formula',
        front: 'When is a == b?',
        answers: ['x == y', 'When ==both== agree.'],
        extra: 'In C, ==a== compares.',
      }),
    )
    expect(f.slots).toMatchObject({
      front: 'When is a == b?',
      answers: [
        { text: 'x == y', key: '' },
        { text: 'When both agree.', key: 'both' },
      ],
      extra: 'In C, a compares.',
    })
    expect(f.fields).toMatchObject({
      Front: 'When is a == b?',
      Back: '\\[ x == y \\] When <mark>both</mark> agree.',
      Extra: 'In C, a compares.',
    })
    const list = built(
      draft({
        role: 'cloze-list',
        front: '==Six Thinking Hats== method:',
        answers: ['white', '==red== and ==black=='],
      }),
    )
    expect(list.slots.front).toBe('Six Thinking Hats method:')
    expect(list.slots.answers[1]).toEqual({ text: 'red and black', key: 'red' })
    expect(list.fields.Text).toBe(
      'Six Thinking Hats method:<ul><li>{{c1::white}}</li><li>{{c2::<mark>red</mark> and black}}</li></ul>',
    )
  })

  it('builds stable card ids that survive rewording', () => {
    expect(cardId(2, 'bird-in-hand', 'reverse', 1)).toBe('02-bird-in-hand-reverse-1')
    expect(cardId(2, 'bird-in-hand', 'reverse', 2)).not.toBe(
      cardId(2, 'bird-in-hand', 'reverse', 1),
    )
    expect(cardId(3, 'bird-in-hand', 'reverse', 1)).not.toBe(
      cardId(2, 'bird-in-hand', 'reverse', 1),
    )
    const before = built(draft({}))
    const after = built(
      draft({ front: 'Start with your means: which principle?', extra: 'Sarasvathy.' }),
    )
    expect(after.fields.Front).not.toBe(before.fields.Front)
    expect(after.id).toBe(before.id)
  })

  it('sets Part to core on non-exam cards only when the course has past exams', () => {
    const coreCard = built(draft({}))
    expect(coreCard.fields.Part).toBe('')
    expect(withFields(coreCard, { hasExams: true }).fields.Part).toBe('core')

    const examCard: Card = { ...built(draft({})), exam: { papers: 2, fromSlides: true } }
    expect(withFields(examCard, { hasExams: true }).fields.Part).toBe('')

    const offSlideExam: Card = { ...built(draft({})), exam: { papers: 2, fromSlides: false } }
    expect(withFields(offSlideExam, { hasExams: true }).fields.Part).toBe('not on slides')
  })
})

describe('text helpers', () => {
  it.each([
    ['Bird in hand', 'bird-in-hand'],
    ['  Bellman-Ford (1958) ', 'bellman-ford-1958'],
    ['Café crème', 'cafe-creme'],
    ['Риск Неопределённость', 'риск-неопределённость'],
    ['α-Fehler', 'α-fehler'],
  ])('slug(%s) -> %s', (input, expected) => expect(slug(input)).toBe(expected))

  it('conceptId, words and slideRange', () => {
    const ids = ['C', 'C++', 'C#', 'p < 0.05', 'p > 0.05', 'α-Fehler', 'β-Fehler', 'Σ'].map(
      conceptId,
    )
    expect(new Set(ids).size).toBe(ids.length)
    expect(conceptId('  c++ ')).toBe(conceptId('C++'))
    expect(conceptId('Bird in hand')).toBe('bird-in-hand')
    expect(conceptId('++')).toMatch(/^[0-9a-f]{6}$/)
    for (const id of ids) expect(id).not.toMatch(/\s/)
    expect(words('Why is x < 5 and y > 3 here')).toBe(10)
    expect(words('Why is <sub>x</sub> ==small==')).toBe(4)
    expect(slideRange([4])).toBe('slide 4')
    expect(slideRange([3, 1, 2, 7])).toBe('slides 1 to 3 and 7')
    expect(slideRange([1, 3, 5, 6])).toBe('slides 1, 3 and 5 to 6')
  })
})
