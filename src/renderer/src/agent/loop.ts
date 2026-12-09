// Manual agent loop (streaming). The renderer owns the loop because the tools
// need the editor and pdf.js; the main process only proxies the API call so the
// API key never reaches the page.

import type {
  BetaContentBlockParam,
  BetaMessage,
  BetaRawMessageStreamEvent,
  BetaToolResultBlockParam,
  BetaToolUseBlock
} from '@anthropic-ai/sdk/resources/beta/messages/messages'
import { api } from '../api'
import { aiConfig, type AgentRequest } from '@shared/types'
import { getEditor } from '../components/Editor'
import { getOpenText } from '../editor/models'
import { listFiles, merged } from '../editor/projectIndex'
import { outlineOf } from '../editor/text'
import { errorSpot } from '@shared/logParser'
import { engineLabel, projectRelative } from '../project'
import { getState, useStore } from '../store'
import { appendToItem, newId, patchItem, pushItem, removeItems, resetChat, useAgent } from './agentStore'
import { SYSTEM_PROMPT, SYSTEM_PROMPT_LOCAL } from './systemPrompt'
import { isTextFile, LOCAL_TOOL_DEFS, numbered, runTool, TOOL_DEFS } from './tools'
import { isLocalAi, lastSessionSection, notesSection, pastFixesText, saveSession, seedNotes, toPending } from './memory'
import {
  compactionHead,
  compactMessages,
  estimateTokens,
  isContextError,
  lastSessionCap,
  messageBudget,
  needsCompaction,
  summaryRequest,
  SUMMARY_SYSTEM,
  trimMessages,
  type Msg
} from '@shared/context'
import type { LogIssue } from '@shared/types'

const MAX_STEPS = 40

let aborted = false
let currentTurn: string | null = null
let summaryTurn: string | null = null
/** Context window of the provider (tokens), refreshed with every user message. */
let windowTokens = 8192
/** A finished chat being summarized into sessions.md; the next message waits for it. */
let pendingSession: Promise<void> | null = null
/** The last request as sent (after trimming), for automation checks. */
export let lastSent: unknown[] = []

const history = (): Msg[] => useAgent.getState().messages as unknown as Msg[]
const setHistory = (m: Msg[]): void => useAgent.setState({ messages: m as never })

// Route streamed events to the chat items of the current turn.
const blockItems = new Map<number, string>()
const blockKinds = new Map<number, string>()
api.agent.onEvent((id, ev) => {
  if (id !== currentTurn) return
  handleEvent(ev)
})

function handleEvent(ev: BetaRawMessageStreamEvent): void {
  switch (ev.type) {
    case 'content_block_start': {
      const b = ev.content_block
      if (b.type === 'text') {
        const itemId = newId()
        blockItems.set(ev.index, itemId)
        blockKinds.set(ev.index, 'text')
        pushItem({ id: itemId, kind: 'text', text: b.text ?? '' })
      } else if (b.type === 'thinking') {
        const itemId = newId()
        blockItems.set(ev.index, itemId)
        blockKinds.set(ev.index, 'thinking')
        pushItem({ id: itemId, kind: 'thinking', text: b.thinking ?? '' })
      } else if (b.type === 'tool_use') {
        const itemId = newId()
        blockItems.set(ev.index, itemId)
        blockKinds.set(ev.index, 'tool')
        pushItem({ id: itemId, kind: 'tool', name: b.name, inputJson: '', status: 'streaming' })
      }
      break
    }
    case 'content_block_delta': {
      const itemId = blockItems.get(ev.index)
      if (!itemId) break
      const d = ev.delta
      if (d.type === 'text_delta') appendToItem(itemId, 'text', d.text)
      else if (d.type === 'thinking_delta') appendToItem(itemId, 'text', d.thinking)
      else if (d.type === 'input_json_delta') appendToItem(itemId, 'inputJson', d.partial_json)
      break
    }
  }
}

/**
 * The turn's result can arrive before its last streamed events (they travel on
 * a different IPC path), so make the chat match the final message and count
 * tokens from it.
 */
