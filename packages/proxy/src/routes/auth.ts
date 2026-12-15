/** Auth endpoints: Email OTP with pilot invite gate, account info, sign-out, deletion. */

import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { createAuth, sanitizedAuthHeaders } from '../auth.ts'
import { normalizeInviteCode, sha256Hex } from '../crypto.ts'
import type { ProxyEnv, ProxyRuntime } from '../env.ts'
import { getAccountBalance } from '../ledger.ts'
import { DEFAULT_PILOT_CREDITS, MICROCREDITS_PER_CREDIT } from '../pricing.ts'

const requestCodeSchema = z.object({
  email: z.string().trim().email(),
  inviteCode: z.string().trim().optional(),
})

const verifyCodeSchema = z.object({
  email: z.string().trim().email(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
  inviteCode: z.string().trim().optional(),
})

export interface AuthenticatedSession {
  userId: string
  email: string
}

export async function authenticateRequest(
  c: Context,
  env: ProxyEnv,
  runtime?: ProxyRuntime,
): Promise<AuthenticatedSession | null> {
  const auth = createAuth(env, { runtime })
  const result = await auth.api.getSession({
    headers: sanitizedAuthHeaders(c.req.raw.headers),
  })
  if (!result?.user) return null
  return { userId: result.user.id, email: result.user.email }
}

export function authRoutes(env: ProxyEnv, runtime?: ProxyRuntime): Hono {
  const app = new Hono()
  const now = () => runtime?.now?.() ?? Date.now()
  const inviteRequired = env.PILOT_INVITE_REQUIRED !== 'false'

  app.post('/api/auth/request-code', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = requestCodeSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ error: 'invalid_email', message: 'Enter a valid email address.' }, 400)
    }

    const email = parsed.data.email.toLowerCase()
    const existing = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?')
      .bind(email)
      .first<{ id: string }>()

    if (!existing && inviteRequired) {
      const code = parsed.data.inviteCode
      if (!code) {
        return c.json(
          {
            error: 'invite_required',
            message: 'A pilot invite code is required to create an account.',
          },
          400,
        )
      }
      const codeHash = await sha256Hex(normalizeInviteCode(code))
      const invite = await env.DB.prepare(
        'SELECT uses, max_uses, expires_at, revoked_at FROM invites WHERE code_hash = ?',
      )
        .bind(codeHash)
        .first<{
          uses: number
          max_uses: number
          expires_at: number | null
          revoked_at: number | null
        }>()
      const ts = now()
      if (
        !invite ||
        invite.revoked_at !== null ||
        invite.uses >= invite.max_uses ||
        (invite.expires_at !== null && invite.expires_at <= ts)
      ) {
        return c.json(
          {
            error: 'invalid_invite',
            message: 'This invite code is not valid or has already been used.',
          },
          403,
        )
      }
    }

    const auth = createAuth(env, { runtime })
    await auth.api.sendVerificationOTP({
      body: { email, type: 'sign-in' },
      headers: sanitizedAuthHeaders(c.req.raw.headers),
    })

    return c.json({ ok: true, isNewUser: !existing })
  })

  app.post('/api/auth/verify-code', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = verifyCodeSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', message: 'Enter your email and the 6-digit code.' },
        400,
      )
    }

    const email = parsed.data.email.toLowerCase()
    const ts = now()
    const existing = await env.DB.prepare('SELECT id FROM "user" WHERE email = ?')
      .bind(email)
      .first<{ id: string }>()

    const needsInvite = !existing && inviteRequired
    let claimedHash: string | null = null
    let initialMicrocredits = DEFAULT_PILOT_CREDITS * MICROCREDITS_PER_CREDIT

    if (needsInvite) {
      const code = parsed.data.inviteCode
      if (!code) {
        return c.json(
          {
            error: 'invite_required',
            message: 'A pilot invite code is required to create an account.',
          },
          400,
        )
      }
      const codeHash = await sha256Hex(normalizeInviteCode(code))
      const claim = await env.DB.prepare(
        `UPDATE invites
         SET uses = uses + 1
         WHERE code_hash = ?
           AND revoked_at IS NULL
           AND uses < max_uses
           AND (expires_at IS NULL OR expires_at > ?)`,
      )
        .bind(codeHash, ts)
        .run()
      if ((claim.meta?.changes ?? 0) !== 1) {
        return c.json(
          {
            error: 'invalid_invite',
            message: 'This invite code is not valid or has already been used.',
          },
          403,
        )
      }
      claimedHash = codeHash
      const row = await env.DB.prepare(
        'SELECT initial_microcredits FROM invites WHERE code_hash = ?',
      )
        .bind(codeHash)
        .first<{ initial_microcredits: number }>()
      if (row) initialMicrocredits = row.initial_microcredits
    }

    const rollbackInvite = async () => {
      if (!claimedHash) return
      await env.DB.prepare('UPDATE invites SET uses = MAX(0, uses - 1) WHERE code_hash = ?')
        .bind(claimedHash)
        .run()
    }

    const auth = createAuth(env, { allowSignup: needsInvite || !inviteRequired, runtime })
    let signInResponse: Response
    try {
      signInResponse = await auth.api.signInEmailOTP({
        body: { email, otp: parsed.data.code },
        headers: sanitizedAuthHeaders(c.req.raw.headers),
        asResponse: true,
      })
    } catch {
      await rollbackInvite()
      return c.json({ error: 'invalid_code', message: 'That code is wrong or expired.' }, 401)
    }

    if (!signInResponse.ok) {
      await rollbackInvite()
      return c.json({ error: 'invalid_code', message: 'That code is wrong or expired.' }, 401)
    }

    const body = JSON.parse(await signInResponse.text()) as {
      token?: string
      user?: { id: string; email: string }
    }
    const token = signInResponse.headers.get('set-auth-token') ?? body.token
    const userId =
      body.user?.id ??
      (
        await env.DB.prepare('SELECT id FROM "user" WHERE email = ?')
          .bind(email)
          .first<{ id: string }>()
      )?.id

    if (!token || !userId) {
      await rollbackInvite()
      return c.json({ error: 'auth_failed', message: 'Could not start a session.' }, 500)
    }

    await env.DB.prepare(
      `INSERT OR IGNORE INTO credit_accounts (
        user_id, invite_hash, balance_microcredits, initial_microcredits, suspended, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
    )
      .bind(userId, claimedHash, initialMicrocredits, initialMicrocredits, ts, ts)
      .run()

    const balance = await getAccountBalance(env.DB, userId, ts)
    return c.json({
      ok: true,
      token,
      account: {
        email,
        creditsRemaining: balance?.creditsRemaining ?? 0,
        creditsInitial: balance?.creditsInitial ?? 0,
        microcreditsRemaining: balance?.availableMicrocredits ?? 0,
        microcreditsInitial: balance?.initialMicrocredits ?? 0,
        suspended: balance?.suspended ?? false,
      },
    })
  })

  app.get('/v1/account', async (c) => {
    const session = await authenticateRequest(c, env, runtime)
    if (!session) {
      return c.json(
        {
          error: {
            code: 'invalid_session',
            type: 'authentication_error',
            message: 'Your session is missing or expired.',
          },
        },
        401,
      )
    }
    const balance = await getAccountBalance(env.DB, session.userId, now())
    return c.json({
      email: session.email,
      creditsRemaining: balance?.creditsRemaining ?? 0,
      creditsInitial: balance?.creditsInitial ?? 0,
      microcreditsRemaining: balance?.availableMicrocredits ?? 0,
      microcreditsInitial: balance?.initialMicrocredits ?? 0,
      suspended: balance?.suspended ?? false,
    })
  })

  app.post('/v1/account/sign-out', async (c) => {
    const session = await authenticateRequest(c, env, runtime)
    if (!session) {
      return c.json(
        {
          error: {
            code: 'invalid_session',
            type: 'authentication_error',
            message: 'Your session is missing or expired.',
          },
        },
        401,
      )
    }
    const auth = createAuth(env, { runtime })
    await auth.api.signOut({ headers: sanitizedAuthHeaders(c.req.raw.headers) })
    return c.json({ ok: true })
  })

  app.delete('/v1/account', async (c) => {
    const session = await authenticateRequest(c, env, runtime)
    if (!session) {
      return c.json(
        {
          error: {
            code: 'invalid_session',
            type: 'authentication_error',
            message: 'Your session is missing or expired.',
          },
        },
        401,
      )
    }
    const auth = createAuth(env, { runtime })
    await auth.api.deleteUser({ body: {}, headers: sanitizedAuthHeaders(c.req.raw.headers) })
    return c.json({ ok: true })
  })

  return app
}
