import { describe, expect, it } from 'vitest'
import { assemble, type Paper } from '../eval/bench/rubric.ts'
import {
  compare,
  considered,
  coverage,
  ingest,
  open,
  pairKey,
  score,
  shortlist,
  standings,
  type Card,
  type Point,
  type Verdicts,
} from '../eval/bench/score.ts'

const paper: Paper = {
  paper: 'Summer 26',
  total: 10,
  choices: [],
  questions: [
    {
      number: '1',
      asks: 'Value proposition?',
      marks: 2,
      points: [
        {
          knows: 'The value proposition is the unique offering a firm promises to its customers.',
          marks: 2,
          kind: 'recall',
          basis: 'slides',
        },
      ],
    },
    {
      number: '2',
      asks: 'Name two of the three key ideas of effectuation.',
      marks: 4,
      points: ['Affordable loss', 'Available means', 'Surprises as opportunities'].map((idea) => ({
        knows: `${idea} is a key idea of effectuation.`,
        marks: 2,
        kind: 'recall' as const,
        basis: 'slides' as const,
      })),
    },
    {
      number: '3',
      asks: 'Apply five forces.',
      marks: 4,
      points: [
        {
          knows: 'Applies the five forces to the airline case.',
          marks: 4,
          kind: 'apply',
          basis: 'own',
        },
      ],
    },
  ],
}
const { points } = assemble('Entrepreneurship', [paper])
const [proposition, loss, means, surprises, forces] = points as [Point, Point, Point, Point, Point]

const cards: Card[] = [
  {
    id: 'vp',
    question: 'What is a value proposition?',
    answer: 'The unique offering a firm promises.',
  },
  {
    id: 'loss',
    question: 'Effectuation: what does affordable loss mean?',
    answer: 'Risk only what you can lose.',
  },
  {
    id: 'means',
    question: 'Effectuation starts from which means?',
    answer: 'The available means.',
  },
  { id: 'lemon', question: 'How does effectuation treat surprises?', answer: 'As opportunities.' },
  { id: 'porter', question: 'Who named the five forces?', answer: 'Porter' },
]
const card = (id: string) => cards.find((c) => c.id === id)!
const every = (list: Point[]) => new Map(list.map((p) => [p.id, cards]))
const verdictsOf = (held: [Point, string][]): Verdicts => {
  const verdicts: Verdicts = {}
  ingest(
    held.map(([point, id]) => ({ point: point.id, card: id, verdict: 'same' as const })),
    points,
    cards,
    verdicts,
  )
  return verdicts
}

describe('rubric assembly & validation', () => {
  it('assigns ids and accepts fractional marks', () => {
    expect(points.map((p) => p.id)).toEqual([
      'Summer 26/1/1',
      'Summer 26/2/1',
      'Summer 26/2/2',
      'Summer 26/2/3',
      'Summer 26/3/1',
    ])
    expect(loss.questionMarks).toBe(4)
    const fine = structuredClone(paper)
    const [first] = fine.questions[0]!.points
    fine.questions[0]!.points = [0.3, 0.3, 0.3, 0.3, 0.3, 0.5].map((marks) => ({
      ...first!,
      marks,
    }))
    expect(assemble('c', [fine]).points).toHaveLength(10)
  })

  it('rejects mismatched totals, duplicate names/numbers, invalid choices, and under-marked points', () => {
    expect(() => assemble('c', [{ ...paper, total: 12 }])).toThrow('carry 10 marks, the paper 12')
    expect(() => assemble('c', [paper, paper])).toThrow('Two paper files are named Summer 26')
    const twice = structuredClone(paper)
    twice.questions[1]!.number = '1'
    expect(() => assemble('c', [twice])).toThrow('two questions carry the same number')
    expect(() =>
      assemble('c', [{ ...paper, choices: [{ questions: ['1', '2'], pick: 2 }] }]),
    ).toThrow('picks all of its questions or more')
    expect(() =>
      assemble('c', [
        {
          ...paper,
          choices: [
            { questions: ['2', '3'], pick: 1 },
            { questions: ['3', '2'], pick: 1 },
          ],
        },
      ]),
    ).toThrow('is in two choices')
    const short = structuredClone(paper)
    short.questions[0]!.points[0]!.marks = 1
    expect(() => assemble('c', [short])).toThrow('question 1: its points earn 1 of 2 marks')
  })
})

