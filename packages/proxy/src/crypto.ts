/** Web Crypto hashing, constant-time token comparison, and invite code generation. */

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const encoder = new TextEncoder()

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ])
  const va = new Uint8Array(da)
  const vb = new Uint8Array(db)
  let diff = 0
  for (let i = 0; i < va.length; i++) {
    diff |= va[i]! ^ vb[i]!
  }
  return diff === 0 && a.length === b.length
}

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase()
}

export function generateInviteCode(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]!)
  return `LECTERN-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`
}
