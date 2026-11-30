import { describe, expect, it } from 'vitest'
import { findClashes } from '../src/cards/model.ts'
import type { Role } from '../src/cards/roles.ts'
import { validateDraft } from '../src/cards/validate.ts'
import { CAP_FLOOR_USD, CAP_MULTIPLE, estimate, shownEuros } from '../src/cost.ts'
import type { Concept, Topic } from '../src/course.ts'
import type { FactKind } from '../src/decide.ts'
import { budget, plan } from '../src/plan.ts'
import { CONCEPT as preset } from '../src/presets.ts'
import { slotsFromForm } from '../src/writer.ts'

const concept = (name: string, kinds: FactKind[], extra: Partial<Concept> = {}): Concept => ({
  id: name,
  name,
  slides: [2],
  facts: kinds.map((kind, i) => ({ text: `${name} fact ${i + 1}`, slide: 2, kind })),
  ...extra,
})
const topics = (...concepts: Concept[]): Topic[] => [{ name: 'T', concepts }]
const shape = (r: ReturnType<typeof plan>[number]) =>
  r.slots.map((s) => `${s.fact.text}: ${s.role}`)
const worth = (c: Concept, ...values: number[]): Concept => {
  values.forEach((v, i) => (c.facts[i]!.worth = v))
  return c
}

describe('plan & budget', () => {
  const all = () =>
    topics(
      worth(concept('risk', ['definition', 'definition', 'case', 'contrast']), 3, 1.2, 2.4, 2.9),
      worth(concept('loop', ['sequence', 'formula']), 2.6, 0.4),
    )

  it('allocates budget by goal and picks top-worth facts across lectures', () => {
    expect([budget('pass', 4), budget('good', 4), budget('top', 4), budget('top', 356)]).toEqual([
      2, 4, 8, 641,
    ])
    const pass = plan([{ topics: all(), slides: 4 }], 'pass', preset)[0]!
    expect(shape(pass)).toEqual(['risk fact 1: definition', 'risk fact 4: contrast'])
    expect(pass.beyondGoal.map((c) => c.name)).toEqual(['loop'])
    expect(shape(plan([{ topics: all(), slides: 4 }], 'good', preset)[0]!)).toEqual([
      'risk fact 1: definition',
      'risk fact 3: case',
      'risk fact 4: contrast',
      'loop fact 1: chain',
    ])
    expect(plan([{ topics: all(), slides: 4 }], 'top', preset)[0]!.slots).toHaveLength(6)

    const thin = topics(worth(concept('a', ['definition', 'definition']), 1, 1))
    const dense = topics(worth(concept('b', ['definition', 'definition', 'definition']), 3, 3, 3))
    const [first, second] = plan(
      [
        { topics: thin, slides: 4 },
        { topics: dense, slides: 4 },
      ],
      'pass',
      preset,
    )
    expect(first!.slots).toHaveLength(1)
    expect(second!.slots).toHaveLength(3)

    const even = topics(
      concept('a', ['definition', 'definition']),
      worth(concept('b', ['definition']), 1),
      worth(concept('c', ['definition']), 2.5),
    )
    expect(shape(plan([{ topics: even, slides: 4 }], 'pass', preset)[0]!)).toEqual([
      'a fact 1: definition',
      'c fact 1: definition',
    ])
  })

  it('maps fact kinds, list lengths, causes, and recurring/exam concepts', () => {
    const kinds: FactKind[] = [
      'definition',
      'contrast',
      'list',
      'sequence',
      'formula',
      'code',
      'case',
      'diagram',
      'cause',
    ]
    expect(
      plan(
        [{ topics: topics(...kinds.map((k) => concept(k, [k]))), slides: 9 }],
        'good',
        preset,
      )[0]!.slots.map((s) => s.role),
    ).toEqual([
      'definition',
      'contrast',
      'cloze-list',
      'chain',
      'formula',
      'code',
      'case',
      'diagram',
      'why',
    ])

    const lists = concept('exit', ['list', 'list', 'list'])
    lists.facts[0]!.items = 2
    lists.facts[1]!.items = 5
    expect(
      plan([{ topics: topics(lists), slides: 4 }], 'top', preset)[0]!.slots.map((s) => s.role),
    ).toEqual(['name-two', 'cloze-list', 'cloze-list'])

    const again = worth(
      concept('risk', ['definition', 'definition', 'case'], { since: 1 }),
      1,
      3,
      2,
    )
    expect(shape(plan([{ topics: topics(again), slides: 4 }], 'top', preset)[0]!)).toEqual([
      'risk fact 2: definition',
    ])

    const full = [worth(concept('a', ['case', 'case', 'case', 'case']), 3, 3, 3, 3)]
    const r = plan(
      [{ topics: topics(concept('risk', ['definition'], { since: 1 }), ...full), slides: 4 }],
      'pass',
      preset,
    )[0]!
    expect(shape(r)).toContain('risk fact 1: definition')
    expect(r.beyondGoal).toEqual([])

    const examAgain = concept('risk', ['definition', 'definition', 'case'], { since: 1 })
    examAgain.facts[0]!.exam = { papers: 2, question: 'Q?', fromSlides: true }
    examAgain.facts[1]!.exam = { papers: 5, question: 'Q?', fromSlides: true }
    examAgain.facts[2]!.worth = 3
    expect(
      shape(
        plan(
          [{ topics: topics(worth(concept('a', ['case', 'case']), 3, 3), examAgain), slides: 2 }],
          'good',
          preset,
        )[0]!,
      ),
    ).toEqual(['a fact 1: case', 'risk fact 1: definition', 'risk fact 2: definition'])
  })
})

