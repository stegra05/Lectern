/** Atomic D1 credit reservations, usage settlement, and 90-day retention purge. */

import { microcreditsToCredits } from './pricing.ts'

const RESERVATION_TTL_MS = 5 * 60_000
const USAGE_RETENTION_MS = 90 * 86_400_000

export interface AccountBalance {
  balanceMicrocredits: number
  initialMicrocredits: number
  availableMicrocredits: number
  creditsRemaining: number
  creditsInitial: number
  suspended: boolean
}

export interface UsageEventInput {
  userId: string
  endpoint: string
  model: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  serviceTier: string | null
  costUsd: number
  creditsMicrocredits: number
  httpStatus: number
  createdAt: number
}

export type ReserveResult =
  | { ok: true; reservationId: string }
  | { ok: false; reason: 'no_account' | 'account_suspended' | 'insufficient_credits' }

export async function getAccountBalance(
  db: D1Database,
  userId: string,
  now: number,
): Promise<AccountBalance | null> {
  const [, rowResult] = await db.batch([
    db
      .prepare('DELETE FROM credit_reservations WHERE user_id = ? AND expires_at <= ?')
      .bind(userId, now),
    db
      .prepare(
        `SELECT
          ca.balance_microcredits,
          ca.initial_microcredits,
          ca.suspended,
          COALESCE((SELECT SUM(cr.amount_microcredits) FROM credit_reservations cr WHERE cr.user_id = ca.user_id AND cr.expires_at > ?), 0) AS reserved
        FROM credit_accounts ca
        WHERE ca.user_id = ?`,
      )
      .bind(now, userId),
  ])

  const row = rowResult?.results?.[0] as
    | {
        balance_microcredits: number
        initial_microcredits: number
        suspended: number
        reserved: number
      }
    | undefined

  if (!row) return null
  const availableMicrocredits = Math.max(0, row.balance_microcredits - row.reserved)
  return {
    balanceMicrocredits: row.balance_microcredits,
    initialMicrocredits: row.initial_microcredits,
    availableMicrocredits,
    creditsRemaining: microcreditsToCredits(availableMicrocredits),
    creditsInitial: microcreditsToCredits(row.initial_microcredits),
    suspended: row.suspended !== 0,
  }
}

export async function reserveCredits(
  db: D1Database,
  userId: string,
  desiredMicrocredits: number,
  now: number,
): Promise<ReserveResult> {
  const reservationId = crypto.randomUUID()
  const expiresAt = now + RESERVATION_TTL_MS
  const desired = Math.max(1, Math.trunc(desiredMicrocredits))

  const [, insertResult, accountResult] = await db.batch([
    db
      .prepare('DELETE FROM credit_reservations WHERE user_id = ? AND expires_at <= ?')
      .bind(userId, now),
    db
      .prepare(
        `INSERT INTO credit_reservations (id, user_id, amount_microcredits, expires_at)
        SELECT
          ?1,
          ?2,
          MIN(
            ?3,
            ca.balance_microcredits - COALESCE(
              (SELECT SUM(cr.amount_microcredits) FROM credit_reservations cr WHERE cr.user_id = ?2 AND cr.expires_at > ?4),
              0
            )
          ),
          ?5
        FROM credit_accounts ca
        WHERE ca.user_id = ?2
          AND ca.suspended = 0
          AND (
            ca.balance_microcredits - COALESCE(
              (SELECT SUM(cr.amount_microcredits) FROM credit_reservations cr WHERE cr.user_id = ?2 AND cr.expires_at > ?4),
              0
            )
          ) >= 1`,
      )
      .bind(reservationId, userId, desired, now, expiresAt),
    db
      .prepare('SELECT suspended, balance_microcredits FROM credit_accounts WHERE user_id = ?')
      .bind(userId),
  ])

  if ((insertResult?.meta?.changes ?? 0) === 1) {
    return { ok: true, reservationId }
  }

  const account = accountResult?.results?.[0] as
    { suspended: number; balance_microcredits: number } | undefined
  if (!account) return { ok: false, reason: 'no_account' }
  if (account.suspended !== 0) return { ok: false, reason: 'account_suspended' }
  return { ok: false, reason: 'insufficient_credits' }
}

export async function settleReservation(
  db: D1Database,
  input: {
    reservationId: string
    userId: string
    actualMicrocredits: number
    usageEvent: UsageEventInput
    now: number
  },
): Promise<void> {
  const charge = Math.max(0, Math.trunc(input.actualMicrocredits))
  const e = input.usageEvent
  await db.batch([
    db.prepare('DELETE FROM credit_reservations WHERE id = ?').bind(input.reservationId),
    db
      .prepare(
        'UPDATE credit_accounts SET balance_microcredits = MAX(0, balance_microcredits - ?), updated_at = ? WHERE user_id = ?',
      )
      .bind(charge, input.now, input.userId),
    db
      .prepare(
        `INSERT INTO usage_events (
          id, user_id, endpoint, model, input_tokens, cached_input_tokens,
          output_tokens, service_tier, cost_usd, credits_microcredits, http_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        e.userId,
        e.endpoint,
        e.model,
        e.inputTokens,
        e.cachedInputTokens,
        e.outputTokens,
        e.serviceTier,
        e.costUsd,
        e.creditsMicrocredits,
        e.httpStatus,
        e.createdAt,
      ),
  ])
}

export async function releaseReservation(
  db: D1Database,
  reservationId: string,
  usageEvent?: UsageEventInput,
): Promise<void> {
  if (!usageEvent) {
    await db.prepare('DELETE FROM credit_reservations WHERE id = ?').bind(reservationId).run()
    return
  }
  await db.batch([
    db.prepare('DELETE FROM credit_reservations WHERE id = ?').bind(reservationId),
    db
      .prepare(
        `INSERT INTO usage_events (
          id, user_id, endpoint, model, input_tokens, cached_input_tokens,
          output_tokens, service_tier, cost_usd, credits_microcredits, http_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        usageEvent.userId,
        usageEvent.endpoint,
        usageEvent.model,
        usageEvent.inputTokens,
        usageEvent.cachedInputTokens,
        usageEvent.outputTokens,
        usageEvent.serviceTier,
        usageEvent.costUsd,
        usageEvent.creditsMicrocredits,
        usageEvent.httpStatus,
        usageEvent.createdAt,
      ),
  ])
}

export async function recordUsageEvent(db: D1Database, event: UsageEventInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO usage_events (
        id, user_id, endpoint, model, input_tokens, cached_input_tokens,
        output_tokens, service_tier, cost_usd, credits_microcredits, http_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      event.userId,
      event.endpoint,
      event.model,
      event.inputTokens,
      event.cachedInputTokens,
      event.outputTokens,
      event.serviceTier,
      event.costUsd,
      event.creditsMicrocredits,
      event.httpStatus,
      event.createdAt,
    )
    .run()
}

export async function purgeOldRecords(db: D1Database, now: number): Promise<void> {
  const cutoffMs = now - USAGE_RETENTION_MS
  const cutoffIso = new Date(now).toISOString()
  await db.batch([
    db.prepare('DELETE FROM usage_events WHERE created_at < ?').bind(cutoffMs),
    db.prepare('DELETE FROM credit_reservations WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM verification WHERE expiresAt < ?').bind(cutoffIso),
  ])
}
