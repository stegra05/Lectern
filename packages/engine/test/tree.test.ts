import { describe, expect, it } from 'vitest'
import { assignNumbers, inCourseOrder } from '../src/course.ts'
import {
  FACTS_PER_CONCEPT,
  fromGroups,
  mergeNearDuplicateFacts,
  settleMap,
  type MapContext,
  type MapOutput,
} from '../src/tree.ts'

const ctx: MapContext = {
  slides: 6,
  earlier: new Map([['risk', { name: 'risk', lecture: 1 }]]),
  fallbackTitle: 'Slides',
}
const fact = (slide: number, text = `A fact on slide ${slide}.`) => ({ text, slide, items: 0 })
const concept = (name: string, slides: number[]) => ({ name, facts: slides.map((s) => fact(s)) })
const good: MapOutput = {
  title: 'Effectuation',
  topics: [
    {
      name: 'Principles',
      concepts: [concept('effectual principles', [2]), concept('bird in hand', [3, 2])],
    },
    { name: 'More', concepts: [concept('affordable loss', [5, 6])] },
  ],
}

describe('settleMap', () => {
  it('settles topics, concept slides, list item counts, and unused slides', () => {
    const settled = settleMap(good, ctx)
    expect(settled.title).toBe('Effectuation')
    expect(settled.topics[0]!.concepts[1]).toEqual({
      id: 'bird-in-hand',
      name: 'bird in hand',
      slides: [2, 3],
      facts: [
        { text: 'A fact on slide 3.', slide: 3, kind: 'definition' },
        { text: 'A fact on slide 2.', slide: 2, kind: 'definition' },
      ],
    })
    expect(settled.leftOut).toEqual([
      { slide: 1, reason: 'No testable fact on this slide' },
      { slide: 4, reason: 'No testable fact on this slide' },
    ])

    const listFacts = settleMap(
      {
        title: 'T',
        topics: [
          {
            name: 'T',
            concepts: [
              {
                name: 'five Cs',
                facts: [
                  { text: 'Five Cs.', slide: 2, items: 5 },
                  { text: 'One.', slide: 2, items: 0 },
                  { text: 'Odd.', slide: 2, items: 1.5 },
                ],
              },
            ],
          },
        ],
      },
      ctx,
    ).topics[0]!.concepts[0]!.facts
    expect(listFacts.map((f) => f.items)).toEqual([5, undefined, undefined])
  })

  it('keeps course vocabulary, distinguishes symbols/scripts, and merges duplicates', () => {
    const again = settleMap(
      { ...good, topics: [...good.topics, { name: 'Again', concepts: [concept('Risk', [3])] }] },
      ctx,
    ).topics.at(-1)!.concepts[0]!
    expect(again).toMatchObject({ id: 'risk', name: 'risk', since: 1, slides: [3] })

    const names = ['C', 'C++', 'C#', 'α-Fehler', 'β-Fehler', 'p < 0.05', 'p > 0.05']
    const sym = settleMap(
      { title: 'T', topics: [{ name: 'T', concepts: names.map((n) => concept(n, [2])) }] },
      { ...ctx, earlier: new Map() },
    ).topics[0]!.concepts
    expect(new Set(sym.map((c) => c.id)).size).toBe(names.length)

    const mergedCpp = settleMap(
      {
        title: 'T',
        topics: [{ name: 'T', concepts: [concept('C++', [2]), concept(' c++ ', [3])] }],
      },
      { ...ctx, earlier: new Map() },
    ).topics[0]!.concepts
    expect(mergedCpp).toHaveLength(1)
    expect(mergedCpp[0]!.slides).toEqual([2, 3])

    const lec1 = settleMap(
      {
        title: 'T',
        topics: [{ name: 'T', concepts: ['Риск', 'Неопределённость'].map((n) => concept(n, [2])) }],
      },
      { ...ctx, earlier: new Map() },
    ).topics[0]!.concepts
    const earlier = new Map(lec1.map((c) => [c.id, { name: c.name, lecture: 1 }]))
    const lec2 = settleMap(
      {
        title: 'T',
        topics: [{ name: 'T', concepts: ['Эффектуация', 'риск'].map((n) => concept(n, [2])) }],
      },
      { ...ctx, earlier },
    ).topics[0]!.concepts
    expect(lec1.map((c) => c.id)).toEqual(['риск', 'неопределённость'])
    expect(lec2[0]).toMatchObject({ id: 'эффектуация', name: 'Эффектуация' })
    expect(lec2[1]).toMatchObject({ id: 'риск', name: 'Риск', since: 1 })
  })

  it('drops invalid slides, caps facts per concept, drops empty topics, and caps title', () => {
    const dropped = settleMap(
      {
        ...good,
        topics: [
          {
            name: 'T',
            concepts: [concept('a', [2, 9]), concept('b', [7]), concept('c', [3, 5, 6])],
          },
        ],
      },
      ctx,
    )
    expect(dropped.topics[0]!.concepts.map((c) => [c.id, c.slides])).toEqual([
      ['a', [2]],
      ['c', [3, 5, 6]],
    ])

    const capped = settleMap(
      {
        ...good,
        topics: [
          {
            name: 'T',
            concepts: [
              {
                name: 'a',
                facts: [2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 5, 5, 6].map((slide, i) =>
                  fact(slide, `Distinct entrepreneurial proposition number ${i + 1}.`),
                ),
              },
            ],
          },
        ],
      },
      ctx,
    ).topics[0]!.concepts[0]!
    expect(capped.facts).toHaveLength(FACTS_PER_CONCEPT)
    expect(capped.slides).toEqual([2, 3])

    const merged = settleMap(
      {
        title: 'Effectuation',
        topics: [
          { name: 'A', concepts: [concept('Bird in hand', [2])] },
          { name: 'B', concepts: [] },
          { name: 'C', concepts: [concept('bird in hand', [5, 6])] },
        ],
      },
      ctx,
    )
    expect(merged.topics.map((t) => t.name)).toEqual(['A'])
    expect(merged.topics[0]!.concepts[0]!.slides).toEqual([2, 5, 6])

    expect(
      settleMap({ ...good, title: 'Effectuation and the logic of entrepreneurial expertise' }, ctx)
        .title,
    ).toBe('Effectuation and the logic of')
    expect(settleMap({ ...good, title: ' ' }, ctx).title).toBe('Slides')
    expect(settleMap({ title: 'Welcome', topics: [] }, ctx).leftOut).toHaveLength(6)
  })
})

