import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { openaiDecisions, openaiModel } from '../src/adapters/openai.ts'
import { EngineError } from '../src/api.ts'
import { ProviderError } from '../src/errors.ts'
import type { ModelPort, ModelRequest } from '../src/ports.ts'

const nowhere = { apiKey: 'test', baseURL: 'http://127.0.0.1:1', maxRetries: 0 }
const unreachable = new ProviderError(
  'OpenAI could not be reached.',
  'Check the internet connection and build again.',
  'connection',
)
const onUsage = () => undefined
const request: ModelRequest = {
  task: 'fill',
  system: '',
  context: '',
  images: [],
  prompt: '',
  schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  effort: 'low',
  onUsage,
}

const servers: Server[] = []
afterEach(() => Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done)))))

async function serving(status: number, body: unknown) {
  const server = createServer((_, res) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  servers.push(server)
  return {
    apiKey: 'test',
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    maxRetries: 0,
  }
}

const reply = (fields: Record<string, unknown>) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 0,
  model: 'gpt-6-luna',
  status: 'completed',
  output: [],
  output_text: '',
  usage: { input_tokens: 10, output_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
  ...fields,
})

const failure = (model: ModelPort) =>
  model.complete(request).then(
    () => {
      throw new Error('The call did not fail.')
    },
    (error: unknown) => error as EngineError,
  )

describe('the OpenAI adapters when OpenAI cannot be reached', () => {
  it('turn a failed connection into an error that names the fix', async () => {
    await expect(openaiModel(undefined, nowhere).complete(request)).rejects.toEqual(unreachable)
    await expect(
      openaiDecisions(nowhere).decide({
        context: '',
        images: [],
        questions: [{ type: 'predicate', statement: 'Is it?' }],
        onUsage,
      }),
    ).rejects.toEqual(unreachable)
  })
})

describe('the OpenAI writing model when the answer is not usable', () => {
  it.each([
    [
      'reads a refusal like the content filter',
      200,
      reply({
        output: [
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
          },
        ],
      }),
      'The model declined to work on these slides.',
      'Leave this lecture out and build again.',
    ],
    [
      'turns a failed response into an error that names the fix',
      200,
      reply({ status: 'failed', error: { code: 'server_error', message: 'The model crashed.' } }),
      'OpenAI could not finish the answer: The model crashed.',
      'Build again in a few minutes.',
    ],
    [
      'turns output that is not JSON into an error that names the fix',
      200,
      reply({ output_text: '{"cards": [' }),
      'The model sent an answer that could not be read.',
      'Build again. If it happens again, leave this lecture out.',
    ],
    [
      'does not tell the student to wait for a request OpenAI rejected',
      400,
      { error: { message: 'Too much context.', type: 'invalid_request_error' } },
      'Too much context.',
      'Building again will not change this. Leave this lecture out, or split it into smaller PDFs.',
    ],
    [
      'still tells the student to wait when OpenAI itself fails',
      500,
      { error: { message: 'Oops.', type: 'server_error' } },
      'Oops.',
      'Build again in a few minutes.',
    ],
  ])('%s', async (_, status, body, messagePart, fix) => {
    const error = await failure(openaiModel(undefined, await serving(status, body)))
    expect(error.message).toContain(messagePart)
    expect(error.fix).toBe(fix)
  })
})

describe('the OpenAI decision model', () => {
  it('gives a choice with how likely the chosen value is', async () => {
    const decisions = openaiDecisions(
      await serving(200, {
        model: 'gpt-6-luna',
        answers: [
          {
            type: 'choice',
            name: null,
            choice: 'exam',
            confidence: 0.8,
            probabilities: [
              { value: 'slides', probability: 0.2 },
              { value: 'exam', probability: 0.8 },
            ],
          },
        ],
        usage: {
          input_tokens: 700,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          output_tokens: 0,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 700,
        },
      }),
    )
    const answers = await decisions.decide({
      context: 'A PDF.',
      images: [],
      questions: [{ type: 'choice', ask: 'Which kind?', choices: ['slides', 'exam'] }],
      onUsage,
    })
    expect(answers).toEqual([{ type: 'choice', choice: 'exam', probability: 0.8 }])
  })

  it('sends up to 400 questions per request and chunks larger batches', async () => {
    const sizes: number[] = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          questions: unknown[]
        }
        sizes.push(body.questions.length)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            model: 'gpt-6-luna',
            answers: body.questions.map(() => ({
              type: 'predicate',
              name: null,
              probability: 0.9,
            })),
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              output_tokens: 0,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 100,
            },
          }),
        )
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    servers.push(server)
    const decisions = openaiDecisions({
      apiKey: 'test',
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      maxRetries: 0,
    })
    const questions = Array.from({ length: 405 }, (_, i) => ({
      type: 'predicate' as const,
      statement: `Q${i}`,
    }))
    const answers = await decisions.decide({ context: 'A PDF.', images: [], questions, onUsage })
    expect(sizes).toEqual([400, 5])
    expect(answers).toHaveLength(405)
  })
})

describe('hosted proxy mode in the OpenAI adapters', () => {
  it('maps 401, 402, 403 account_suspended, and connection errors to hosted ProviderErrors', async () => {
    const authErr = await failure(
      openaiModel(undefined, {
        ...(await serving(401, { error: { code: 'invalid_session' } })),
        hosted: true,
      }),
    )
    expect(authErr).toMatchObject({
      reason: 'auth',
      message: 'Your Lectern sign-in is no longer active.',
    })

    const noCredits = await failure(
      openaiModel(undefined, {
        ...(await serving(402, {
          error: { code: 'insufficient_credits', message: 'No credits left.' },
        })),
        hosted: true,
      }),
    )
    expect(noCredits).toMatchObject({
      reason: 'allowance',
      message: 'You have no credits left in your Lectern allowance.',
    })

    const suspended = await failure(
      openaiModel(undefined, {
        ...(await serving(403, { error: { code: 'account_suspended', message: 'Paused.' } })),
        hosted: true,
      }),
    )
    expect(suspended).toMatchObject({
      reason: 'allowance',
      message: 'This Lectern account is paused.',
    })

    await expect(
      openaiModel(undefined, { ...nowhere, hosted: true }).complete(request),
    ).rejects.toMatchObject({
      reason: 'connection',
      message: 'Lectern could not reach its server.',
    })
  })

  it('uploads slide images with a 1-hour expiry (3600s)', async () => {
    let seenBody = ''
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (req.url?.endsWith('/files')) {
          seenBody = body
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id: 'file_1' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify(
            reply({
              output: [
                {
                  type: 'message',
                  id: 'msg_1',
                  role: 'assistant',
                  status: 'completed',
                  content: [{ type: 'output_text', text: '{}' }],
                },
              ],
              output_text: '{}',
            }),
          ),
        )
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    servers.push(server)

    const model = openaiModel(undefined, {
      apiKey: 'tok',
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      maxRetries: 0,
      hosted: true,
    })
    await model.complete({
      ...request,
      images: [{ slide: 1, png: Buffer.from('png').toString('base64') }],
    })
    expect(seenBody).toContain('3600')
    expect(seenBody).not.toContain('86400')
  })
})
