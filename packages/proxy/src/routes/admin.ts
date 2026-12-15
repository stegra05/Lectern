/** Operator endpoints for pilot invites, account inspection, top-ups, and suspension. */

import { Hono } from 'hono'
import { z } from 'zod'
import { generateInviteCode, sha256Hex, timingSafeEqual } from '../crypto.ts'
import type { ProxyEnv, ProxyRuntime } from '../env.ts'
import {
  DEFAULT_PILOT_CREDITS,
  MICROCREDITS_PER_CREDIT,
  microcreditsToCredits,
} from '../pricing.ts'

const createInviteSchema = z.object({
  label: z.string().trim().min(1).max(120),
  credits: z.number().int().positive().max(100_000).default(DEFAULT_PILOT_CREDITS),
  maxUses: z.number().int().positive().max(100).default(1),
  expiresDays: z.number().int().positive().max(365).optional(),
})

const topupSchema = z.object({
  deltaCredits: z.number().int().min(-100_000).max(100_000),
})

const suspendSchema = z.object({
  suspended: z.boolean(),
})

async function requireAdmin(header: string | undefined, env: ProxyEnv): Promise<boolean> {
  if (!header?.startsWith('Bearer ')) return false
  const candidate = header.slice('Bearer '.length).trim()
  if (!candidate || !env.ADMIN_TOKEN) return false
  return timingSafeEqual(candidate, env.ADMIN_TOKEN)
}

async function resolveAccountId(db: D1Database, identifier: string): Promise<string | null> {
  const clean = decodeURIComponent(identifier).trim()
  const row = await db
    .prepare(
      `SELECT u.id
       FROM "user" u
       JOIN credit_accounts ca ON ca.user_id = u.id
       WHERE u.id = ? OR LOWER(u.email) = LOWER(?)`,
    )
    .bind(clean, clean)
    .first<{ id: string }>()
  return row?.id ?? null
}