describe('lecture ordering & fromGroups', () => {
  it('orders lecture PDFs, assigns numbers, drops repeats, and rescues forgotten facts', () => {
    expect(
      inCourseOrder(['10 Legal.pdf', '2 Effectuation.pdf', 'notes.txt', '1 Intro.PDF']),
    ).toEqual(['1 Intro.PDF', '2 Effectuation.pdf', '10 Legal.pdf'])
    expect(assignNumbers([], ['01 Intro.pdf', '02 Effectuation.pdf', '04 Model.pdf'])).toEqual([
      1, 2, 4,
    ])
    expect(assignNumbers([1, 2, 4], ['03 Opportunity.pdf'])).toEqual([3])
    expect(assignNumbers([], ['3_Markets.pdf', 'Session 8.pdf'])).toEqual([3, 4])
    expect(assignNumbers([1], ['2026 Entrepreneurship.pdf'])).toEqual([2])
    expect(assignNumbers([], ['2026-03-01 Markets.pdf', '03.11.2025 Risk.pdf'])).toEqual([1, 2])
    expect(assignNumbers([1, 2], ['02 Effectuation v2.pdf', 'Guest.pdf'])).toEqual([3, 4])

    const facts = [
      { concept: 'Growth phases', text: 'Greiner names five phases.', slide: 9, items: 5 },
      {
        concept: 'Creativity',
        text: 'Creativity ends in a crisis of leadership.',
        slide: 9,
        items: 0,
      },
      { concept: 'Growth phases', text: 'Greiner has five phases.', slide: 12, items: 5 },
      { concept: 'IPO', text: 'An IPO sells shares on a stock market.', slide: 14, items: 0 },
    ]
    const id = (i: number) => `F${i + 1}`
    const map = fromGroups(
      facts,
      {
        title: 'Growth',
        topics: [
          { name: 'Phases', concepts: [{ name: 'Greiner growth phases', facts: ['F1', 'F2'] }] },
          { name: 'Exit', concepts: [{ name: 'IPO', facts: ['F4'] }] },
        ],
        repeats: ['F3'],
      },
      id,
    )
    expect(map).toEqual({
      title: 'Growth',
      topics: [
        {
          name: 'Phases',
          concepts: [
            {
              name: 'Greiner growth phases',
              facts: [
                { text: 'Greiner names five phases.', slide: 9, items: 5 },
                { text: 'Creativity ends in a crisis of leadership.', slide: 9, items: 0 },
              ],
            },
          ],
        },
        {
          name: 'Exit',
          concepts: [
            {
              name: 'IPO',
              facts: [{ text: 'An IPO sells shares on a stock market.', slide: 14, items: 0 }],
            },
          ],
        },
      ],
    })

    const rescued = fromGroups(
      facts,
      {
        title: 'Growth',
        topics: [
          { name: 'Phases', concepts: [{ name: 'growth phases', facts: ['F1', 'F1', 'F9'] }] },
        ],
        repeats: [],
      },
      id,
    )
    expect(rescued.topics[0]!.concepts.map((c) => [c.name, c.facts.map((f) => f.slide)])).toEqual([
      ['growth phases', [9, 12]],
      ['Creativity', [9]],
      ['IPO', [14]],
    ])
  })
})

