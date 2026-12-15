/** Better Auth setup on D1 with emailOTP, bearer tokens, IP stripping, and invite gating. */

import { betterAuth } from 'better-auth'
import { APIError } from 'better-auth/api'
import { bearer, emailOTP } from 'better-auth/plugins'
import type { ProxyEnv, ProxyRuntime } from './env.ts'

const IP_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'true-client-ip']

export function sanitizedAuthHeaders(headers: Headers): Headers {
  const clean = new Headers(headers)
  for (const name of IP_HEADERS) clean.delete(name)
  return clean
}

export function createAuth(
  env: ProxyEnv,
  options: { allowSignup?: boolean; runtime?: ProxyRuntime } = {},
) {
  const allowSignup = options.allowSignup ?? false
  const runtime = options.runtime

  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL ?? 'https://api.lectern.stegra05.com',
    session: {
      // Email OTP accounts have no password; any valid bearer session may delete the account.
      freshAge: 0,
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp }) {
          if (runtime?.sendOtpEmail) {
            await runtime.sendOtpEmail(email, otp)
            return
          }
          if (!env.EMAIL) {
            throw new Error('EMAIL binding is not configured on this Worker.')
          }
          const fromEmail = env.EMAIL_FROM ?? 'noreply@lectern.stegra05.com'
          await env.EMAIL.send({
            from: { email: fromEmail, name: 'Lectern' },
            to: email,
            subject: 'Your Lectern sign-in code',
            text: `Your Lectern sign-in code is: ${otp}\n\nIt expires in 10 minutes. If you did not request this code, you can ignore this email.`,
            html: `<p>Your Lectern sign-in code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px;font-family:ui-monospace,monospace;">${otp}</p><p>It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>`,
          })
        },
      }),
      bearer(),
    ],
    user: {
      deleteUser: {
        enabled: true,
        async afterDelete(user) {
          const email = user.email.trim().toLowerCase()
          await env.DB.prepare('DELETE FROM verification WHERE identifier IN (?, ?, ?)')
            .bind(
              `sign-in-otp-${email}`,
              `email-verification-otp-${email}`,
              `forget-password-otp-${email}`,
            )
            .run()
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: () => {
            if (env.PILOT_INVITE_REQUIRED !== 'false' && !allowSignup) {
              return Promise.reject(
                new APIError('FORBIDDEN', {
                  message: 'A pilot invite code is required to create an account.',
                }),
              )
            }
            return Promise.resolve()
          },
        },
      },
      session: {
        create: {
          before: (session) =>
            Promise.resolve({
              data: {
                ...session,
                ipAddress: null,
                userAgent: null,
              },
            }),
        },
      },
    },
  })
}
