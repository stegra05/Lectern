import { describe, expect, it } from 'vitest'
import type { Box, Frame, Placed, Rings, RingsInput } from './rings.ts'
import {
  LABEL_MAX,
  LABEL_MIN,
  OUTER,
  PILL_H,
  baseline,
  dotRadius,
  fitRings,
  labelBox,
  layoutRings,
  overlaps,
  placePills,
  placeRings,
  plateBox,
  wrapTitle,
} from './rings.ts'

const measure = (text: string, weight: 400 | 600) => text.length * (weight === 600 ? 7.4 : 6.9)

function lecture(title: string, topics: [string, [string, number][]][]): RingsInput {
  let id = 0
  const ids = topics.map(([, concepts]) => concepts.map(() => `c${id++}`))
  return {
    title,
    topics: topics.map(([name, concepts], t) => ({
      name,
      concepts: concepts.map(([c], i) => ({ id: ids[t]![i]!, name: c })),
    })),
    cards: topics.flatMap(([, concepts], t) =>
      concepts.flatMap(([, n], i) =>
        Array.from({ length: n }, () => ({ concept: { id: ids[t]![i]! } })),
      ),
    ),
  }
}

const effectuation = lecture('Effectuation', [
  [
    'Deciding under uncertainty',
    [
      ['Knight: risk vs uncertainty', 6],
      ['Causation vs effectuation', 9],
    ],
  ],
  [
    'Start with what you have',
    [
      ['Bird in hand', 8],
      ['Affordable loss', 8],
      ['Crazy quilt', 7],
    ],
  ],
  [
    'Shape the future',
    [
      ['Lemonade', 7],
      ['Pilot in the plane', 7],
    ],
  ],
])

const lean = lecture('Lean startup', [
  [
    'Build, measure, learn',
    [
      ['Build-measure-learn loop', 6],
      ['Minimum viable product', 7],
      ['Validated learning', 5],
    ],
  ],
  [
    'Testing assumptions',
    [
      ['Leap-of-faith assumptions', 4],
      ['Value hypothesis', 3],
      ['Growth hypothesis', 3],
      ['Split testing', 4],
    ],
  ],
  [
    'Customer development',
    [
      ['Customer discovery', 5],
      ['Problem interview', 4],
      ['Early adopters', 3],
    ],
  ],
  [
    'Pivot or persevere',
    [
      ['Pivot types', 6],
      ['Innovation accounting', 4],
    ],
  ],
])

const dense = lecture('Who are these entrepreneurs?', [
  [
    'Session context',
    [
      ['Previous session topics', 1],
      ['Alex Krapp case', 1],
    ],
  ],
  [
    'Entrepreneurial intentions',
    [
      ['Entrepreneurial intentions', 2],
      ['Entrepreneurial self-efficacy', 2],
      ['Perceived desirability', 1],
    ],
  ],
  [
    'Richard Branson case',
    [
      ['Mini case: Richard Branson', 6],
      ['Some of Branson’s ventures', 1],
    ],
  ],
  [
    'Entrepreneurial traits and passion',
    [
      ['Entrepreneurs and personal traits', 1],
      ['Entrepreneurial passion', 2],
    ],
  ],
  [
    'Support networks',
    [
      ['Role models', 4],
      ['Moral support network', 3],
      ['Professional support network', 2],
    ],
  ],
  [
    'Education and work experience',
    [
      ['Education and entrepreneurial intentions', 3],
      ['Ex-IBMers’ firm', 1],
      ['Work experience and entrepreneurial intentions', 4],
    ],
  ],
  ['Wrap-up', [['Entrepreneurial intentions recap', 1]]],
])

