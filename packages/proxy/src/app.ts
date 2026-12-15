/** Hono application assembling health, auth, proxy, and admin routes with metadata-only logs. */

import { Hono } from 'hono'
import type { ProxyEnv, ProxyRuntime } from './env.ts'
import { adminRoutes } from './routes/admin.ts'
import { authRoutes } from './routes/auth.ts'
import { proxyRoutes } from './routes/proxy.ts'

export function createApp(env: ProxyEnv, runtime?: ProxyRuntime): Hono {
  const app = new Hono()

  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        message: 'request failed',
        method: c.req.method,
        path: c.req.path,
        error: error instanceof Error ? error.name : 'UnknownError',
      }),
    )
    return c.json(
      {
        error: {
          code: 'internal_error',
          type: 'server_error',
          message: 'The proxy hit an unexpected error.',
        },
      },
      500,
    )
  })

  app.get('/health', (c) =>
    c.json({
      ok: true,
      openaiConfigured: Boolean(env.OPENAI_API_KEY),
      inviteRequired: env.PILOT_INVITE_REQUIRED !== 'false',
    }),
  )

  app.route('/', authRoutes(env, runtime))
  app.route('/', proxyRoutes(env, runtime))
  app.route('/', adminRoutes(env, runtime))

  app.notFound((c) =>
    c.json(
      {
        error: {
          code: 'not_found',
          type: 'invalid_request_error',
          message: 'This endpoint does not exist on the Lectern proxy.',
        },
      },
      404,
    ),
  )

  return app
}
