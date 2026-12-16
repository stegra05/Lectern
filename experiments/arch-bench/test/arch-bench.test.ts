import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runArchD } from '../src/archs/arch-d-hybrid.ts'
import { formatAggregatedScoreboardMarkdown, formatScoreboardMarkdown } from '../src/bench/b5-efficiency.ts'
import { resolveArchConfig, runMatrix, type MatrixSpec } from '../src/bench/matrix.ts'
import {
  computeResponseCost,
  cosineSimilarity,
  MeteredLLM,
  ModelRegistry,
  readLedgerTotal,
  toStrictJsonSchema,
} from '../src/llm.ts'
import { formatModelCombo, parseRoleModelsFlag } from '../src/models.ts'
import { localBowEmbed } from '../src/providers.ts'
import type { PreppedCourse } from '../src/types.ts'
import { checkCard, dedupExactFronts } from '../src/validate.ts'

// 1x1 transparent PNG base64
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

async function makeTempCourse(dir: string): Promise<PreppedCourse> {
  const pngPath = join(dir, 'slide.png')
  await writeFile(pngPath, Buffer.from(TINY_PNG_BASE64, 'base64'))
  return {
    id: 'ent-mini',
    language: 'en',
    totalSlides: 6,
    exams: [
      {
        file: '01_Exam.pdf',
        name: '01_Exam',
        pages: [
          {
            page: 1,
            lines: ['1. Contrast causation and effectuation in venture creation.'],
            text: '1. Contrast causation and effectuation in venture creation.',
            hasVisual: false,
            pngPath: null,
          },
        ],
      },
    ],
    lectures: [
      {
        number: 1,
        file: '01.pdf',
        titleHint: 'Foundations of Entrepreneurship',
        slides: [
          { slide: 1, lines: ['Knightian Risk'], text: 'Knightian risk is measurable uncertainty', lowText: false, pngPath },
          { slide: 2, lines: ['Effectuation'], text: 'Effectuation starts with means who I am', lowText: true, pngPath },
          { slide: 3, lines: ['Causation'], text: 'Causation starts with a predetermined goal', lowText: false, pngPath },
          { slide: 4, lines: ['Affordable Loss'], text: 'Invest only what you can afford to lose', lowText: false, pngPath },
          { slide: 5, lines: ['Crazy Quilt'], text: 'Self-selecting stakeholders pre-commit resources', lowText: true, pngPath },
          { slide: 6, lines: ['Lemonade'], text: 'Leverage surprises instead of avoiding them', lowText: false, pngPath },
        ],
      },
    ],
  }
}