describe('shortlist & verdicts', () => {
  it('shortlists matching cards, caches verdicts by text, and ignores unknown/duplicate overrides', () => {
    const short = shortlist(points, cards, 2)
    expect(short.get(proposition.id)![0]!.id).toBe('vp')
    expect(short.get(loss.id)![0]!.id).toBe('loss')
    expect(short.get(proposition.id)!.length).toBeLessThanOrEqual(2)

    expect(pairKey(proposition, card('vp'))).toBe(pairKey(proposition, { ...card('vp') }))
    expect(pairKey(proposition, { ...card('vp'), answer: 'Other' })).not.toBe(
      pairKey(proposition, card('vp')),
    )
    expect(pairKey(proposition, { id: 'a', question: 'What is\nx', answer: 'y' })).not.toBe(
      pairKey(proposition, { id: 'b', question: 'What is', answer: 'x\ny' }),
    )

    const all = open(points, short, {})
    const verdicts: Verdicts = {}
    for (const { point, cards: list } of all) {
      ingest(
        list.map((c) => ({ point: point.id, card: c.id, verdict: 'no' as const })),
        points,
        cards,
        verdicts,
      )
    }
    expect(open(points, short, verdicts)).toEqual([])

    const twice = [proposition, { ...proposition, id: 'Winter 25/3/1', paper: 'Winter 25' }]
    expect(open(twice, shortlist(twice, cards, 2), {}).map((e) => e.point.id)).toEqual([
      proposition.id,
    ])
    const sharedV: Verdicts = {}
    ingest([{ point: proposition.id, card: 'vp', verdict: 'same' }], twice, cards, sharedV)
    expect(standings(twice, every(twice), sharedV).map((s) => s.verdict)).toEqual(['same', 'same'])

    const keepV: Verdicts = {}
    const label = { point: proposition.id, card: 'vp', verdict: 'partial' as const }
    expect(ingest([label], points, cards, keepV)).toEqual({ added: 1, differing: 0 })
    expect(ingest([{ ...label, verdict: 'same' }], points, cards, keepV)).toEqual({
      added: 0,
      differing: 1,
    })
    expect(keepV[pairKey(proposition, card('vp'))]).toBe('partial')
    expect(() => ingest([{ ...label, point: 'x' }], points, cards, {})).toThrow('the point x')
    expect(() => ingest([{ ...label, card: 'y' }], points, cards, {})).toThrow('the card y')
  })

  it('counts only run shortlist/judge labels and picks best verdict per point', () => {
    const twin = { ...loss, id: 'Winter 25/2/1', paper: 'Winter 25' }
    const list = [proposition, loss, twin]
    const short = new Map(list.map((p) => [p.id, [card('porter')]]))
    const verdicts = verdictsOf([[loss, 'loss']])
    expect(
      standings(list, considered(list, cards, short, []), verdicts).map((s) => s.verdict),
    ).toEqual(['no', 'no', 'no'])
    const found = considered(list, cards, short, [
      { point: loss.id, card: 'loss', verdict: 'same' },
    ])
    expect(found.get(twin.id)!.map((c) => c.id)).toEqual(['porter', 'loss'])
    expect(standings(list, found, verdicts).map((s) => s.verdict)).toEqual(['no', 'same', 'same'])

    const bestV = verdictsOf([[proposition, 'vp']])
    ingest(
      [
        { point: proposition.id, card: 'porter', verdict: 'no' },
        { point: loss.id, card: 'porter', verdict: 'no' },
      ],
      points,
      cards,
      bestV,
    )
    expect(standings(points, every(points), bestV).slice(0, 2)).toMatchObject([
      { verdict: 'same', card: 'vp' },
      { verdict: 'no', card: null },
    ])
    ingest([{ point: loss.id, card: 'means', verdict: 'partial' }], points, cards, bestV)
    expect(standings(points, every(points), bestV)[1]).toMatchObject({
      verdict: 'partial',
      card: 'means',
    })
  })
})

