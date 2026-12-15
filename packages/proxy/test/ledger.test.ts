import { describe, expect, it } from 'vitest'
import {
  getAccountBalance,
  releaseReservation,
  reserveCredits,
  settleReservation,
} from '../src/ledger.ts'
import { decisionsCostUsd, responsesCostUsd, usdToMicrocredits } from '../src/pricing.ts'
import { createTestDb } from './sqlite-d1.ts'

describe('credit pricing and atomic D1 ledger', () => {
  it('computes USD and microcredits across luna, terra, fast, and decisions', () => {
    const lunaFast = responsesCostUsd(
      'gpt-6-luna',
      {
        input_tokens: 100_000,
        output_tokens: 20_000,
        input_tokens_details: { cached_tokens: 50_000 },
      },
      'fast',
    )
    expect(lunaFast).toBeCloseTo(0.031, 6)
    expect(usdToMicrocredits(lunaFast)).toBe(2_790_000)

    const terra = responsesCostUsd('gpt-6.1-terra', {
      input_tokens: 10_000,
      output_tokens: 1_000,
      input_tokens_details: { cached_tokens: 0 },
    })
    expect(terra).toBeCloseTo(0.015, 6)

    expect(decisionsCostUsd({ input_tokens: 100_000 })).toBeCloseTo(0.01, 6)
  })

  it('reserves, settles, and releases microcredits atomically', async () => {
    const { raw, d1 } = createTestDb()
    const now = 1_700_000_000_000
    raw
      .prepare(
        'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)',
      )
      .run('u1', 'u1', 'u1@tum.de', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')
    raw
      .prepare(
        'INSERT INTO credit_accounts (user_id, invite_hash, balance_microcredits, initial_microcredits, suspended, created_at, updated_at) VALUES (?, NULL, ?, ?, 0, ?, ?)',
      )
      .run('u1', 200_000, 200_000, now, now)

    const r1 = await reserveCredits(d1, 'u1', 150_000, now)
    const r2 = await reserveCredits(d1, 'u1', 150_000, now)
    const r3 = await reserveCredits(d1, 'u1', 150_000, now)
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r3).toEqual({ ok: false, reason: 'insufficient_credits' })

    if (r1.ok) {
      await settleReservation(d1, {
        reservationId: r1.reservationId,
        userId: 'u1',
        actualMicrocredits: 80_000,
        now,
        usageEvent: {
          userId: 'u1',
          endpoint: '/v1/responses',
          model: 'gpt-6-luna',
          inputTokens: 100,
          cachedInputTokens: 0,
          outputTokens: 10,
          serviceTier: null,
          costUsd: 0.0001,
          creditsMicrocredits: 80_000,
          httpStatus: 200,
          createdAt: now,
        },
      })
    }
    if (r2.ok) await releaseReservation(d1, r2.reservationId)

    const balance = await getAccountBalance(d1, 'u1', now)
    expect(balance?.balanceMicrocredits).toBe(120_000)
    expect(balance?.availableMicrocredits).toBe(120_000)
  })
})
