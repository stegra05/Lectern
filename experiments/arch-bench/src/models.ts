/** Universal model catalog, provider resolution, pricing, and role-profile helpers. */

import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

export type ProviderKind =
  | 'openai'
  | 'openai-chat'
  | 'openrouter'
  | 'gemini'
  | 'anthropic'
  | 'ollama'
  | 'fake'

export type EmbedProviderKind = 'openai' | 'gemini' | 'ollama' | 'local' | 'fake'

export interface ModelPrice {
  input: number
  cachedInput: number
  output: number
  longInput?: number
  longOutput?: number
  longFrom?: number
}

export interface ModelSpec {
  id: string
  provider: ProviderKind
  apiModel: string
  baseUrl?: string
  apiKeyEnv?: string
  price: ModelPrice | null
  supportsVision: boolean
  supportsTools: boolean
  supportsReasoningEffort: boolean
  extraHeaders?: Record<string, string>
}

export interface EmbedModelSpec {
  id: string
  provider: EmbedProviderKind
  apiModel: string
  baseUrl?: string
  apiKeyEnv?: string
  pricePerMillion: number
}

export interface RoleModels {
  index?: string
  map?: string
  writer?: string
  repair?: string
  gap?: string
  embed?: string
  judge?: string
}

export const CustomModelEntrySchema = z.object({
  id: z.string().min(1),
  provider: z.enum(['openai', 'openai-chat', 'openrouter', 'gemini', 'anthropic', 'ollama', 'fake']),
  apiModel: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKeyEnv: z.string().optional(),
  price: z
    .object({
      input: z.number(),
      cachedInput: z.number(),
      output: z.number(),
      longInput: z.number().optional(),
      longOutput: z.number().optional(),
      longFrom: z.number().optional(),
    })
    .nullable()
    .optional(),
  supportsVision: z.boolean().optional(),
  supportsTools: z.boolean().optional(),
  supportsReasoningEffort: z.boolean().optional(),
  extraHeaders: z.record(z.string(), z.string()).optional(),
})

export type CustomModelEntry = z.infer<typeof CustomModelEntrySchema>

const CustomModelsFileSchema = z.object({
  models: z.array(CustomModelEntrySchema),
})

const LONG_FROM_DEFAULT = 272_000

const DEFAULT_BASE_URLS: Partial<Record<ProviderKind, string>> = {
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
}

const DEFAULT_KEY_ENVS: Partial<Record<ProviderKind, string>> = {
  openai: 'OPENAI_API_KEY',
  'openai-chat': 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  gemini: 'GEMINI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
}

