/** Cloudflare Worker entrypoint: HTTP fetch handler and daily 90-day retention purge cron. */

import { createApp } from './app.ts'
import type { ProxyEnv } from './env.ts'
import { purgeOldRecords } from './ledger.ts'

export default {
  async fetch(request: Request, env: ProxyEnv): Promise<Response> {
    return createApp(env).fetch(request)
  },

  scheduled(_controller: ScheduledController, env: ProxyEnv, ctx: ExecutionContext): void {
    ctx.waitUntil(purgeOldRecords(env.DB, Date.now()))
  },
} satisfies ExportedHandler<ProxyEnv>
