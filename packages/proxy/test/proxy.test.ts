import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.ts'
import type { ProxyEnv } from '../src/env.ts'
import { purgeOldRecords } from '../src/ledger.ts'
import { createTestDb } from './sqlite-d1.ts'

const ADMIN_TOKEN = 'admin-secret-token-for-tests'
const AUTH_SECRET = 'better-auth-test-secret-0123456789012'
const OPENAI_KEY = 'sk-upstream-secret-never-leaked'

const readJson = async <T>(res: Response): Promise<T> => JSON.parse(await res.text()) as T

async function setupSignedInUser(credits = 500) {
  const { raw, d1 } = createTestDb()
  const otps: string[] = []
  const upstreamCalls: { url: string; bodyText?: string; form?: FormData; headers: Headers }[] = []
  let nowMs = 1_700_000_000_000
  let upstreamStatus = 200
  let upstreamBody: unknown = {}
  let upstreamHeaders: Record<string, string> = {
    'x-ratelimit-limit-tokens': '2000000',
  }

  const env: ProxyEnv = {
    DB: d1,
    BETTER_AUTH_SECRET: AUTH_SECRET,
    ADMIN_TOKEN,
    OPENAI_API_KEY: OPENAI_KEY,
    OPENAI_UPSTREAM_URL: 'https://mock-openai.local',
    BETTER_AUTH_URL: 'https://api.lectern.stegra05.com',
    PILOT_INVITE_REQUIRED: 'true',
  }

  const app = createApp(env, {
    now: () => nowMs,
    sendOtpEmail: async (_email, otp) => {
      otps.push(otp)
    },
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers)
      if (init?.body instanceof FormData) {
        upstreamCalls.push({ url, form: init.body, headers })
      } else {
        upstreamCalls.push({ url, bodyText: String(init?.body ?? ''), headers })
      }
      return new Response(JSON.stringify(upstreamBody), {
        status: upstreamStatus,
        headers: { 'content-type': 'application/json', ...upstreamHeaders },
      })
    },
  })

  const inviteRes = await app.request('/admin/invites', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Test student', credits }),
  })
  const invite = await readJson<{ code: string }>(inviteRes)

  await app.request('/api/auth/request-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'pilot@tum.de', inviteCode: invite.code }),
  })

  const verifyRes = await app.request('/api/auth/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'pilot@tum.de', code: otps[0]!, inviteCode: invite.code }),
  })
  const { token } = await readJson<{ token: string }>(verifyRes)

  return {
    app,
    raw,
    d1,
    token,
    upstreamCalls,
    setUpstream(status: number, body: unknown, headers: Record<string, string> = {}) {
      upstreamStatus = status
      upstreamBody = body
      upstreamHeaders = { 'x-ratelimit-limit-tokens': '2000000', ...headers }
    },
    advanceTime: (ms: number) => {
      nowMs += ms
    },
  }
}

