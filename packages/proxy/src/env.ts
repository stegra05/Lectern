/** Environment bindings and optional test runtime overrides. */

export interface ProxyEnv {
  DB: D1Database
  EMAIL?: SendEmail
  BETTER_AUTH_SECRET: string
  ADMIN_TOKEN: string
  OPENAI_API_KEY?: string
  OPENAI_UPSTREAM_URL?: string
  BETTER_AUTH_URL?: string
  EMAIL_FROM?: string
  PILOT_INVITE_REQUIRED?: string
}

export interface ProxyRuntime {
  fetcher?: typeof fetch
  sendOtpEmail?: (email: string, otp: string) => Promise<void>
  now?: () => number
}
