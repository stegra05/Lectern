/** Pre-run cost estimate, Euro display rounding, and per-call cap reservations. */

import { GOAL_PRESETS, type Goal } from './cards/roles.ts'
import type { DecisionRequest, ModelRequest } from './ports.ts'

export const CAP_MULTIPLE = 3
export const CAP_FLOOR_USD = 0.25
export const LOW_TEXT_CHARS = 100
export const EUR_PER_USD = 0.9
export const CREDITS_PER_EUR = 100
export const CREDITS_PER_USD = EUR_PER_USD * CREDITS_PER_EUR

const TOKENS = {
  perChar: 0.25,
  perImage: 1000,
  readPerSlide: 1300,
  readReply: 290,
  factsPerSlide: 4,
  groupPrompt: 600,
  groupPerFact: 45,
  groupReplyPerFact: 25,
  fillPrompt: 600,
  fillReply: 120,
  questionsPerPaper: 10,
  questionReply: 45,
  familyPerQuestion: 70,
  familyReplyPerQuestion: 30,
  familiesPerQuestion: 0.5,
  answerPrompt: 350,
  answerReply: 120,
  offSlideShare: 0.3,
  factWorth: 225,
  reworkShare: 0.25,
  cardsPerFill: 1.9,
  uncachedCalls: 10,
  cardCheck: 350,
}

export interface Prices {
  model: { input: number; cachedInput: number; output: number; fast: number }
  examModel?: { input: number; cachedInput: number; output: number; fast: number }
  decisions: { input: number }
}

export interface Estimate {
  lectures: number
  slides: number
  cards: number
  costUsd: number
  costEur: number
  credits: number
  capUsd: number
}

const inputTokens = (text: string[], pictures: number) =>
  text.reduce((sum, part) => sum + part.length, 0) * TOKENS.perChar + pictures * TOKENS.perImage

export function modelReservation(
  request: Pick<
    ModelRequest,
    'task' | 'system' | 'context' | 'prompt' | 'images' | 'shown' | 'fast'
  >,
  price: Prices['model'],
): number {
  const reply =
    request.task === 'read'
      ? Math.max(TOKENS.readReply, TOKENS.questionsPerPaper * TOKENS.questionReply)
      : request.task === 'map'
        ? request.prompt.length *
          TOKENS.perChar *
          Math.max(
            TOKENS.groupReplyPerFact / TOKENS.groupPerFact,
            TOKENS.familyReplyPerQuestion / TOKENS.familyPerQuestion,
          )
        : Math.max(TOKENS.fillReply, TOKENS.answerReply)
  const input = inputTokens(
    [request.system, request.context, request.prompt],
    request.images.length + (request.shown?.length ?? 0),
  )
  return (
    ((request.fast ? price.fast : 1) * (input * price.input + reply * price.output)) / 1_000_000
  )
}

export const decisionReservation = (
  request: Pick<DecisionRequest, 'context' | 'images' | 'questions'>,
  price: Prices['decisions'],
): number =>
  (inputTokens([request.context, JSON.stringify(request.questions)], request.images.length) *
    price.input) /
  1_000_000

export function shownEuros(costUsd: number): number {
  const cents = costUsd * EUR_PER_USD * 100
  if (cents <= 0) return 0
  const step = cents <= 50 ? 5 : cents <= 100 ? 10 : 50
  return (Math.ceil(cents / step - 1e-9) * step) / 100
}

export function shownCredits(costUsd: number): number {
  return Math.round(shownEuros(costUsd) * CREDITS_PER_EUR)
}

export function usdToCredits(costUsd: number): number {
  if (costUsd <= 0) return 0
  return Math.ceil(costUsd * CREDITS_PER_USD)
}

export function estimate(
  lectures: { chars: number; slides: number; images: number }[],
  goal: Goal,
  prices: Prices,
  exams: { papers: number; chars: number } = { papers: 0, chars: 0 },
): Estimate {
  const depth = GOAL_PRESETS[goal]
  const questions = exams.papers * TOKENS.questionsPerPaper
  const families = questions * TOKENS.familiesPerQuestion
  const lectureText =
    lectures.reduce((sum, l) => sum + l.chars * TOKENS.perChar, 0) / Math.max(1, lectures.length)
  const lectureSource =
    lectures.reduce((sum, l) => sum + l.chars * TOKENS.perChar + l.images * TOKENS.perImage, 0) /
    Math.max(1, lectures.length)
  let dollars =
    exams.papers === 0
      ? 0
      : exams.chars * TOKENS.perChar * prices.model.input +
        questions * TOKENS.questionReply * prices.model.output +
        (questions * TOKENS.familyPerQuestion * prices.model.input +
          questions * TOKENS.familyReplyPerQuestion * prices.model.output) *
          prices.model.fast +
        families *
          (lectureSource * prices.model.cachedInput +
            TOKENS.answerPrompt * prices.model.input +
            TOKENS.answerReply * prices.model.output) +
        (prices.examModel
          ? families *
            TOKENS.offSlideShare *
            ((lectureText + TOKENS.answerPrompt) * prices.examModel.input +
              TOKENS.answerReply * prices.examModel.output)
          : 0)
  let cards = 0
  for (const lecture of lectures) {
    const text = lecture.chars * TOKENS.perChar
    const source = text + lecture.images * TOKENS.perImage
    const ownPicture = (lecture.images / Math.max(1, lecture.slides)) * TOKENS.perImage
    const facts = lecture.slides * TOKENS.factsPerSlide
    const fills = Math.round(depth.cardsPerSlide * lecture.slides)
    const calls = fills * (1 + TOKENS.reworkShare)
    const reads = fills / TOKENS.cardsPerFill + fills * TOKENS.reworkShare
    const uncached = Math.min(reads, TOKENS.uncachedCalls)
    cards += fills
    dollars +=
      source * (prices.model.input + (lecture.slides - 1) * prices.model.cachedInput) +
      lecture.slides *
        (TOKENS.readPerSlide * prices.model.input + TOKENS.readReply * prices.model.output) +
      ((source + TOKENS.groupPrompt + facts * TOKENS.groupPerFact) * prices.model.input +
        facts * TOKENS.groupReplyPerFact * prices.model.output) *
        prices.model.fast +
      text * (uncached * prices.model.input + (reads - uncached) * prices.model.cachedInput) +
      calls *
        ((TOKENS.fillPrompt + ownPicture) * prices.model.input +
          TOKENS.fillReply * prices.model.output) +
      (facts * TOKENS.factWorth + calls * TOKENS.cardCheck) * prices.decisions.input
  }
  const costUsd = dollars / 1_000_000
  return {
    lectures: lectures.length,
    slides: lectures.reduce((sum, l) => sum + l.slides, 0),
    cards,
    costUsd,
    costEur: shownEuros(costUsd),
    credits: shownCredits(costUsd),
    capUsd: Math.max(CAP_MULTIPLE * costUsd, CAP_FLOOR_USD),
  }
}
