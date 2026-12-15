import { describe, expect, it } from 'vitest'
import config from '../cloudflare.config.ts'

describe('cloudflare proxy config', () => {
  it('targets the EU D1 database, email binding, and api.lectern.stegra05.com', () => {
    expect(config.worker?.name).toBe('lectern-proxy')
    expect(config.worker?.domains).toContain('api.lectern.stegra05.com')
    expect(config.worker?.triggers).toEqual([{ type: 'scheduled', schedule: '0 3 * * *' }])
    expect(config.worker?.env?.DB).toMatchObject({
      type: 'd1',
      id: '75f54ba6-56f9-437c-b984-9b14f995ff21',
      name: 'lectern-proxy',
      jurisdiction: 'weur',
    })
    expect(config.worker?.env?.EMAIL).toMatchObject({ type: 'send-email' })
    expect(config.worker?.env?.BETTER_AUTH_URL).toEqual({
      type: 'text',
      value: 'https://api.lectern.stegra05.com',
    })
  })
})