function reconcile(msg: BetaMessage): void {
  const u = msg.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | undefined
  if (u) {
    useAgent.setState((s) => ({
      usage: {
        input: s.usage.input + (u.input_tokens ?? 0),
        output: s.usage.output + (u.output_tokens ?? 0),
        cacheRead: s.usage.cacheRead + (u.cache_read_input_tokens ?? 0),
        cacheWrite: s.usage.cacheWrite + (u.cache_creation_input_tokens ?? 0)
      }
    }))
  }
  const textItems = [...blockItems.entries()]
    .filter(([idx]) => blockKinds.get(idx) === 'text')
    .sort((x, y) => x[0] - y[0])
    .map(([, v]) => v)
  const texts = msg.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text)
  texts.forEach((t, k) => {
    if (textItems[k]) patchItem(textItems[k], { text: t } as never)
    else if (t) pushItem({ id: newId(), kind: 'text', text: t })
  })
}

/** Size limits for the automatic context: small local models get less. */
function contextLimits(local: boolean): { whole: number; around: number; files: number; outline: number; errors: number } {
  return local ? { whole: 4000, around: 25, files: 20, outline: 15, errors: 3 } : { whole: 12000, around: 60, files: 60, outline: 40, errors: 8 }
}

async function sourceLine(abs: string, line: number): Promise<string> {
  const text = getOpenText(abs) ?? (await api.fs.read(abs).catch(() => ''))
  return (text.split(/\r?\n/)[line - 1] ?? '').trim().slice(0, 200)
}

/**
 * What the IDE shows right now: project, active file (its text), project
 * summary, build errors with their source lines, project notes and past fixes.
 * `focus` is an error the user asked about. `lastCap` > 0 adds the previous
 * chat's summary (first message of a chat). `attached` names the parts for the chat chip.
 */
