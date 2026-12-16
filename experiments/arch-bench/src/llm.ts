/** Centralized metered multi-provider client with cumulative spend ledger and cap. */

import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import OpenAI from 'openai'
import PQueue from 'p-queue'
import { z } from 'zod'
import {
  BUILTIN_MODELS,
  formatModelCombo,
  ModelRegistry,
  type EmbedModelSpec,
  type ModelPrice,
  type ModelSpec,
  type RoleModels,
} from './models.ts'
import {
  callAnthropicJson,
  callAnthropicTools,
  callEmbed,
  callFakeJson,
  callFakeTools,
  callGeminiJson,
  callGeminiTools,
  callOpenAIChatJson,
  callOpenAIChatTools,
  callOpenAIResponsesJson,
  callOpenAIResponsesTools,
  extractJsonText,
  toStrictJsonSchema,
  type FetchLike,
  type ImageInput,
  type UnifiedJsonRequest,
  type UnifiedJsonResult,
  type UnifiedMessage,
  type UnifiedToolCall,
  type UnifiedToolSpec,
  type UnifiedToolTurnResult,
  type UnifiedTurnUsage,
} from './providers.ts'
import type { EffortStats } from './types.ts'

export {
  formatModelCombo,
  ModelRegistry,
  toStrictJsonSchema,
  type EmbedModelSpec,
  type FetchLike,
  type ImageInput,
  type ModelPrice,
  type ModelSpec,
  type RoleModels,
  type UnifiedMessage,
  type UnifiedToolCall,
  type UnifiedToolSpec,
  type UnifiedToolTurnResult,
  type UnifiedTurnUsage,
}

export const MAIN_EVAL_ROOT = '/Users/stef/Projects/study-tools/lectern/eval-results/arch-bench'
export const DEFAULT_LEDGER_PATH = `${MAIN_EVAL_ROOT}/ledger.jsonl`
export const GLOBAL_CAP_USD = 45.0

export type GptModel = 'gpt-6-luna' | 'gpt-6.1-terra' | 'gpt-6.2-sol' | 'gpt-6.3-astra'
export type EmbeddingModel = 'text-embedding-3-small' | 'text-embedding-3-large'

export const PRICES: Record<GptModel, ModelPrice> = {
  'gpt-6-luna': BUILTIN_MODELS['gpt-6-luna']!.price!,
  'gpt-6.1-terra': BUILTIN_MODELS['gpt-6.1-terra']!.price!,
  'gpt-6.2-sol': BUILTIN_MODELS['gpt-6.2-sol']!.price!,
  'gpt-6.3-astra': BUILTIN_MODELS['gpt-6.3-astra']!.price!,
}

export const EMBEDDING_PRICES: Record<EmbeddingModel, number> = {
  'text-embedding-3-small': 0.02,
  'text-embedding-3-large': 0.13,
}

const DEFAULT_REGISTRY = new ModelRegistry()

export interface LedgerEntry {
  ts: string
  runId: string
  arch: string
  tag: string
  provider: string
  model: string
  kind: 'response' | 'embedding' | 'decision'
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
  priceUnknown?: boolean
  latencyMs: number
}

export function computeResponseCost(
  model: string,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
  registry: ModelRegistry = DEFAULT_REGISTRY,
): number {
  const spec = registry.resolve(model)
  return registry.computeCost(spec, inputTokens, cachedInputTokens, outputTokens).costUsd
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

export type JsonRequest = UnifiedJsonRequest

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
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
  registry?: ModelRegistry
  defaultEmbedModel?: string
  fetchImpl?: FetchLike
}