describe('clashes, cost estimate, and preset', () => {
  it('detects exact wording clashes while distinguishing reversed questions', () => {
    const existing = [{ id: 'a', text: 'Knight (1921): what is risk?' }]
    expect(findClashes(existing, [{ id: 'b', text: 'Knight (1921) - what is RISK?' }])).toEqual({
      same: [['b', 'a']],
    })
    expect(
      findClashes(
        [{ id: 'a', text: 'How does price affect demand?' }],
        [{ id: 'b', text: 'How does demand affect price?' }],
      ),
    ).toEqual({ same: [] })
    expect(
      findClashes([...existing, { id: 'a2', text: 'Knight (1921): what is risk?' }], []),
    ).toEqual({ same: [] })
  })

  it('scales cost estimate by goal, respects cap floor, and rounds euros up', () => {
    const prices = {
      model: { input: 0.1, cachedInput: 0.01, output: 0.5, fast: 2 },
      decisions: { input: 0.1 },
    }
    const decks = Array.from({ length: 11 }, () => ({ chars: 12_800, slides: 32, images: 2 }))
    const [pass, good, top] = (['pass', 'good', 'top'] as const).map((g) =>
      estimate(decks, g, prices),
    )
    expect(good).toMatchObject({ lectures: 11, slides: 352, cards: 352 })
    expect([pass!.cards, top!.cards]).toEqual([176, 638])
    expect(pass!.costUsd).toBeLessThan(good!.costUsd)
    expect(good!.costUsd).toBeLessThan(top!.costUsd)
    expect(good!.costUsd).toBeGreaterThan(0.05)
    expect(good!.costUsd).toBeLessThan(0.5)
    const big = estimate(decks, 'top', {
      ...prices,
      model: { input: 2, cachedInput: 0.2, output: 10, fast: 2 },
    })
    expect(big.capUsd).toBeCloseTo(CAP_MULTIPLE * big.costUsd)
    expect(estimate(decks.slice(0, 1), 'pass', prices).capUsd).toBe(CAP_FLOOR_USD)
    expect([0, 0.02, 0.19, 0.25, 0.6, 0.7, 0.75, 1.3, 4].map(shownEuros)).toEqual([
      0, 0.05, 0.2, 0.25, 0.6, 0.7, 0.7, 1.5, 4,
    ])
    const one = estimate(decks.slice(0, 1), 'top', prices)
    expect(one.costEur).toBe(0.05)
  })

  it('validates all preset examples and covers all fact kinds', () => {
    const source = { slides: [1], slideText: () => '', seenAsImage: () => true }
    for (const [role, values] of Object.entries(preset.examples)) {
      expect(
        validateDraft(
          { concept: 'example', role, slide: 1, ...slotsFromForm(role as Role, values) },
          source,
        ),
        role,
      ).toEqual([])
    }
    expect(Object.values(preset.plan).every((roles) => roles.length > 0)).toBe(true)
  })
})