async function ideContext(focus?: LogIssue, lastCap = 0): Promise<{ text: string; attached: string[] }> {
  const st = getState()
  const lim = contextLimits(isLocalAi())
  const attached: string[] = []
  const lines: string[] = ['<ide_state>']
  if (st.projectRoot) lines.push(`Project folder: ${st.projectRoot} (use paths relative to it)`)
  else lines.push('No project folder is open.')
  if (st.rootFile) lines.push(`Main document: ${projectRelative(st.rootFile)}`)
  lines.push(`Engine: ${engineLabel(st.engine)}; tolerant build ("run with errors"): ${st.settings.tolerantBuild ? 'on' : 'off'}; shell escape: ${st.settings.shellEscape ? 'on' : 'off'}`)
  lines.push(`TeX distribution: ${st.tex?.found ? `${st.tex.distribution} (${st.tex.version})` : 'not found'}`)
  if (st.activeTab) lines.push(`Active file: ${projectRelative(st.activeTab)}, cursor at line ${st.cursor.line}`)
  const ed = getEditor()
  const sel = ed?.getSelection()
  if (ed && sel && !sel.isEmpty()) {
    const text = ed.getModel()?.getValueInRange(sel) ?? ''
    lines.push(`Selected text (lines ${sel.startLineNumber}-${sel.endLineNumber}):\n${text.slice(0, 3000)}`)
    attached.push('selection')
  }
  // The active file itself, so "this file" needs no read_file call.
  const cur = st.activeTab ? getOpenText(st.activeTab) : undefined
  if (st.activeTab && cur !== undefined) {
    const name = projectRelative(st.activeTab)
    const total = cur.split('\n').length
    if (cur.length <= lim.whole) {
      lines.push(`<active_file path="${name}" lines="1-${total} of ${total}">\n${numbered(cur)}\n</active_file>`)
      attached.push(`${name.split('/').pop()} (all ${total} lines)`)
    } else {
      const s = Math.max(1, st.cursor.line - lim.around)
      const e = Math.min(total, st.cursor.line + lim.around)
      lines.push(`<active_file path="${name}" lines="${s}-${e} of ${total}" note="around the cursor; read_file for the rest">\n${numbered(cur, s, e)}\n</active_file>`)
      attached.push(`${name.split('/').pop()} (lines ${s}-${e})`)
    }
  }
  // Project summary from the index.
  if (st.projectRoot && st.tree) {
    const files = listFiles(st.tree, isTextFile).map(projectRelative)
    const m = merged()
    const sum: string[] = [`Files (${files.length}): ${files.slice(0, lim.files).join(', ')}${files.length > lim.files ? ', …' : ''}`]
    const rootText = st.rootFile ? (getOpenText(st.rootFile) ?? (await api.fs.read(st.rootFile).catch(() => ''))) : ''
    const outline = st.rootFile ? outlineOf(st.rootFile, rootText).filter((o) => o.level <= 4 || o.kind === 'input') : []
    if (outline.length) {
      sum.push('Outline of the main document:')
      for (const o of outline.slice(0, lim.outline)) sum.push(`  ${'  '.repeat(Math.min(o.level, 4))}${o.kind === 'input' ? `\\input ${o.title}` : o.title || o.kind} (line ${o.line})`)
      if (outline.length > lim.outline) sum.push('  …')
    }
    if (m.documentClass) sum.push(`Document class: ${m.documentClass}`)
    if (m.packages.length) sum.push(`Packages: ${m.packages.join(', ')}`)
    sum.push(`Labels: ${m.labels.length}; bibliography entries: ${m.bibEntries.length}`)
    lines.push(`<project_summary>\n${sum.join('\n')}\n</project_summary>`)
    attached.push('project summary')
  }
  const r = st.lastResult
  if (r) {
    const errs = r.parsed.issues.filter((i) => i.severity === 'error')
    const w = r.parsed.issues.filter((i) => i.severity === 'warning').length
    lines.push(`Last build: ${r.status}, ${errs.length} errors, ${w} warnings${r.recovered ? `, ${r.recoveredRegions.length} block(s) skipped` : ''}`)
    const shown = [...new Set([...(focus ? [focus] : []), ...errs])].slice(0, lim.errors)
    for (const i of shown) {
      const src = i.file && i.line ? await sourceLine(i.file, i.line) : ''
      const spot = errorSpot(i.context)?.token
      lines.push(`- ${i.file ? projectRelative(i.file) : '?'}${i.line ? `:${i.line}` : ''}: ${i.message}${spot ? ` (TeX stopped at ${spot})` : ''}${src ? `\n    source: ${src}` : ''}`)
    }
    if (shown.length) attached.push(`${shown.length} error${shown.length > 1 ? 's' : ''}`)
  } else lines.push('Last build: none yet')
  if (st.pdfPath) lines.push(`PDF: ${st.pdfPages} page(s), the user is looking at page ${st.pdfPage}`)
  if (!st.settings.aiAutoApplyEdits) lines.push('File edits are DISABLED by the user: propose changes in your reply.')
  if (!aiConfig(st.settings).vision) lines.push('Your model cannot see images: view_pdf_page returns no picture. Check the output with read_pdf_text and the log instead.')
  const last = lastCap > 0 ? await lastSessionSection(lastCap) : ''
  if (last) {
    lines.push(last)
    attached.push('last session')
  }
  const notes = await notesSection()
  if (notes) {
    lines.push(notes)
    attached.push('project notes')
  }
  const fixes = await pastFixesText(toPending([...(focus ? [focus] : []), ...(r?.parsed.issues ?? [])]))
  if (fixes) {
    lines.push(fixes)
    const n = fixes.split('Previously, this error').length - 1
    attached.push(`${n} past fix${n > 1 ? 'es' : ''}`)
  }
  lines.push('</ide_state>')
  return { text: lines.join('\n'), attached }
}

export function stopAgent(): void {
  aborted = true
  if (currentTurn) void api.agent.abort(currentTurn)
  if (summaryTurn) void api.agent.abort(summaryTurn)
}

/** System prompt, tools and the tokens left for messages with the current provider. */
function requestShape(): { local: boolean; system: string; tools: AgentRequest['tools']; budget: number } {
  const local = isLocalAi()
  const system = local ? SYSTEM_PROMPT_LOCAL : SYSTEM_PROMPT
  const tools = (local ? LOCAL_TOOL_DEFS : TOOL_DEFS) as AgentRequest['tools']
  return { local, system, tools, budget: messageBudget(windowTokens, local, estimateTokens([system, tools], local)) }
}

