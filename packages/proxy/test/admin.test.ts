import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.ts'
import type { ProxyEnv } from '../src/env.ts'
import { createTestDb } from './sqlite-d1.ts'

const ADMIN_TOKEN = 'admin-secret-token-for-tests'

function setup() {
  const { d1 } = createTestDb()
  const env: ProxyEnv = {
    DB: d1,
    BETTER_AUTH_SECRET: 'better-auth-test-secret-0123456789012',
    ADMIN_TOKEN,
    PILOT_INVITE_REQUIRED: 'true',
  }
  return createApp(env, { now: () => 1_700_000_000_000 })
}

const readJson = async <T>(res: Response): Promise<T> => JSON.parse(await res.text()) as T

describe('admin routes', () => {
  it('rejects missing or wrong admin tokens', async () => {
    const app = setup()
    const missing = await app.request('/admin/invites')
    expect(missing.status).toBe(401)
    const wrong = await app.request('/admin/invites', {
      headers: { Authorization: 'Bearer wrong-token' },
    })
    expect(wrong.status).toBe(401)
  })

  it('creates, lists, and revokes pilot invites', async () => {
    const app = setup()
    const created = await app.request('/admin/invites', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Anna', credits: 500, maxUses: 1, expiresDays: 30 }),
    })
    expect(created.status).toBe(201)
    const invite = await readJson<{ code: string; prefix: string; credits: number }>(created)
    expect(invite.code).toMatch(
      /^LECTERN-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/,
    )
    expect(invite.credits).toBe(500)

    const list = await app.request('/admin/invites', {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    expect(list.status).toBe(200)
    expect(await readJson(list)).toMatchObject({
      invites: [{ prefix: invite.prefix, label: 'Anna', credits: 500, uses: 0, revokedAt: null }],
    })

    const revoked = await app.request(`/admin/invites/${encodeURIComponent(invite.prefix)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    expect(revoked.status).toBe(200)

    const afterRevoke = await app.request('/admin/invites', {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
    const listed = await readJson<{ invites: { revokedAt: number | null }[] }>(afterRevoke)
    expect(listed.invites[0]!.revokedAt).not.toBeNull()
  })
})
