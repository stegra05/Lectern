/** Strict OpenAI proxy routes (/v1/responses, /v1/decisions, /v1/files) with credit metering. */

import type { Context } from 'hono'
import { Hono } from 'hono'
import type { ProxyEnv, ProxyRuntime } from '../env.ts'
import {
  getAccountBalance,
  recordUsageEvent,
  releaseReservation,
  reserveCredits,
  settleReservation,
} from '../ledger.ts'
import {
  ALLOWED_MODELS,
  DECISIONS_MODEL,
  decisionsCostUsd,
  FILE_TTL_MAX_SECONDS,
  reservationFor,
  responsesCostUsd,
  usdToMicrocredits,
  type DecisionsUsage,
  type ResponsesUsage,
} from '../pricing.ts'
import { authenticateRequest } from './auth.ts'

const MAX_RESPONSES_BYTES = 25 * 1024 * 1024
const MAX_DECISIONS_BYTES = 40 * 1024 * 1024
const MAX_FILE_BYTES = 10 * 1024 * 1024

const FORWARD_HEADERS = [
  'content-type',
  'x-ratelimit-limit-tokens',
  'x-ratelimit-remaining-tokens',
  'x-ratelimit-limit-requests',
  'x-ratelimit-remaining-requests',
  'retry-after',
]

const encoder = new TextEncoder()

const isUploadedFile = (value: unknown): value is Blob & { name?: string } =>
  typeof value === 'object' && value !== null && 'size' in value && 'arrayBuffer' in value

function openaiError(
  c: Context,
  status: 400 | 401 | 402 | 403 | 413 | 502 | 503,
  code: string,
  type: string,
  message: string,
) {
  return c.json({ error: { code, type, message } }, status)
}

function copyUpstreamHeaders(upstream: Response): Headers {
  const headers = new Headers()
  for (const name of FORWARD_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) headers.set(name, value)
  }
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  return headers
}

async function readJsonWithinLimit(
  c: Context,
  maxBytes: number,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const contentLength = Number(c.req.header('content-length') ?? 0)
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      ok: false,
      response: openaiError(
        c,
        413,
        'payload_too_large',
        'invalid_request_error',
        'Request body exceeds the proxy size limit.',
      ),
    }
  }
  const raw = await c.req.text()
  if (encoder.encode(raw).byteLength > maxBytes) {
    return {
      ok: false,
      response: openaiError(
        c,
        413,
        'payload_too_large',
        'invalid_request_error',
        'Request body exceeds the proxy size limit.',
      ),
    }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object')
    }
    return { ok: true, body: parsed as Record<string, unknown> }
  } catch {
    return {
      ok: false,
      response: openaiError(
        c,
        400,
        'invalid_json',
        'invalid_request_error',
        'Request body must be a JSON object.',
      ),
    }
  }
}

function reservationFailureResponse(
  c: Context,
  reason: 'no_account' | 'account_suspended' | 'insufficient_credits',
) {
  if (reason === 'account_suspended') {
    return openaiError(
      c,
      403,
      'account_suspended',
      'permission_error',
      'This Lectern account is paused.',
    )
  }
  return openaiError(
    c,
    402,
    'insufficient_credits',
    'insufficient_quota',
    'You have no credits left in your Lectern allowance.',
  )
}