/** A short summary of `msgs` from the model (separate request, no tools); '' on failure. */
async function summarize(msgs: Msg[], budget: number): Promise<string> {
  if (!msgs.length) return ''
  const id = newId()
  summaryTurn = id
  try {
    const res = await api.agent.turn(id, { system: SUMMARY_SYSTEM, tools: [], messages: summaryRequest(msgs, Math.floor(budget * 0.8)), effort: 'low' })
    if (!res.message) return ''
    return res.message.content
      .filter((c) => c.type === 'text')
      .map((c) => (c as { text: string }).text)
      .join('\n')
      .trim()
  } finally {
    summaryTurn = null
  }
}

/** Last resort: forget everything before the most recent exchange, and say so. */
function dropOldest(): void {
  setHistory(compactMessages(history(), "Earlier messages were dropped to fit the model's context window; no summary is available."))
  pushItem({ id: newId(), kind: 'divider', summary: '' })
  pushItem({ id: newId(), kind: 'info', text: "Dropped the oldest messages to fit the model's context." })
}

/** Replace everything before the most recent exchange with a summary (kept in the project's sessions.md too). */
async function compact(budget: number): Promise<void> {
  const st = useAgent.getState()
  const infoId = newId()
  pushItem({ id: infoId, kind: 'info', text: 'Summarizing earlier messages…' })
  const summary = await summarize(compactionHead(history()), budget).catch(() => '')
  removeItems([infoId])
  if (aborted) return
  if (!summary) return dropOldest()
  setHistory(compactMessages(history(), summary))
  useAgent.setState({ summary: { text: summary, prompts: st.items.filter((i) => i.kind === 'user').length } })
  pushItem({ id: newId(), kind: 'divider', summary })
  if (await saveSession(st.root, summary, st.sessionSaved)) useAgent.setState({ sessionSaved: true })
}

/**
 * Start a new chat. A chat with at least 3 user messages is summarized into its
 * project's sessions.md first, in the background (the next message waits for it).
 */
export function newChat(): void {
  const st = useAgent.getState()
  const prompts = st.items.filter((i) => i.kind === 'user').length
  const msgs = history()
  resetChat()
  if (prompts < 3 || !st.root) return
  pendingSession = (async () => {
    const text = st.summary?.prompts === prompts ? st.summary.text : await summarize(msgs, requestShape().budget).catch(() => '')
    await saveSession(st.root, text, st.sessionSaved)
  })().finally(() => (pendingSession = null))
}

// Closing or switching the project ends the chat (after a running turn stops).
useStore.subscribe((s, prev) => {
  if (s.projectRoot === prev.projectRoot || !useAgent.getState().messages.length) return
  if (!useAgent.getState().busy) return newChat()
  stopAgent()
  const off = useAgent.subscribe((a) => {
    if (a.busy) return
    off()
    newChat()
  })
})

export async function sendToAgent(text: string, focus?: LogIssue): Promise<void> {
  const st = useAgent.getState()
  if (st.busy || !text.trim()) return
  if (!getState().hasApiKey) {
    const { provider } = aiConfig(getState().settings)
    pushItem({ id: newId(), kind: 'error', text: `Add your ${provider.label} API key in Settings › AI assistant to use the agent.`, action: 'settings' })
    return
  }
  aborted = false
  const userId = newId()
  pushItem({ id: userId, kind: 'user', text })
  useAgent.setState({ busy: true })
  try {
    if (pendingSession) await pendingSession
    windowTokens = await api.agent.contextWindow().catch(() => 8192)
    const first = !useAgent.getState().messages.length
    if (first) useAgent.setState({ root: getState().projectRoot })
    await seedNotes().catch(() => undefined)
    const ctx = await ideContext(focus, first ? lastSessionCap(requestShape().budget) : 0)
    patchItem(userId, { attached: ctx.attached } as never)
    const content: BetaContentBlockParam[] = [
      { type: 'text', text: ctx.text },
      { type: 'text', text }
    ]
    useAgent.setState((s) => ({ messages: [...s.messages, { role: 'user', content }] }))
    await runLoop()
  } catch (e) {
    pushItem({ id: newId(), kind: 'error', text: `Agent error: ${(e as Error).message}` })
  } finally {
    useAgent.setState({ busy: false })
    currentTurn = null
  }
}

