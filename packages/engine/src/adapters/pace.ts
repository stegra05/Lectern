/** Token-per-minute pacer using a sliding 60s window with 90% headroom. */

const SHARE = 0.9
const MINUTE = 60_000

export interface Pace {
  run<R>(
    estimate: number,
    call: () => Promise<{ reply: R; limit: number; tokens: number }>,
  ): Promise<R>
}

export function pace(
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Pace {
  let limit: number | undefined
  let first: Promise<unknown> | undefined
  const window: { at: number; tokens: number }[] = []
  const room = async (estimate: number) => {
    for (;;) {
      const t = now()
      while (window.length > 0 && window[0]!.at <= t - MINUTE) window.shift()
      const used = window.reduce((sum, entry) => sum + entry.tokens, 0)
      if (used + estimate <= limit! * SHARE || window.length === 0) {
        const entry = { at: t, tokens: estimate }
        window.push(entry)
        return entry
      }
      await sleep(window[0]!.at + MINUTE - t)
    }
  }
  return {
    async run(estimate, call) {
      if (limit === undefined) {
        if (!first) {
          const entry = { at: now(), tokens: estimate }
          window.push(entry)
          const started = call().then((answer) => {
            limit = answer.limit
            entry.tokens = answer.tokens
            return answer.reply
          })
          first = started.catch(() => (first = undefined))
          return started
        }
        await first
        if (limit === undefined) return this.run(estimate, call)
      }
      const entry = await room(estimate)
      const answer = await call()
      entry.tokens = answer.tokens
      return answer.reply
    },
  }
}
