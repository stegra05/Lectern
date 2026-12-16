import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  computeResponseCost,
  cosineSimilarity,
  MeteredLLM,
  readLedgerTotal,
  toStrictJsonSchema,
} from '../src/llm.ts'
import { formatScoreboardMarkdown } from '../src/bench/b5-efficiency.ts'
import { checkCard, dedupExactFronts } from '../src/validate.ts'
import type { PreppedCourse } from '../src/types.ts'

describe('arch-bench core utilities', () => {
  it('computes accurate GPT-6 response costs across all 4 models (standard and long context)', () => {
    // Standard context (<= 272k input)
    expect(computeResponseCost('gpt-6-luna', 200_000, 100_000, 50_000)).toBeCloseTo(
      0.01 + 0.001 + 0.025,
      6,
    )
    expect(computeResponseCost('gpt-6.1-terra', 200_000, 100_000, 50_000)).toBeCloseTo(
      0.1 + 0.005 + 0.25,
      6,
    )
    // Long context (> 272k input) triggers 2x input / 1.5x output on luna & terra
    expect(computeResponseCost('gpt-6-luna', 1_000_000, 500_000, 100_000)).toBeCloseTo(
      0.1 + 0.005 + 0.075,
      6,
    )
    expect(computeResponseCost('gpt-6.1-terra', 1_000_000, 500_000, 100_000)).toBeCloseTo(
      1.0 + 0.025 + 0.75,
      6,
    )
    expect(computeResponseCost('gpt-6.2-sol', 1_000_000, 0, 100_000)).toBeCloseTo(2.0 + 1.0, 6)
    expect(computeResponseCost('gpt-6.3-astra', 100_000, 0, 10_000)).toBeCloseTo(0.8 + 0.4, 6)
  })

  it('enforces strict JSON schema with additionalProperties: false recursively', () => {
    const schema = z.object({
      items: z.array(z.object({ name: z.string(), count: z.number() })),
    })
    const strict = toStrictJsonSchema(schema) as {
      additionalProperties: boolean
      properties: { items: { items: { additionalProperties: boolean; required: string[] } } }
    }
    expect(strict.additionalProperties).toBe(false)
    expect(strict.properties.items.items.additionalProperties).toBe(false)
    expect(strict.properties.items.items.required).toEqual(['name', 'count'])
  })

  it('refuses API calls immediately when global cap is already reached', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arch-bench-'))
    try {
      const ledger = join(dir, 'ledger.jsonl')
      const llm = new MeteredLLM({
        runId: 'test',
        arch: 'test',
        apiKey: 'fake',
        ledgerPath: ledger,
        globalCapUsd: 0,
      })
      await expect(
        llm.completeJson(
          { model: 'gpt-6-luna', tag: 'x', system: 's', prompt: 'p' },
          z.object({ ok: z.boolean() }),
        ),
      ).rejects.toThrow('Global spend cap reached')
      expect(await readLedgerTotal(ledger)).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('validates cards against Lectern rules and deduplicates exact fronts', () => {
    const course: PreppedCourse = {
      id: 'test',
      language: 'en',
      totalSlides: 2,
      exams: [],
      lectures: [
        {
          number: 1,
          file: '01.pdf',
          titleHint: 'Intro',
          slides: [
            { slide: 1, lines: ['Risk is calculable uncertainty'], text: 'Risk is calculable uncertainty', lowText: false, pngPath: '' },
            { slide: 2, lines: ['Effectuation uses means'], text: 'Effectuation uses means', lowText: false, pngPath: '' },
          ],
        },
      ],
    }
    const counter = new Map<string, number>()
    const ok = checkCard(
      {
        lecture: 1,
        concept: 'Risk',
        slide: 1,
        role: 'definition',
        front: 'What is Knightian risk?',
        answers: ['An outcome with ==known or calculable probabilities==.'],
      },
      course,
      'Intro',
      counter,
    )
    expect(ok.ok).toBe(true)
    expect(ok.exported?.question).toBe('What is Knightian risk?')

    const bad = checkCard(
      {
        lecture: 1,
        concept: 'Risk',
        slide: 1,
        role: 'definition',
        front: 'Is risk calculable?',
        answers: ['Yes.'],
      },
      course,
      'Intro',
      counter,
    )
    expect(bad.ok).toBe(false)

    const dup = dedupExactFronts([ok.exported!, { ...ok.exported!, id: '01-risk-definition-2' }])
    expect(dup.kept).toHaveLength(1)
    expect(dup.dropped).toHaveLength(1)
  })

  it('computes cosine similarity and formats B5 scoreboard markdown cleanly', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6)
    const md = formatScoreboardMarkdown([
      {
        label: 'arch-a',
        runDir: '/tmp/a',
        arch: 'arch-a-four-pass',
        course: 'ent',
        goal: 'top',
        cards: 650,
        costUsd: 0.35,
        minutes: 3.2,
        calls: 280,
        outputTokens: 150000,
      },
    ])
    expect(md).toContain('| arch-a | ent | top | 650 | $0.35 | 3.2m | 280 |')
  })
})