async function runLoop(): Promise<void> {
  let retries = 0
  let squeezed = false // after a context-size error: oldest dropped, half the budget
  for (let step = 0; step < MAX_STEPS; step++) {
    if (aborted) {
      pushItem({ id: newId(), kind: 'info', text: 'Stopped.' })
      return
    }
    const settings = getState().settings
    // Send a trimmed copy of the history; summarize when trimming is not enough.
    const shape = requestShape()
    const budget = squeezed ? Math.floor(shape.budget / 2) : shape.budget
    let messages = trimMessages(history(), { local: shape.local, budget })
    if (needsCompaction(estimateTokens(messages, shape.local), budget) && compactionHead(history()).length > 1) {
      await compact(budget)
      if (aborted) continue
      messages = trimMessages(history(), { local: shape.local, budget })
    }
    lastSent = messages
    const id = newId()
    currentTurn = id
    blockItems.clear()
    blockKinds.clear()
    const params: AgentRequest = { system: shape.system, tools: shape.tools, messages, effort: settings.aiEffort }
    const res = await api.agent.turn(id, params)
    const turnItems = [...blockItems.values()]

    if (res.error) {
      if (res.error.kind === 'retryable' && retries < 2) {
        retries++
        removeItems(turnItems)
        step--
        continue
      }
      if (res.error.kind === 'aborted') {
        pushItem({ id: newId(), kind: 'info', text: 'Stopped.' })
        return
      }
      // Never give up on a context-size error: drop the oldest messages and try once more.
      if (!squeezed && isContextError(res.error.message)) {
        squeezed = true
        removeItems(turnItems)
        dropOldest()
        step--
        continue
      }
      pushItem({
        id: newId(),
        kind: 'error',
        text: res.error.message,
        action: res.error.kind === 'auth' || res.error.kind === 'no_key' ? 'settings' : undefined
      })
      return
    }
    retries = 0
    const msg = res.message as BetaMessage
    reconcile(msg)
    useAgent.setState((s) => ({ messages: [...s.messages, { role: 'assistant', content: msg.content as BetaContentBlockParam[] }] }))

    const toolUses = msg.content.filter((b): b is BetaToolUseBlock => b.type === 'tool_use')
    if (msg.stop_reason === 'refusal') {
      pushItem({ id: newId(), kind: 'info', text: 'The model declined this request.' })
      return
    }
    if (msg.stop_reason === 'pause_turn') continue
    if (msg.stop_reason === 'max_tokens' && toolUses.length) {
      pushItem({ id: newId(), kind: 'error', text: 'The response was cut off (max tokens) while writing a tool call. Ask again with a smaller change.' })
      return
    }
    if (!toolUses.length) return

    // Map tool_use blocks to their chat items by order.
    const toolItemIds = [...blockItems.entries()].filter(([idx]) => blockKinds.get(idx) === 'tool').sort((a, b) => a[0] - b[0]).map(([, v]) => v)
    const results: BetaToolResultBlockParam[] = []
    for (let k = 0; k < toolUses.length; k++) {
      const tu = toolUses[k]
      const itemId = toolItemIds[k] ?? newId()
      if (!toolItemIds[k]) pushItem({ id: itemId, kind: 'tool', name: tu.name, inputJson: JSON.stringify(tu.input), status: 'running' })
      patchItem(itemId, { status: 'running', inputJson: JSON.stringify(tu.input) } as never)
      if (aborted) {
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Stopped by the user.', is_error: true })
        patchItem(itemId, { status: 'error', result: 'Stopped.' } as never)
        continue
      }
      const out = await runTool(tu.name, tu.input)
      const textResult = typeof out.content === 'string' ? out.content : (out.content ?? []).filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n')
      patchItem(itemId, { status: out.isError ? 'error' : 'done', result: textResult, images: out.images, edit: out.edit } as never)
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.content, is_error: out.isError || undefined })
    }
    // All results go back in one user message.
    useAgent.setState((s) => ({ messages: [...s.messages, { role: 'user', content: results }] }))
  }
  pushItem({ id: newId(), kind: 'info', text: `Paused after ${MAX_STEPS} steps. Send "continue" to keep going.` })
}
