// Main-process proxy for the AI providers.
//
// The agent loop itself runs in the renderer (it needs the editor buffers and
// pdf.js), but API keys never leave the main process: the renderer sends a
// provider-neutral request here, we stream events back over IPC (in the
// Anthropic stream-event shape the renderer understands) and resolve with the
// final message (Anthropic content-block format).
//
// Two wire protocols cover the providers: the Anthropic Messages API, and the
// OpenAI-style Chat Completions API that OpenAI, Gemini, DeepSeek, Qwen, xAI,
// Mistral, Kimi, GLM, Groq, OpenRouter, Ollama, LM Studio, ... all speak.

import Anthropic from '@anthropic-ai/sdk'
import type { WebContents } from 'electron'
import { aiConfig, type AgentRequest, type AgentTurnError } from '@shared/types'
import { getApiKey, loadSettings } from './settings'
import { ensureServer, localAiStatus, localServerKey } from './localAi'
import { toOpenAiMessages, type Block, type Msg } from './aiConvert'

type BetaMessage = Anthropic.Beta.Messages.BetaMessage

const active = new Map<string, { abort: () => void }>()

let client: Anthropic | null = null
let clientKey: string | null = null
let clientBase: string | null = null

function anthropicClient(baseUrl: string): Anthropic | null {
  const key = getApiKey('anthropic')
  if (!key) return null
  if (!client || clientKey !== key || clientBase !== baseUrl) {
    client = new Anthropic({ apiKey: key, maxRetries: 3, baseURL: baseUrl || undefined })
    clientKey = key
    clientBase = baseUrl
  }
  return client
}

export function resetClient(): void {
  client = null
  clientKey = null
}

function anthropicError(err: unknown): AgentTurnError {
  if (err instanceof Anthropic.APIUserAbortError) return { kind: 'aborted', message: 'Stopped.' }
  if (err instanceof Anthropic.AuthenticationError) return { kind: 'auth', message: 'Invalid API key.', status: 401 }
  if (err instanceof Anthropic.PermissionDeniedError) return { kind: 'auth', message: err.message, status: 403 }
  if (err instanceof Anthropic.RateLimitError) return { kind: 'rate_limit', message: 'Rate limited. Try again in a moment.', status: 429 }
  if (err instanceof Anthropic.BadRequestError) return { kind: 'bad_request', message: err.message, status: 400 }
  if (err instanceof Anthropic.InternalServerError) return { kind: 'overloaded', message: err.message, status: err.status }
  if (err instanceof Anthropic.APIConnectionError) return { kind: 'network', message: 'Could not reach the Claude API (offline?).' }
  if (err instanceof Anthropic.APIError) return { kind: 'api', message: err.message, status: err.status }
  // Not an API error: unparseable tool JSON or a dropped stream. The renderer re-issues the turn.
  return { kind: 'retryable', message: err instanceof Error ? err.message : String(err) }
}

export async function runTurn(
  wc: WebContents,
  id: string,
  req: AgentRequest
): Promise<{ message?: BetaMessage; error?: AgentTurnError }> {
  let cfg = aiConfig(loadSettings())
  if (!loadSettings().aiEnabled) return { error: { kind: 'no_key', message: 'The AI assistant is turned off in Settings › AI assistant.' } }
  if (!cfg.model) return { error: { kind: 'no_key', message: `Choose a model for ${cfg.provider.label} in Settings › AI assistant.` } }
  if (cfg.provider.id === 'kallos') {
    try {
      cfg = { ...cfg, baseUrl: (await ensureServer()).url }
    } catch (e) {
      return { error: { kind: 'no_key', message: (e as Error).message } }
    }
  }
  try {
    return cfg.provider.protocol === 'anthropic' ? await anthropicTurn(wc, id, req, cfg.model, cfg.baseUrl) : await openAiTurn(wc, id, req, cfg)
  } finally {
    active.delete(id)
  }
}

// ------------------------------------------------------------ Anthropic

