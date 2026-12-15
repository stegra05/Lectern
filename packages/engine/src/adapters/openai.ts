import { createHash } from 'node:crypto'
import OpenAI, { toFile } from 'openai'
import { EngineError, ProviderError } from '../errors.ts'
import { MAX_DECISION_IMAGES } from '../ports.ts'
import { pace } from './pace.ts'
import type { Answer, DecisionsPort, ModelPort, Question, SlideImage } from '../ports.ts'

const LUNA = 'gpt-6-luna'
const PRICES: Record<
  string,
  {
    input: number
    cachedInput: number
    output: number
    longInput: number
    longOutput: number
    fast: number
  }
> = {
  [LUNA]: { input: 0.1, cachedInput: 0.01, output: 0.5, longInput: 0.2, longOutput: 0.75, fast: 2 },
  'gpt-6.1-terra': {
    input: 1,
    cachedInput: 0.05,
    output: 5,
    longInput: 2,
    longOutput: 7.5,
    fast: 2,
  },
}
const LONG_FROM = 272_000
const QUESTIONS_PER_REQUEST = 400
const RETRIES = 6
const FILE_SECONDS = 3_600
const PICTURE_TOKENS = 750
const REPLY_TOKENS = 1000

export interface OpenAIOptions {
  apiKey?: string
  baseURL?: string
  maxRetries?: number
  hosted?: boolean
}

const picture = (image: SlideImage) => ({
  type: 'input_image' as const,
  image_url: `data:image/png;base64,${image.png}`,
  detail: 'auto' as const,
})
const uploaded = (fileId: string) => ({
  type: 'input_image' as const,
  file_id: fileId,
  detail: 'auto' as const,
})
const text = (value: string) => ({ type: 'input_text' as const, text: value })

function shared<P extends ReturnType<typeof picture> | ReturnType<typeof uploaded>>(
  context: string,
  pictures: { slide: number; part: P }[],
) {
  const blocks = [
    text(context),
    ...pictures.flatMap(({ slide, part }) => [text(`Picture of slide ${slide}:`), part]),
  ]
  const last = blocks.at(-1)!
  return [
    ...blocks.slice(0, -1),
    { ...last, prompt_cache_breakpoint: { mode: 'explicit' as const } },
  ]
}

