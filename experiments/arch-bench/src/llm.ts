/** Centralized metered OpenAI client with strict $45 cumulative spend ledger and cap. */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import OpenAI from 'openai'
import PQueue from 'p-queue'
import { z } from 'zod'
import type { EffortStats } from './types.ts'

export const MAIN_EVAL_ROOT = '/Users/stef/Projects/study-tools/lectern/eval-results/arch-bench'
export const DEFAULT_LEDGER_PATH = `${MAIN_EVAL_ROOT}/ledger.jsonl`
export const GLOBAL_CAP_USD = 45.0

export type GptModel = 'gpt-6-luna' | 'gpt-6.1-terra' | 'gpt-6.2-sol' | 'gpt-6.3-astra'
export type EmbeddingModel = 'text-embedding-3-small' | 'text-embedding-3-large'

export interface ModelPrice {
  input: number
  cachedInput: number
  output: number
  longInput?: number
  longOutput?: number
}

export const PRICES: Record<GptModel, ModelPrice> = {
  'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5, longInput: 0.2, longOutput: 0.75 },
  'gpt-6.1-terra': { input: 1.0, cachedInput: 0.05, output: 5.0, longInput: 2.0, longOutput: 7.5 },
  'gpt-6.2-sol': { input: 2.0, cachedInput: 0.1, output: 10.0 },
  'gpt-6.3-astra': { input: 8.0, cachedInput: 0.4, output: 40.0 },
}

export const EMBEDDING_PRICES: Record<EmbeddingModel, number> = {
  'text-embedding-3-small': 0.02,
  'text-embedding-3-large': 0.13,
}

const LONG_FROM = 272_000

export interface LedgerEntry {
  ts: string
  runId: string
  arch: string
  tag: string
  model: string
  kind: 'response' | 'embedding' | 'decision'
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
  latencyMs: number
}

export function computeResponseCost(
  model: GptModel,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
): number {
  const p = PRICES[model]
  const long = inputTokens > LONG_FROM
  const inRate = long && p.longInput ? p.longInput : p.input
  const outRate = long && p.longOutput ? p.longOutput : p.output
  const uncached = Math.max(0, inputTokens - cachedInputTokens)
  return (uncached * inRate + cachedInputTokens * p.cachedInput + outputTokens * outRate) / 1_000_000
}

export async function readLedgerTotal(ledgerPath = DEFAULT_LEDGER_PATH): Promise<number> {
  try {
    const raw = await readFile(ledgerPath, 'utf8')
    let total = 0
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parsed = JSON.parse(trimmed) as { costUsd?: number }
      if (typeof parsed.costUsd === 'number') total += parsed.costUsd
    }
    return total
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw err
  }
}

/** Recursively enforce OpenAI strict json_schema constraints (additionalProperties: false). */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>
  delete raw.$schema
  const patch = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(patch)
      return
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
      obj.additionalProperties = false
      obj.required = Object.keys(obj.properties as Record<string, unknown>)
    }
    for (const value of Object.values(obj)) patch(value)
  }
  patch(raw)
  return raw
}

export interface ImageInput {
  label?: string
  pngBase64: string
  detail?: 'low' | 'high' | 'auto'
}

export interface JsonRequest {
  model: GptModel
  tag: string
  system: string
  /** Cached prefix text (placed before cache breakpoint). */
  cachedPrefix?: string
  /** Prompt text placed after cache breakpoint. */
  prompt: string
  /** Images attached after cachedPrefix (or inside prefix if cachedImages is true). */
  images?: ImageInput[]
  cachedImages?: boolean
  effort?: 'none' | 'low' | 'medium' | 'high'
  maxOutputTokens?: number
}

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ToolLoopTurn {
  input: OpenAI.Responses.ResponseInput
}

export interface MeteredLLMOptions {
  runId: string
  arch: string
  apiKey?: string
  baseURL?: string
  ledgerPath?: string
  globalCapUsd?: number
  runCapUsd?: number
  concurrency?: number
}

export class MeteredLLM {
  readonly client: OpenAI
  readonly runId: string
  readonly arch: string
  readonly ledgerPath: string
  readonly globalCapUsd: number
  readonly runCapUsd: number
  private readonly queue: PQueue
  private ledgerInitPromise: Promise<void> | null = null
  private globalSpent = 0
  private runSpent = 0
  private startedAt = Date.now()
  private stats: EffortStats = {
    calls: 0,
    decisions: 0,
    embeddings: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    minutes: 0,
    costUsd: 0,
  }

  constructor(options: MeteredLLMOptions) {
    this.runId = options.runId
    this.arch = options.arch
    this.ledgerPath = options.ledgerPath ?? DEFAULT_LEDGER_PATH
    this.globalCapUsd = options.globalCapUsd ?? GLOBAL_CAP_USD
    this.runCapUsd = options.runCapUsd ?? 10.0
    this.queue = new PQueue({ concurrency: options.concurrency ?? 6 })
    this.client = new OpenAI({
      apiKey: options.apiKey ?? process.env.OPENAI_API_KEY,
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      maxRetries: 8,
      timeout: 180_000,
    })
  }

