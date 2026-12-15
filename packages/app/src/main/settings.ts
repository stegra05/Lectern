import { safeStorage } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AccountState, AuthResult, KeyResult, Settings } from '../shared/contract.ts'

export interface SettingsStore {
  get(): Promise<Settings>
  key(): Promise<string | null>
  saveKey(key: string): Promise<KeyResult>
}

export function settingsStore(dir: string, fake: boolean): SettingsStore {
  const keyPath = join(dir, 'openai.key')
  let fakeKey = false
  return {
    async key() {
      if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
      try {
        return safeStorage.decryptString(await readFile(keyPath))
      } catch {
        return null
      }
    },
    async get() {
      return { provider: 'openai', hasKey: fake ? fakeKey : (await this.key()) !== null }
    },
    async saveKey(candidate) {
      if (!candidate.trim()) return { ok: false, message: 'No key.', fix: 'Add key.' }
      if (fake) {
        fakeKey = true
        return { ok: true }
      }
      await mkdir(dir, { recursive: true })
      await writeFile(keyPath, safeStorage.encryptString(candidate.trim()))
      return { ok: true }
    },
  }
}

export const DEFAULT_PROXY_URL = 'https://api.lectern.stegra05.com'
const REQUEST_TIMEOUT_MS = 15_000
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface AccountStore {
  proxyUrl: string
  token(): Promise<string | null>
  account(): Promise<AccountState>
  requestCode(email: string, inviteCode?: string): Promise<AuthResult>
  verifyCode(email: string, code: string, inviteCode?: string): Promise<AuthResult>
  signOut(): Promise<void>
  deleteAccount(): Promise<AuthResult>
}

export interface AccountStoreOptions {
  proxyUrl?: string
  fakeCredits?: number
}

const fail = (message: string, fix: string, code?: string): AuthResult => ({
  ok: false,
  message,
  fix,
  ...(code ? { code } : {}),
})

const signedOut = (sessionExpired = false): AccountState => ({
  signedIn: false,
  email: null,
  creditsRemaining: null,
  creditsInitial: null,
  microcreditsRemaining: null,
  suspended: false,
  ...(sessionExpired ? { sessionExpired: true } : {}),
})

