/** Model allowlist, token pricing, and USD-to-microcredit conversions (RFD 6 / RFD 16). */

export const LUNA = 'gpt-6-luna'
export const TERRA = 'gpt-6.1-terra'
export const ALLOWED_MODELS: ReadonlySet<string> = new Set([LUNA, TERRA])
export const DECISIONS_MODEL = LUNA

export interface ModelPrice {
  input: number
  cachedInput: number
  output: number
  longInput: number
  longOutput: number
  fast: number
}

export const PRICES: Record<string, ModelPrice> = {
  [LUNA]: { input: 0.1, cachedInput: 0.01, output: 0.5, longInput: 0.2, longOutput: 0.75, fast: 2 },
  [TERRA]: { input: 1, cachedInput: 0.05, output: 5, longInput: 2, longOutput: 7.5, fast: 2 },
}

export const LONG_FROM = 272_000
export const CREDITS_PER_USD = 90
export const MICROCREDITS_PER_CREDIT = 1_000_000
export const DEFAULT_PILOT_CREDITS = 500
export const FILE_TTL_MAX_SECONDS = 3_600

export interface ResponsesUsage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
}

export interface DecisionsUsage {
  input_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
}

export function responsesCostUsd(
  model: string,
  usage: ResponsesUsage | undefined,
  serviceTier?: string,
): number {
  const price = PRICES[model]
  if (!price) {
    throw new Error(`Model ${model} is not in the proxy allowlist.`)
  }
  const inputTokens = usage?.input_tokens ?? 0
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0
  const outputTokens = usage?.output_tokens ?? 0
  const long = inputTokens > LONG_FROM
  const fast = serviceTier === 'priority' || serviceTier === 'fast'
  const uncached = Math.max(0, inputTokens - cached)
  const dollars =
    (uncached * (long ? price.longInput : price.input) +
      cached * price.cachedInput +
      outputTokens * (long ? price.longOutput : price.output)) *
    (fast ? price.fast : 1)
  return dollars / 1_000_000
}

export function decisionsCostUsd(usage: DecisionsUsage | undefined): number {
  const inputTokens = usage?.input_tokens ?? 0
  return (inputTokens * PRICES[DECISIONS_MODEL]!.input) / 1_000_000
}

export function usdToMicrocredits(costUsd: number): number {
  if (costUsd <= 0) return 0
  return Math.ceil(costUsd * CREDITS_PER_USD * MICROCREDITS_PER_CREDIT)
}

export function microcreditsToCredits(microcredits: number): number {
  return Math.max(0, Math.floor(microcredits / MICROCREDITS_PER_CREDIT))
}

export function reservationFor(endpoint: '/v1/responses' | '/v1/decisions', model: string): number {
  if (endpoint === '/v1/decisions') return 100_000
  return model === TERRA ? 1_500_000 : 150_000
}