export function proxyRoutes(env: ProxyEnv, runtime?: ProxyRuntime): Hono {
  const app = new Hono()
  const now = () => runtime?.now?.() ?? Date.now()
  const fetcher = runtime?.fetcher ?? fetch
  const upstreamBase = (env.OPENAI_UPSTREAM_URL ?? 'https://api.openai.com').replace(/\/$/, '')

  async function forwardJson(
    c: Context,
    spec: {
      endpoint: '/v1/responses' | '/v1/decisions'
      maxBytes: number
      validateModel: (model: string) => boolean
      prepareBody: (body: Record<string, unknown>) => string | void
      costUsd: (model: string, reply: Record<string, unknown>) => number
      tokens: (reply: Record<string, unknown>) => {
        input: number
        cached: number
        output: number
        tier: string | null
      }
    },
  ): Promise<Response> {
    const session = await authenticateRequest(c, env, runtime)
    if (!session) {
      return openaiError(
        c,
        401,
        'invalid_session',
        'authentication_error',
        'Your Lectern sign-in is missing or expired.',
      )
    }
    if (!env.OPENAI_API_KEY) {
      return openaiError(
        c,
        503,
        'upstream_not_configured',
        'server_error',
        'Lectern hosted models are not configured yet.',
      )
    }

    const parsed = await readJsonWithinLimit(c, spec.maxBytes)
    if (!parsed.ok) return parsed.response

    const model = typeof parsed.body.model === 'string' ? parsed.body.model : ''
    if (!spec.validateModel(model)) {
      return openaiError(
        c,
        400,
        'model_not_allowed',
        'invalid_request_error',
        `Model ${model || '(missing)'} is not allowed on this endpoint.`,
      )
    }
    const bodyError = spec.prepareBody(parsed.body)
    if (bodyError) {
      return openaiError(c, 400, 'unsupported_request_option', 'invalid_request_error', bodyError)
    }

    const ts = now()
    const reserved = await reserveCredits(
      env.DB,
      session.userId,
      reservationFor(spec.endpoint, model),
      ts,
    )
    if (!reserved.ok) {
      return reservationFailureResponse(c, reserved.reason)
    }

    let upstream: Response
    try {
      upstream = await fetcher(`${upstreamBase}${spec.endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(parsed.body),
      })
    } catch {
      await releaseReservation(env.DB, reserved.reservationId, {
        userId: session.userId,
        endpoint: spec.endpoint,
        model,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        serviceTier: null,
        costUsd: 0,
        creditsMicrocredits: 0,
        httpStatus: 502,
        createdAt: now(),
      })
      return openaiError(
        c,
        502,
        'upstream_unreachable',
        'server_error',
        'Lectern could not reach OpenAI.',
      )
    }

    const responseText = await upstream.text()
    let replyJson: Record<string, unknown> | null = null
    try {
      const candidate = JSON.parse(responseText) as unknown
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        replyJson = candidate as Record<string, unknown>
      }
    } catch {
      replyJson = null
    }

    const settleTs = now()
    if (upstream.ok && replyJson) {
      const costUsd = spec.costUsd(model, replyJson)
      const creditsMicrocredits = usdToMicrocredits(costUsd)
      const t = spec.tokens(replyJson)
      await settleReservation(env.DB, {
        reservationId: reserved.reservationId,
        userId: session.userId,
        actualMicrocredits: creditsMicrocredits,
        now: settleTs,
        usageEvent: {
          userId: session.userId,
          endpoint: spec.endpoint,
          model,
          inputTokens: t.input,
          cachedInputTokens: t.cached,
          outputTokens: t.output,
          serviceTier: t.tier,
          costUsd,
          creditsMicrocredits,
          httpStatus: upstream.status,
          createdAt: settleTs,
        },
      })
    } else {
      await releaseReservation(env.DB, reserved.reservationId, {
        userId: session.userId,
        endpoint: spec.endpoint,
        model,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        serviceTier: null,
        costUsd: 0,
        creditsMicrocredits: 0,
        httpStatus: upstream.status,
        createdAt: settleTs,
      })
    }

    return new Response(responseText, {
      status: upstream.status,
      headers: copyUpstreamHeaders(upstream),
    })
  }

  app.post('/v1/responses', (c) =>
    forwardJson(c, {
      endpoint: '/v1/responses',
      maxBytes: MAX_RESPONSES_BYTES,
      validateModel: (model) => ALLOWED_MODELS.has(model),
      prepareBody: (body) => {
        if (body.stream === true || body.background === true) {
          return 'Streaming and background responses are not supported on hosted accounts.'
        }
        body.store = false
      },
      costUsd: (model, reply) =>
        responsesCostUsd(
          model,
          reply.usage as ResponsesUsage | undefined,
          typeof reply.service_tier === 'string' ? reply.service_tier : undefined,
        ),
      tokens: (reply) => {
        const usage = reply.usage as ResponsesUsage | undefined
        return {
          input: usage?.input_tokens ?? 0,
          cached: usage?.input_tokens_details?.cached_tokens ?? 0,
          output: usage?.output_tokens ?? 0,
          tier: typeof reply.service_tier === 'string' ? reply.service_tier : null,
        }
      },
    }),
  )

  app.post('/v1/decisions', (c) =>
    forwardJson(c, {
      endpoint: '/v1/decisions',
      maxBytes: MAX_DECISIONS_BYTES,
      validateModel: (model) => model === DECISIONS_MODEL,
      prepareBody: () => {},
      costUsd: (_model, reply) => decisionsCostUsd(reply.usage as DecisionsUsage | undefined),
      tokens: (reply) => {
        const usage = reply.usage as DecisionsUsage | undefined
        return {
          input: usage?.input_tokens ?? 0,
          cached: usage?.input_tokens_details?.cached_tokens ?? 0,
          output: 0,
          tier: null,
        }
      },
    }),
  )

  app.post('/v1/files', async (c) => {
    const session = await authenticateRequest(c, env, runtime)
    if (!session) {
      return openaiError(
        c,
        401,
        'invalid_session',
        'authentication_error',
        'Your Lectern sign-in is missing or expired.',
      )
    }
    if (!env.OPENAI_API_KEY) {
      return openaiError(
        c,
        503,
        'upstream_not_configured',
        'server_error',
        'Lectern hosted models are not configured yet.',
      )
    }

    const contentLength = Number(c.req.header('content-length') ?? 0)
    if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES) {
      return openaiError(
        c,
        413,
        'payload_too_large',
        'invalid_request_error',
        'File upload exceeds the 10 MB limit.',
      )
    }

    const ts = now()
    const balance = await getAccountBalance(env.DB, session.userId, ts)
    if (!balance) return reservationFailureResponse(c, 'no_account')
    if (balance.suspended) return reservationFailureResponse(c, 'account_suspended')
    if (balance.availableMicrocredits < 1) {
      return reservationFailureResponse(c, 'insufficient_credits')
    }

    let form: FormData
    try {
      form = await c.req.formData()
    } catch {
      return openaiError(
        c,
        400,
        'invalid_multipart',
        'invalid_request_error',
        'File upload must be multipart/form-data.',
      )
    }

    const purpose = form.get('purpose')
    const file: unknown = form.get('file')
    if (purpose !== 'user_data' || !isUploadedFile(file)) {
      return openaiError(
        c,
        400,
        'invalid_file_upload',
        'invalid_request_error',
        'Files must be uploaded with purpose user_data.',
      )
    }
    if (file.size > MAX_FILE_BYTES) {
      return openaiError(
        c,
        413,
        'payload_too_large',
        'invalid_request_error',
        'File upload exceeds the 10 MB limit.',
      )
    }

    const requestedSeconds = Number(form.get('expires_after[seconds]'))
    const ttlSeconds =
      Number.isFinite(requestedSeconds) && requestedSeconds >= 60
        ? Math.min(FILE_TTL_MAX_SECONDS, Math.trunc(requestedSeconds))
        : FILE_TTL_MAX_SECONDS

    const outbound = new FormData()
    outbound.set('file', file, file.name || 'slide.png')
    outbound.set('purpose', 'user_data')
    outbound.set('expires_after[anchor]', 'created_at')
    outbound.set('expires_after[seconds]', String(ttlSeconds))

    let upstream: Response
    try {
      upstream = await fetcher(`${upstreamBase}/v1/files`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        },
        body: outbound,
      })
    } catch {
      await recordUsageEvent(env.DB, {
        userId: session.userId,
        endpoint: '/v1/files',
        model: 'file',
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        serviceTier: null,
        costUsd: 0,
        creditsMicrocredits: 0,
        httpStatus: 502,
        createdAt: now(),
      })
      return openaiError(
        c,
        502,
        'upstream_unreachable',
        'server_error',
        'Lectern could not reach OpenAI.',
      )
    }

    const body = await upstream.text()
    await recordUsageEvent(env.DB, {
      userId: session.userId,
      endpoint: '/v1/files',
      model: 'file',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      serviceTier: null,
      costUsd: 0,
      creditsMicrocredits: 0,
      httpStatus: upstream.status,
      createdAt: now(),
    })

    return new Response(body, {
      status: upstream.status,
      headers: copyUpstreamHeaders(upstream),
    })
  })

  return app
}