export const BUILTIN_MODELS: Record<string, ModelSpec> = {
  // OpenAI GPT-6 & GPT-4/o series
  'gpt-6-luna': {
    id: 'gpt-6-luna',
    provider: 'openai',
    apiModel: 'gpt-6-luna',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: {
      input: 0.1,
      cachedInput: 0.01,
      output: 0.5,
      longInput: 0.2,
      longOutput: 0.75,
      longFrom: LONG_FROM_DEFAULT,
    },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gpt-6.1-terra': {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    apiModel: 'gpt-6.1-terra',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: {
      input: 1.0,
      cachedInput: 0.05,
      output: 5.0,
      longInput: 2.0,
      longOutput: 7.5,
      longFrom: LONG_FROM_DEFAULT,
    },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gpt-6.2-sol': {
    id: 'gpt-6.2-sol',
    provider: 'openai',
    apiModel: 'gpt-6.2-sol',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 2.0, cachedInput: 0.1, output: 10.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gpt-6.3-astra': {
    id: 'gpt-6.3-astra',
    provider: 'openai',
    apiModel: 'gpt-6.3-astra',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 8.0, cachedInput: 0.4, output: 40.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gpt-4.1': {
    id: 'gpt-4.1',
    provider: 'openai',
    apiModel: 'gpt-4.1',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 2.0, cachedInput: 0.5, output: 8.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gpt-4.1-mini': {
    id: 'gpt-4.1-mini',
    provider: 'openai',
    apiModel: 'gpt-4.1-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 0.4, cachedInput: 0.1, output: 1.6 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gpt-4.1-nano': {
    id: 'gpt-4.1-nano',
    provider: 'openai',
    apiModel: 'gpt-4.1-nano',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 0.1, cachedInput: 0.025, output: 0.4 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gpt-4o': {
    id: 'gpt-4o',
    provider: 'openai',
    apiModel: 'gpt-4o',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 2.5, cachedInput: 1.25, output: 10.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gpt-4o-mini': {
    id: 'gpt-4o-mini',
    provider: 'openai',
    apiModel: 'gpt-4o-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 0.15, cachedInput: 0.075, output: 0.6 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'o4-mini': {
    id: 'o4-mini',
    provider: 'openai',
    apiModel: 'o4-mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    price: { input: 1.1, cachedInput: 0.275, output: 4.4 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },

  // Google Gemini (3.5/3.6/3.8, 4 family, and legacy 2.5)
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    apiModel: 'gemini-3.5-flash-lite',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.3, cachedInput: 0.03, output: 2.5 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-3.6-flash': {
    id: 'gemini-3.6-flash',
    provider: 'gemini',
    apiModel: 'gemini-3.6-flash',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.75, cachedInput: 0.075, output: 3.75 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-3.8-flash': {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    apiModel: 'gemini-3.8-flash',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.75, cachedInput: 0.075, output: 3.75 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    apiModel: 'gemini-4-hydrogen',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 1.5, cachedInput: 0.075, output: 7.5 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-4-neon': {
    id: 'gemini-4-neon',
    provider: 'gemini',
    apiModel: 'gemini-4-neon',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 3.0, cachedInput: 0.15, output: 15.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-4-argon': {
    id: 'gemini-4-argon',
    provider: 'gemini',
    apiModel: 'gemini-4-argon',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 4.0, cachedInput: 0.2, output: 20.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-4-carbon': {
    id: 'gemini-4-carbon',
    provider: 'gemini',
    apiModel: 'gemini-4-carbon',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 4.0, cachedInput: 0.2, output: 20.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: true,
  },
  'gemini-2.5-flash-lite': {
    id: 'gemini-2.5-flash-lite',
    provider: 'gemini',
    apiModel: 'gemini-2.5-flash-lite',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.1, cachedInput: 0.025, output: 0.4 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gemini-2.5-flash': {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    apiModel: 'gemini-2.5-flash',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.3, cachedInput: 0.075, output: 2.5 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gemini-2.5-pro': {
    id: 'gemini-2.5-pro',
    provider: 'gemini',
    apiModel: 'gemini-2.5-pro',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 1.25, cachedInput: 0.3125, output: 10.0, longInput: 2.5, longOutput: 15.0, longFrom: 200_000 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gemini-3-flash-preview': {
    id: 'gemini-3-flash-preview',
    provider: 'gemini',
    apiModel: 'gemini-3-flash-preview',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 0.5, cachedInput: 0.125, output: 3.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'gemini-3.1-pro-preview': {
    id: 'gemini-3.1-pro-preview',
    provider: 'gemini',
    apiModel: 'gemini-3.1-pro-preview',
    apiKeyEnv: 'GEMINI_API_KEY',
    price: { input: 2.0, cachedInput: 0.5, output: 12.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },

  // Anthropic Claude
  'claude-haiku-4-5': {
    id: 'claude-haiku-4-5',
    provider: 'anthropic',
    apiModel: 'claude-haiku-4-5',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    price: { input: 1.0, cachedInput: 0.1, output: 5.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'claude-sonnet-4-5': {
    id: 'claude-sonnet-4-5',
    provider: 'anthropic',
    apiModel: 'claude-sonnet-4-5',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    price: { input: 3.0, cachedInput: 0.3, output: 15.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'claude-sonnet-4-6': {
    id: 'claude-sonnet-4-6',
    provider: 'anthropic',
    apiModel: 'claude-sonnet-4-6',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    price: { input: 3.0, cachedInput: 0.3, output: 15.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'claude-opus-4-6': {
    id: 'claude-opus-4-6',
    provider: 'anthropic',
    apiModel: 'claude-opus-4-6',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    price: { input: 15.0, cachedInput: 1.5, output: 75.0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },

  // Offline Fakes
  'fake:default': {
    id: 'fake:default',
    provider: 'fake',
    apiModel: 'fake-default',
    price: { input: 0, cachedInput: 0, output: 0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'fake:fast': {
    id: 'fake:fast',
    provider: 'fake',
    apiModel: 'fake-fast',
    price: { input: 0, cachedInput: 0, output: 0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
  'fake:smart': {
    id: 'fake:smart',
    provider: 'fake',
    apiModel: 'fake-smart',
    price: { input: 0, cachedInput: 0, output: 0 },
    supportsVision: true,
    supportsTools: true,
    supportsReasoningEffort: false,
  },
}

export const BUILTIN_EMBED_MODELS: Record<string, EmbedModelSpec> = {
  'text-embedding-3-small': {
    id: 'text-embedding-3-small',
    provider: 'openai',
    apiModel: 'text-embedding-3-small',
    apiKeyEnv: 'OPENAI_API_KEY',
    pricePerMillion: 0.02,
  },
  'text-embedding-3-large': {
    id: 'text-embedding-3-large',
    provider: 'openai',
    apiModel: 'text-embedding-3-large',
    apiKeyEnv: 'OPENAI_API_KEY',
    pricePerMillion: 0.13,
  },
  'gemini:gemini-embedding-2': {
    id: 'gemini:gemini-embedding-2',
    provider: 'gemini',
    apiModel: 'gemini-embedding-2',
    apiKeyEnv: 'GEMINI_API_KEY',
    pricePerMillion: 0.2,
  },
  'gemini:gemini-embedding-001': {
    id: 'gemini:gemini-embedding-001',
    provider: 'gemini',
    apiModel: 'gemini-embedding-001',
    apiKeyEnv: 'GEMINI_API_KEY',
    pricePerMillion: 0.15,
  },
  'gemini:text-embedding-004': {
    id: 'gemini:text-embedding-004',
    provider: 'gemini',
    apiModel: 'text-embedding-004',
    apiKeyEnv: 'GEMINI_API_KEY',
    pricePerMillion: 0.0,
  },
  'ollama:nomic-embed-text': {
    id: 'ollama:nomic-embed-text',
    provider: 'ollama',
    apiModel: 'nomic-embed-text',
    baseUrl: 'http://localhost:11434/v1',
    pricePerMillion: 0.0,
  },
  'local:bow': {
    id: 'local:bow',
    provider: 'local',
    apiModel: 'local-bow-256',
    pricePerMillion: 0.0,
  },
  'fake:embed': {
    id: 'fake:embed',
    provider: 'fake',
    apiModel: 'fake-embed-256',
    pricePerMillion: 0.0,
  },
}

const KNOWN_PROVIDERS = new Set<string>([
  'openai',
  'openai-chat',
  'openrouter',
  'gemini',
  'anthropic',
  'ollama',
  'fake',
])

const KNOWN_EMBED_PROVIDERS = new Set<string>(['openai', 'gemini', 'ollama', 'local', 'fake'])

export class ModelRegistry {
  private readonly customModels = new Map<string, ModelSpec>()
  private readonly customEmbeds = new Map<string, EmbedModelSpec>()

  constructor(entries: CustomModelEntry[] = []) {
    for (const entry of entries) this.register(entry)
  }

  register(entry: CustomModelEntry): void {
    const parsed = CustomModelEntrySchema.parse(entry)
    const spec: ModelSpec = {
      id: parsed.id,
      provider: parsed.provider,
      apiModel: parsed.apiModel ?? parsed.id,
      baseUrl: parsed.baseUrl ?? DEFAULT_BASE_URLS[parsed.provider],
      apiKeyEnv: parsed.apiKeyEnv ?? DEFAULT_KEY_ENVS[parsed.provider],
      price: parsed.price === undefined ? null : parsed.price,
      supportsVision: parsed.supportsVision ?? parsed.provider !== 'ollama',
      supportsTools: parsed.supportsTools ?? true,
      supportsReasoningEffort: parsed.supportsReasoningEffort ?? parsed.provider === 'openai',
      extraHeaders: parsed.extraHeaders,
    }
    this.customModels.set(parsed.id, spec)
  }

  async loadFile(filePath: string): Promise<void> {
    const raw = await readFile(filePath, 'utf8')
    const data: unknown = filePath.endsWith('.json') ? JSON.parse(raw) : parseYaml(raw)
    const parsed = CustomModelsFileSchema.parse(data)
    for (const entry of parsed.models) this.register(entry)
  }

  resolve(modelId: string): ModelSpec {
    const custom = this.customModels.get(modelId)
    if (custom) return custom
    const builtin = BUILTIN_MODELS[modelId]
    if (builtin) return builtin

    const colonIdx = modelId.indexOf(':')
    if (colonIdx > 0) {
      const prefix = modelId.slice(0, colonIdx)
      const rest = modelId.slice(colonIdx + 1)
      if (KNOWN_PROVIDERS.has(prefix)) {
        const provider = prefix as ProviderKind
        const base = BUILTIN_MODELS[rest] ?? BUILTIN_MODELS[modelId]
        return {
          id: modelId,
          provider,
          apiModel: rest,
          baseUrl: DEFAULT_BASE_URLS[provider],
          apiKeyEnv: DEFAULT_KEY_ENVS[provider],
          price: provider === 'ollama' || provider === 'fake' ? { input: 0, cachedInput: 0, output: 0 } : (base?.price ?? null),
          supportsVision: base?.supportsVision ?? provider !== 'ollama',
          supportsTools: base?.supportsTools ?? true,
          supportsReasoningEffort: base?.supportsReasoningEffort ?? provider === 'openai',
        }
      }
    }

    // Auto-infer provider from bare model name
    const inferred: ProviderKind = modelId.startsWith('gemini-')
      ? 'gemini'
      : modelId.startsWith('claude-')
        ? 'anthropic'
        : 'openai'
    return {
      id: modelId,
      provider: inferred,
      apiModel: modelId,
      baseUrl: DEFAULT_BASE_URLS[inferred],
      apiKeyEnv: DEFAULT_KEY_ENVS[inferred],
      price: null,
      supportsVision: true,
      supportsTools: true,
      supportsReasoningEffort: inferred === 'openai',
    }
  }

  resolveEmbed(modelId: string): EmbedModelSpec {
    const custom = this.customEmbeds.get(modelId)
    if (custom) return custom
    const builtin = BUILTIN_EMBED_MODELS[modelId]
    if (builtin) return builtin

    const colonIdx = modelId.indexOf(':')
    if (colonIdx > 0) {
      const prefix = modelId.slice(0, colonIdx)
      const rest = modelId.slice(colonIdx + 1)
      if (KNOWN_EMBED_PROVIDERS.has(prefix)) {
        const provider = prefix as EmbedProviderKind
        return {
          id: modelId,
          provider,
          apiModel: rest,
          baseUrl: provider === 'ollama' ? DEFAULT_BASE_URLS.ollama : undefined,
          apiKeyEnv:
            provider === 'openai'
              ? 'OPENAI_API_KEY'
              : provider === 'gemini'
                ? 'GEMINI_API_KEY'
                : undefined,
          pricePerMillion: 0,
        }
      }
    }

    return {
      id: modelId,
      provider: 'openai',
      apiModel: modelId,
      apiKeyEnv: 'OPENAI_API_KEY',
      pricePerMillion: 0,
    }
  }

  computeCost(
    spec: ModelSpec,
    inputTokens: number,
    cachedInputTokens: number,
    outputTokens: number,
  ): { costUsd: number; priceUnknown: boolean } {
    if (!spec.price) return { costUsd: 0, priceUnknown: true }
    const p = spec.price
    const longFrom = p.longFrom ?? LONG_FROM_DEFAULT
    const long = inputTokens > longFrom
    const inRate = long && p.longInput !== undefined ? p.longInput : p.input
    const outRate = long && p.longOutput !== undefined ? p.longOutput : p.output
    const uncached = Math.max(0, inputTokens - cachedInputTokens)
    const costUsd =
      (uncached * inRate + cachedInputTokens * p.cachedInput + outputTokens * outRate) / 1_000_000
    return { costUsd, priceUnknown: false }
  }

  checkEnvAvailable(spec: ModelSpec | EmbedModelSpec): { ok: boolean; envVar: string | null } {
    if (spec.provider === 'fake' || spec.provider === 'local' || spec.provider === 'ollama') {
      return { ok: true, envVar: null }
    }
    const envVar = spec.apiKeyEnv ?? null
    if (!envVar) return { ok: true, envVar: null }
    if (process.env[envVar]) return { ok: true, envVar }
    if (spec.provider === 'gemini' && process.env.GOOGLE_API_KEY) {
      return { ok: true, envVar: 'GOOGLE_API_KEY' }
    }
    return { ok: false, envVar }
  }

  listAll(): ModelSpec[] {
    const merged = new Map<string, ModelSpec>(Object.entries(BUILTIN_MODELS))
    for (const [id, spec] of this.customModels) merged.set(id, spec)
    return [...merged.values()]
  }
}

export function parseRoleModelsFlag(raw: string): RoleModels {
  const out: RoleModels = {}
  const allowed = new Set<keyof RoleModels>(['index', 'map', 'writer', 'repair', 'gap', 'embed', 'judge'])
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      throw new Error(`Invalid --models entry "${trimmed}". Expected role=modelId.`)
    }
    const role = trimmed.slice(0, eq).trim() as keyof RoleModels
    const model = trimmed.slice(eq + 1).trim()
    if (!allowed.has(role)) {
      throw new Error(`Unknown role "${role}" in --models. Allowed: ${[...allowed].join(', ')}`)
    }
    if (!model) throw new Error(`Empty model id for role "${role}" in --models.`)
    out[role] = model
  }
  return out
}

function shortModelName(modelId: string): string {
  const withoutProvider = modelId.includes(':') ? modelId.slice(modelId.indexOf(':') + 1) : modelId
  return withoutProvider.replace(/^(gpt-|claude-|gemini-)/, (m) => m)
}

export function formatModelCombo(roles: Record<string, string | undefined>): string {
  const entries = Object.entries(roles).filter(([, v]) => typeof v === 'string' && v.trim().length > 0) as [
    string,
    string,
  ][]
  if (entries.length === 0) return '-'
  const distinct = [...new Set(entries.map(([, v]) => v))]
  if (distinct.length === 1) return distinct[0]!
  return entries.map(([k, v]) => `${k}:${shortModelName(v)}`).join(', ')
}
