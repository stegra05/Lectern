import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { openaiModel } from '../src/adapters/openai.ts'
import { EngineError, ProviderError } from '../src/errors.ts'

describe('OpenAI adapter', () => {
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })

  async function mockServer(status: number, body: unknown) {
    const server = createServer((_, res) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    close = () => new Promise((resolve) => server.close(() => resolve()))
    const addr = server.address() as { port: number }
    return `http://127.0.0.1:${addr.port}`
  }

  it('parses valid model replies and explains refusals and errors', async () => {
    const okUrl = await mockServer(200, {
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }],
      output_text: '{"ok":true}',
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 50 }, output_tokens: 20 },
    })
    const model = openaiModel('gpt-6-luna', { apiKey: 'sk-test', baseURL: okUrl, maxRetries: 0 })
    let cost = 0
    const reply = await model.complete({
      task: 'fill',
      system: 's',
      context: 'c',
      images: [],
      prompt: 'p',
      schema: { type: 'object' },
      effort: 'low',
      onUsage: (u) => {
        cost = u.costUsd
      },
    })
    expect(reply).toEqual({ ok: true })
    expect(cost).toBeGreaterThan(0)
    await close?.()

    const badUrl = await mockServer(401, { error: { message: 'Invalid key' } })
    const badModel = openaiModel('gpt-6-luna', { apiKey: 'sk-bad', baseURL: badUrl, maxRetries: 0 })
    await expect(
      badModel.complete({
        task: 'fill',
        system: 's',
        context: 'c',
        images: [],
        prompt: 'p',
        schema: {},
        effort: 'low',
        onUsage: () => {},
      }),
    ).rejects.toBeInstanceOf(ProviderError)
  })

  it('rejects unknown models', () => {
    expect(() => openaiModel('unknown-model')).toThrow(EngineError)
  })
})