describe('arch-bench core utilities', () => {
  it('computes accurate GPT-6, Gemini & Anthropic costs and flags unknown pricing', () => {
    const reg = new ModelRegistry()
    expect(computeResponseCost('gpt-6-luna', 200_000, 100_000, 50_000, reg)).toBeCloseTo(
      0.01 + 0.001 + 0.025,
      6,
    )
    expect(computeResponseCost('gpt-6.1-terra', 200_000, 100_000, 50_000, reg)).toBeCloseTo(
      0.1 + 0.005 + 0.25,
      6,
    )
    expect(computeResponseCost('gpt-6-luna', 1_000_000, 500_000, 100_000, reg)).toBeCloseTo(
      0.1 + 0.005 + 0.075,
      6,
    )
    expect(computeResponseCost('gemini-2.5-flash', 1_000_000, 0, 100_000, reg)).toBeCloseTo(
      0.3 + 0.25,
      6,
    )
    expect(computeResponseCost('gemini-3.5-flash-lite', 1_000_000, 0, 100_000, reg)).toBeCloseTo(
      0.3 + 0.25,
      6,
    )
    expect(computeResponseCost('gemini-3.8-flash', 1_000_000, 0, 100_000, reg)).toBeCloseTo(
      0.75 + 0.375,
      6,
    )
    expect(computeResponseCost('gemini-4-hydrogen', 1_000_000, 0, 100_000, reg)).toBeCloseTo(
      1.5 + 0.75,
      6,
    )
    expect(computeResponseCost('claude-sonnet-4-5', 1_000_000, 500_000, 100_000, reg)).toBeCloseTo(
      1.5 + 0.15 + 1.5,
      6,
    )
    const unknown = reg.computeCost(reg.resolve('openrouter:some/unlisted-model'), 10_000, 0, 1_000)
    expect(unknown.priceUnknown).toBe(true)
    expect(unknown.costUsd).toBe(0)
  })

  it('resolves provider prefixes, custom YAML models, and role flags cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arch-bench-reg-'))
    try {
      const yamlPath = join(dir, 'models.yaml')
      await writeFile(
        yamlPath,
        [
          'models:',
          '  - id: my-qwen',
          '    provider: openrouter',
          '    apiModel: qwen/qwen3-32b',
          '    price: { input: 0.2, cachedInput: 0.05, output: 0.6 }',
          '    supportsVision: false',
        ].join('\n'),
      )
      const reg = new ModelRegistry()
      await reg.loadFile(yamlPath)

      const custom = reg.resolve('my-qwen')
      expect(custom.provider).toBe('openrouter')
      expect(custom.apiModel).toBe('qwen/qwen3-32b')
      expect(custom.supportsVision).toBe(false)

      expect(reg.resolve('gemini:gemini-2.5-pro').provider).toBe('gemini')
      expect(reg.resolve('claude-haiku-4-5').provider).toBe('anthropic')

      const roles = parseRoleModelsFlag('index=gemini:gemini-2.5-flash,writer=claude-sonnet-4-5,embed=local:bow')
      expect(roles).toEqual({
        index: 'gemini:gemini-2.5-flash',
        writer: 'claude-sonnet-4-5',
        embed: 'local:bow',
      })
      expect(formatModelCombo({ index: 'gpt-6-luna', writer: 'gpt-6-luna' })).toBe('gpt-6-luna')
      expect(formatModelCombo({ index: 'gemini:gemini-2.5-flash', writer: 'claude-sonnet-4-5' })).toContain(
        'index:gemini-2.5-flash',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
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
          { model: 'fake:default', tag: 'x', system: 's', prompt: 'p' },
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

  it('dispatches JSON & tools across mocked Gemini, Anthropic & OpenRouter fetch transports', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arch-bench-prov-'))
    try {
      const seenUrls: string[] = []
      let sawGeminiThinkingLevel: unknown = null
      const fakeFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        seenUrls.push(url)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>

        if (url.includes('generativelanguage.googleapis.com')) {
          if ('tools' in body) {
            return new Response(
              JSON.stringify({
                candidates: [
                  { content: { parts: [{ functionCall: { name: 'ping', args: { x: 7 } } }] } },
                ],
                usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 200, candidatesTokenCount: 50 },
              }),
              { status: 200 },
            )
          }
          const genCfg = body.generationConfig as { thinkingConfig?: { thinkingLevel?: string } } | undefined
          sawGeminiThinkingLevel = genCfg?.thinkingConfig?.thinkingLevel ?? null
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: 'gemini-ok' }) }] } }],
              usageMetadata: {
                promptTokenCount: 2000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
                thoughtsTokenCount: 40,
              },
            }),
            { status: 200 },
          )
        }

        if (url.includes('api.anthropic.com')) {
          if (Array.isArray(body.tools) && body.tools.length === 1 && (body.tools[0] as { name: string }).name === 'submit_json') {
            return new Response(
              JSON.stringify({
                content: [{ type: 'tool_use', id: 'tu1', name: 'submit_json', input: { answer: 'claude-ok' } }],
                usage: { input_tokens: 500, cache_read_input_tokens: 500, output_tokens: 100 },
              }),
              { status: 200 },
            )
          }
          return new Response(
            JSON.stringify({
              content: [{ type: 'tool_use', id: 'tu2', name: 'ping', input: { x: 9 } }],
              usage: { input_tokens: 400, cache_read_input_tokens: 0, output_tokens: 40 },
            }),
            { status: 200 },
          )
        }

        if (url.includes('openrouter.ai')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '```json\n{"answer":"or-ok"}\n```' } }],
              usage: { prompt_tokens: 300, completion_tokens: 20 },
            }),
            { status: 200 },
          )
        }

        return new Response('not found', { status: 404 })
      }

      const ledger = join(dir, 'ledger.jsonl')
      const llm = new MeteredLLM({
        runId: 'prov-test',
        arch: 'test',
        apiKey: 'test-key',
        ledgerPath: ledger,
        fetchImpl: fakeFetch,
      })

      const schema = z.object({ answer: z.string() })
      const img = { label: 's1', pngBase64: TINY_PNG_BASE64, detail: 'low' as const }

      const gRes = await llm.completeJson(
        { model: 'gemini:gemini-3.8-flash', tag: 'g1', system: 'sys', prompt: 'hi', effort: 'low', images: [img] },
        schema,
      )
      expect(gRes.answer).toBe('gemini-ok')
      expect(sawGeminiThinkingLevel).toBe('low')
      expect(llm.snapshotEffort().outputTokens).toBe(140)

      const cRes = await llm.completeJson(
        {
          model: 'anthropic:claude-sonnet-4-5',
          tag: 'a1',
          system: 'sys',
          cachedPrefix: 'pref',
          prompt: 'hi',
          images: [img],
        },
        schema,
      )
      expect(cRes.answer).toBe('claude-ok')

      const orRes = await llm.completeJson(
        { model: 'openrouter:qwen/qwen-2.5-72b-instruct', tag: 'or1', system: 'sys', prompt: 'hi' },
        schema,
      )
      expect(orRes.answer).toBe('or-ok')

      const gTools = await llm.completeTools({
        model: 'gemini:gemini-2.5-flash',
        tag: 'gt',
        system: 'sys',
        messages: [{ role: 'user', text: 'call ping' }],
        tools: [
          {
            name: 'ping',
            description: 'ping tool',
            parameters: { type: 'object', properties: { x: { type: 'number' } } },
          },
        ],
      })
      expect(gTools.toolCalls[0]).toMatchObject({ name: 'ping', argumentsJson: '{"x":7}' })

      const aTools = await llm.completeTools({
        model: 'anthropic:claude-haiku-4-5',
        tag: 'at',
        system: 'sys',
        messages: [{ role: 'user', text: 'call ping' }],
        tools: [
          {
            name: 'ping',
            description: 'ping tool',
            parameters: { type: 'object', properties: { x: { type: 'number' } } },
          },
        ],
      })
      expect(aTools.toolCalls[0]).toMatchObject({ name: 'ping', argumentsJson: '{"x":9}' })
      expect(seenUrls.some((u) => u.includes('generativelanguage.googleapis.com'))).toBe(true)
      expect(seenUrls.some((u) => u.includes('api.anthropic.com'))).toBe(true)
      expect(seenUrls.some((u) => u.includes('openrouter.ai'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('computes meaningful local:bow cosine similarities and aggregated Scoreboard Mean +- SD', () => {
    const v1 = localBowEmbed('effectuation means bird in hand affordable loss')
    const v2 = localBowEmbed('bird in hand means affordable loss effectuation')
    const v3 = localBowEmbed('relational database normal form third bcnf sql query')
    expect(cosineSimilarity(v1, v2)).toBeGreaterThan(0.75)
    expect(cosineSimilarity(v1, v3)).toBeLessThan(0.2)

    const singleMd = formatScoreboardMarkdown([
      {
        label: 'arch-d',
        runDir: '/tmp/d',
        arch: 'arch-d-hybrid',
        models: 'index:luna, writer:terra',
        course: 'ent',
        goal: 'top',
        cards: 580,
        costUsd: 0.65,
        minutes: 3.1,
        calls: 210,
        outputTokens: 120000,
      },
    ])
    expect(singleMd).toContain('| arch-d | arch-d-hybrid | index:luna, writer:terra | ent | top | 580 | $0.65 |')

    const aggMd = formatAggregatedScoreboardMarkdown([
      {
        label: 'd-r1',
        runDir: '/tmp/r1',
        arch: 'arch-d-hybrid',
        models: 'gpt-6-luna',
        course: 'ent',
        goal: 'good',
        cards: 350,
        costUsd: 0.5,
        minutes: 2.0,
        calls: 150,
        outputTokens: 50000,
        b1EntDev: {
          coverage: 0.52,
          interval: null,
          heldPoints: 100,
          partialPoints: 100,
          noPoints: 21,
          totalPoints: 221,
          recallCoverage: 0.55,
          applyCoverage: 0.1,
          cards: 350,
          answerWordsMean: 12,
          answerWordsP90: 18,
        },
      },
      {
        label: 'd-r2',
        runDir: '/tmp/r2',
        arch: 'arch-d-hybrid',
        models: 'gpt-6-luna',
        course: 'ent',
        goal: 'good',
        cards: 355,
        costUsd: 0.52,
        minutes: 2.1,
        calls: 155,
        outputTokens: 51000,
        b1EntDev: {
          coverage: 0.56,
          interval: null,
          heldPoints: 108,
          partialPoints: 95,
          noPoints: 18,
          totalPoints: 221,
          recallCoverage: 0.58,
          applyCoverage: 0.12,
          cards: 355,
          answerWordsMean: 12,
          answerWordsP90: 18,
        },
      },
    ])
    expect(aggMd).toContain('Aggregated Mean +- SD Across Repeats')
    expect(aggMd).toContain('54.0% +- 2.8pp')
    expect(aggMd).toContain('Highest Exam Coverage')
  })

  it('runs Arch D end-to-end with Turn 2 visual/validator recovery and Arch C with fake tools', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arch-bench-cd-'))
    try {
      const course = await makeTempCourse(dir)
      const ledger = join(dir, 'ledger.jsonl')

      // Custom OpenAI-compatible mock that fails Turn 1 intentionally on card 1 (yes/no) and skips slide 2 [VISUAL],
      // verifying Arch D's inline deterministic gate triggers Turn 2 and recovers it!
      let t2Triggered = false
      const scriptFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: { role: string; content: unknown }[]
        }
        const sys = String(body.messages[0]?.content ?? '')
        const usr = typeof body.messages[1]?.content === 'string'
          ? body.messages[1].content
          : JSON.stringify(body.messages[1]?.content ?? '')

        let out: unknown
        if (sys.includes('extract studyable questions')) {
          out = {
            questions: [
              { number: '1', text: 'Contrast causation and effectuation.', standalone: true, missing_material: '' },
              { number: '2', text: 'Explain Knightian uncertainty vs risk.', standalone: true, missing_material: '' },
            ],
          }
        } else if (sys.includes('visual_slides') || usr.includes('visual_slides')) {
          out = {
            title: 'Foundations of Entrepreneurship',
            skip_slides: [],
            concepts: [
              {
                name: 'Effectuation Principles',
                slides: [1, 2, 3, 4, 5, 6],
                visual_slides: [2, 5],
                importance: 3,
                summary: 'Risk, causation vs effectuation, affordable loss, crazy quilt.',
              },
            ],
          }
        } else if (sys.includes('map past exam question families')) {
          const famIds = [...new Set([...usr.matchAll(/\b(F\d+)\b/g)].map((m) => m[1]!))]
          out = {
            assignments: famIds.map((fid) => ({
              family_id: fid,
              concept_id: 'L1:effectuation-principles',
              lecture: 1,
              new_concept_name: '',
              off_slide: false,
            })),
          }
        } else if (sys.includes('second-turn verification')) {
          t2Triggered = true
          out = {
            cards: [
              {
                concept: 'Knightian Risk',
                slide: 1,
                role: 'definition',
                front: 'What distinguishes Knightian risk from uncertainty?',
                answers: ['==Calculable outcome probabilities== vs unmeasurable future unknowns.'],
                labels: [],
                extra: '',
                code: '',
                is_exam_card: true,
                from_slides: true,
              },
              {
                concept: 'Effectuation Visual Model',
                slide: 2,
                role: 'cloze-list',
                front: 'What three starting means anchor the effectuation diagram?',
                answers: ['who I am', 'what I know', 'whom I know'],
                labels: [],
                extra: '',
                code: '',
                is_exam_card: true,
                from_slides: true,
              },
            ],
            slide_notes: [
              { slide: 1, status: 'covered', reason: 'Repaired card.' },
              { slide: 2, status: 'covered', reason: 'Extracted 3 means from visual diagram.' },
            ],
          }
        } else if (sys.includes('verified concept dossier')) {
          out = {
            cards: [
              // Deliberate invalid yes/no card so Turn 1 inline gate rejects it and triggers Turn 2
              {
                concept: 'Bad Risk Card',
                slide: 1,
                role: 'definition',
                front: 'Is risk measurable uncertainty?',
                answers: ['Yes.'],
                labels: [],
                extra: '',
                code: '',
                is_exam_card: false,
                from_slides: true,
              },
              {
                concept: 'Causation vs Effectuation',
                slide: 3,
                role: 'contrast',
                front: 'How do causation and effectuation differ in starting point?',
                answers: [
                  '==Causation== begins with a predetermined goal.',
                  '==Effectuation== begins with available means.',
                ],
                labels: ['Causation', 'Effectuation'],
                extra: '',
                code: '',
                is_exam_card: true,
                from_slides: true,
              },
              {
                concept: 'Affordable Loss',
                slide: 4,
                role: 'why',
                front: 'Why do effectuators commit only affordable loss?',
                answers: ['To limit downside failure while exploring uncertain opportunities.'],
                labels: [],
                extra: '',
                code: '',
                is_exam_card: false,
                from_slides: true,
              },
              {
                concept: 'Crazy Quilt',
                slide: 5,
                role: 'definition',
                front: 'What is the crazy quilt principle in effectuation?',
                answers: ['Building ventures with ==self-selecting stakeholders== who commit resources early.'],
                labels: [],
                extra: '',
                code: '',
                is_exam_card: false,
                from_slides: true,
              },
            ],
            slide_notes: [
              { slide: 1, status: 'covered', reason: 'Covered risk' },
              { slide: 3, status: 'covered', reason: 'Covered causation' },
              { slide: 4, status: 'covered', reason: 'Covered affordable loss' },
              { slide: 5, status: 'covered', reason: 'Covered crazy quilt' },
            ],
          }
        } else {
          // Gap sweep
          out = {
            cards: [
              {
                concept: 'Lemonade Principle',
                lecture: 1,
                papers: 1,
                slide: 6,
                role: 'definition',
                front: 'What does the lemonade principle advise entrepreneurs to do with surprises?',
                answers: ['==Leverage unexpected events== as new inputs and opportunities.'],
                labels: [],
                extra: '',
                code: '',
              },
            ],
          }
        }

        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(out) } }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200 },
        )
      }

      const llmD = new MeteredLLM({
        runId: 'e2e-d',
        arch: 'arch-d',
        apiKey: 'fake',
        ledgerPath: ledger,
        defaultEmbedModel: 'local:bow',
        fetchImpl: scriptFetch,
      })
      const resD = await runArchD(course, 'good', llmD, {
        indexModel: 'openai-chat:mock-mini',
        mapModel: 'openai-chat:mock-mini',
        writerModel: 'openai-chat:mock-big',
        repairModel: 'openai-chat:mock-big',
        gapModel: 'openai-chat:mock-big',
        examModel: 'openai-chat:mock-mini',
        embedModel: 'local:bow',
      })
      expect(t2Triggered).toBe(true)
      expect(resD.cards.length).toBeGreaterThanOrEqual(4)
      const s2 = resD.artifacts.stage2_summary as { refinedTurn2: number; inlineRejected: number; inlineRecovered: number }
      expect(s2.refinedTurn2).toBe(1)
      expect(s2.inlineRejected).toBe(1)
      expect(s2.inlineRecovered).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('executes a full multi-model Arch D Matrix with repeats: 2, B4-auto, automated B4 judge, and aggregated scoreboard', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arch-bench-matrix-'))
    try {
      const course = await makeTempCourse(dir)
      const spec: MatrixSpec = {
        name: 'test-matrix',
        outputDir: join(dir, 'out'),
        courses: ['ent-mini'],
        goals: ['good'],
        repeats: 2,
        benchmarks: ['b4-auto', 'b4'],
        judgeModel: 'fake:default',
        judgeBatchSize: 10,
        b4SampleSize: 10,
        entries: [
          {
            name: 'hybrid-fake-a',
            arch: 'arch-d',
            model: 'fake:default',
            roles: { embed: 'local:bow' },
          },
          {
            name: 'hybrid-fake-b',
            arch: 'arch-d',
            config: {
              ...resolveArchConfig('arch-d', { model: 'fake:default', roles: { embed: 'local:bow' } }),
              budgetOverfill: 1.1,
            },
          },
        ],
      }

      const res = await runMatrix(spec, new ModelRegistry(), {
        coursesOverride: new Map([['ent-mini', course]]),
      })
      expect(res.rows).toHaveLength(4)
      expect(res.totalRunCostUsd).toBe(0)
      for (const row of res.rows) {
        expect(row.cards).toBeGreaterThanOrEqual(4)
        expect(row.b4Auto?.hardRulePassRate).toBe(1)
        expect(row.b4Judge?.sampled).toBe(row.cards)
      }
      const md = await readFile(res.scoreboardPath, 'utf8')
      expect(md).toContain('hybrid-fake-a-good-r1')
      expect(md).toContain('hybrid-fake-b-good-r2')
      expect(md).toContain('Aggregated Mean +- SD Across Repeats')
      expect(md).toContain('Highest B4 Precision')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
