/**
 * Provider-agnostic transport layer for structured JSON, multimodal messages,
 * multi-turn tool calls, and embeddings across OpenAI Responses, OpenAI-compatible
 * Chat Completions (OpenRouter, Ollama, vLLM), Google Gemini, Anthropic Claude,
 * and deterministic offline fakes.
 */

import OpenAI from 'openai'
import { z } from 'zod'
import type { EmbedModelSpec, ModelSpec } from './models.ts'

export type FetchLike = typeof fetch

export interface ImageInput {
  label?: string
  pngBase64: string
  detail?: 'low' | 'high' | 'auto'
}

export interface UnifiedJsonRequest {
  model: string
  tag: string
  system: string
  cachedPrefix?: string
  prompt: string
  images?: ImageInput[]
  cachedImages?: boolean
  effort?: 'none' | 'low' | 'medium' | 'high'
  maxOutputTokens?: number
}

export interface UnifiedToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface UnifiedToolCall {
  id: string
  name: string
  argumentsJson: string
}

export type UnifiedMessage =
  | { role: 'user'; text?: string; images?: ImageInput[] }
  | { role: 'assistant'; text?: string; toolCalls?: UnifiedToolCall[] }
  | { role: 'tool_result'; toolCallId: string; toolName: string; content: string }

export interface UnifiedTurnUsage {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
}

export interface UnifiedJsonResult {
  text: string
  usage: UnifiedTurnUsage
}

export interface UnifiedToolTurnResult {
  text: string
  toolCalls: UnifiedToolCall[]
  usage: UnifiedTurnUsage
}

/** Recursively enforce OpenAI strict json_schema constraints (additionalProperties: false). */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>
  delete raw.$schema
  const patch = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(patch)
      return
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
      obj.additionalProperties = false
      obj.required = Object.keys(obj.properties)
    }
    for (const value of Object.values(obj)) patch(value)
  }
  patch(raw)
  return raw
}

/** Recursively strip fields rejected by Google Gemini v1beta responseJsonSchema / tool schemas. */
export function cleanGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const clone = structuredClone(schema)
  const strip = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(strip)
      return
    }
    const obj = node as Record<string, unknown>
    delete obj.$schema
    delete obj.additionalProperties
    for (const value of Object.values(obj)) strip(value)
  }
  strip(clone)
  return clone
}

/** Extract raw JSON from a string that may include markdown code fences. */
export function extractJsonText(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed)
  if (fenced) return fenced[1]!.trim()
  return trimmed
}

function getApiKey(spec: { apiKeyEnv?: string; provider: string }, explicitKey?: string): string {
  if (explicitKey) return explicitKey
  if (spec.provider === 'fake' || spec.provider === 'local' || spec.provider === 'ollama') {
    return 'ollama'
  }
  if (spec.apiKeyEnv && process.env[spec.apiKeyEnv]) {
    return process.env[spec.apiKeyEnv]!
  }
  if (spec.provider === 'gemini' && process.env.GOOGLE_API_KEY) {
    return process.env.GOOGLE_API_KEY
  }
  throw new Error(
    `Missing API key for provider "${spec.provider}". Expected env var: ${spec.apiKeyEnv ?? 'API_KEY'}`,
  )
}

export async function withRetry<T>(fn: () => Promise<T>, maxRetries = 8): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      const statusMatch = /\bHTTP\s+(429|500|502|503|504)\b/.exec(msg)
      const transient =
        !!statusMatch || /ECONNRESET|ETIMEDOUT|fetch failed|rate limit/i.test(msg)
      if (!transient || attempt === maxRetries) throw err
      const jitter = 200 + Math.random() * 400
      const delayMs = Math.min(20_000, 500 * 2 ** attempt + jitter)
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  throw lastErr
}

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  providerLabel: string,
): Promise<unknown> {
  return withRetry(async () => {
    const res = await fetchImpl(url, init)
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`${providerLabel} HTTP ${res.status}: ${body.slice(0, 500)}`)
    }
    return res.json()
  })
}

// === 1. OpenAI Responses API ===

function buildOpenAIImageBlocks(
  images: ImageInput[] | undefined,
  supportsVision: boolean,
): OpenAI.Responses.ResponseInputContent[] {
  if (!images?.length || !supportsVision) return []
  return images.flatMap((img): OpenAI.Responses.ResponseInputContent[] => {
    const out: OpenAI.Responses.ResponseInputContent[] = []
    if (img.label) out.push({ type: 'input_text', text: img.label })
    out.push({
      type: 'input_image',
      image_url: `data:image/png;base64,${img.pngBase64}`,
      detail: img.detail ?? 'auto',
    })
    return out
  })
}