describe('mergeNearDuplicateFacts', () => {
  it('merges near-identical facts within a concept and preserves exam/worth metadata', () => {
    const merged = mergeNearDuplicateFacts([
      {
        name: 'Financing',
        concepts: [
          {
            id: 'bank-loans',
            name: 'Bank loans',
            slides: [4, 7],
            facts: [
              {
                text: 'Bank loans usually require no ownership stake in the venture, helping founders retain control.',
                slide: 4,
                kind: 'definition',
                worth: 2.1,
                exam: { question: 'Why choose bank loans?', papers: 1, fromSlides: false },
              },
              {
                text: 'Bank loans usually require no ownership stake in the venture, helping founders retain control and equity.',
                slide: 7,
                kind: 'definition',
                worth: 2.8,
                items: 0,
                exam: { question: 'Why choose a bank loan?', papers: 3, fromSlides: true },
              },
            ],
          },
          {
            id: 'other',
            name: 'Other',
            slides: [7],
            facts: [
              {
                text: 'Bank loans usually require no ownership stake in the venture, helping founders retain control and equity.',
                slide: 7,
                kind: 'definition',
              },
            ],
          },
        ],
      },
    ])
    const bank = merged[0]!.concepts[0]!
    expect(bank.facts).toHaveLength(1)
    expect(bank.facts[0]).toEqual({
      text: 'Bank loans usually require no ownership stake in the venture, helping founders retain control and equity.',
      slide: 7,
      kind: 'definition',
      worth: 2.8,
      exam: { question: 'Why choose a bank loan?', papers: 3, fromSlides: true },
    })
    expect(bank.slides).toEqual([7])
    expect(merged[0]!.concepts[1]!.facts).toHaveLength(1)
  })

  it('keeps antithetical pairs, different numbers, and negated facts distinct', () => {
    const kept = mergeNearDuplicateFacts([
      {
        name: 'Strategy',
        concepts: [
          {
            id: 'fma',
            name: 'First-mover advantage',
            slides: [10],
            facts: [
              {
                text: 'The Market Leads is the situation where market evolution is fast and technological evolution is slow.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'The Technology Leads is the situation where market evolution is slow and technological evolution is fast.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'Product development strategies combine existing markets with new products.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'Market development strategies combine new markets with existing products.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'U.S. unicorn founders held 485 bachelor degrees in the study.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'U.S. unicorn founders held 236 MBA degrees in the study.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'Patent protection grants exclusive commercial rights over an invention.',
                slide: 10,
                kind: 'definition',
              },
              {
                text: 'Patent protection does not grant exclusive commercial rights without disclosure.',
                slide: 10,
                kind: 'definition',
              },
            ],
          },
        ],
      },
    ])
    expect(kept[0]!.concepts[0]!.facts).toHaveLength(8)
  })

  it('merges near-duplicates before truncating to 12 facts and keeps slide source on off-slide exam merge', () => {
    const settled = settleMap(
      {
        title: 'Financing',
        topics: [
          {
            name: 'Funding',
            concepts: [
              {
                name: 'Loans',
                facts: [
                  {
                    text: 'Bank loans usually require no ownership stake in the venture, letting founders retain full control.',
                    slide: 2,
                    items: 0,
                  },
                  {
                    text: 'Bank loans usually require no ownership stake in the venture, letting founders retain full control today.',
                    slide: 3,
                    items: 0,
                  },
                  ...Array.from({ length: 11 }, (_, i) => ({
                    text: `Distinct loan property number ${i + 10} applies to collateral screening.`,
                    slide: 2,
                    items: 0,
                  })),
                ],
              },
            ],
          },
        ],
      },
      { slides: 5, earlier: new Map(), fallbackTitle: 'Fallback' },
    )
    const facts = settled.topics[0]!.concepts[0]!.facts
    expect(facts).toHaveLength(12)
    expect(facts.at(-1)!.text).toContain('property number 20')

    const examAndSlide = mergeNearDuplicateFacts([
      {
        name: 'Funding',
        concepts: [
          {
            id: 'loans',
            name: 'Loans',
            slides: [1, 4],
            facts: [
              {
                text: 'Bank loans usually require no ownership stake in the venture, helping founders retain full control today.',
                slide: 1,
                kind: 'definition',
                exam: { question: 'Why choose bank loans?', papers: 2, fromSlides: false },
              },
              {
                text: 'Bank loans usually require no ownership stake in the venture, helping founders retain full control.',
                slide: 4,
                kind: 'definition',
              },
            ],
          },
        ],
      },
    ])
    expect(examAndSlide[0]!.concepts[0]!.facts).toHaveLength(1)
    expect(examAndSlide[0]!.concepts[0]!.facts[0]!.slide).toBe(4)
  })
})
