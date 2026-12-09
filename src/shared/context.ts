// Keeping AI requests inside the model's context window: token estimates,
// budgets, trimming of old tool results, compaction (a summary replaces older
// messages) and the per-project session summaries in .kallos/sessions.md.
// Messages use the Anthropic content-block format the agent store keeps.
// Pure functions: same input, same output (so prompt caches keep hitting).

import type { AiProvider, Settings } from './types'

export interface Msg {
  role: 'user' | 'assistant'
  content: string | Block[]
}
type Block = { type: string } & Record<string, unknown>

const CHARS_PER_TOKEN = 3.5
/** Kallos makes every image itself: ~1024 px pages for local models, ~1568 px for APIs. */
const IMAGE_TOKENS = { local: 1100, api: 2600 }
const LOCAL_DEFAULT = 8192
const API_DEFAULT = 128000
/** Tool results and inputs this short are never trimmed. */
const KEEP_SMALL = 400
/** Per tool, results for this many different targets (files, pages, URLs) stay whole. */
const TARGETS_PER_TOOL = 2

// ---------------------------------------------------------------- budget

function tokens(x: unknown, local: boolean): number {
  if (typeof x === 'string') return x.length / CHARS_PER_TOKEN
  if (Array.isArray(x)) return x.reduce((n: number, v) => n + tokens(v, local), 0)
  if (x && typeof x === 'object') {
    if ((x as Block).type === 'image') return local ? IMAGE_TOKENS.local : IMAGE_TOKENS.api
    return Object.values(x).reduce((n: number, v) => n + tokens(v, local), 0)
  }
  return 0
}

/** Cheap estimate (no tokenizer): about 3.5 characters per token, images at a fixed cost. */
export function estimateTokens(x: unknown, local: boolean): number {
  return Math.ceil(tokens(x, local))
}

/** Usable context window of the current provider, in tokens. */
export function contextWindow(p: AiProvider, s: Settings, builtInCtx: number | null): number {
  if (p.id === 'kallos') return builtInCtx ?? LOCAL_DEFAULT
  const set = s.aiContext?.[p.id]
  if (set && set > 0) return set
  return p.local || !p.needsKey ? LOCAL_DEFAULT : API_DEFAULT
}

/** Tokens left for the messages after the reply, the system prompt and the tool definitions. */
export function messageBudget(window: number, local: boolean, fixedTokens: number): number {
  const reply = Math.min(local ? 2048 : 8192, Math.floor(window / 4))
  return Math.max(512, window - reply - fixedTokens)
}

export const needsCompaction = (tokensUsed: number, budget: number): boolean => tokensUsed > budget * 0.75

/** Cap for the previous session's summary in a new chat. */
export const lastSessionCap = (budget: number): number => Math.min(800, Math.floor(budget * 0.05))

/** The provider refused the request because it does not fit its context. */
export const isContextError = (message: string): boolean =>
  /context.{0,20}(size|length|window)|context_length_exceeded|prompt is too long|too many tokens/i.test(message)

// ---------------------------------------------------------------- trimming

const blocksOf = (m: Msg): Block[] => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content)
const isPrompt = (m: Msg): boolean => m.role === 'user' && !blocksOf(m).some((b) => b.type === 'tool_result')
function lastIndex(msgs: Msg[], test: (m: Msg) => boolean): number {
  for (let i = msgs.length - 1; i >= 0; i--) if (test(msgs[i])) return i
  return -1
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Block[]).filter((c) => c.type === 'text').map((c) => String(c.text)).join('\n')
}

function targetOf(input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const t = i.path ?? i.file ?? i.url ?? i.query ?? i.page ?? i.name
  return t === undefined ? '' : String(t)
}

function clip(text: string, max: number, note: string): string {
  return text.length <= max ? text : text.slice(0, Math.max(0, max - note.length - 1)) + '\n' + note
}

function capResult(content: unknown, max: number): unknown {
  const cap = (t: string): string => clip(t, max, `… [truncated ${t.length - max} characters to fit the context]`)
  if (typeof content === 'string') return cap(content)
  if (!Array.isArray(content)) return content
  return (content as Block[]).map((c) => (c.type === 'text' && typeof c.text === 'string' && c.text.length > max ? { ...c, text: cap(c.text) } : c))
}