  private async ensureInit(): Promise<void> {
    if (!this.ledgerInitPromise) {
      this.ledgerInitPromise = (async () => {
        await mkdir(dirname(this.ledgerPath), { recursive: true })
        this.globalSpent = await readLedgerTotal(this.ledgerPath)
      })()
    }
    await this.ledgerInitPromise
  }

  private checkCaps(): void {
    if (this.globalSpent >= this.globalCapUsd) {
      throw new Error(
        `Global spend cap reached ($${this.globalSpent.toFixed(4)} >= $${this.globalCapUsd.toFixed(2)}). Refusing further API calls.`,
      )
    }
    if (this.runSpent >= this.runCapUsd) {
      throw new Error(
        `Run spend cap reached for ${this.runId} ($${this.runSpent.toFixed(4)} >= $${this.runCapUsd.toFixed(2)}).`,
      )
    }
  }

  private async record(entry: LedgerEntry): Promise<void> {
    this.globalSpent += entry.costUsd
    this.runSpent += entry.costUsd
    this.stats.inputTokens += entry.inputTokens
    this.stats.cachedInputTokens += entry.cachedInputTokens
    this.stats.outputTokens += entry.outputTokens
    this.stats.costUsd += entry.costUsd
    if (entry.kind === 'response') this.stats.calls++
    else if (entry.kind === 'embedding') this.stats.embeddings++
    else if (entry.kind === 'decision') this.stats.decisions++
    await appendFile(this.ledgerPath, `${JSON.stringify(entry)}\n`)
  }

  get spentUsd(): number {
    return this.runSpent
  }

  get totalGlobalUsd(): number {
    return this.globalSpent
  }

  snapshotEffort(): EffortStats {
    return {
      ...this.stats,
      minutes: (Date.now() - this.startedAt) / 60_000,
    }
  }