const huge = lecture('Entrepreneurship in a Digital', [
  [
    'Course introduction and mechanics',
    [
      'Course start',
      'The TUM Advantage',
      'TUM Entrepreneurship Research Institute',
      'Course outline',
      'Course expectations',
      'Textbook',
      'Written exam',
      'Mid-term assignments',
      'Class interaction',
      'Getting in touch',
      'Inputs from practice',
      'Teaching cases',
      'Questions',
      'Starting or joining a firm',
      'Entrepreneurship and its importance',
    ].map((n, i) => [n, i >= 3 && i <= 11 ? 3 : 1]),
  ],
  [
    'Entrepreneurship: definitions and forms',
    [
      ['Who is an entrepreneur?', 2],
      ['Definition of entrepreneurship', 3],
      ['Special forms of entrepreneurship', 3],
      ['Degrees of unicorn founders', 2],
      ['Founder age', 1],
      ['Interpreting averages', 1],
    ],
  ],
  [
    'Entrepreneurship outcomes',
    [
      ['Outcomes', 1],
      ['Most entrepreneurs fail', 3],
      ['Failure is preventable', 3],
      ['Start-up employee earnings', 6],
    ],
  ],
  [
    'The entrepreneur',
    [
      ['The entrepreneur', 1],
      ['Entrepreneurs and personal traits', 4],
      ['Independent entrepreneurs and training', 3],
      ['Entrepreneurs as lone wolves', 3],
      ['Ex-IBMers’ firm', 1],
      ['Entrepreneurs and happiness', 1],
      ['Entrepreneurs and money', 1],
      ['Types of entrepreneurial ventures', 4],
    ],
  ],
  [
    'Entrepreneurship surroundings',
    [
      ['Surroundings', 1],
      ['Start-up funding', 1],
      ['Business degrees', 2],
      ['Investor bias', 2],
      ['Germany and entrepreneurship', 2],
      ['Entrepreneurial location', 3],
    ],
  ],
  ['Wrap-up', [['Entrepreneurship as a process', 4]]],
  [
    'Backup: entrepreneurial psychology',
    [
      'Entrepreneurial psychology',
      'Big Five meta-analysis',
      'Personality traits',
      'The Big Five',
      'Openness to experience',
      'Conscientiousness',
      'Extraversion',
      'Agreeableness',
      'Neuroticism',
      'Big Five tendencies',
      'Motives',
    ].map((n, i) => [n, i === 2 ? 3 : i === 9 ? 2 : i === 10 ? 4 : 1]),
  ],
])

const deg = (a: number) => ((((a * 180) / Math.PI) % 360) + 360) % 360
const gap = (a: number, b: number) => (deg(b) - deg(a) + 360) % 360

function frame(rings: Rings, panel: boolean, w = 1100, h = 720): Frame {
  const right = w - (panel ? 356 : 0)
  const centre = { x: right / 2, y: (38 + h - 68) / 2 }
  const bounds = { left: 8, right: right - 8, top: 86, bottom: h - 68 - 6 }
  return {
    centre,
    k: fitRings(rings, centre, bounds, 1),
    bounds,
    neighbours: [16, right - 56].map((x) => ({
      left: x,
      right: x + 40,
      top: centre.y - 20,
      bottom: centre.y + 20,
    })),
  }
}

function drawn(rings: Rings, f: Frame, placed: Placed, selected?: string) {
  const pills = placed.topics.map((t) => ({
    left: t.x - t.width / 2,
    right: t.x + t.width / 2,
    top: t.y - PILL_H / 2,
    bottom: t.y + PILL_H / 2,
  }))
  const dots = placed.concepts.map((p, i) => ({
    left: p.x - rings.concepts[i]!.r,
    right: p.x + rings.concepts[i]!.r,
    top: p.y - rings.concepts[i]!.r,
    bottom: p.y + rings.concepts[i]!.r,
  }))
  const labels = placed.concepts.flatMap((p, owner) => {
    if (!p.label) return []
    const c = rings.concepts[owner]!
    const b = plateBox(c, p.label.base, p.label.width, c.id === selected)
    return [
      {
        owner,
        box: { left: b.left + p.x, right: b.right + p.x, top: b.top + p.y, bottom: b.bottom + p.y },
      },
    ]
  })
  const d = rings.disc
  return {
    pills,
    dots,
    labels,
    disc: {
      left: f.centre.x - d,
      right: f.centre.x + d,
      top: f.centre.y - d,
      bottom: f.centre.y + d,
    },
    neighbours: f.neighbours.filter((_, i) => placed.neighbours[i]),
  }
}

