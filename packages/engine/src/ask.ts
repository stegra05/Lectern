/** Metered, cap-limited queue for model and decision calls. */

import PQueue from 'p-queue'
import { z } from 'zod'
import { decisionReservation, modelReservation } from './cost.ts'
import { EngineError } from './errors.ts'
import type { Answer, DecisionRequest, ModelPort, ModelRequest, Ports, Usage } from './ports.ts'

export interface Meter {
  calls: number
  decisions: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
}

export type AskModel = <S extends z.ZodType>(
  request: Omit<ModelRequest, 'schema' | 'onUsage'>,
  schema: S,
  priority?: number,
) => Promise<z.infer<S>>

export type Decide = (
  request: Omit<DecisionRequest, 'onUsage'>,
  priority?: number,
) => Promise<Answer[]>

export const PARALLEL = 32

export function replySchema(schema: z.ZodType): Record<string, unknown> {
  const out: Record<string, unknown> = z.toJSONSchema(schema)
  delete out.$schema
  return out
}

export function createAsk(
  ports: Ports,
  meter: Meter,
  capUsd: number,
  signal?: AbortSignal,
): {
  model: AskModel
  examModel: AskModel
  decide: Decide
  stop: (error: unknown) => Promise<void>
} {
  const capped = (why: string) =>
    new EngineError(
      `The run was stopped at ${meter.costUsd.toFixed(2)} dollars, ${why} its cap of ${capUsd.toFixed(2)} dollars.`,
      'The lectures finished before the stop are saved. Build again to make the rest.',
    )
  const spend = (usage: Usage) => {
    meter.inputTokens += usage.inputTokens
    meter.cachedInputTokens += usage.cachedInputTokens
    meter.outputTokens += usage.outputTokens
    meter.costUsd += usage.costUsd
    if (meter.costUsd > capUsd) throw capped('above')
  }
  const queue = new PQueue({ concurrency: PARALLEL })
  let stopped: { error: unknown } | undefined
  let reserved = 0
  const limited = async <R>(
    call: () => Promise<R>,
    reservation: number,
    priority = 0,
  ): Promise<R> => {
    try {
      return await queue.add(
        async () => {
          if (stopped) throw stopped.error
          if (signal?.aborted) {
            throw new EngineError(
              'The build was stopped.',
              'The lectures finished before the stop are saved. Build again to make the rest.',
            )
          }
          if (meter.costUsd + reserved + reservation > capUsd) {
            throw capped('as the next call could take it past')
          }
          reserved += reservation
          try {
            return await call()
          } finally {
            reserved -= reservation
          }
        },
        { priority },
      )
    } catch (error) {
      stopped ??= { error }
      throw error
    }
  }
  const makeModel =
    (port: ModelPort): AskModel =>
    async (request, schema, priority) => {
      const jsonSchema = replySchema(schema)
      const reservation = modelReservation(request, port.price)
      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = await limited(
          () =>
            port.complete({
              ...request,
              schema: jsonSchema,
              onUsage: (usage) => {
                meter.calls++
                spend(usage)
              },
            }),
          reservation,
          priority,
        )
        const parsed = schema.safeParse(reply)
        if (parsed.success) return parsed.data
      }
      throw new EngineError(
        'The model answered twice in a form Lectern cannot read.',
        'Run the build again.',
      )
    }
  return {
    async stop(error) {
      stopped ??= { error }
      await queue.onIdle()
    },
    model: makeModel(ports.model),
    examModel: makeModel(ports.examModel ?? ports.model),
    async decide(request, priority) {
      if (request.questions.length === 0) return []
      const answers = await limited(
        () => ports.decisions.decide({ ...request, onUsage: spend }),
        decisionReservation(request, ports.decisions.price),
        priority,
      )
      meter.decisions += request.questions.length
      return request.questions.map((_, i) => answers[i] ?? { type: 'refusal' })
    },
  }
}