export function openaiModel(model = LUNA, options: OpenAIOptions = {}): ModelPort {
  const { hosted = false, ...clientOptions } = options
  const price = PRICES[model]
  if (!price) {
    throw new EngineError(
      `No price is known for the model ${model}.`,
      `Use one of: ${Object.keys(PRICES).join(', ')}.`,
    )
  }
  let client: OpenAI | undefined
  const paced = pace()
  const files = new Map<string, { id: Promise<string>; at: number }>()
  const fileOf = (openai: OpenAI, image: SlideImage): Promise<string> => {
    const key = createHash('sha256').update(image.png).digest('hex')
    const known = files.get(key)
    if (known && Date.now() - known.at < (FILE_SECONDS * 1000) / 2) return known.id
    const id = toFile(Buffer.from(image.png, 'base64'), `slide-${image.slide}.png`, {
      type: 'image/png',
    })
      .then((file) =>
        openai.files.create({
          file,
          purpose: 'user_data',
          expires_after: { anchor: 'created_at', seconds: FILE_SECONDS },
        }),
      )
      .then((file) => file.id)
    files.set(key, { id, at: Date.now() })
    id.catch(() => files.delete(key))
    return id
  }
  return {
    model,
    price,
    async complete(request) {
      const openai = (client ??= new OpenAI({ maxRetries: RETRIES, ...clientOptions }))
      const pictures = await Promise.all(
        request.images.map(async (image) => ({
          slide: image.slide,
          part: uploaded(await fileOf(openai, image)),
        })),
      ).catch((error: unknown) => {
        throw explain(error, hosted)
      })
      const pictureCount = request.images.length + (request.shown?.length ?? 0)
      const estimate =
        Math.ceil((request.system.length + request.context.length + request.prompt.length) / 4) +
        pictureCount * PICTURE_TOKENS +
        REPLY_TOKENS
      const response = await paced.run(estimate, async () => {
        const { data, response } = await openai.responses
          .create({
            model,
            instructions: request.system,
            input: [
              {
                role: 'user',
                content: [
                  ...shared(request.context, pictures),
                  ...(request.shown ?? []).flatMap((image) => [
                    text(`Picture of slide ${image.slide}:`),
                    picture(image),
                  ]),
                  text(request.prompt),
                ],
              },
            ],
            reasoning: { effort: request.effort },
            text: {
              format: { type: 'json_schema', name: 'reply', schema: request.schema, strict: true },
            },
            store: false,
            ...(request.fast ? { service_tier: 'fast' as const } : {}),
          })
          .withResponse()
          .catch((error: unknown) => {
            throw explain(error, hosted)
          })
        const limit = Number(response.headers.get('x-ratelimit-limit-tokens') ?? Infinity)
        const used = (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0)
        return { reply: data, limit: Number.isFinite(limit) ? limit : Infinity, tokens: used }
      })
      const usage = response.usage
      const inputTokens = usage?.input_tokens ?? 0
      const cached = usage?.input_tokens_details.cached_tokens ?? 0
      const outputTokens = usage?.output_tokens ?? 0
      const long = inputTokens > LONG_FROM
      const fast = response.service_tier === 'priority' || response.service_tier === 'fast'
      const dollars =
        ((inputTokens - cached) * (long ? price.longInput : price.input) +
          cached * price.cachedInput +
          outputTokens * (long ? price.longOutput : price.output)) *
        (fast ? price.fast : 1)
      request.onUsage({
        inputTokens,
        cachedInputTokens: cached,
        outputTokens,
        costUsd: dollars / 1_000_000,
      })
      const refused = response.output.some(
        (item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'),
      )
      if (refused || response.incomplete_details?.reason === 'content_filter') {
        throw new EngineError(
          'The model declined to work on these slides.',
          'Leave this lecture out and build again.',
        )
      }
      if (response.status === 'incomplete') {
        throw new EngineError(
          'The model ran out of room before it finished.',
          'Split the lecture into smaller PDFs.',
        )
      }
      if (response.status !== 'completed') {
        throw new EngineError(
          `OpenAI could not finish the answer${response.error ? `: ${response.error.message}` : '.'}`,
          'Build again in a few minutes.',
        )
      }
      try {
        return JSON.parse(response.output_text) as unknown
      } catch {
        throw new EngineError(
          'The model sent an answer that could not be read.',
          'Build again. If it happens again, leave this lecture out.',
        )
      }
    },
  }
}

export function openaiDecisions(options: OpenAIOptions = {}): DecisionsPort {
  const { hosted = false, ...clientOptions } = options
  let client: OpenAI | undefined
  return {
    model: LUNA,
    price: { input: PRICES[LUNA]!.input },
    async decide(request) {
      if (request.images.length > MAX_DECISION_IMAGES) {
        throw new Error(
          `A decision request carries ${request.images.length} pictures, more than the ${MAX_DECISION_IMAGES} the API takes.`,
        )
      }
      client ??= new OpenAI({ maxRetries: RETRIES, ...clientOptions })
      const content = shared(
        request.context,
        request.images.map((image) => ({ slide: image.slide, part: picture(image) })),
      )
      const answers: Answer[] = []
      for (let start = 0; start < request.questions.length; start += QUESTIONS_PER_REQUEST) {
        const decision = await client.decisions
          .create({
            model: LUNA,
            input: [{ role: 'user', content }],
            questions: request.questions
              .slice(start, start + QUESTIONS_PER_REQUEST)
              .map(toQuestion),
          })
          .catch((error: unknown) => {
            throw explain(error, hosted)
          })
        const inputTokens = decision.usage.input_tokens
        request.onUsage({
          inputTokens,
          cachedInputTokens: decision.usage.input_tokens_details.cached_tokens,
          outputTokens: 0,
          costUsd: (inputTokens * PRICES[LUNA]!.input) / 1_000_000,
        })
        for (const answer of decision.answers) {
          if (answer.type === 'predicate')
            answers.push({ type: 'predicate', probability: answer.probability })
          else if (answer.type === 'choice') {
            answers.push({
              type: 'choice',
              choice: String(answer.choice),
              probability:
                answer.probabilities.find((p) => p.value === answer.choice)?.probability ?? 0,
            })
          } else if (answer.type === 'score') answers.push({ type: 'score', score: answer.score })
          else answers.push({ type: 'refusal' })
        }
      }
      return answers
    },
  }
}

function toQuestion(question: Question) {
  if (question.type === 'predicate')
    return { type: 'predicate' as const, instructions: question.statement }
  if (question.type === 'score') {
    const levels = question.levels.map(({ label, description }) => ({ label, description }))
    return { type: 'score' as const, instructions: question.ask, levels }
  }
  return {
    type: 'choice' as const,
    instructions: question.ask,
    choices: question.choices.map((value) => {
      const description = question.descriptions?.[value]
      return description ? { value, description } : { value }
    }),
  }
}

function explain(error: unknown, hosted = false): Error {
  if (error instanceof OpenAI.AuthenticationError) {
    return hosted
      ? new ProviderError(
          'Your Lectern sign-in is no longer active.',
          'Sign in again in Settings, then build again.',
          'auth',
        )
      : new ProviderError('OpenAI rejected the API key.', 'Check the key in OPENAI_API_KEY.', 'key')
  }
  if (error instanceof OpenAI.RateLimitError) {
    return error.code === 'insufficient_quota'
      ? new ProviderError(
          'The OpenAI account has no credit left.',
          'Add credit to the account, then build again.',
          'credit',
        )
      : new ProviderError(
          'OpenAI is limiting requests for this key.',
          'Wait a minute and build again.',
          'limit',
        )
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return hosted
      ? new ProviderError(
          'Lectern could not reach its server.',
          'Check your internet connection and build again.',
          'connection',
        )
      : new ProviderError(
          'OpenAI could not be reached.',
          'Check the internet connection and build again.',
          'connection',
        )
  }
  if (error instanceof OpenAI.APIError) {
    const status = Number(error.status)
    if (status === 402 || error.code === 'insufficient_credits') {
      return new ProviderError(
        'You have no credits left in your Lectern allowance.',
        'Ask Steffen for more pilot credits, then build again.',
        'allowance',
      )
    }
    if (status === 403 && error.code === 'account_suspended') {
      return new ProviderError(
        'This Lectern account is paused.',
        'Contact steffen.grabert@tum.de for help.',
        'allowance',
      )
    }
    if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
      return new ProviderError(
        `OpenAI rejected the request: ${error.message}`,
        'Building again will not change this. Leave this lecture out, or split it into smaller PDFs.',
        'rejected',
      )
    }
    return new ProviderError(
      `${hosted ? 'The Lectern server' : 'OpenAI'} answered with an error: ${error.message}`,
      'Build again in a few minutes.',
      'server',
    )
  }
  return error instanceof Error ? error : new Error(String(error))
}
