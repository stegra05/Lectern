import { describe, expect, it } from 'vitest'
import { inAppWords } from './words.ts'

describe('the engine failures in the app', () => {
  const failed = {
    type: 'failed',
    message: 'Your Lectern sign-in is no longer active.',
    fix: 'Sign in again in Settings, then build again.',
  } as const

  it('rewrites auth and allowance fixes for the app', () => {
    expect(inAppWords({ ...failed, reason: 'auth' })).toEqual({
      type: 'failed',
      message: failed.message,
      fix: 'Sign in again in Settings, then try again.',
      reason: 'auth',
    })
    expect(inAppWords({ ...failed, reason: 'allowance' })).toEqual({
      type: 'failed',
      message: failed.message,
      fix: 'Ask Steffen for more pilot credits, then try again.',
      reason: 'allowance',
    })
  })

  it('leaves every other failure as the engine worded it', () => {
    expect(inAppWords({ ...failed, reason: 'limit' })).toEqual({ ...failed, reason: 'limit' })
    expect(inAppWords(failed)).toEqual(failed)
  })
})
