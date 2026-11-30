import { GOAL_PRESETS, type Goal } from './cards/model.ts'
import type { ModelRequest } from './ports.ts'

export const CAP_MULTIPLE = 3
export const CAP_FLOOR_USD = 0.25
export const LOW_TEXT_CHARS = 100
export const EUR_PER_USD = 0.9

export interface Prices {
  model: { input: number; cachedInput: number; output: number; fast: number }
}
export interface Estimate {
  lectures: number
  slides: number
  cards: number
  costUsd: number
  costEur: number
  capUsd: number
}

export function modelReservation(
  request: Pick<
    ModelRequest,
    'task' | 'system' | 'context' | 'prompt' | 'images' | 'shown' | 'fast'
  >,
  price: Prices['model'],
): number {
  const input =
    (request.system.length + request.context.length + request.prompt.length) * 0.25 +
    (request.images.length + (request.shown?.length ?? 0)) * 1000
  const reply =
    request.task === 'read' ? 450 : request.task === 'map' ? request.prompt.length * 0.14 : 120
  return (
    ((request.fast ? price.fast : 1) * (input * price.input + reply * price.output)) / 1_000_000
  )
}

export function shownEuros(costUsd: number): number {
  const cents = costUsd * EUR_PER_USD * 100
  if (cents <= 0) return 0
  const step = cents <= 50 ? 5 : cents <= 100 ? 10 : 50
  return (Math.ceil(cents / step - 1e-9) * step) / 100
}

export function estimate(
  lectures: { chars: number; slides: number; images: number }[],
  goal: Goal,
  prices: Prices,
): Estimate {
  const depth = GOAL_PRESETS[goal]
  let dollars = 0
  let cards = 0
  for (const l of lectures) {
    const text = l.chars * 0.25
    const source = text + l.images * 1000
    const fills = Math.round(depth.cardsPerSlide * l.slides)
    cards += fills
    dollars +=
      source * (prices.model.input + Math.max(0, l.slides - 1) * prices.model.cachedInput) +
      l.slides * (1300 * prices.model.input + 290 * prices.model.output) +
      ((source + 780) * prices.model.input + l.slides * 100 * prices.model.output) *
        prices.model.fast +
      fills * 1.25 * (700 * prices.model.input + 110 * prices.model.output)
  }
  const costUsd = dollars / 1_000_000
  return {
    lectures: lectures.length,
    slides: lectures.reduce((sum, l) => sum + l.slides, 0),
    cards,
    costUsd,
    costEur: shownEuros(costUsd),
    capUsd: Math.max(CAP_MULTIPLE * costUsd, CAP_FLOOR_USD),
  }
}