/**
 * The messages to send, built from the full history. Kept whole: the latest
 * user prompt (with the current <ide_state>) and the most recent exchange. Older
 * IDE states, repeated or superseded tool results, older images and big inputs
 * of older tool calls become one-line stubs. Every tool_use keeps its
 * tool_result (only contents change), so both wire protocols stay valid.
 */
export function trimMessages(msgs: Msg[], opt: { local: boolean; budget: number }): Msg[] {
  const out: Msg[] = msgs.map((m) => ({ role: m.role, content: blocksOf(m).map((b) => ({ ...b })) }))
  const lastPrompt = lastIndex(out, isPrompt)
  const lastAsk = lastIndex(out, (m) => m.role === 'assistant')
  const keepFrom = lastAsk > lastPrompt ? lastAsk : Math.max(0, lastPrompt)
  const calls = new Map<string, { name: string; input: unknown }>()
  for (const m of out) for (const b of m.content as Block[]) if (b.type === 'tool_use') calls.set(String(b.id), { name: String(b.name), input: b.input })

  // Older IDE states: the current one is in the latest prompt. The previous session's summary stays.
  for (let i = 0; i < lastPrompt; i++) {
    for (const b of out[i].content as Block[]) {
      if (b.type !== 'text' || typeof b.text !== 'string' || !b.text.startsWith('<ide_state>')) continue
      const last = /<last_session>[\s\S]*?<\/last_session>/.exec(b.text)?.[0]
      b.text = '[earlier IDE state removed; the latest message has the current one]' + (last ? `\n${last}` : '')
    }
  }

  // Tool results, newest first.
  const seen = new Map<string, string[]>()
  let imageKept = false
  for (let i = out.length - 1; i >= 0; i--) {
    const blocks = out[i].content as Block[]
    for (let k = blocks.length - 1; k >= 0; k--) {
      const b = blocks[k]
      if (b.type !== 'tool_result') continue
      const old = i < keepFrom
      if (Array.isArray(b.content) && (b.content as Block[]).some((c) => c.type === 'image')) {
        if (imageKept && old) b.content = (b.content as Block[]).map((c) => (c.type === 'image' ? { type: 'text', text: '[image removed to save space]' } : c))
        else imageKept = true
      }
      const text = resultText(b.content)
      if (text.length <= KEEP_SMALL) continue
      const call = calls.get(String(b.tool_use_id))
      const name = call?.name ?? 'tool'
      const target = targetOf(call?.input)
      const targets = seen.get(name) ?? []
      seen.set(name, targets)
      if (!old || (!targets.includes(target) && targets.length < TARGETS_PER_TOOL)) {
        if (!targets.includes(target)) targets.push(target)
        continue
      }
      const what = `${name}${target ? ` ${target}` : ''}`
      b.content = `[${what}: ${text.split('\n').length} lines, removed to save space; call ${name} again if you need it]`
    }
  }

  // Big inputs of older tool calls (whole files given to write_file, …).
  for (let i = 0; i < keepFrom; i++) {
    if (out[i].role !== 'assistant') continue
    for (const b of out[i].content as Block[]) {
      if (b.type !== 'tool_use' || !b.input || typeof b.input !== 'object') continue
      b.input = Object.fromEntries(
        Object.entries(b.input as Record<string, unknown>).map(([key, v]) => [key, typeof v === 'string' && v.length > KEEP_SMALL ? `[${v.length} characters removed to save space]` : v])
      )
    }
  }

  // No single result may take more than a quarter of the budget.
  const max = Math.max(200, Math.floor(opt.budget * 0.25 * CHARS_PER_TOKEN))
  for (const m of out) for (const b of m.content as Block[]) if (b.type === 'tool_result') b.content = capResult(b.content, max)
  return out
}

// ---------------------------------------------------------------- compaction

/** Where the most recent exchange starts: the new prompt, or the last assistant step. */
function tailStart(msgs: Msg[]): number {
  const last = msgs.length - 1
  if (last < 0 || isPrompt(msgs[last]) || msgs[last].role === 'assistant') return Math.max(0, last)
  return Math.max(0, lastIndex(msgs, (m) => m.role === 'assistant'))
}