export function adminRoutes(env: ProxyEnv, runtime?: ProxyRuntime): Hono {
  const app = new Hono()
  const now = () => runtime?.now?.() ?? Date.now()

  app.use('/admin/*', async (c, next) => {
    if (!(await requireAdmin(c.req.header('authorization'), env))) {
      return c.json({ error: 'unauthorized', message: 'Valid admin bearer token required.' }, 401)
    }
    await next()
  })

  app.post('/admin/invites', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = createInviteSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', message: 'Invalid invite payload.' }, 400)
    }

    const code = generateInviteCode()
    const codeHash = await sha256Hex(code)
    const codePrefix = code.slice(0, 12)
    const initialMicrocredits = parsed.data.credits * MICROCREDITS_PER_CREDIT
    const ts = now()
    const expiresAt = parsed.data.expiresDays ? ts + parsed.data.expiresDays * 86_400_000 : null

    await env.DB.prepare(
      `INSERT INTO invites (
        code_hash, code_prefix, label, initial_microcredits, max_uses, uses, created_at, expires_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
    )
      .bind(
        codeHash,
        codePrefix,
        parsed.data.label,
        initialMicrocredits,
        parsed.data.maxUses,
        ts,
        expiresAt,
      )
      .run()

    return c.json(
      {
        code,
        prefix: codePrefix,
        label: parsed.data.label,
        credits: parsed.data.credits,
        maxUses: parsed.data.maxUses,
        expiresAt,
      },
      201,
    )
  })

  app.get('/admin/invites', async (c) => {
    const rows = await env.DB.prepare(
      `SELECT code_prefix, label, initial_microcredits, max_uses, uses, created_at, expires_at, revoked_at
       FROM invites
       ORDER BY created_at DESC`,
    ).all<{
      code_prefix: string
      label: string
      initial_microcredits: number
      max_uses: number
      uses: number
      created_at: number
      expires_at: number | null
      revoked_at: number | null
    }>()

    return c.json({
      invites: (rows.results ?? []).map((r) => ({
        prefix: r.code_prefix,
        label: r.label,
        credits: microcreditsToCredits(r.initial_microcredits),
        maxUses: r.max_uses,
        uses: r.uses,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        revokedAt: r.revoked_at,
      })),
    })
  })

  app.delete('/admin/invites/:prefix', async (c) => {
    const prefix = decodeURIComponent(c.req.param('prefix')).trim().toUpperCase()
    const res = await env.DB.prepare(
      'UPDATE invites SET revoked_at = ? WHERE code_prefix = ? AND revoked_at IS NULL',
    )
      .bind(now(), prefix)
      .run()
    if ((res.meta?.changes ?? 0) === 0) {
      return c.json({ error: 'not_found', message: 'Active invite prefix not found.' }, 404)
    }
    return c.json({ ok: true, prefix })
  })

  app.get('/admin/accounts', async (c) => {
    const rows = await env.DB.prepare(
      `SELECT
        u.id AS user_id,
        u.email AS email,
        ca.balance_microcredits,
        ca.initial_microcredits,
        ca.suspended,
        ca.created_at,
        ca.updated_at,
        COALESCE((SELECT COUNT(*) FROM usage_events ue WHERE ue.user_id = u.id), 0) AS calls,
        COALESCE((SELECT SUM(ue.cost_usd) FROM usage_events ue WHERE ue.user_id = u.id), 0) AS spent_usd
       FROM "user" u
       JOIN credit_accounts ca ON ca.user_id = u.id
       ORDER BY ca.created_at DESC`,
    ).all<{
      user_id: string
      email: string
      balance_microcredits: number
      initial_microcredits: number
      suspended: number
      created_at: number
      updated_at: number
      calls: number
      spent_usd: number
    }>()

    return c.json({
      accounts: (rows.results ?? []).map((r) => ({
        userId: r.user_id,
        email: r.email,
        creditsRemaining: microcreditsToCredits(r.balance_microcredits),
        creditsInitial: microcreditsToCredits(r.initial_microcredits),
        suspended: r.suspended !== 0,
        calls: r.calls,
        spentUsd: r.spent_usd,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    })
  })

  app.post('/admin/accounts/:id/credits', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = topupSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', message: 'Invalid credit delta.' }, 400)
    }
    const userId = await resolveAccountId(env.DB, c.req.param('id'))
    if (!userId) return c.json({ error: 'not_found', message: 'Account not found.' }, 404)

    const deltaMicro = parsed.data.deltaCredits * MICROCREDITS_PER_CREDIT
    const ts = now()
    await env.DB.prepare(
      `UPDATE credit_accounts
       SET balance_microcredits = MAX(0, balance_microcredits + ?),
           initial_microcredits = CASE WHEN ? > 0 THEN initial_microcredits + ? ELSE initial_microcredits END,
           updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(deltaMicro, deltaMicro, deltaMicro, ts, userId)
      .run()

    const updated = await env.DB.prepare(
      'SELECT balance_microcredits, initial_microcredits FROM credit_accounts WHERE user_id = ?',
    )
      .bind(userId)
      .first<{ balance_microcredits: number; initial_microcredits: number }>()

    return c.json({
      userId,
      creditsRemaining: microcreditsToCredits(updated?.balance_microcredits ?? 0),
      creditsInitial: microcreditsToCredits(updated?.initial_microcredits ?? 0),
    })
  })

  app.post('/admin/accounts/:id/suspend', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = suspendSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ error: 'invalid_request', message: 'Invalid suspend payload.' }, 400)
    }
    const userId = await resolveAccountId(env.DB, c.req.param('id'))
    if (!userId) return c.json({ error: 'not_found', message: 'Account not found.' }, 404)

    await env.DB.prepare(
      'UPDATE credit_accounts SET suspended = ?, updated_at = ? WHERE user_id = ?',
    )
      .bind(parsed.data.suspended ? 1 : 0, now(), userId)
      .run()

    return c.json({ userId, suspended: parsed.data.suspended })
  })

  return app
}