function expectClean(rings: Rings, f: Frame, placed: Placed, selected?: string) {
  const { pills, dots, labels, disc, neighbours } = drawn(rings, f, placed, selected)
  const reach = (b: Box) =>
    Math.hypot(
      Math.max(b.left - f.centre.x, 0, f.centre.x - b.right),
      Math.max(b.top - f.centre.y, 0, f.centre.y - b.bottom),
    )
  pills.forEach((p, i) => {
    expect(reach(p), 'pill clear of the centre').toBeGreaterThanOrEqual(rings.disc)
    pills.forEach((q, j) => j > i && expect(overlaps(p, q), 'pills overlap').toBe(false))
    dots.forEach((q) => expect(overlaps(p, q), 'pill on a dot').toBe(false))
  })
  for (const { box, owner } of labels) {
    expect(box.left).toBeGreaterThanOrEqual(f.bounds.left)
    expect(box.right).toBeLessThanOrEqual(f.bounds.right)
    expect(box.top).toBeGreaterThanOrEqual(f.bounds.top)
    expect(box.bottom).toBeLessThanOrEqual(f.bounds.bottom)
    expect(overlaps(box, disc), 'label on the centre').toBe(false)
    pills.forEach((p) => expect(overlaps(box, p), 'label on a pill').toBe(false))
    dots.forEach((p, j) => j !== owner && expect(overlaps(box, p), 'label on a dot').toBe(false))
    labels.forEach(
      (o) => o.owner > owner && expect(overlaps(box, o.box), 'labels overlap').toBe(false),
    )
  }
  for (const n of neighbours)
    for (const b of [...pills, ...dots, disc, ...labels.map((l) => l.box)])
      expect(overlaps(n, b), 'neighbour covers something').toBe(false)
  for (const d of dots) {
    expect(d.left).toBeGreaterThanOrEqual(f.bounds.left)
    expect(d.right).toBeLessThanOrEqual(f.bounds.right)
    expect(d.top).toBeGreaterThanOrEqual(f.bounds.top)
    expect(d.bottom).toBeLessThanOrEqual(f.bounds.bottom)
  }
}