describe('OpenAI proxy routes, metering, allowlists, and retention', () => {
  it('forwards /v1/responses, forces store:false, meters credits, and preserves rate-limit headers', async () => {
    const ctx = await setupSignedInUser(500)
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    ctx.setUpstream(200, {
      id: 'resp_1',
      model: 'gpt-6-luna',
      status: 'completed',
      service_tier: 'fast',
      output_text: '{"cards":[]}',
      usage: {
        input_tokens: 100_000,
        output_tokens: 20_000,
        input_tokens_details: { cached_tokens: 50_000 },
      },
    })

    const res = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-6-luna',
        store: true,
        input: 'Secret lecture slide content about strategy',
      }),
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('x-ratelimit-limit-tokens')).toBe('2000000')
    expect(ctx.upstreamCalls).toHaveLength(1)
    expect(ctx.upstreamCalls[0]!.headers.get('authorization')).toBe(`Bearer ${OPENAI_KEY}`)
    const sent = JSON.parse(ctx.upstreamCalls[0]!.bodyText!) as { store: boolean }
    expect(sent.store).toBe(false)

    // Expected USD for luna fast:
    // ((50k * 0.1 + 50k * 0.01 + 20k * 0.5) * 2) / 1e6 = (5000 + 500 + 10000) * 2 / 1e6 = $0.031
    // In credits: $0.031 * 90 = 2.79 credits -> 2,790,000 microcredits -> 497 floored whole credits left
    const acct = await ctx.app.request('/v1/account', {
      headers: { Authorization: `Bearer ${ctx.token}` },
    })
    const acctBody = await readJson<{
      creditsRemaining: number
      microcreditsRemaining: number
    }>(acct)
    expect(acctBody.creditsRemaining).toBe(497)
    expect(acctBody.microcreditsRemaining).toBe(500_000_000 - 2_790_000)

    const logs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join('\n')
    expect(logs).not.toContain('Secret lecture slide content')
    expect(logs).not.toContain(OPENAI_KEY)
    logSpy.mockRestore()
    errSpy.mockRestore()
  })

  it('forwards /v1/decisions for gpt-6-luna and /v1/files with TTL clamped to 3600s', async () => {
    const ctx = await setupSignedInUser(500)

    ctx.setUpstream(200, {
      model: 'gpt-6-luna',
      answers: [{ type: 'predicate', probability: 0.9 }],
      usage: { input_tokens: 100_000, input_tokens_details: { cached_tokens: 0 } },
    })
    const dec = await ctx.app.request('/v1/decisions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'gpt-6-luna', input: [], questions: [] }),
    })
    expect(dec.status).toBe(200)
    // 100k * 0.1 / 1e6 = $0.01 = 0.9 credits = 900,000 microcredits
    const usageRow = ctx.raw
      .prepare('SELECT endpoint, cost_usd, credits_microcredits FROM usage_events LIMIT 1')
      .get() as { endpoint: string; cost_usd: number; credits_microcredits: number }
    expect(usageRow.endpoint).toBe('/v1/decisions')
    expect(usageRow.cost_usd).toBeCloseTo(0.01, 6)
    expect(usageRow.credits_microcredits).toBe(900_000)

    ctx.setUpstream(200, { id: 'file_123' })
    const form = new FormData()
    form.set('purpose', 'user_data')
    form.set('expires_after[anchor]', 'created_at')
    form.set('expires_after[seconds]', '86400')
    form.set('file', new File(['png-bytes'], 'slide-1.png', { type: 'image/png' }))
    const fileRes = await ctx.app.request('/v1/files', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}` },
      body: form,
    })
    expect(fileRes.status).toBe(200)
    const forwardedForm = ctx.upstreamCalls[1]!.form!
    expect(forwardedForm.get('expires_after[seconds]')).toBe('3600')
    expect(forwardedForm.get('expires_after[anchor]')).toBe('created_at')
  })

  it('rejects disallowed models, unauthenticated calls, suspended accounts, and exhausted credits', async () => {
    const ctx = await setupSignedInUser(1)

    const unauth = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna' }),
    })
    expect(unauth.status).toBe(401)

    const badModel = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5-pro' }),
    })
    expect(badModel.status).toBe(400)
    expect(await badModel.json()).toMatchObject({ error: { code: 'model_not_allowed' } })

    const streamed = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', stream: true, input: 'hi' }),
    })
    expect(streamed.status).toBe(400)
    expect(await streamed.json()).toMatchObject({ error: { code: 'unsupported_request_option' } })

    const background = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', background: true, input: 'hi' }),
    })
    expect(background.status).toBe(400)
    expect(await background.json()).toMatchObject({
      error: { code: 'unsupported_request_option' },
    })
    expect(ctx.upstreamCalls).toHaveLength(0)

    // Burn the single credit via a $0.02 call (1.8 credits -> clamps balance to 0)
    ctx.setUpstream(200, {
      id: 'resp_burn',
      model: 'gpt-6-luna',
      status: 'completed',
      usage: {
        input_tokens: 200_000,
        output_tokens: 0,
        input_tokens_details: { cached_tokens: 0 },
      },
    })
    const first = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', input: 'hi' }),
    })
    expect(first.status).toBe(200)

    const empty = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', input: 'hi again' }),
    })
    expect(empty.status).toBe(402)
    expect(await empty.json()).toMatchObject({ error: { code: 'insufficient_credits' } })
    expect(ctx.upstreamCalls).toHaveLength(1)

    // Top up and suspend
    await ctx.app.request('/admin/accounts/pilot%40tum.de/credits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ deltaCredits: 50 }),
    })
    await ctx.app.request('/admin/accounts/pilot%40tum.de/suspend', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ suspended: true }),
    })
    const suspended = await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', input: 'blocked' }),
    })
    expect(suspended.status).toBe(403)
    expect(await suspended.json()).toMatchObject({ error: { code: 'account_suspended' } })
  })

  it('purges usage events older than 90 days', async () => {
    const ctx = await setupSignedInUser(500)
    ctx.setUpstream(200, {
      id: 'resp_old',
      model: 'gpt-6-luna',
      status: 'completed',
      usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 0 } },
    })
    await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', input: 'day 0' }),
    })

    ctx.advanceTime(91 * 86_400_000)
    await ctx.app.request('/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', input: 'day 91' }),
    })

    expect(ctx.raw.prepare('SELECT COUNT(*) AS c FROM usage_events').get()).toEqual({ c: 2 })
    await purgeOldRecords(ctx.d1, 1_700_000_000_000 + 91 * 86_400_000)
    expect(ctx.raw.prepare('SELECT COUNT(*) AS c FROM usage_events').get()).toEqual({ c: 1 })
  })
})