export class MeteredLLM {
  readonly runId: string
  readonly arch: string
  readonly ledgerPath: string
  readonly globalCapUsd: number
  readonly runCapUsd: number
  readonly registry: ModelRegistry
  readonly defaultEmbedModel: string
  private readonly apiKeyOverride?: string
  private readonly baseUrlOverride?: string
  private readonly fetchImpl?: FetchLike
  private openaiClient: OpenAI | null = null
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
    this.registry = options.registry ?? DEFAULT_REGISTRY
    this.defaultEmbedModel = options.defaultEmbedModel ?? 'text-embedding-3-small'
    this.apiKeyOverride = options.apiKey
    this.baseUrlOverride = options.baseURL
    this.fetchImpl = options.fetchImpl
    this.queue = new PQueue({ concurrency: options.concurrency ?? 6 })
  }

  private getOpenAIClient(spec?: ModelSpec | EmbedModelSpec): OpenAI {
    if (spec?.baseUrl && spec.baseUrl !== this.baseUrlOverride) {
      return new OpenAI({
        apiKey: this.apiKeyOverride ?? (spec.apiKeyEnv ? process.env[spec.apiKeyEnv] : undefined) ?? process.env.OPENAI_API_KEY,
        baseURL: spec.baseUrl,
        maxRetries: 8,
        timeout: 180_000,
      })
    }
    if (!this.openaiClient) {
      this.openaiClient = new OpenAI({
        apiKey: this.apiKeyOverride ?? process.env.OPENAI_API_KEY ?? 'missing-key',
        ...(this.baseUrlOverride ? { baseURL: this.baseUrlOverride } : {}),
        maxRetries: 8,
        timeout: 180_000,
      })
    }
    return this.openaiClient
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

  private async dispatchJson(
    spec: ModelSpec,
    req: JsonRequest,
    jsonSchema: Record<string, unknown>,
  ): Promise<UnifiedJsonResult> {
    if (spec.provider === 'fake') {
      return callFakeJson(req, jsonSchema)
    }
    if (spec.provider === 'openai') {
      return callOpenAIResponsesJson({
        client: this.getOpenAIClient(spec),
        spec,
        req,
        jsonSchema,
      })
    }
    if (spec.provider === 'gemini') {
      return callGeminiJson({
        spec,
        req,
        jsonSchema,
        apiKey: this.apiKeyOverride,
        fetchImpl: this.fetchImpl,
      })
    }
    if (spec.provider === 'anthropic') {
      return callAnthropicJson({
        spec,
        req,
        jsonSchema,
        apiKey: this.apiKeyOverride,
        fetchImpl: this.fetchImpl,
      })
    }
    if (spec.provider === 'openai-chat' || spec.provider === 'openrouter' || spec.provider === 'ollama') {
      return callOpenAIChatJson({
        spec,
        req,
        jsonSchema,
        apiKey: this.apiKeyOverride,
        fetchImpl: this.fetchImpl,
      })
    }
    throw new Error(`Unsupported provider "${spec.provider}" for ${spec.id}`)
  }

  /** Structured JSON completion across any configured provider. */
  async completeJson<S extends z.ZodType>(req: JsonRequest, schema: S): Promise<z.infer<S>> {
    await this.ensureInit()
    const spec = this.registry.resolve(req.model)
    const jsonSchema = toStrictJsonSchema(schema)

    return this.queue.add(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        this.checkCaps()
        const t0 = performance.now()
        const res = await this.dispatchJson(spec, req, jsonSchema)
        const latencyMs = performance.now() - t0

        const { inputTokens, cachedInputTokens, outputTokens } = res.usage
        const { costUsd, priceUnknown } = this.registry.computeCost(
          spec,
          inputTokens,
          cachedInputTokens,
          outputTokens,
        )
        await this.record({
          ts: new Date().toISOString(),
          runId: this.runId,
          arch: this.arch,
          tag: req.tag,
          provider: spec.provider,
          model: spec.id,
          kind: 'response',
          inputTokens,
          cachedInputTokens,
          outputTokens,
          costUsd,
          ...(priceUnknown ? { priceUnknown: true } : {}),
          latencyMs: Math.round(latencyMs),
        })

        try {
          const parsed = schema.safeParse(JSON.parse(extractJsonText(res.text)))
          if (parsed.success) return parsed.data
          if (attempt === 1) {
            throw new Error(`Schema validation failed on ${req.tag} (${spec.id}): ${z.prettifyError(parsed.error)}`)
          }
        } catch (err) {
          if (attempt === 1) throw err
        }
      }
      throw new Error(`Unreachable retry exit on ${req.tag}`)
    })
  }

  /** Provider-agnostic multi-turn function tool call (used by Architecture C harness). */
  async completeTools(params: {
    model: string
    tag: string
    system: string
    messages: UnifiedMessage[]
    tools: UnifiedToolSpec[]
    effort?: 'none' | 'low' | 'medium' | 'high'
    parallelToolCalls?: boolean
  }): Promise<UnifiedToolTurnResult & { costUsd: number }> {
    await this.ensureInit()
    const spec = this.registry.resolve(params.model)

    return this.queue.add(async () => {
      this.checkCaps()
      const t0 = performance.now()
      let turn: UnifiedToolTurnResult
      if (spec.provider === 'fake') {
        turn = callFakeTools({ messages: params.messages })
      } else if (spec.provider === 'openai') {
        turn = await callOpenAIResponsesTools({
          client: this.getOpenAIClient(spec),
          spec,
          system: params.system,
          messages: params.messages,
          tools: params.tools,
          effort: params.effort,
          parallelToolCalls: params.parallelToolCalls,
        })
      } else if (spec.provider === 'gemini') {
        turn = await callGeminiTools({
          spec,
          system: params.system,
          messages: params.messages,
          tools: params.tools,
          apiKey: this.apiKeyOverride,
          fetchImpl: this.fetchImpl,
        })
      } else if (spec.provider === 'anthropic') {
        turn = await callAnthropicTools({
          spec,
          system: params.system,
          messages: params.messages,
          tools: params.tools,
          apiKey: this.apiKeyOverride,
          fetchImpl: this.fetchImpl,
        })
      } else {
        turn = await callOpenAIChatTools({
          spec,
          system: params.system,
          messages: params.messages,
          tools: params.tools,
          parallelToolCalls: params.parallelToolCalls,
          apiKey: this.apiKeyOverride,
          fetchImpl: this.fetchImpl,
        })
      }
      const latencyMs = performance.now() - t0

      const { inputTokens, cachedInputTokens, outputTokens } = turn.usage
      const { costUsd, priceUnknown } = this.registry.computeCost(
        spec,
        inputTokens,
        cachedInputTokens,
        outputTokens,
      )
      await this.record({
        ts: new Date().toISOString(),
        runId: this.runId,
        arch: this.arch,
        tag: params.tag,
        provider: spec.provider,
        model: spec.id,
        kind: 'response',
        inputTokens,
        cachedInputTokens,
        outputTokens,
        costUsd,
        ...(priceUnknown ? { priceUnknown: true } : {}),
        latencyMs: Math.round(latencyMs),
      })

      return { ...turn, costUsd }
    })
  }

  /** Batched embeddings across OpenAI, Gemini, Ollama, local BoW, or fake. */
  async embed(
    texts: string[],
    tag = 'embed',
    model?: string,
  ): Promise<number[][]> {
    await this.ensureInit()
    if (texts.length === 0) return []
    const spec = this.registry.resolveEmbed(model ?? this.defaultEmbedModel)
    const vectors: number[][] = []
    const BATCH = spec.provider === 'gemini' ? 100 : 256

    for (let start = 0; start < texts.length; start += BATCH) {
      const slice = texts.slice(start, start + BATCH).map((t) => t.trim() || ' ')
      const batchVectors = await this.queue.add(async () => {
        this.checkCaps()
        const t0 = performance.now()
        const { vectors: vecs, inputTokens } = await callEmbed({
          spec,
          slice,
          openaiClient: spec.provider === 'openai' ? this.getOpenAIClient(spec) : undefined,
          apiKey: this.apiKeyOverride,
          fetchImpl: this.fetchImpl,
        })
        const latencyMs = performance.now() - t0
        const costUsd = (inputTokens * spec.pricePerMillion) / 1_000_000
        await this.record({
          ts: new Date().toISOString(),
          runId: this.runId,
          arch: this.arch,
          tag,
          provider: spec.provider,
          model: spec.id,
          kind: 'embedding',
          inputTokens,
          cachedInputTokens: 0,
          outputTokens: 0,
          costUsd,
          latencyMs: Math.round(latencyMs),
        })
        return vecs
      })
      vectors.push(...batchVectors)
    }
    return vectors
  }

  /** OpenAI Decisions API predicate check on gpt-6-luna (for targeted verification in Arch A). */
  async decidePredicates(params: {
    tag: string
    context: string
    images?: ImageInput[]
    statements: string[]
  }): Promise<number[]> {
    await this.ensureInit()
    if (params.statements.length === 0) return []
    if (!process.env.OPENAI_API_KEY && !this.apiKeyOverride) {
      return params.statements.map(() => 0)
    }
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
      const decision = await this.getOpenAIClient().decisions.create({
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
        provider: 'openai',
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