describe('layoutRings & wrapTitle', () => {
  it('spaces sectors/concepts, sizes dots, and aligns labels', () => {
    const { concepts } = layoutRings(effectuation, measure)
    expect(
      concepts.map(
        (c, i) => Math.round(gap(c.angle, concepts[(i + 1) % concepts.length]!.angle) * 10) / 10,
      ),
    ).toEqual([43.9, 61.5, 43.9, 43.9, 61.5, 43.9, 61.5])
    const rings = layoutRings(lean, measure)
    for (const [i, t] of rings.topics.entries()) {
      const own = rings.concepts.filter((c) => c.topic === i)
      expect(gap(own[0]!.angle, t.angle)).toBeCloseTo(gap(t.angle, own[own.length - 1]!.angle), 6)
    }
    expect([dotRadius(3), dotRadius(7), dotRadius(0), dotRadius(100)]).toEqual([3.9, 5.5, 3.5, 8])
    for (const c of rings.concepts) {
      const box = labelBox(c, baseline(c.angle), c.width)
      if (Math.cos(c.angle) > 0) expect(box.left).toBeGreaterThan(0)
      if (Math.cos(c.angle) < 0) expect(box.right).toBeLessThan(0)
    }
    expect(baseline(-Math.PI / 2)).toBeCloseTo(-17.3, 1)
    expect(baseline(Math.PI / 2)).toBeCloseTo(11.3, 1)
  })

  it('wraps and ellipsizes titles cleanly', () => {
    expect(wrapTitle('Effectuation', measure)).toEqual({ lines: ['Effectuation'], disc: 58 })
    expect(wrapTitle('Who are these entrepreneurs?', measure)).toEqual({
      lines: ['Who are these', 'entrepreneurs?'],
      disc: 72,
    })
    const long = wrapTitle('A very long lecture title that goes on and on and on', measure)
    expect(long.lines).toHaveLength(2)
    expect(long.lines[1]!.endsWith('…')).toBe(true)
    const word = wrapTitle('Wahrscheinlichkeitsrechnungsgrundlagen', measure)
    expect(word.lines).toHaveLength(1)
    expect(word.lines[0]!.endsWith('…')).toBe(true)
    expect((measure(word.lines[0]!, 600) * 14) / 13).toBeLessThanOrEqual(2 * word.disc)
    const first = wrapTitle('Wahrscheinlichkeitsrechnungsgrundlagen und mehr', measure)
    expect(first.lines[0]!.endsWith('…')).toBe(true)
    expect(first.lines[1]).toBe('und mehr')
  })
})

