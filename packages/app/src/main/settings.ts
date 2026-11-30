import { safeStorage } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { KeyResult, Settings } from '../shared/contract.ts'

export interface SettingsStore {
  get(): Promise<Settings>
  key(): Promise<string | null>
  saveKey(key: string): Promise<KeyResult>
}

export function settingsStore(dir: string, fake: boolean): SettingsStore {
  const keyPath = join(dir, 'openai.key')
  let fakeKey = false

  async function key(): Promise<string | null> {
    if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
    try {
      return safeStorage.decryptString(await readFile(keyPath))
    } catch {
      return null
    }
  }

  return {
    key,
    async get() {
      return { provider: 'openai', hasKey: fake ? fakeKey : (await key()) !== null }
    },
    async saveKey(candidate) {
      const trimmed = candidate.trim()
      if (!trimmed)
        return {
          ok: false,
          message: 'There is no key yet.',
          fix: 'Paste your OpenAI key into the field.',
        }
      if (fake) {
        fakeKey = true
        return { ok: true }
      }
      const problem = await checkKey(trimmed)
      if (problem) return problem
      if (!safeStorage.isEncryptionAvailable()) {
        return {
          ok: false,
          message: 'This computer cannot protect the key.',
          fix: 'Unlock your system keychain or password store, then save the key again.',
        }
      }
      try {
        await mkdir(dir, { recursive: true })
        await writeFile(keyPath, safeStorage.encryptString(trimmed))
      } catch {
        return {
          ok: false,
          message: 'Lectern could not store the key on this computer.',
          fix: 'Free some disk space and unlock your system keychain, then save the key again.',
        }
      }
      return { ok: true }
    },
  }
}

async function checkKey(key: string): Promise<KeyResult | null> {
  let response: Response
  try {
    response = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return {
      ok: false,
      message: 'Lectern could not reach OpenAI.',
      fix: 'Check your internet connection, then save the key again.',
    }
  }
  if (response.ok) return null
  if (response.status === 401)
    return {
      ok: false,
      message: 'OpenAI did not accept this key.',
      fix: 'Copy the whole key again from platform.openai.com. It starts with sk-.',
    }
  return {
    ok: false,
    message: `OpenAI answered with an error (${response.status}).`,
    fix: 'Wait a minute, then save the key again.',
  }
}
