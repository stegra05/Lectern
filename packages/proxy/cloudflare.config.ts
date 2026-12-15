import { bindings, defineConfig, triggers } from '@cloudflare/config'

export default defineConfig({
  accountId: 'e693bb79c05f8b7e73ce1575a72d7d67',
  worker: {
    name: 'lectern-proxy',
    entrypoint: './src/index.ts',
    compatibilityDate: '2026-12-15',
    compatibilityFlags: ['nodejs_compat'],
    domains: ['api.lectern.stegra05.com'],
    env: {
      DB: bindings.d1({
        id: '75f54ba6-56f9-437c-b984-9b14f995ff21',
        name: 'lectern-proxy',
        jurisdiction: 'weur',
      }),
      EMAIL: bindings.sendEmail(),
      PILOT_INVITE_REQUIRED: bindings.text('true'),
      OPENAI_UPSTREAM_URL: bindings.text('https://api.openai.com'),
      EMAIL_FROM: bindings.text('noreply@lectern.stegra05.com'),
      BETTER_AUTH_URL: bindings.text('https://api.lectern.stegra05.com'),
      BETTER_AUTH_SECRET: bindings.secret(),
      ADMIN_TOKEN: bindings.secret(),
      OPENAI_API_KEY: bindings.secret(),
    },
    triggers: [triggers.scheduled({ schedule: '0 3 * * *' })],
    observability: {
      enabled: true,
      logs: { enabled: true, headSamplingRate: 1 },
      traces: { enabled: true, headSamplingRate: 0.05 },
    },
  },
})