describe('placeRings & placePills', () => {
  for (const [name, input] of Object.entries({ effectuation, lean, dense, huge })) {
    for (const panel of [true, false]) {
      it(`${name}, panel ${panel ? 'open' : 'closed'}: nothing overlaps, nothing leaves the area`, () => {
        const rings = layoutRings(input, measure)
        const f = frame(rings, panel)
        expectClean(rings, f, placeRings(rings, f))
        const selected = rings.concepts[Math.floor(rings.concepts.length / 3)]!
        const withSel = placeRings(rings, f, { concept: selected.id })
        expect(withSel.concepts.find((c) => c.id === selected.id)!.label).toBeDefined()
        expectClean(rings, f, withSel, selected.id)
      })
    }
    it(`${name}: pills never overlap and stay inside outer ring across zooms`, () => {
      const rings = layoutRings(input, measure)
      for (const k of [0.6, 0.8, 1, 1.4]) {
        const { inner, angles, widths } = placePills(rings, k)
        expect(inner).toBeLessThan(OUTER * k)
        const boxes = angles.map((a, i) => ({
          left: inner * Math.cos(a) - widths[i]! / 2,
          right: inner * Math.cos(a) + widths[i]! / 2,
          top: inner * Math.sin(a) - PILL_H / 2,
          bottom: inner * Math.sin(a) + PILL_H / 2,
        }))
        boxes.forEach((b, i) =>
          boxes.forEach((o, j) => j > i && expect(overlaps(b, o)).toBe(false)),
        )
      }
    })
  }

  it('handles dense zoom, topic selection, label minimums, neighbours, and edge cases', () => {
    const eff = layoutRings(effectuation, measure)
    const effF = frame(eff, true)
    expect(effF.k).toBeGreaterThan(0.9)
    expect(placeRings(eff, effF).concepts.every((c) => c.label)).toBe(true)
    placePills(eff, 1).widths.forEach((w, i) =>
      expect(w).toBeGreaterThan(eff.topics[i]!.width * 0.95),
    )

    const dRings = layoutRings(dense, measure)
    const count = (t: number) => dRings.concepts.filter((c) => c.topic === t).length
    const topic = dRings.topics.reduce((a, _, i) => (count(i) > count(a) ? i : a), 0)
    const own = placeRings(dRings, frame(dRings, true), { topic }).concepts.filter(
      (_, i) => dRings.concepts[i]!.topic === topic,
    )
    expect(own.length).toBeGreaterThan(2)
    expect(own.every((c) => c.label)).toBe(true)
    placeRings(dRings, frame(dRings, true)).concepts.forEach((c, i) => {
      if (c.label)
        expect(c.label.width).toBeGreaterThanOrEqual(Math.min(LABEL_MIN, dRings.concepts[i]!.width))
    })
    const p0 = placeRings(dRings, frame(dRings, true)).concepts[0]!
    expect(
      placeRings(dRings, {
        ...frame(dRings, true),
        neighbours: [{ left: p0.x - 20, right: p0.x + 20, top: p0.y - 20, bottom: p0.y + 20 }],
      }).neighbours,
    ).toEqual([false])

    const hRings = layoutRings(huge, measure)
    const hF = frame(hRings, true)
    const named = (zoom: number) => {
      const { x, y } = hF.centre
      const b = hF.bounds
      return placeRings(hRings, {
        ...hF,
        k: hF.k * zoom,
        bounds: {
          left: x - (x - b.left) * zoom,
          right: x + (b.right - x) * zoom,
          top: y - (y - b.top) * zoom,
          bottom: y + (b.bottom - y) * zoom,
        },
        neighbours: [],
      }).concepts.filter((c) => c.label).length
    }
    expect(named(1)).toBeLessThan(hRings.concepts.length)
    expect(named(1)).toBeGreaterThan(12)
    expect(named(1.6)).toBeGreaterThan(named(1))

    const empty = layoutRings({ title: 'Empty', topics: [], cards: [] }, measure)
    const emptyF = frame(empty, true)
    expect(empty.topics).toEqual([])
    expect(empty.concepts).toEqual([])
    expect(Number.isFinite(empty.disc)).toBe(true)
    expect(Number.isFinite(emptyF.k)).toBe(true)
    expect(placeRings(empty, emptyF).concepts).toEqual([])

    const longName = 'A very long concept name that runs on and on without any end'
    const longRings = layoutRings(lecture('Long', [['Topic', [[longName, 3]]]]), measure)
    expect(longRings.concepts[0]!.width).toBeGreaterThan(LABEL_MAX)
    expect(
      placeRings(longRings, frame(longRings, true)).concepts[0]!.label!.width,
    ).toBeLessThanOrEqual(LABEL_MAX)

    const twins = layoutRings(
      lecture('Twins', [
        ['Overview', [['One', 2]]],
        [
          'Overview',
          [
            ['Two', 2],
            ['Three', 1],
          ],
        ],
      ]),
      measure,
    )
    expect(twins.topics).toHaveLength(2)
    expect(twins.concepts.map((c) => c.topic)).toEqual([0, 1, 1])
    const placedTwins = placeRings(twins, frame(twins, true), { topic: 1 })
    expect(placedTwins.topics).toHaveLength(2)
    expect(placedTwins.concepts.slice(1).every((c) => c.label)).toBe(true)
  })
})

describe('the smallest window with the panel open', () => {
  for (const per of [1, 4, 6, 0]) {
    for (let count = 2; count <= 8; count++) {
      it(`${count} topics of ${per || 'mixed'} concepts: no dot centre lies under a pill`, () => {
        const topics = Array.from({ length: count }, (_, t): [string, [string, number][]] => [
          `Topic number ${t + 1} of the lecture`,
          Array.from({ length: per || (t % 6) + 1 }, (_, c): [string, number] => [
            `Concept ${t + 1}.${c + 1} with a name`,
            1 + ((t + c) % 5),
          ]),
        ])
        const rings = layoutRings(lecture('Small window', topics), measure)
        const f = frame(rings, true, 900, 600)
        const { pills, dots } = drawn(rings, f, placeRings(rings, f))
        for (const d of dots) {
          const x = (d.left + d.right) / 2
          const y = (d.top + d.bottom) / 2
          pills.forEach((p) =>
            expect(x >= p.left && x <= p.right && y >= p.top && y <= p.bottom).toBe(false),
          )
        }
      })
    }
  }
})
