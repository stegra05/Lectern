/**
 * The engine words its failures for the command line too. Where the app differs, the fix is
 * said here, once, by the reason the engine gives.
 */
import type { Event } from '@lectern/engine'

const FIX_IN_APP: Partial<
  Record<NonNullable<Extract<Event, { type: 'failed' }>['reason']>, string>
> = {
  auth: 'Sign in again in Settings, then try again.',
  allowance: 'Ask Steffen for more pilot credits, then try again.',
}

export function inAppWords(event: Event): Event {
  if (event.type !== 'failed' || !event.reason) return event
  const fix = FIX_IN_APP[event.reason]
  return fix ? { ...event, fix } : event
}
