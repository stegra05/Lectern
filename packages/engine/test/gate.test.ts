import { describe, expect, it } from 'vitest'
import { answerLengths, gate, type Build } from '../eval/bench/gate.ts'

const build = (coverage: number, change: Partial<Build> = {}): Build => ({
  coverage,
  cards: 660,
  answerWords: 10,
  answerWordsP90: 20,
  calls: 950,
  outputTokens: 285_000,
  ...change,
})
const old = [0.46, 0.531, 0.49].map((c) => build(c))

describe('gate & answerLengths', () => {
  it('verifies score bar, spread floor, build-count scaling, and invalid inputs', () => {
    const small = gate(
      old,
      [0.5, 0.56, 0.52].map((c) => build(c)),
    )
    expect(small.verdict).toBe('unclear')
    expect(small.difference).toBeCloseTo(0.033, 3)
    expect(small.bar).toBeGreaterThan(0.05)
    expect(
      gate(
        old,
        [0.58, 0.63, 0.6].map((c) => build(c)),
      ).verdict,
    ).toBe('better')
    expect(
      gate(
        old,
        [0.36, 0.41, 0.4].map((c) => build(c)),
      ).verdict,
    ).toBe('worse')

    const flat = [0.5, 0.5].map((c) => build(c))
    const same = gate(flat, flat)
    expect(same).toMatchObject({ verdict: 'unclear', difference: 0 })
    expect(same.bar).toBeGreaterThan(0.1)
    const lucky = gate([build(0.485), build(0.477)], [build(0.552)])
    expect(lucky.difference).toBeCloseTo(0.071, 3)
    expect(lucky.verdict).toBe('unclear')

    const bar = (n: number) =>
      gate(
        Array.from({ length: n }, () => build(0.5)),
        Array.from({ length: n }, () => build(0.5)),
      ).bar
    expect(bar(2)).toBeCloseTo(0.112, 3)
    expect(bar(3)).toBeCloseTo(0.059, 3)
    expect(bar(5)).toBeCloseTo(0.038, 3)

    const three = gate(
      old,
      [0.55, 0.6, 0.57].map((c) => build(c)),
    )
    const one = gate(old, [build(0.573)])
    expect(one.bar).toBeGreaterThan(three.bar)
    expect(three.verdict).toBe('better')
    expect(one.verdict).toBe('unclear')
    expect(() => gate([build(0.4)], [build(0.6)])).toThrow('at least two builds of one side')
    expect(() => gate(old, [])).toThrow('builds of both sides')
  })

  it('enforces all anti-gaming guards and computes answer length stats', () => {
    const fails = (change: Partial<Build>) =>
      gate(
        old,
        [0.6, 0.64, 0.62].map((c) => build(c, change)),
      )
        .guards.filter((g) => !g.holds)
        .map((g) => g.guard)
    expect(fails({ cards: 760 })).toEqual(['cards'])
    expect(fails({ cards: 690 })).toEqual([])
    expect(fails({ answerWords: 14 })).toEqual(['answerWords'])
    expect(fails({ answerWordsP90: 30 })).toEqual(['answerWordsP90'])
    expect(fails({ calls: 1100 })).toEqual(['calls'])
    expect(fails({ outputTokens: 330_000 })).toEqual(['outputTokens'])
    expect(fails({ calls: 1040, outputTokens: 310_000 })).toEqual([])

    expect(
      answerLengths([
        ...Array.from({ length: 9 }, () => 'two words'),
        'a much longer answer of seven words',
      ]),
    ).toEqual({ mean: 2.5, p90: 2 })
    expect(answerLengths([])).toEqual({ mean: 0, p90: 0 })
  })
})
