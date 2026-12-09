import { create } from 'zustand'
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages'

export interface EditRecord {
  path: string
  before: string | null // null = file did not exist
  after: string
  added: number
  removed: number
  reverted?: boolean
}

export type ChatItem =
  | { id: string; kind: 'user'; text: string; attached?: string[] }
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'thinking'; text: string }
  | {
      id: string
      kind: 'tool'
      name: string
      inputJson: string
      status: 'streaming' | 'running' | 'done' | 'error'
      result?: string
      images?: string[]
      edit?: EditRecord
    }
  | { id: string; kind: 'error'; text: string; action?: 'settings' }
  | { id: string; kind: 'info'; text: string }
  /** Earlier messages were summarized (or dropped, summary '') and are no longer sent. */
  | { id: string; kind: 'divider'; summary: string }

interface AgentState {
  items: ChatItem[]
  busy: boolean
  messages: BetaMessageParam[]
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
  draft: string
  /** Project folder the chat started in (its sessions.md gets the summary). */
  root: string | null
  /** Latest compaction summary and how many user messages it covered (reused when the chat ends). */
  summary: { text: string; prompts: number } | null
  /** This chat already wrote its entry in sessions.md (later summaries update it). */
  sessionSaved: boolean
}

export const useAgent = create<AgentState>(() => ({
  items: [],
  busy: false,
  messages: [],
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  draft: '',
  root: null,
  summary: null,
  sessionSaved: false
}))

let n = 0
export const newId = (): string => `i${Date.now().toString(36)}${(n++).toString(36)}`

export function pushItem(it: ChatItem): void {
  useAgent.setState((s) => ({ items: [...s.items, it] }))
}

export function patchItem(id: string, patch: Partial<ChatItem>): void {
  useAgent.setState((s) => ({ items: s.items.map((x) => (x.id === id ? ({ ...x, ...patch } as ChatItem) : x)) }))
}

export function appendToItem(id: string, field: 'text' | 'inputJson', delta: string): void {
  useAgent.setState((s) => ({
    items: s.items.map((x) => (x.id === id ? ({ ...x, [field]: ((x as Record<string, unknown>)[field] as string ?? '') + delta } as ChatItem) : x))
  }))
}

export function removeItems(ids: string[]): void {
  const set = new Set(ids)
  useAgent.setState((s) => ({ items: s.items.filter((x) => !set.has(x.id)) }))
}

export function resetChat(): void {
  useAgent.setState({ items: [], messages: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, root: null, summary: null, sessionSaved: false })
}