export async function callOpenAIResponsesJson(params: {
  client: OpenAI
  spec: ModelSpec
  req: UnifiedJsonRequest
  jsonSchema: Record<string, unknown>
}): Promise<UnifiedJsonResult> {
  const { client, spec, req, jsonSchema } = params
  const content: OpenAI.Responses.ResponseInputContent[] = []
  const imgBlocks = buildOpenAIImageBlocks(req.images, spec.supportsVision)

  if (req.cachedPrefix) {
    content.push({ type: 'input_text', text: req.cachedPrefix })
    if (req.cachedImages && imgBlocks.length > 0) content.push(...imgBlocks)
    const last = content.at(-1)!
    ;(last as unknown as Record<string, unknown>).prompt_cache_breakpoint = { mode: 'explicit' }
    if (!req.cachedImages && imgBlocks.length > 0) content.push(...imgBlocks)
  } else if (imgBlocks.length > 0) {
    content.push(...imgBlocks)
  }
  content.push({ type: 'input_text', text: req.prompt })

  const response = await client.responses.create({
    model: spec.apiModel,
    instructions: req.system,
    input: [{ role: 'user', content }],
    ...(req.effort && spec.supportsReasoningEffort ? { reasoning: { effort: req.effort } } : {}),
    text: {
      format: { type: 'json_schema', name: 'reply', schema: jsonSchema, strict: true },
    },
    store: false,
    ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {}),
  })

  if (response.status !== 'completed') {
    throw new Error(
      `OpenAI response incomplete (${response.status}): ${response.incomplete_details?.reason ?? response.error?.message ?? 'unknown'}`,
    )
  }

  return {
    text: response.output_text,
    usage: {
      inputTokens: response.usage?.input_tokens ?? 0,
      cachedInputTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
    },
  }
}

export async function callOpenAIResponsesTools(params: {
  client: OpenAI
  spec: ModelSpec
  system: string
  messages: UnifiedMessage[]
  tools: UnifiedToolSpec[]
  effort?: 'none' | 'low' | 'medium' | 'high'
  parallelToolCalls?: boolean
}): Promise<UnifiedToolTurnResult> {
  const { client, spec, system, messages, tools, effort, parallelToolCalls } = params
  const input: OpenAI.Responses.ResponseInput = []

  for (const m of messages) {
    if (m.role === 'user') {
      const parts: OpenAI.Responses.ResponseInputContent[] = []
      if (m.images?.length && spec.supportsVision) {
        parts.push(...buildOpenAIImageBlocks(m.images, true))
      }
      if (m.text) parts.push({ type: 'input_text', text: m.text })
      if (parts.length === 1 && parts[0]!.type === 'input_text') {
        input.push({ role: 'user', content: parts[0]!.text })
      } else {
        input.push({ role: 'user', content: parts })
      }
    } else if (m.role === 'assistant') {
      if (m.text) {
        input.push({ role: 'assistant', content: m.text })
      }
      for (const tc of m.toolCalls ?? []) {
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.name,
          arguments: tc.argumentsJson,
        })
      }
    } else if (m.role === 'tool_result') {
      input.push({
        type: 'function_call_output',
        call_id: m.toolCallId,
        output: m.content,
      })
    }
  }

  const oaTools: OpenAI.Responses.Tool[] = tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    strict: true,
    parameters: t.parameters,
  }))

  const response = await client.responses.create({
    model: spec.apiModel,
    instructions: system,
    input,
    tools: oaTools,
    ...(effort && spec.supportsReasoningEffort ? { reasoning: { effort } } : {}),
    parallel_tool_calls: parallelToolCalls ?? true,
    store: false,
  })

  const toolCalls: UnifiedToolCall[] = []
  const textParts: string[] = []
  for (const item of response.output) {
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id,
        name: item.name,
        argumentsJson: item.arguments,
      })
    } else if (item.type === 'message') {
      for (const c of item.content ?? []) {
        if (c.type === 'output_text') textParts.push(c.text)
      }
    }
  }

  return {
    text: textParts.join('\n'),
    toolCalls,
    usage: {
      inputTokens: response.usage?.input_tokens ?? 0,
      cachedInputTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
    },
  }
}

// === 2. OpenAI-Compatible Chat Completions (OpenRouter, Ollama, openai-chat) ===

function buildChatUserContent(
  text: string | undefined,
  images: ImageInput[] | undefined,
  supportsVision: boolean,
): string | Record<string, unknown>[] {
  if (!images?.length || !supportsVision) return text ?? ''
  const parts: Record<string, unknown>[] = []
  for (const img of images) {
    if (img.label) parts.push({ type: 'text', text: img.label })
    parts.push({
      type: 'image_url',
      image_url: {
        url: `data:image/png;base64,${img.pngBase64}`,
        detail: img.detail ?? 'auto',
      },
    })
  }
  if (text) parts.push({ type: 'text', text })
  return parts
}