describe('coverage, intervals, and comparison', () => {
  function exam(count: number, held: number[]) {
    const questions = Array.from({ length: count }, (_, i) => ({
      number: String(i + 1),
      asks: `Q${i + 1}`,
      marks: 2,
      points: [
        { knows: `Fact ${i + 1}.`, marks: 2, kind: 'recall' as const, basis: 'slides' as const },
      ],
    }))
    return assemble('c', [{ paper: 'p', total: 2 * count, choices: [], questions }]).points.map(
      (point, i) => ({
        point,
        verdict: held.includes(i) ? ('same' as const) : ('no' as const),
        card: null,
      }),
    )
  }

  it('caps question marks and picks best choice questions', () => {
    expect(
      coverage(
        standings(
          points,
          every(points),
          verdictsOf([
            [proposition, 'vp'],
            [loss, 'loss'],
            [means, 'means'],
          ]),
        ),
      ),
    ).toBe(0.6)
    expect(
      coverage(
        standings(
          points,
          every(points),
          verdictsOf([
            [proposition, 'vp'],
            [loss, 'loss'],
            [means, 'means'],
            [surprises, 'lemon'],
          ]),
        ),
      ),
    ).toBe(0.6)

    const essay = (n: string): Paper['questions'][number] => ({
      number: n,
      asks: `Essay ${n}`,
      marks: 30,
      points: ['first', 'second'].map((h) => ({
        knows: `${h} ${n}`,
        marks: 15,
        kind: 'recall',
        basis: 'slides',
      })),
    })
    const rubric = assemble('c', [
      {
        paper: 'p',
        total: 30,
        choices: [{ questions: ['1', '2'], pick: 1 }],
        questions: [essay('1'), essay('2')],
      },
    ])
    const stand = (held: number[]) =>
      rubric.points.map((point, i) => ({
        point,
        verdict: held.includes(i) ? ('same' as const) : ('no' as const),
        card: null,
      }))
    expect(coverage(stand([0, 2]))).toBe(0.5)
    expect(coverage(stand([2, 3]))).toBe(1)

    const paper3 = assemble('c', [
      {
        paper: 'p',
        total: 8,
        choices: [{ questions: ['1', '2', '3'], pick: 2 }],
        questions: ['1', '2', '3'].map((n) => ({
          number: n,
          asks: n,
          marks: 4,
          points: [{ knows: n, marks: 4, kind: 'recall', basis: 'slides' }],
        })),
      },
    ])
    const stand3 = (held: number[]) =>
      paper3.points.map((point, i) => ({
        point,
        verdict: held.includes(i) ? ('same' as const) : ('no' as const),
        card: null,
      }))
    expect([coverage(stand3([2])), coverage(stand3([0, 2])), coverage(stand3([0, 1, 2]))]).toEqual([
      0.5, 1, 1,
    ])
  })

  it('computes deterministic bootstrap intervals and paired comparisons', () => {
    const list = exam(20, [0, 1, 2, 3, 4])
    const first = score(list)
    expect(first.coverage).toBe(0.25)
    expect(first.interval![0]).toBeLessThan(0.25)
    expect(first.interval![1]).toBeGreaterThan(0.25)
    expect(score(list)).toEqual(first)
    expect(score(exam(9, [0])).interval).toBeNull()
    expect(compare(exam(9, [0]), exam(9, [0, 1])).interval).toBeNull()

    const half = Array.from({ length: 10 }, (_, i) => ({
      number: String(i + 1),
      asks: `Q${i + 1}`,
      marks: 4,
      points: ['1st', '2nd'].map((p) => ({
        knows: `${p} ${i}`,
        marks: 2,
        kind: 'recall' as const,
        basis: 'slides' as const,
      })),
    }))
    const halfList = assemble('c', [
      { paper: 'p', total: 40, choices: [], questions: half },
    ]).points.map((point, i) => ({
      point,
      verdict: i % 2 === 0 ? ('same' as const) : ('no' as const),
      card: null,
    }))
    expect(score(halfList)).toEqual({ coverage: 0.5, interval: [0.5, 0.5] })

    const gain = compare(exam(20, [0, 1, 2]), exam(20, [0, 1, 2, 3, 4, 5, 6]))
    expect(gain.difference).toBeCloseTo(0.2)
    expect(gain.interval![0]).toBeGreaterThan(0)
    expect(compare(exam(20, [0, 5]), exam(20, [0, 5])).interval).toEqual([0, 0])
    const swap = compare(exam(20, [0, 1, 2]), exam(20, [3, 4, 5]))
    expect(swap.difference).toBe(0)
    expect(swap.interval![0]).toBeLessThan(0)
    expect(swap.interval![1]).toBeGreaterThan(0)
    expect(() => compare(exam(20, []), exam(19, []))).toThrow('the same points')

    const res = compare(
      standings(points, every(points), verdictsOf([[proposition, 'vp']])),
      standings(
        points,
        every(points),
        verdictsOf([
          [loss, 'loss'],
          [means, 'means'],
          [forces, 'porter'],
        ]),
      ),
    )
    expect(res.difference).toBeCloseTo(0.6)
    expect(res.gained.map((p) => p.id)).toEqual([loss.id, means.id, forces.id])
    expect(res.lost.map((p) => p.id)).toEqual([proposition.id])
  })
})
