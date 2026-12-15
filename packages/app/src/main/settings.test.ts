import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text),
  decryptString: (data: Buffer) => data.toString(),
}
vi.mock('electron', () => ({ safeStorage }))

const { accountStore } = await import('./settings.ts')

afterEach(() => {
  vi.unstubAllGlobals()
  safeStorage.encryptString = (text) => Buffer.from(text)
})

describe('hosted account store', () => {
  it('requests a code, verifies it, seals the token, and fetches balance', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/api/auth/request-code')) {
        return new Response(JSON.stringify({ ok: true, isNewUser: true }), { status: 200 })
      }
      if (url.endsWith('/api/auth/verify-code')) {
        return new Response(JSON.stringify({ ok: true, token: 'tok_secret' }), { status: 200 })
      }
      if (url.endsWith('/v1/account')) {
        return new Response(
          JSON.stringify({
            email: 'student@tum.de',
            creditsRemaining: 450,
            creditsInitial: 500,
            microcreditsRemaining: 450_000_000,
            suspended: false,
          }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 200 })
    })

    const store = accountStore(await mkdtemp(join(tmpdir(), 'lectern-acc-')), false, {
      proxyUrl: 'https://proxy.test',
    })
    expect(await store.requestCode('student@tum.de', 'LECTERN-ABCD-EFGH')).toEqual({
      ok: true,
      isNewUser: true,
    })
    expect(await store.verifyCode('student@tum.de', '123456', 'LECTERN-ABCD-EFGH')).toEqual({
      ok: true,
    })
    expect(await store.token()).toBe('tok_secret')
    expect(await store.account()).toEqual({
      signedIn: true,
      email: 'student@tum.de',
      creditsRemaining: 450,
      creditsInitial: 500,
      microcreditsRemaining: 450_000_000,
      suspended: false,
    })
  })

  it('clears the local session on 401 and falls back to offline cache on network failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lectern-acc-'))
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/api/auth/verify-code')) {
        return new Response(JSON.stringify({ ok: true, token: 'tok_1' }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          email: 'a@tum.de',
          creditsRemaining: 100,
          creditsInitial: 500,
          microcreditsRemaining: 100_000_000,
        }),
        {
          status: 200,
        },
      )
    })
    const store = accountStore(dir, false)
    await store.verifyCode('a@tum.de', '111111', 'INV')
    await store.account()

    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')))
    expect(await store.account()).toMatchObject({
      signedIn: true,
      email: 'a@tum.de',
      offline: true,
    })

    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }))
    expect(await store.account()).toMatchObject({ signedIn: false, sessionExpired: true })
    expect(await store.token()).toBeNull()
  })

  it('signs out and deletes accounts cleanly, and handles keychain or timeout failures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lectern-acc-'))
    let deleted = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/auth/verify-code')) {
        return new Response(JSON.stringify({ ok: true, token: 'tok_del' }), { status: 200 })
      }
      if (url.endsWith('/v1/account') && init?.method === 'DELETE') {
        deleted = true
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    const store = accountStore(dir, false)
    await store.verifyCode('del@tum.de', '123456')
    expect(await store.deleteAccount()).toEqual({ ok: true })
    expect(deleted).toBe(true)
    expect(await store.token()).toBeNull()

    safeStorage.encryptString = () => {
      throw new Error('keychain locked')
    }
    expect(await store.verifyCode('del@tum.de', '123456')).toMatchObject({
      ok: false,
      message: 'Lectern could not store your sign-in on this computer.',
    })

    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort())
    vi.stubGlobal(
      'fetch',
      (_: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          if (init.signal?.aborted) reject(new Error('aborted'))
        }),
    )
    expect(await store.requestCode('a@tum.de', 'INV')).toMatchObject({
      ok: false,
      message: 'Lectern could not reach its server.',
    })
    expect(timeout).toHaveBeenCalledWith(15_000)
    timeout.mockRestore()
  })
})