export async function callOpenAIChatJson(params: {
  spec: ModelSpec
  req: UnifiedJsonRequest
  jsonSchema: Record<string, unknown>
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedJsonResult> {
  const { spec, req, jsonSchema, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  const userContent = buildChatUserContent(
    [req.cachedPrefix, req.prompt].filter(Boolean).join('\n\n'),
    req.images,
    spec.supportsVision,
  )
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${key}`,
    ...(spec.extraHeaders ?? {}),
  }

  const doCall = async (strictSchemaMode: boolean) => {
    const sysText = strictSchemaMode
      ? req.system
      : `${req.system}\n\nReturn ONLY valid JSON matching this JSON Schema:\n${JSON.stringify(jsonSchema)}`
    const body: Record<string, unknown> = {
      model: spec.apiModel,
      messages: [
        { role: 'system', content: sysText },
        { role: 'user', content: userContent },
      ],
      response_format: strictSchemaMode
        ? { type: 'json_schema', json_schema: { name: 'reply', schema: jsonSchema, strict: true } }
        : { type: 'json_object' },
      ...(req.maxOutputTokens ? { max_tokens: req.maxOutputTokens } : {}),
    }
    const raw = (await fetchJson(
      fetchImpl,
      `${baseUrl}/chat/completions`,
      { method: 'POST', headers, body: JSON.stringify(body) },
      spec.provider,
    )) as {
      choices?: { message?: { content?: string } }[]
      usage?: {
        prompt_tokens?: number
        prompt_tokens_details?: { cached_tokens?: number }
        completion_tokens?: number
      }
    }
    return {
      text: extractJsonText(raw.choices?.[0]?.message?.content ?? '{}'),
      usage: {
        inputTokens: raw.usage?.prompt_tokens ?? 0,
        cachedInputTokens: raw.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        outputTokens: raw.usage?.completion_tokens ?? 0,
      },
    }
  }

  try {
    return await doCall(true)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/HTTP 400/i.test(msg)) {
      return doCall(false)
    }
    throw err
  }
}

export async function callOpenAIChatTools(params: {
  spec: ModelSpec
  system: string
  messages: UnifiedMessage[]
  tools: UnifiedToolSpec[]
  parallelToolCalls?: boolean
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedToolTurnResult> {
  const { spec, system, messages, tools, parallelToolCalls, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${key}`,
    ...(spec.extraHeaders ?? {}),
  }

  const chatMessages: Record<string, unknown>[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'user') {
      chatMessages.push({
        role: 'user',
        content: buildChatUserContent(m.text, m.images, spec.supportsVision),
      })
    } else if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.text ?? null }
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.argumentsJson },
        }))
      }
      chatMessages.push(msg)
    } else if (m.role === 'tool_result') {
      chatMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId,
        content: m.content,
      })
    }
  }

  const body = {
    model: spec.apiModel,
    messages: chatMessages,
    tools: tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    })),
    parallel_tool_calls: parallelToolCalls ?? true,
  }

  const raw = (await fetchJson(
    fetchImpl,
    `${baseUrl}/chat/completions`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    spec.provider,
  )) as {
    choices?: {
      message?: {
        content?: string | null
        tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[]
      }
    }[]
    usage?: {
      prompt_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number }
      completion_tokens?: number
    }
  }

  const msg = raw.choices?.[0]?.message
  const toolCalls: UnifiedToolCall[] = (msg?.tool_calls ?? []).map((tc, i) => ({
    id: tc.id ?? `call_${i}`,
    name: tc.function?.name ?? '',
    argumentsJson: tc.function?.arguments ?? '{}',
  }))

  return {
    text: msg?.content ?? '',
    toolCalls,
    usage: {
      inputTokens: raw.usage?.prompt_tokens ?? 0,
      cachedInputTokens: raw.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: raw.usage?.completion_tokens ?? 0,
    },
  }
}

// === 3. Google Gemini REST v1beta ===

function buildGeminiParts(
  text: string | undefined,
  images: ImageInput[] | undefined,
  supportsVision: boolean,
): Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = []
  if (images?.length && supportsVision) {
    for (const img of images) {
      if (img.label) parts.push({ text: img.label })
      parts.push({ inlineData: { mimeType: 'image/png', data: img.pngBase64 } })
    }
  }
  if (text) parts.push({ text })
  return parts.length > 0 ? parts : [{ text: ' ' }]
}

function mapGeminiThinkingLevel(
  apiModel: string,
  effort: 'none' | 'low' | 'medium' | 'high',
): string {
  if (effort === 'none') {
    return apiModel.includes('flash-lite') ? 'minimal' : 'low'
  }
  return effort
}

