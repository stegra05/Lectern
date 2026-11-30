import { describe, expect, it } from 'vitest'
import { estimate, shownEuros } from '../src/cost.ts'
import { plan } from '../src/plan.ts'
import { withoutFurniture } from '../src/build.ts'
import { fromGroups, settleMap } from '../src/tree.ts'

describe('slides, tree, plan & cost', () => {
  it('strips repeated slide furniture while keeping unique lines', () => {
    const out = withoutFurniture([
      ['Course 2026', 'Slide 1 title', '1'],
      ['Course 2026', 'Slide 2 content', '2'],
      ['Course 2026', 'Slide 3 content', '3'],
    ])
    expect(out).toEqual([['Slide 1 title'], ['Slide 2 content'], ['Slide 3 content']])
  })

  it('settles a map, merges duplicate concepts, and preserves course vocabulary', () => {
    const mapped = fromGroups(
      [
        { concept: 'Loss', text: 'Affordable loss limits risk.', slide: 2, items: 0 },
        { concept: 'Loss', text: 'Repeated fact.', slide: 3, items: 0 },
        { concept: 'Orphan', text: 'Unplaced fact.', slide: 4, items: 0 },
      ],
      {
        title: 'Effectuation',
        topics: [{ name: 'Principles', concepts: [{ name: 'Affordable loss', facts: ['F1'] }] }],
        repeats: ['F2'],
      },
      (i) => `F${i + 1}`,
    )
    const settled = settleMap(mapped, {
      slides: 4,
      earlier: new Map([['affordable-loss', { name: 'Affordable Loss', lecture: 1 }]]),
      fallbackTitle: 'Fallback',
    })
    expect(settled.title).toBe('Effectuation')
    expect(settled.topics[0]!.concepts[0]!.since).toBe(1)
    expect(settled.topics[0]!.concepts[0]!.name).toBe('Affordable Loss')
    expect(settled.leftOut.map((l) => l.slide)).toEqual([1, 3])
  })

  it('plans exam answers first, then highest worth within goal budget', () => {
    const res = plan(
      [
        {
          slides: 2,
          topics: [
            {
              name: 'T1',
              concepts: [
                {
                  id: 'c1',
                  name: 'C1',
                  slides: [1],
                  facts: [
                    { text: 'Low worth', slide: 1, worth: 0 },
                    { text: 'Medium worth', slide: 1, worth: 2 },
                    { text: 'List fact', slide: 1, worth: 3, items: 4 },
                  ],
                },
              ],
            },
          ],
        },
      ],
      'pass',
    )
    expect(res[0]!.slots).toHaveLength(1)
    expect(res[0]!.slots[0]!.fact.text).toBe('List fact')
  })

  it('rounds euros up to coarse steps and estimates lecture cost', () => {
    expect(shownEuros(0)).toBe(0)
    expect(shownEuros(0.01)).toBe(0.05)
    expect(shownEuros(0.6)).toBe(0.6)
    const est = estimate([{ chars: 2000, slides: 10, images: 2 }], 'good', {
      model: { input: 0.1, cachedInput: 0.01, output: 0.5, fast: 2 },
    })
    expect(est.cards).toBe(10)
    expect(est.costUsd).toBeGreaterThan(0)
  })
})