export function accountStore(
  dir: string,
  fake: boolean,
  options: AccountStoreOptions = {},
): AccountStore {
  const proxyUrl = (options.proxyUrl ?? DEFAULT_PROXY_URL).replace(/\/$/, '')
  const tokenPath = join(dir, 'session.token')
  const metaPath = join(dir, 'account.json')
  const fakeInitialCredits = 500
  const fakeCredits = options.fakeCredits ?? fakeInitialCredits
  let fakeEmail: string | null = null

  async function token(): Promise<string | null> {
    try {
      return safeStorage.decryptString(await readFile(tokenPath))
    } catch {
      return null
    }
  }

  async function readCachedEmail(): Promise<string | null> {
    try {
      const parsed = JSON.parse(await readFile(metaPath, 'utf8')) as { email?: unknown }
      return typeof parsed.email === 'string' ? parsed.email : null
    } catch {
      return null
    }
  }

  async function clearLocal(): Promise<void> {
    await Promise.all([
      rm(tokenPath, { force: true }).catch(() => {}),
      rm(metaPath, { force: true }).catch(() => {}),
    ])
  }

  return {
    proxyUrl,
    token,

    async account() {
      if (fake) {
        if (!fakeEmail) return signedOut()
        return {
          signedIn: true,
          email: fakeEmail,
          creditsRemaining: fakeCredits,
          creditsInitial: fakeInitialCredits,
          microcreditsRemaining: fakeCredits * 1_000_000,
          suspended: false,
        }
      }
      const current = await token()
      if (!current) return signedOut()

      try {
        const res = await fetch(`${proxyUrl}/v1/account`, {
          headers: { Authorization: `Bearer ${current}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (res.status === 401) {
          await clearLocal()
          return signedOut(true)
        }
        if (!res.ok) {
          return {
            signedIn: true,
            email: await readCachedEmail(),
            creditsRemaining: null,
            creditsInitial: null,
            microcreditsRemaining: null,
            suspended: false,
            offline: true,
          }
        }
        const data = (await res.json()) as {
          email: string
          creditsRemaining: number
          creditsInitial: number
          microcreditsRemaining: number
          suspended?: boolean
        }
        await mkdir(dir, { recursive: true }).catch(() => {})
        await writeFile(metaPath, JSON.stringify({ email: data.email })).catch(() => {})
        return {
          signedIn: true,
          email: data.email,
          creditsRemaining: data.creditsRemaining,
          creditsInitial: data.creditsInitial,
          microcreditsRemaining: data.microcreditsRemaining,
          suspended: Boolean(data.suspended),
        }
      } catch {
        return {
          signedIn: true,
          email: await readCachedEmail(),
          creditsRemaining: null,
          creditsInitial: null,
          microcreditsRemaining: null,
          suspended: false,
          offline: true,
        }
      }
    },

    async requestCode(rawEmail, rawInvite) {
      const email = rawEmail.trim().toLowerCase()
      const inviteCode = rawInvite?.trim()
      if (!EMAIL_RE.test(email)) {
        return fail(
          'Enter a valid email address.',
          'Use the email address you want to sign in with.',
          'invalid_email',
        )
      }
      if (fake) {
        if (inviteCode && inviteCode.toUpperCase() === 'INVALID') {
          return fail(
            'This invite code is not valid or has already been used.',
            'Check the invite code Steffen sent you, or ask for a new one.',
            'invalid_invite',
          )
        }
        return { ok: true, isNewUser: true }
      }
      let res: Response
      try {
        res = await fetch(`${proxyUrl}/api/auth/request-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, ...(inviteCode ? { inviteCode } : {}) }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch {
        return fail(
          'Lectern could not reach its server.',
          'Check your internet connection, then try again.',
          'connection',
        )
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        message?: string
        isNewUser?: boolean
      }
      if (res.ok) return { ok: true, isNewUser: Boolean(data.isNewUser) }
      if (data.error === 'invite_required') {
        return fail(
          'A pilot invite code is needed for new accounts.',
          'Enter the invite code Steffen sent you.',
          'invite_required',
        )
      }
      if (data.error === 'invalid_invite') {
        return fail(
          data.message ?? 'This invite code is not valid or has already been used.',
          'Check the invite code Steffen sent you, or ask for a new one.',
          'invalid_invite',
        )
      }
      return fail(
        data.message ?? `The server answered with an error (${res.status}).`,
        'Wait a minute, then try again.',
        data.error,
      )
    },

    async verifyCode(rawEmail, rawCode, rawInvite) {
      const email = rawEmail.trim().toLowerCase()
      const code = rawCode.trim()
      const inviteCode = rawInvite?.trim()
      if (!/^\d{6}$/.test(code)) {
        return fail(
          'Enter the 6-digit code.',
          'Check your email for the 6-digit sign-in code.',
          'invalid_code',
        )
      }
      if (fake) {
        if (code === '000000') {
          return fail(
            'That code is wrong or expired.',
            'Check the 6-digit code in your email, or request a new one.',
            'invalid_code',
          )
        }
        fakeEmail = email
        return { ok: true }
      }
      let res: Response
      try {
        res = await fetch(`${proxyUrl}/api/auth/verify-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code, ...(inviteCode ? { inviteCode } : {}) }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch {
        return fail(
          'Lectern could not reach its server.',
          'Check your internet connection, then try again.',
          'connection',
        )
      }
      const data = (await res.json().catch(() => ({}))) as {
        token?: string
        error?: string
        message?: string
      }
      if (!res.ok || !data.token) {
        return fail(
          data.message ?? 'That code is wrong or expired.',
          'Check the 6-digit code in your email, or send a new one.',
          data.error ?? 'invalid_code',
        )
      }
      if (!safeStorage.isEncryptionAvailable()) {
        return fail(
          'This computer cannot protect your sign-in.',
          'Unlock your system keychain or password store, then sign in again.',
        )
      }
      try {
        await mkdir(dir, { recursive: true })
        await writeFile(tokenPath, safeStorage.encryptString(data.token))
        await writeFile(metaPath, JSON.stringify({ email }))
        return { ok: true }
      } catch {
        return fail(
          'Lectern could not store your sign-in on this computer.',
          'Free some disk space and unlock your system keychain, then sign in again.',
        )
      }
    },

    async signOut() {
      if (fake) {
        fakeEmail = null
        return
      }
      const current = await token()
      if (current) {
        await fetch(`${proxyUrl}/v1/account/sign-out`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${current}` },
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {})
      }
      await clearLocal()
    },

    async deleteAccount() {
      if (fake) {
        fakeEmail = null
        return { ok: true }
      }
      const current = await token()
      if (!current) {
        await clearLocal()
        return { ok: true }
      }
      let res: Response
      try {
        res = await fetch(`${proxyUrl}/v1/account`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${current}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch {
        return fail(
          'Lectern could not reach its server.',
          'Check your internet connection, then try again.',
          'connection',
        )
      }
      if (res.ok || res.status === 401) {
        await clearLocal()
        return { ok: true }
      }
      return fail(
        `Lectern could not delete your account (${res.status}).`,
        'Try again, or email steffen.grabert@tum.de.',
      )
    },
  }
}