export async function callGeminiJson(params: {
  spec: ModelSpec
  req: UnifiedJsonRequest
  jsonSchema: Record<string, unknown>
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedJsonResult> {
  const { spec, req, jsonSchema, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '')
  const promptText = [req.cachedPrefix, req.prompt].filter(Boolean).join('\n\n')
  const contents = [{ role: 'user', parts: buildGeminiParts(promptText, req.images, spec.supportsVision) }]
  const url = `${baseUrl}/models/${encodeURIComponent(spec.apiModel)}:generateContent`
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': key }

  const makeBody = (includeThinking: boolean) => ({
    systemInstruction: { parts: [{ text: req.system }] },
    contents,
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: cleanGeminiSchema(jsonSchema),
      ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
      ...(includeThinking && req.effort && spec.supportsReasoningEffort
        ? { thinkingConfig: { thinkingLevel: mapGeminiThinkingLevel(spec.apiModel, req.effort) } }
        : {}),
    },
  })

  let raw: {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[]
    usageMetadata?: {
      promptTokenCount?: number
      cachedContentTokenCount?: number
      candidatesTokenCount?: number
      thoughtsTokenCount?: number
    }
  }
  try {
    raw = (await fetchJson(
      fetchImpl,
      url,
      { method: 'POST', headers, body: JSON.stringify(makeBody(true)) },
      'gemini',
    )) as typeof raw
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (req.effort && spec.supportsReasoningEffort && /HTTP 400/i.test(msg) && /thinking/i.test(msg)) {
      raw = (await fetchJson(
        fetchImpl,
        url,
        { method: 'POST', headers, body: JSON.stringify(makeBody(false)) },
        'gemini',
      )) as typeof raw
    } else {
      throw err
    }
  }

  const textParts =
    raw.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('') ?? '{}'
  return {
    text: extractJsonText(textParts),
    usage: {
      inputTokens: raw.usageMetadata?.promptTokenCount ?? 0,
      cachedInputTokens: raw.usageMetadata?.cachedContentTokenCount ?? 0,
      outputTokens:
        (raw.usageMetadata?.candidatesTokenCount ?? 0) +
        (raw.usageMetadata?.thoughtsTokenCount ?? 0),
    },
  }
}

export async function callGeminiTools(params: {
  spec: ModelSpec
  system: string
  messages: UnifiedMessage[]
  tools: UnifiedToolSpec[]
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedToolTurnResult> {
  const { spec, system, messages, tools, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '')

  const contents: { role: string; parts: Record<string, unknown>[] }[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: buildGeminiParts(m.text, m.images, spec.supportsVision) })
    } else if (m.role === 'assistant') {
      const parts: Record<string, unknown>[] = []
      if (m.text) parts.push({ text: m.text })
      for (const tc of m.toolCalls ?? []) {
        let argsObj: Record<string, unknown>
        try {
          argsObj = JSON.parse(tc.argumentsJson) as Record<string, unknown>
        } catch {
          argsObj = {}
        }
        parts.push({ functionCall: { name: tc.name, args: argsObj } })
      }
      if (parts.length > 0) contents.push({ role: 'model', parts })
    } else if (m.role === 'tool_result') {
      let respObj: Record<string, unknown>
      try {
        const parsed = JSON.parse(m.content) as unknown
        respObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { output: parsed }
      } catch {
        respObj = { output: m.content }
      }
      const part = { functionResponse: { name: m.toolName, response: respObj } }
      const last = contents.at(-1)
      if (last && last.role === 'user' && last.parts.every((p) => 'functionResponse' in p)) {
        last.parts.push(part)
      } else {
        contents.push({ role: 'user', parts: [part] })
      }
    }
  }

  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    tools: [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: cleanGeminiSchema(t.parameters),
        })),
      },
    ],
  }

  const raw = (await fetchJson(
    fetchImpl,
    `${baseUrl}/models/${encodeURIComponent(spec.apiModel)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    },
    'gemini',
  )) as {
    candidates?: {
      content?: {
        parts?: { text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }[]
      }
    }[]
    usageMetadata?: {
      promptTokenCount?: number
      cachedContentTokenCount?: number
      candidatesTokenCount?: number
      thoughtsTokenCount?: number
    }
  }

  const parts = raw.candidates?.[0]?.content?.parts ?? []
  const textParts: string[] = []
  const toolCalls: UnifiedToolCall[] = []
  parts.forEach((p, idx) => {
    if (p.text) textParts.push(p.text)
    if (p.functionCall?.name) {
      toolCalls.push({
        id: `gemini_call_${contents.length}_${idx}`,
        name: p.functionCall.name,
        argumentsJson: JSON.stringify(p.functionCall.args ?? {}),
      })
    }
  })

  return {
    text: textParts.join('\n'),
    toolCalls,
    usage: {
      inputTokens: raw.usageMetadata?.promptTokenCount ?? 0,
      cachedInputTokens: raw.usageMetadata?.cachedContentTokenCount ?? 0,
      outputTokens:
        (raw.usageMetadata?.candidatesTokenCount ?? 0) +
        (raw.usageMetadata?.thoughtsTokenCount ?? 0),
    },
  }
}

// === 4. Anthropic Messages API ===

function buildAnthropicContent(
  text: string | undefined,
  images: ImageInput[] | undefined,
  supportsVision: boolean,
  cacheBreak = false,
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = []
  if (images?.length && supportsVision) {
    for (const img of images) {
      if (img.label) blocks.push({ type: 'text', text: img.label })
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: img.pngBase64 },
      })
    }
  }
  if (text) blocks.push({ type: 'text', text })
  if (cacheBreak && blocks.length > 0) {
    blocks[blocks.length - 1] = {
      ...blocks[blocks.length - 1]!,
      cache_control: { type: 'ephemeral' },
    }
  }
  return blocks
}

export async function callAnthropicJson(params: {
  spec: ModelSpec
  req: UnifiedJsonRequest
  jsonSchema: Record<string, unknown>
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedJsonResult> {
  const { spec, req, jsonSchema, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://api.anthropic.com/v1').replace(/\/$/, '')

  const userBlocks: Record<string, unknown>[] = []
  if (req.cachedPrefix) {
    userBlocks.push(
      ...buildAnthropicContent(
        req.cachedPrefix,
        req.cachedImages ? req.images : undefined,
        spec.supportsVision,
        true,
      ),
    )
    if (!req.cachedImages && req.images?.length) {
      userBlocks.push(...buildAnthropicContent(req.prompt, req.images, spec.supportsVision, false))
    } else {
      userBlocks.push({ type: 'text', text: req.prompt })
    }
  } else {
    userBlocks.push(...buildAnthropicContent(req.prompt, req.images, spec.supportsVision, false))
  }

  const body = {
    model: spec.apiModel,
    max_tokens: req.maxOutputTokens ?? 8192,
    system: req.system,
    messages: [{ role: 'user', content: userBlocks }],
    tools: [
      {
        name: 'submit_json',
        description: 'Return the final structured JSON reply matching the schema.',
        input_schema: jsonSchema,
      },
    ],
    tool_choice: { type: 'tool', name: 'submit_json' },
  }

  const raw = (await fetchJson(
    fetchImpl,
    `${baseUrl}/messages`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    'anthropic',
  )) as {
    content?: { type?: string; name?: string; input?: unknown; text?: string }[]
    usage?: {
      input_tokens?: number
      cache_creation_input_tokens?: number
      cache_read_input_tokens?: number
      output_tokens?: number
    }
  }

  const toolUse = raw.content?.find((b) => b.type === 'tool_use' && b.name === 'submit_json')
  const jsonText = toolUse
    ? JSON.stringify(toolUse.input ?? {})
    : extractJsonText(raw.content?.find((b) => b.type === 'text')?.text ?? '{}')

  const cacheRead = raw.usage?.cache_read_input_tokens ?? 0
  const cacheCreate = raw.usage?.cache_creation_input_tokens ?? 0
  const totalInput = (raw.usage?.input_tokens ?? 0) + cacheRead + cacheCreate

  return {
    text: jsonText,
    usage: {
      inputTokens: totalInput,
      cachedInputTokens: cacheRead,
      outputTokens: raw.usage?.output_tokens ?? 0,
    },
  }
}

export async function callAnthropicTools(params: {
  spec: ModelSpec
  system: string
  messages: UnifiedMessage[]
  tools: UnifiedToolSpec[]
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<UnifiedToolTurnResult> {
  const { spec, system, messages, tools, fetchImpl = fetch } = params
  const key = getApiKey(spec, params.apiKey)
  const baseUrl = (spec.baseUrl ?? 'https://api.anthropic.com/v1').replace(/\/$/, '')

  const anthMsgs: { role: 'user' | 'assistant'; content: Record<string, unknown>[] }[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      anthMsgs.push({
        role: 'user',
        content: buildAnthropicContent(m.text, m.images, spec.supportsVision),
      })
    } else if (m.role === 'assistant') {
      const blocks: Record<string, unknown>[] = []
      if (m.text) blocks.push({ type: 'text', text: m.text })
      for (const tc of m.toolCalls ?? []) {
        let inputObj: Record<string, unknown>
        try {
          inputObj = JSON.parse(tc.argumentsJson) as Record<string, unknown>
        } catch {
          inputObj = {}
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: inputObj })
      }
      if (blocks.length > 0) anthMsgs.push({ role: 'assistant', content: blocks })
    } else if (m.role === 'tool_result') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }
      const last = anthMsgs.at(-1)
      if (last && last.role === 'user' && last.content.every((b) => b.type === 'tool_result')) {
        last.content.push(block)
      } else {
        anthMsgs.push({ role: 'user', content: [block] })
      }
    }
  }

  const body = {
    model: spec.apiModel,
    max_tokens: 8192,
    system,
    messages: anthMsgs,
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    })),
  }

  const raw = (await fetchJson(
    fetchImpl,
    `${baseUrl}/messages`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    'anthropic',
  )) as {
    content?: { type?: string; id?: string; name?: string; input?: unknown; text?: string }[]
    usage?: {
      input_tokens?: number
      cache_creation_input_tokens?: number
      cache_read_input_tokens?: number
      output_tokens?: number
    }
  }

  const textParts: string[] = []
  const toolCalls: UnifiedToolCall[] = []
  for (const b of raw.content ?? []) {
    if (b.type === 'text' && b.text) textParts.push(b.text)
    if (b.type === 'tool_use' && b.name) {
      toolCalls.push({
        id: b.id ?? `anth_${toolCalls.length}`,
        name: b.name,
        argumentsJson: JSON.stringify(b.input ?? {}),
      })
    }
  }

  const cacheRead = raw.usage?.cache_read_input_tokens ?? 0
  const cacheCreate = raw.usage?.cache_creation_input_tokens ?? 0
  return {
    text: textParts.join('\n'),
    toolCalls,
    usage: {
      inputTokens: (raw.usage?.input_tokens ?? 0) + cacheRead + cacheCreate,
      cachedInputTokens: cacheRead,
      outputTokens: raw.usage?.output_tokens ?? 0,
    },
  }
}

// === 5. Deterministic Offline Fake Provider (Zero-cost smoke tests & unit tests) ===

function extractSlideNumbers(text: string): number[] {
  const nums: number[] = []
  const re = /\[(?:Slide |s)(\d+)\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    nums.push(Number(m[1]))
  }
  return [...new Set(nums)].sort((a, b) => a - b)
}

function makeFakeCard(_lectureNum: number, slide: number, idx: number, topic = 'Core Concept') {
  const roles = ['definition', 'why', 'contrast', 'cloze-list', 'case'] as const
  const role = roles[idx % roles.length]!
  const baseSlug = `${topic} S${slide} Fact ${idx + 1}`
  const tag = `(${slide}.${idx + 1})`
  if (role === 'contrast') {
    return {
      concept: baseSlug,
      slide,
      role,
      front: `How do adaptive planning and predictive planning differ in entrepreneurial uncertainty ${tag}?`,
      answers: [
        `Adaptive planning relies on ==available means and iterations== ${tag}`,
        `Predictive planning optimizes ==fixed forecasts and targets== ${tag}`,
      ],
      labels: ['Adaptive', 'Predictive'],
      extra: '',
      code: '',
    }
  }
  if (role === 'cloze-list') {
    return {
      concept: baseSlug,
      slide,
      role,
      front: `What are the two core elements of ${topic} mechanism ${tag}?`,
      answers: [`element one ${tag}`, `element two ${tag}`],
      labels: [],
      extra: '',
      code: '',
    }
  }
  if (role === 'why') {
    return {
      concept: baseSlug,
      slide,
      role,
      front: `Why does ${topic} matter for early-stage venture execution ${tag}?`,
      answers: [`Because structured feedback reduces early uncertainty during execution ${tag}.`],
      labels: [],
      extra: '',
      code: '',
    }
  }
  if (role === 'case') {
    return {
      concept: baseSlug,
      slide,
      role,
      front: `What does the empirical venture example demonstrate about ${topic} ${tag}?`,
      answers: [`Affordable loss ${tag}`],
      labels: [],
      extra: '',
      code: '',
    }
  }
  return {
    concept: baseSlug,
    slide,
    role: 'definition' as const,
    front: `What does ${topic} define in venture decision-making ${tag}?`,
    answers: [`A ==systematic validation principle== verified empirically ${tag}.`],
    labels: [],
    extra: '',
    code: '',
  }
}

export function callFakeJson(req: UnifiedJsonRequest, jsonSchema: Record<string, unknown>): UnifiedJsonResult {
  const props = (jsonSchema.properties ?? {}) as Record<string, unknown>
  const slides = extractSlideNumbers(req.prompt)
  const firstSlide = slides[0] ?? 1
  const lecMatch = /\bL(?:ecture )?(\d+)\b/i.exec(req.tag + ' ' + req.prompt)
  const lecNum = lecMatch ? Number(lecMatch[1]) : 1

  let payload: unknown = {}

  if ('questions' in props) {
    // ExamExtractSchema
    payload = {
      questions: [
        {
          number: '1a',
          text: `Explain the core framework on ${req.tag} with two concrete mechanisms.`,
          standalone: true,
          missing_material: '',
        },
        {
          number: '2',
          text: `Distinguish causation from effectuation in early venture decisions (${req.tag}).`,
          standalone: true,
          missing_material: '',
        },
      ],
    }
  } else if ('skip_slides' in props && 'concepts' in props) {
    // Arch B / Arch D LectureIndexSchema
    const contentSlides = slides.length > 0 ? slides : [1, 2, 3, 4]
    const concepts = []
    for (let i = 0; i < contentSlides.length; i += 3) {
      const slice = contentSlides.slice(i, i + 3)
      concepts.push({
        name: `L${lecNum} Module ${Math.floor(i / 3) + 1}`,
        slides: slice,
        ...(hasVisualProp(jsonSchema) ? { visual_slides: [slice[0]!] } : {}),
        importance: 2,
        summary: `Core concepts across slides ${slice.join(', ')}.`,
      })
    }
    payload = {
      title: `Lecture ${lecNum} Study Topic`,
      skip_slides: [],
      concepts,
    }
  } else if ('skip_slides' in props && 'facts' in props) {
    // Arch A WindowExtractSchema
    const useSlides = slides.length > 0 ? slides : [1, 2]
    payload = {
      skip_slides: [],
      facts: useSlides.map((s, idx) => ({
        concept: `L${lecNum} Fact ${s}`,
        fact: `Key finding tested on Lecture ${lecNum} Slide ${s} (fact ${idx + 1}).`,
        kind_hint: 'definition',
        visual_dep: idx === 0,
        importance: 2,
        slides: [s],
      })),
    }
  } else if ('assignments' in props) {
    // Arch B / D ExamFamilyMatchSchema
    const famIds = [...new Set([...req.prompt.matchAll(/\b(F\d+)\b/g)].map((m) => m[1]!))]
    const candMatch = /(L\d+:[a-z0-9-]+)/i.exec(req.prompt)
    const cid = candMatch ? candMatch[1]! : `L${lecNum}:core`
    payload = {
      assignments: famIds.map((fid) => ({
        family_id: fid,
        concept_id: cid,
        lecture: lecNum,
        new_concept_name: '',
        off_slide: false,
      })),
    }
  } else if ('links' in props) {
    // Arch A ExamLinkBatchSchema
    const qIds = [...new Set([...req.prompt.matchAll(/\b(Q\d+)\b/g)].map((m) => m[1]!))]
    const tidMatch = /\b(T\d+)\b/.exec(req.prompt)
    const tid = tidMatch ? tidMatch[1]! : 'T1'
    payload = {
      links: qIds.map((qid) => ({
        exam_id: qid,
        status: 'on_slide',
        matched_target_id: tid,
        lecture: lecNum,
        concept: `Concept ${tid}`,
      })),
    }
  } else if ('canonical' in props) {
    // Arch A MergeClusterSchema
    const fIds = [...new Set([...req.prompt.matchAll(/\b(F\d+)\b/g)].map((m) => m[1]!))]
    payload = {
      canonical: [
        {
          concept: `L${lecNum} Merged`,
          fact: 'Synthesized course mechanism across slides.',
          merged_ids: fIds,
        },
      ],
    }
  } else if ('lectures' in props) {
    // Arch C InitPlanSchema
    const lecs = [...new Set([...req.prompt.matchAll(/Lecture (\d+)/g)].map((m) => Number(m[1])))]
    const targetMatch = /budget:\s*(\d+)/i.exec(req.prompt)
    const totalBudget = targetMatch ? Number(targetMatch[1]) : 40
    const per = Math.max(4, Math.round(totalBudget / Math.max(1, lecs.length)))
    payload = {
      lectures: (lecs.length > 0 ? lecs : [1]).map((n) => ({
        lecture: n,
        title: `Lecture ${n} Core Concepts`,
        target_cards: per,
        exam_question_ids: ['Q1'],
      })),
    }
  } else if ('verdicts' in props) {
    // B1/B2/B3 or B4 Judge
    const items = extractJudgeItems(req.prompt)
    if (items.b4Ids.length > 0) {
      payload = {
        verdicts: items.b4Ids.map((id, i) => ({
          id,
          clarity: i % 5 === 0 ? 'ambiguous' : 'clear',
          defect: 'none',
          note: i % 5 === 0 ? 'Slightly open prompt.' : 'Clear and atomic.',
        })),
      }
    } else {
      payload = {
        verdicts: items.pairs.map((p, i) => ({
          point: p.point,
          card: p.card,
          verdict: i === 0 ? 'same' : 'no',
        })),
      }
    }
  } else if ('cards' in props && 'slide_notes' in props) {
    // Arch D HybridDossierSchema
    const targetMatch = /Target (?:cards to write|budget):\s*(\d+)/i.exec(req.prompt)
    const target = targetMatch ? Math.min(8, Math.max(1, Number(targetMatch[1]))) : 3
    const sList = slides.length > 0 ? slides : [firstSlide]
    const isRefinement = /Refine/i.test(req.prompt) || req.tag.includes(':t2')
    const cards = Array.from({ length: isRefinement ? Math.max(1, sList.length) : target }, (_, idx) => ({
      ...makeFakeCard(lecNum, sList[idx % sList.length]!, idx + (isRefinement ? 20 : 0), `Dossier L${lecNum}`),
      is_exam_card: idx === 0,
      from_slides: true,
    }))
    payload = {
      cards,
      slide_notes: sList.map((s) => ({
        slide: s,
        status: 'covered' as const,
        reason: `Extracted atomic concepts from slide ${s}.`,
      })),
    }
  } else if ('cards' in props) {
    // Arch A / B / Gap sweep
    const targetMatch = /Target cards(?: to write)?:\s*(\d+)/i.exec(req.prompt)
    const target = targetMatch ? Math.min(8, Math.max(1, Number(targetMatch[1]))) : 2
    const sList = slides.length > 0 ? slides : [firstSlide]
    const cards = Array.from({ length: target }, (_, idx) => ({
      ...makeFakeCard(lecNum, sList[idx % sList.length]!, idx, `Concept L${lecNum}`),
      is_exam_card: idx === 0,
      from_slides: true,
      lecture: lecNum,
      papers: 1,
    }))
    payload = { cards }
  } else if ('card' in props) {
    // RepairSchema
    const slideM = /Slide (\d+)/.exec(req.prompt)
    const sNum = slideM ? Number(slideM[1]) : 1
    payload = {
      card: makeFakeCard(lecNum, sNum, 99, `Repaired L${lecNum}`),
    }
  }

  return {
    text: JSON.stringify(payload),
    usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 80 },
  }
}

function hasVisualProp(jsonSchema: Record<string, unknown>): boolean {
  const str = JSON.stringify(jsonSchema)
  return str.includes('"visual_slides"')
}

function extractJudgeItems(prompt: string): {
  pairs: { point: string; card: string }[]
  b4Ids: string[]
} {
  const jsonStart = prompt.indexOf('[')
  if (jsonStart < 0) return { pairs: [], b4Ids: [] }
  try {
    const arr = JSON.parse(prompt.slice(jsonStart)) as Record<string, unknown>[]
    if (!Array.isArray(arr)) return { pairs: [], b4Ids: [] }
    if (arr[0] && 'point' in arr[0] && Array.isArray(arr[0].cards)) {
      const pairs: { point: string; card: string }[] = []
      for (const entry of arr) {
        const pt = String(entry.point ?? '')
        const cards = entry.cards as { id?: string }[]
        for (const c of cards ?? []) {
          if (c?.id) pairs.push({ point: pt, card: String(c.id) })
        }
      }
      return { pairs, b4Ids: [] }
    }
    const b4Ids = arr
      .map((x) => (typeof x?.id === 'string' ? x.id : ''))
      .filter((s) => s.length > 0)
    return { pairs: [], b4Ids }
  } catch {
    return { pairs: [], b4Ids: [] }
  }
}

export function callFakeTools(params: {
  messages: UnifiedMessage[]
}): UnifiedToolTurnResult {
  const firstUserText = params.messages.find((m) => m.role === 'user')?.text ?? ''
  const lecM = /Lecture (\d+)/.exec(firstUserText)
  const lecNum = lecM ? Number(lecM[1]) : 1
  const slideNums = [...new Set([...firstUserText.matchAll(/\[s(\d+)\]/g)].map((m) => Number(m[1])))]
    .sort((a, b) => a - b)
  const allSlides = slideNums.length > 0 ? slideNums : [1, 2, 3, 4]

  // Find latest meter line to know unaccounted slides & card count
  const lastToolOut = [...params.messages]
    .reverse()
    .find((m) => m.role === 'tool_result')?.content ?? firstUserText

  const validM = /Valid cards:\s*(\d+)\/(\d+)/.exec(lastToolOut)
  const written = validM ? Number(validM[1]) : 0
  const target = validM ? Number(validM[2]) : Math.max(4, allSlides.length)

  // Read live unaccounted slides directly from [METER] when present
  const remM = /Unaccounted slides \(\d+\): \[([^\]]*)\]/.exec(lastToolOut)
  const meterRemaining = remM
    ? remM[1]!
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : allSlides

  // Turn 1: no assistant messages yet -> search_exams + read first window
  const hasAssistantTurn = params.messages.some((m) => m.role === 'assistant')
  if (!hasAssistantTurn) {
    const firstBatch = allSlides.slice(0, 6)
    return {
      text: '',
      toolCalls: [
        { id: 'fake_search_exams', name: 'search_exams', argumentsJson: JSON.stringify({ query: '' }) },
        {
          id: 'fake_read_0',
          name: 'read_slides',
          argumentsJson: JSON.stringify({ pages: firstBatch, include_images: true }),
        },
      ],
      usage: { inputTokens: 150, cachedInputTokens: 0, outputTokens: 40 },
    }
  }

  // If slides remain or written < ceil(target * 0.9), write cards for next chunk
  const minNeeded = Math.ceil(target * 0.9)
  if (meterRemaining.length > 0 || written < minNeeded) {
    const batchSlides =
      meterRemaining.length > 0 ? meterRemaining.slice(0, 6) : allSlides.slice(0, Math.min(allSlides.length, 4))
    const needCount = Math.max(batchSlides.length, Math.min(8, minNeeded - written))
    const cards = Array.from({ length: Math.max(1, needCount) }, (_, idx) => {
      const s = batchSlides[idx % batchSlides.length]!
      return {
        ...makeFakeCard(lecNum, s, written + idx + 1, `Harness L${lecNum}`),
        is_exam_card: written + idx === 0,
        from_slides: true,
      }
    })
    const nextUnread = meterRemaining.slice(batchSlides.length, batchSlides.length + 6)
    const toolCalls: UnifiedToolCall[] = [
      {
        id: `fake_upsert_${written}_${params.messages.length}`,
        name: 'upsert_cards',
        argumentsJson: JSON.stringify({ cards }),
      },
    ]
    if (nextUnread.length > 0) {
      toolCalls.push({
        id: `fake_read_${params.messages.length}`,
        name: 'read_slides',
        argumentsJson: JSON.stringify({ pages: nextUnread, include_images: true }),
      })
    }
    return {
      text: '',
      toolCalls,
      usage: { inputTokens: 200, cachedInputTokens: 50, outputTokens: 120 },
    }
  }

  // Everything accounted for -> finish_lecture
  return {
    text: '',
    toolCalls: [
      {
        id: `fake_finish_${params.messages.length}`,
        name: 'finish_lecture',
        argumentsJson: JSON.stringify({ summary: `Covered all ${allSlides.length} slides cleanly.` }),
      },
    ],
    usage: { inputTokens: 100, cachedInputTokens: 50, outputTokens: 20 },
  }
}

// === 6. Provider-Agnostic Embeddings (OpenAI, Gemini, Ollama, Local BoW, Fake) ===

/** Deterministic 256-dim L2-normalized hashed token + bigram embedding for zero-cost offline benchmarking. */
export function localBowEmbed(text: string, dims = 256): number[] {
  const vec = new Array<number>(dims).fill(0)
  const tokens = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  const hash = (s: string) => {
    let h = 2166136261
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return h >>> 0
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    const idx1 = hash(t) % dims
    vec[idx1]! += 1
    if (i + 1 < tokens.length) {
      const bi = `${t}_${tokens[i + 1]!}`
      const idx2 = hash(bi) % dims
      vec[idx2]! += 0.75
    }
  }
  let norm = 0
  for (const x of vec) norm += x * x
  const den = Math.sqrt(norm) || 1
  for (let i = 0; i < dims; i++) vec[i] = vec[i]! / den
  return vec
}

export async function callEmbed(params: {
  spec: EmbedModelSpec
  slice: string[]
  openaiClient?: OpenAI
  apiKey?: string
  fetchImpl?: FetchLike
}): Promise<{ vectors: number[][]; inputTokens: number }> {
  const { spec, slice, openaiClient, apiKey, fetchImpl = fetch } = params

  if (spec.provider === 'local' || spec.provider === 'fake') {
    const approxTokens = slice.reduce((s, t) => s + Math.ceil(t.length / 4), 0)
    return { vectors: slice.map((t) => localBowEmbed(t)), inputTokens: approxTokens }
  }

  if (spec.provider === 'openai') {
    if (!openaiClient) throw new Error('OpenAI client required for OpenAI embeddings')
    const res = await openaiClient.embeddings.create({ model: spec.apiModel, input: slice })
    return {
      vectors: res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding),
      inputTokens: res.usage?.prompt_tokens ?? 0,
    }
  }

  if (spec.provider === 'gemini') {
    const key = getApiKey(spec, apiKey)
    const raw = (await fetchJson(
      fetchImpl,
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(spec.apiModel)}:batchEmbedContents`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          requests: slice.map((t) => ({
            model: `models/${spec.apiModel}`,
            content: { parts: [{ text: t }] },
          })),
        }),
      },
      'gemini-embed',
    )) as { embeddings?: { values?: number[] }[] }
    const vectors = (raw.embeddings ?? []).map((e) => e.values ?? [])
    const approxTokens = slice.reduce((s, t) => s + Math.ceil(t.length / 4), 0)
    return { vectors, inputTokens: approxTokens }
  }

  if (spec.provider === 'ollama') {
    const baseUrl = (spec.baseUrl ?? 'http://localhost:11434/v1').replace(/\/$/, '')
    const raw = (await fetchJson(
      fetchImpl,
      `${baseUrl}/embeddings`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: spec.apiModel, input: slice }),
      },
      'ollama-embed',
    )) as { data?: { index?: number; embedding?: number[] }[] }
    const vectors = (raw.data ?? [])
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding ?? [])
    const approxTokens = slice.reduce((s, t) => s + Math.ceil(t.length / 4), 0)
    return { vectors, inputTokens: approxTokens }
  }

  const providerName: string = spec.provider
  throw new Error(`Unsupported embedding provider: ${providerName}`)
}