async function anthropicTurn(
  wc: WebContents,
  id: string,
  req: AgentRequest,
  model: string,
  baseUrl: string
): Promise<{ message?: BetaMessage; error?: AgentTurnError }> {
  const c = anthropicClient(baseUrl)
  if (!c) return { error: { kind: 'no_key', message: 'No Anthropic API key set. Add one in Settings › AI assistant.' } }
  try {
    const stream = c.beta.messages.stream({
      model,
      max_tokens: 64000,
      system: req.system,
      ...(req.tools.length ? { tools: req.tools as Anthropic.Beta.Messages.BetaToolUnion[] } : {}),
      messages: req.messages as Anthropic.Beta.Messages.BetaMessageParam[],
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: req.effort },
      cache_control: { type: 'ephemeral' },
      // Opt-in server-side fallback: if the model declines for policy reasons the
      // API re-runs the request on its default fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    } as never)
    active.set(id, { abort: () => stream.abort() })
    for await (const event of stream) {
      if (wc.isDestroyed()) {
        stream.abort()
        break
      }
      wc.send('agent:event', id, event)
    }
    return { message: await stream.finalMessage() }
  } catch (err) {
    return { error: anthropicError(err) }
  }
}

// ------------------------------------------------------------ OpenAI-compatible

function httpError(status: number, body: string, provider: string): AgentTurnError {
  let message = body.slice(0, 400)
  try {
    const j = JSON.parse(body)
    message = j?.error?.message ?? j?.message ?? j?.error ?? message
    if (typeof message !== 'string') message = JSON.stringify(message)
  } catch {
    /* not JSON */
  }
  if (status === 401 || status === 403) return { kind: 'auth', message: `${provider}: ${message || 'invalid API key'}`, status }
  if (status === 429) return { kind: 'rate_limit', message: `${provider}: ${message || 'rate limited'}`, status }
  if (status === 400 || status === 404 || status === 422) return { kind: 'bad_request', message: `${provider}: ${message}`, status }
  if (status >= 500) return { kind: 'overloaded', message: `${provider}: ${message || 'server error'}`, status }
  return { kind: 'api', message: `${provider}: ${message}`, status }
}

function headersFor(providerId: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  const key = providerId === 'kallos' ? localServerKey() : getApiKey(providerId)
  if (key) h.Authorization = `Bearer ${key}`
  if (providerId === 'openrouter') {
    h['HTTP-Referer'] = 'https://github.com/texide'
    h['X-Title'] = 'Kallos'
  }
  return h
}

async function openAiTurn(
  wc: WebContents,
  id: string,
  req: AgentRequest,
  cfg: ReturnType<typeof aiConfig>
): Promise<{ message?: BetaMessage; error?: AgentTurnError }> {
  const { provider, model, baseUrl, vision } = cfg
  if (!baseUrl) return { error: { kind: 'no_key', message: 'Enter the base URL of your OpenAI-compatible service in Settings › AI assistant.' } }
  if (provider.needsKey && !getApiKey(provider.id)) return { error: { kind: 'no_key', message: `No ${provider.label} API key set. Add one in Settings › AI assistant.` } }
  const ctrl = new AbortController()
  active.set(id, { abort: () => ctrl.abort() })
  const body: Record<string, unknown> = {
    model,
    stream: true,
    messages: toOpenAiMessages(req.system, req.messages as Msg[], vision)
  }
  // Summary requests send no tools; some servers reject an empty list.
  if (req.tools.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }))
    body.tool_choice = 'auto'
  }
  if (provider.maxTokensParam && provider.maxTokens) body[provider.maxTokensParam] = provider.maxTokens
  if (provider.streamUsage) body.stream_options = { include_usage: true }
  if (provider.id === 'openai' && /^(gpt-5|o\d)/.test(model)) body.reasoning_effort = req.effort === 'max' || req.effort === 'xhigh' ? 'high' : req.effort

  let res: Response
  try {
    res = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: headersFor(provider.id), body: JSON.stringify(body), signal: ctrl.signal })
  } catch (e) {
    if (ctrl.signal.aborted) return { error: { kind: 'aborted', message: 'Stopped.' } }
    return { error: { kind: 'network', message: `Could not reach ${provider.label} at ${baseUrl}: ${(e as Error).message}` } }
  }
  if (!res.ok || !res.body) return { error: httpError(res.status, await res.text().catch(() => ''), provider.label) }

  const send = (ev: unknown): void => {
    if (!wc.isDestroyed()) wc.send('agent:event', id, ev)
  }
  let next = 0
  let textIdx = -1
  let thinkIdx = -1
  let text = ''
  const calls = new Map<number, { idx: number; id: string; name: string; args: string }>()
  let finish: string | null = null
  let usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }

  const handleChunk = (j: Record<string, unknown>): void => {
    const u = j.usage as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined
    if (u) {
      usage = {
        input_tokens: u.prompt_tokens ?? 0,
        output_tokens: u.completion_tokens ?? 0,
        cache_read_input_tokens: u.prompt_tokens_details?.cached_tokens ?? 0
      }
    }
    const choice = (j.choices as Record<string, unknown>[] | undefined)?.[0]
    if (!choice) return
    if (choice.finish_reason) finish = String(choice.finish_reason)
    const d = (choice.delta ?? {}) as Record<string, unknown>
    const reasoning = (d.reasoning_content ?? d.reasoning) as string | undefined
    if (typeof reasoning === 'string' && reasoning) {
      if (thinkIdx < 0) {
        thinkIdx = next++
        send({ type: 'content_block_start', index: thinkIdx, content_block: { type: 'thinking', thinking: '' } })
      }
      send({ type: 'content_block_delta', index: thinkIdx, delta: { type: 'thinking_delta', thinking: reasoning } })
    }
    if (typeof d.content === 'string' && d.content) {
      if (textIdx < 0) {
        textIdx = next++
        send({ type: 'content_block_start', index: textIdx, content_block: { type: 'text', text: '' } })
      }
      text += d.content
      send({ type: 'content_block_delta', index: textIdx, delta: { type: 'text_delta', text: d.content } })
    }
    for (const tc of (d.tool_calls as Record<string, unknown>[] | undefined) ?? []) {
      const i = typeof tc.index === 'number' ? tc.index : calls.size
      const fn = (tc.function ?? {}) as { name?: string; arguments?: string }
      let c = calls.get(i)
      if (!c) {
        c = { idx: next++, id: String(tc.id ?? `call_${id}_${i}`), name: fn.name ?? '', args: '' }
        calls.set(i, c)
        send({ type: 'content_block_start', index: c.idx, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } })
      } else if (fn.name && !c.name) c.name = fn.name
      if (fn.arguments) {
        c.args += fn.arguments
        send({ type: 'content_block_delta', index: c.idx, delta: { type: 'input_json_delta', partial_json: fn.arguments } })
      }
    }
  }

  try {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (wc.isDestroyed()) {
        ctrl.abort()
        break
      }
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') continue
        try {
          const j = JSON.parse(data)
          if (j.error) return { error: httpError(500, JSON.stringify(j), provider.label) }
          handleChunk(j)
        } catch {
          /* keep-alive or partial line */
        }
      }
    }
  } catch (e) {
    if (ctrl.signal.aborted) return { error: { kind: 'aborted', message: 'Stopped.' } }
    return { error: { kind: 'retryable', message: (e as Error).message } }
  }
  send({ type: 'message_delta', delta: {}, usage })

  const content: Block[] = []
  if (text) content.push({ type: 'text', text, citations: null })
  for (const c of [...calls.values()].sort((a, b) => a.idx - b.idx)) {
    let input: unknown = {}
    try {
      input = c.args.trim() ? JSON.parse(c.args) : {}
    } catch {
      return { error: { kind: 'retryable', message: `The model sent invalid JSON for ${c.name}.` } }
    }
    content.push({ type: 'tool_use', id: c.id, name: c.name, input })
  }
  const stop_reason = calls.size ? 'tool_use' : finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'end_turn'
  const message = {
    id: `msg_${id}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason,
    stop_sequence: null,
    usage
  } as unknown as BetaMessage
  return { message }
}

export function abortTurn(id: string): void {
  active.get(id)?.abort()
}

// ------------------------------------------------------------ key test / model list

export async function listModels(providerId: string): Promise<{ ok: boolean; models: string[]; message: string }> {
  const s = loadSettings()
  const cfg = aiConfig({ ...s, aiProvider: providerId })
  const p = cfg.provider
  if (p.id === 'kallos') {
    const installed = localAiStatus().installed
    return { ok: installed, models: p.models, message: installed ? 'The built-in model is installed.' : 'Download the built-in model first.' }
  }
  try {
    if (p.protocol === 'anthropic') {
      const c = anthropicClient(cfg.baseUrl)
      if (!c) return { ok: false, models: [], message: 'No API key set.' }
      const page = await c.models.list({ limit: 100 })
      const models = page.data.map((m) => m.id)
      return { ok: true, models, message: `Key works: ${models.length} models available.` }
    }
    if (!cfg.baseUrl) return { ok: false, models: [], message: 'Enter the base URL first.' }
    if (p.needsKey && !getApiKey(p.id)) return { ok: false, models: [], message: 'No API key set.' }
    const res = await fetch(`${cfg.baseUrl}/models`, { headers: headersFor(p.id), signal: AbortSignal.timeout(20000) })
    const body = await res.text()
    if (!res.ok) return { ok: false, models: [], message: httpError(res.status, body, p.label).message }
    const j = JSON.parse(body)
    const list = (j.data ?? j.models ?? []) as { id?: string; name?: string }[]
    const models = list.map((m) => String(m.id ?? m.name ?? '').replace(/^models\//, '')).filter(Boolean).sort()
    return { ok: true, models, message: p.needsKey ? `Key works: ${models.length} models available.` : `Connected: ${models.length} models available.` }
  } catch (err) {
    const e = p.protocol === 'anthropic' ? anthropicError(err) : { message: `Could not reach ${p.label}: ${(err as Error).message}` }
    return { ok: false, models: [], message: e.message }
  }
}