  /** Structured JSON completion via OpenAI Responses API. */
  async completeJson<S extends z.ZodType>(req: JsonRequest, schema: S): Promise<z.infer<S>> {
    await this.ensureInit()
    const jsonSchema = toStrictJsonSchema(schema)
    return this.queue.add(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        this.checkCaps()
        const content: OpenAI.Responses.ResponseInputContent[] = []
        const imgBlocks = (req.images ?? []).flatMap((img): OpenAI.Responses.ResponseInputContent[] => {
          const out: OpenAI.Responses.ResponseInputContent[] = []
          if (img.label) out.push({ type: 'input_text', text: img.label })
          out.push({
            type: 'input_image',
            image_url: `data:image/png;base64,${img.pngBase64}`,
            detail: img.detail ?? 'auto',
          })
          return out
        })
        if (req.cachedPrefix) {
          content.push({ type: 'input_text', text: req.cachedPrefix })
          if (req.cachedImages && imgBlocks.length > 0) content.push(...imgBlocks)
          const last = content.at(-1)!
          ;(last as unknown as Record<string, unknown>).prompt_cache_breakpoint = { mode: 'explicit' }
          if (!req.cachedImages && imgBlocks.length > 0) content.push(...imgBlocks)
        } else if (imgBlocks.length > 0) {
          content.push(...imgBlocks)
        }
        content.push({ type: 'input_text', text: req.prompt })

        const t0 = performance.now()
        const response = await this.client.responses.create({
          model: req.model,
          instructions: req.system,
          input: [{ role: 'user', content }],
          ...(req.effort ? { reasoning: { effort: req.effort } } : {}),
          text: {
            format: { type: 'json_schema', name: 'reply', schema: jsonSchema, strict: true },
          },
          store: false,
          ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {}),
        })
        const latencyMs = performance.now() - t0

        const inputTokens = response.usage?.input_tokens ?? 0
        const cachedInputTokens = response.usage?.input_tokens_details?.cached_tokens ?? 0
        const outputTokens = response.usage?.output_tokens ?? 0
        const costUsd = computeResponseCost(req.model, inputTokens, cachedInputTokens, outputTokens)
        await this.record({
          ts: new Date().toISOString(),
          runId: this.runId,
          arch: this.arch,
          tag: req.tag,
          model: req.model,
          kind: 'response',
          inputTokens,
          cachedInputTokens,
          outputTokens,
          costUsd,
          latencyMs: Math.round(latencyMs),
        })

        if (response.status !== 'completed') {
          if (attempt === 0) continue
          throw new Error(
            `OpenAI response incomplete (${response.status}): ${response.incomplete_details?.reason ?? response.error?.message ?? 'unknown'}`,
          )
        }
        try {
          const parsed = schema.safeParse(JSON.parse(response.output_text))
          if (parsed.success) return parsed.data
          if (attempt === 1) {
            throw new Error(`Schema validation failed on ${req.tag}: ${z.prettifyError(parsed.error)}`)
          }
        } catch (err) {
          if (attempt === 1) throw err
        }
      }
      throw new Error(`Unreachable retry exit on ${req.tag}`)
    })
  }

  /** Single Responses API turn with function tools (used by Architecture C harness). */
  async completeTools(params: {
    model: GptModel
    tag: string
    system: string
    input: OpenAI.Responses.ResponseInput
    tools: OpenAI.Responses.Tool[]
    effort?: 'none' | 'low' | 'medium' | 'high'
    parallelToolCalls?: boolean
  }): Promise<{ response: OpenAI.Responses.Response; costUsd: number }> {
    await this.ensureInit()
    return this.queue.add(async () => {
      this.checkCaps()
      const t0 = performance.now()
      const response = await this.client.responses.create({
        model: params.model,
        instructions: params.system,
        input: params.input,
        tools: params.tools,
        ...(params.effort ? { reasoning: { effort: params.effort } } : {}),
        parallel_tool_calls: params.parallelToolCalls ?? true,
        store: false,
      })
      const latencyMs = performance.now() - t0
      const inputTokens = response.usage?.input_tokens ?? 0
      const cachedInputTokens = response.usage?.input_tokens_details?.cached_tokens ?? 0
      const outputTokens = response.usage?.output_tokens ?? 0
      const costUsd = computeResponseCost(params.model, inputTokens, cachedInputTokens, outputTokens)
      await this.record({
        ts: new Date().toISOString(),
        runId: this.runId,
        arch: this.arch,
        tag: params.tag,
        model: params.model,
        kind: 'response',
        inputTokens,
        cachedInputTokens,
        outputTokens,
        costUsd,
        latencyMs: Math.round(latencyMs),
      })
      return { response, costUsd }
    })
  }

  /** Batched embeddings via text-embedding-3-small / large. */
  async embed(
    texts: string[],
    tag = 'embed',
    model: EmbeddingModel = 'text-embedding-3-small',
  ): Promise<number[][]> {
    await this.ensureInit()
    if (texts.length === 0) return []
    const vectors: number[][] = []
    const BATCH = 256
    for (let start = 0; start < texts.length; start += BATCH) {
      const slice = texts.slice(start, start + BATCH).map((t) => t.trim() || ' ')
      const batchVectors = await this.queue.add(async () => {
        this.checkCaps()
        const t0 = performance.now()
        const res = await this.client.embeddings.create({ model, input: slice })
        const latencyMs = performance.now() - t0
        const inputTokens = res.usage?.prompt_tokens ?? 0
        const costUsd = (inputTokens * EMBEDDING_PRICES[model]) / 1_000_000
        await this.record({
          ts: new Date().toISOString(),
          runId: this.runId,
          arch: this.arch,
          tag,
          model,
          kind: 'embedding',
          inputTokens,
          cachedInputTokens: 0,
          outputTokens: 0,
          costUsd,
          latencyMs: Math.round(latencyMs),
        })
        return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding)
      })
      vectors.push(...batchVectors)
    }
    return vectors
  }

  /** OpenAI Decisions API predicate check on gpt-6-luna (for targeted verification). */
  async decidePredicates(params: {
    tag: string
    context: string
    images?: ImageInput[]
    statements: string[]
  }): Promise<number[]> {
    await this.ensureInit()
    if (params.statements.length === 0) return []
    return this.queue.add(async () => {
      this.checkCaps()
      const content: OpenAI.Decisions.DecisionInputPart[] = [
        { type: 'input_text', text: params.context },
        ...(params.images ?? []).flatMap((img): OpenAI.Decisions.DecisionInputPart[] => [
          ...(img.label ? [{ type: 'input_text' as const, text: img.label }] : []),
          {
            type: 'input_image' as const,
            image_url: `data:image/png;base64,${img.pngBase64}`,
            detail: img.detail ?? 'auto',
          },
        ]),
      ]
      const t0 = performance.now()
      const decision = await this.client.decisions.create({
        model: 'gpt-6-luna',
        input: [{ role: 'user', content }],
        questions: params.statements.map((statement) => ({
          type: 'predicate' as const,
          instructions: statement,
        })),
      })
      const latencyMs = performance.now() - t0
      const inputTokens = decision.usage.input_tokens
      const cachedInputTokens = decision.usage.input_tokens_details.cached_tokens
      const costUsd = (inputTokens * PRICES['gpt-6-luna'].input) / 1_000_000
      await this.record({
        ts: new Date().toISOString(),
        runId: this.runId,
        arch: this.arch,
        tag: params.tag,
        model: 'gpt-6-luna',
        kind: 'decision',
        inputTokens,
        cachedInputTokens,
        outputTokens: 0,
        costUsd,
        latencyMs: Math.round(latencyMs),
      })
      return decision.answers.map((a) => (a.type === 'predicate' ? a.probability : 0))
    })
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    na += x * x
    nb += y * y
  }
  const den = Math.sqrt(na * nb)
  return den === 0 ? 0 : dot / den
}
