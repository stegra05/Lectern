import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.ts'
import type { ProxyEnv } from '../src/env.ts'
import { createTestDb } from './sqlite-d1.ts'

const ADMIN_TOKEN = 'admin-secret-token-for-tests'
const AUTH_SECRET = 'better-auth-test-secret-0123456789012'

function setup(overrides: Partial<ProxyEnv> = {}) {
  const { raw, d1 } = createTestDb()
  const sentOtps: { email: string; otp: string }[] = []
  let nowMs = 1_700_000_000_000
  const env: ProxyEnv = {
    DB: d1,
    BETTER_AUTH_SECRET: AUTH_SECRET,
    ADMIN_TOKEN,
    BETTER_AUTH_URL: 'https://api.lectern.stegra05.com',
    PILOT_INVITE_REQUIRED: 'true',
    ...overrides,
  }
  const app = createApp(env, {
    now: () => nowMs,
    sendOtpEmail: async (email, otp) => {
      sentOtps.push({ email, otp })
    },
  })
  return {
    app,
    raw,
    sentOtps,
    advanceTime: (ms: number) => {
      nowMs += ms
    },
  }
}

const readJson = async <T>(res: Response): Promise<T> => JSON.parse(await res.text()) as T

async function mintInvite(app: ReturnType<typeof createApp>, credits = 500, maxUses = 1) {
  const res = await app.request('/admin/invites', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ label: 'Pilot user', credits, maxUses }),
  })
  expect(res.status).toBe(201)
  return readJson<{ code: string; prefix: string }>(res)
}

describe('hosted auth with Better Auth email OTP and pilot invites', () => {
  it('signs up with an invite, returns a bearer token, allows returning login without invite, and deletes all data', async () => {
    const { app, raw, sentOtps } = setup()
    const invite = await mintInvite(app, 500)

    const noInvite = await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Student@TUM.de' }),
    })
    expect(noInvite.status).toBe(400)
    expect(await noInvite.json()).toMatchObject({ error: 'invite_required' })

    const badInvite = await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Student@TUM.de', inviteCode: 'LECTERN-NOPE-0000' }),
    })
    expect(badInvite.status).toBe(403)
    expect(await badInvite.json()).toMatchObject({ error: 'invalid_invite' })

    const reqCode = await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.5',
      },
      body: JSON.stringify({ email: 'Student@TUM.de', inviteCode: invite.code }),
    })
    expect(reqCode.status).toBe(200)
    expect(await reqCode.json()).toEqual({ ok: true, isNewUser: true })
    expect(sentOtps).toHaveLength(1)
    const otp1 = sentOtps[0]!.otp
    expect(otp1).toMatch(/^\d{6}$/)

    // A wrong OTP must fail without burning the invite's single use.
    const wrongVerify = await app.request('/api/auth/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@tum.de', code: '000000', inviteCode: invite.code }),
    })
    expect(wrongVerify.status).toBe(401)
    const inviteRowBefore = raw
      .prepare('SELECT uses FROM invites WHERE code_prefix = ?')
      .get(invite.prefix) as { uses: number }
    expect(inviteRowBefore.uses).toBe(0)

    const verify = await app.request('/api/auth/verify-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'cf-connecting-ip': '203.0.113.5',
        'x-forwarded-for': '203.0.113.5',
      },
      body: JSON.stringify({ email: 'student@tum.de', code: otp1, inviteCode: invite.code }),
    })
    expect(verify.status).toBe(200)
    const signed = await readJson<{
      ok: boolean
      token: string
      account: { email: string; creditsRemaining: number; creditsInitial: number }
    }>(verify)
    expect(signed.ok).toBe(true)
    expect(signed.token).toBeTruthy()
    expect(signed.account).toMatchObject({
      email: 'student@tum.de',
      creditsRemaining: 500,
      creditsInitial: 500,
    })

    // IP headers must be stripped so session rows store no client IP.
    const sessionRow = raw.prepare('SELECT ipAddress FROM session').get() as {
      ipAddress: string | null
    }
    expect(sessionRow.ipAddress).toBeFalsy()

    // A second signup with the now-used single-use invite is refused.
    const reuseInvite = await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'other@tum.de', inviteCode: invite.code }),
    })
    expect(reuseInvite.status).toBe(403)

    // Existing account can read /v1/account with Bearer token.
    const acct = await app.request('/v1/account', {
      headers: { Authorization: `Bearer ${signed.token}` },
    })
    expect(acct.status).toBe(200)
    expect(await acct.json()).toMatchObject({
      email: 'student@tum.de',
      creditsRemaining: 500,
      creditsInitial: 500,
      suspended: false,
    })

    // Sign out revokes the token.
    const signOut = await app.request('/v1/account/sign-out', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signed.token}` },
    })
    expect(signOut.status).toBe(200)
    const afterOut = await app.request('/v1/account', {
      headers: { Authorization: `Bearer ${signed.token}` },
    })
    expect(afterOut.status).toBe(401)

    // Returning user signs in again with email + OTP and no invite code.
    const reqAgain = await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@tum.de' }),
    })
    expect(reqAgain.status).toBe(200)
    expect(await reqAgain.json()).toEqual({ ok: true, isNewUser: false })
    const otp2 = sentOtps[1]!.otp

    const verifyAgain = await app.request('/api/auth/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@tum.de', code: otp2 }),
    })
    expect(verifyAgain.status).toBe(200)
    const signed2 = await readJson<{ token: string }>(verifyAgain)

    // Deleting the account wipes user, sessions, credit account, and verification rows.
    const del = await app.request('/v1/account', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${signed2.token}` },
    })
    expect(del.status).toBe(200)
    expect(raw.prepare('SELECT COUNT(*) AS c FROM "user"').get()).toEqual({ c: 0 })
    expect(raw.prepare('SELECT COUNT(*) AS c FROM session').get()).toEqual({ c: 0 })
    expect(raw.prepare('SELECT COUNT(*) AS c FROM credit_accounts').get()).toEqual({ c: 0 })
    expect(raw.prepare('SELECT COUNT(*) AS c FROM verification').get()).toEqual({ c: 0 })
  })

  it('does not expose un-gated Better Auth sign-in routes', async () => {
    const { app } = setup()
    const res = await app.request('/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'attacker@tum.de', otp: '123456' }),
    })
    expect(res.status).toBe(404)
  })

  it('deletes an account even when the session is older than 24 hours', async () => {
    const { app, raw, sentOtps } = setup()
    const invite = await mintInvite(app, 500)

    await app.request('/api/auth/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'aged@tum.de', inviteCode: invite.code }),
    })
    const verify = await app.request('/api/auth/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'aged@tum.de',
        code: sentOtps[0]!.otp,
        inviteCode: invite.code,
      }),
    })
    const { token } = await readJson<{ token: string }>(verify)

    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString()
    raw.prepare('UPDATE session SET createdAt = ?').run(twoDaysAgo)

    const del = await app.request('/v1/account', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(del.status).toBe(200)
    expect(raw.prepare('SELECT COUNT(*) AS c FROM "user"').get()).toEqual({ c: 0 })
  })
})