/** The messages a compaction summarizes: everything before the most recent exchange. */
export const compactionHead = (msgs: Msg[]): Msg[] => msgs.slice(0, tailStart(msgs))

/** Replace everything before the most recent exchange with the summary (the user's current request stays). */
export function compactMessages(msgs: Msg[], summary: string): Msg[] {
  const ts = tailStart(msgs)
  const p = lastIndex(msgs.slice(0, ts + 1), isPrompt)
  const first: Msg = {
    role: 'user',
    content: [{ type: 'text', text: `<session_summary>\n${summary.trim()}\n</session_summary>` }, ...(p >= 0 ? blocksOf(msgs[p]).map((b) => ({ ...b })) : [])]
  }
  return p === ts ? [first] : [first, ...msgs.slice(ts)]
}

export const SUMMARY_SYSTEM = 'You write short, factual summaries of work sessions between a user and a LaTeX assistant.'
const SUMMARY_ASK = [
  'Summarize the conversation above in under 400 words so the assistant can continue from it. Use these headings:',
  'Goal: what the user wants.',
  'Files changed: which files and how.',
  'Build status: the last result and the errors that remain.',
  'Decisions and preferences: what was decided and what the user prefers.',
  'Next steps: what is still open.',
  'Write only the summary.'
].join('\n')

function transcript(msgs: Msg[]): string[] {
  const lines: string[] = []
  const short = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s)
  for (const m of msgs) {
    for (const b of blocksOf(m)) {
      if (b.type === 'text' && typeof b.text === 'string') {
        if (b.text.startsWith('<ide_state>') || b.text.startsWith('[earlier IDE state')) continue
        lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${short(b.text, 1500)}`)
      } else if (b.type === 'tool_use') lines.push(`Assistant called ${String(b.name)}(${short(JSON.stringify(b.input ?? {}), 200)})`)
      else if (b.type === 'tool_result') {
        const t = resultText(b.content)
        lines.push(`Result: ${short(t, 300)}${Array.isArray(b.content) && (b.content as Block[]).some((c) => c.type === 'image') ? ' [image]' : ''}`)
      }
    }
  }
  return lines
}

/** A tool-free request asking for a summary of `head`, cut from the oldest end to fit `maxTokens`. */
export function summaryRequest(head: Msg[], maxTokens: number): Msg[] {
  const lines = transcript(head)
  const room = Math.floor((maxTokens - 20) * CHARS_PER_TOKEN) - SUMMARY_ASK.length - 80
  let dropped = false
  while (lines.length && lines.join('\n').length > room) {
    lines.shift()
    dropped = true
  }
  const text = `<conversation>\n${dropped ? '[older part omitted]\n' : ''}${lines.join('\n')}\n</conversation>\n\n${SUMMARY_ASK}`
  return [{ role: 'user', content: [{ type: 'text', text }] }]
}

// ---------------------------------------------------------------- sessions.md

export const SESSIONS_FILE = '.kallos/sessions.md'
const SESSIONS_HEAD = '# Session summaries\n\nWritten by the Kallos AI assistant when a chat ends or is summarized. The newest is last; only the last 5 are kept.\n'
const entriesOf = (text: string): string[] => text.split(/^(?=## )/m).filter((e) => e.startsWith('## '))

/** Add a dated summary and keep only the newest `keep` entries; `replaceLast` updates the same chat's entry. */
export function appendSession(text: string, summary: string, date: string, keep = 5, replaceLast = false): string {
  const entries = entriesOf(text)
  if (replaceLast) entries.pop()
  entries.push(`## ${date}\n\n${summary.trim().replace(/^#{1,6} +/gm, '')}\n`) // headings inside would split entries
  return `${SESSIONS_HEAD}\n${entries.slice(-keep).map((e) => e.trimEnd() + '\n').join('\n')}`
}

/** The newest entry, clipped to about `capTokens`. */
export function lastSession(text: string, capTokens: number): string {
  const last = entriesOf(text).at(-1)?.trim()
  if (!last) return ''
  return clip(last, Math.floor(capTokens * CHARS_PER_TOKEN), `… [truncated; the full summary is in ${SESSIONS_FILE}]`)
}
