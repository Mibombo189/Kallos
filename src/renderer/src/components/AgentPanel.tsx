import DOMPurify from 'dompurify'
import { marked } from 'marked'
import {
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileEdit,
  Hammer,
  Loader2,
  NotebookPen,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Square,
  X
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { patchItem, useAgent, type ChatItem, type EditRecord } from '../agent/agentStore'
import { newChat, sendToAgent, stopAgent } from '../agent/loop'
import { openNotes } from '../agent/memory'
import { describeInput } from '../agent/tools'
import { replaceContent } from '../editor/models'
import { openFile, projectRelative } from '../project'
import { useStore } from '../store'
import { AI_MODELS, aiConfig } from '@shared/types'

marked.setOptions({ gfm: true, breaks: false })

function Markdown({ text }: { text: string }): ReactNode {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false }) as string), [text])
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
}

/** Messages above were summarized (or dropped) and are no longer sent; click to read the summary. */
function Divider({ summary }: { summary: string }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <div className="msg-divider">
      <button
        className="msg-divider-line"
        onClick={() => setOpen(!open)}
        disabled={!summary}
        aria-expanded={summary ? open : undefined}
        title={summary ? 'Show the summary the assistant works from now' : undefined}
      >
        {summary ? 'Earlier messages summarized to save context' : 'Earlier messages dropped to save context'}
      </button>
      {open && (
        <div className="msg-divider-summary">
          <Markdown text={summary} />
        </div>
      )}
    </div>
  )
}

const TOOL_ICON: Record<string, ReactNode> = {
  view_pdf_page: <Eye size={13} />,
  compile: <Hammer size={13} />,
  edit_file: <FileEdit size={13} />,
  write_file: <FileEdit size={13} />,
  search_project: <Search size={13} />,
  search_package_source: <Search size={13} />
}

const TOOL_LABEL: Record<string, string> = {
  list_files: 'List files',
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  search_project: 'Search project',
  compile: 'Compile',
  read_log: 'Read log',
  view_pdf_page: 'Look at PDF',
  read_pdf_text: 'Read PDF text',
  search_package_source: 'Search package source',
  list_option_keys: 'Look up option keys',
  open_in_editor: 'Open'
}

async function revert(itemId: string, e: EditRecord): Promise<void> {
  await replaceContent(e.path, e.before ?? '')
  patchItem(itemId, { edit: { ...e, reverted: true } } as never)
  useStore.getState().toast(`Reverted ${projectRelative(e.path)}`, 'success')
}

function ToolCard({ it, onZoom }: { it: Extract<ChatItem, { kind: 'tool' }>; onZoom: (src: string) => void }): ReactNode {
  const [open, setOpen] = useState(false)
  const arg = describeInput(it.name, it.inputJson)
  const statusIcon =
    it.status === 'streaming' || it.status === 'running' ? (
      <Loader2 size={13} className="spin" />
    ) : it.status === 'error' ? (
      <X size={13} className="err" />
    ) : (
      <Check size={13} className="ok" />
    )
  return (
    <div className="tool-card">
      <div className="tool-head" onClick={() => setOpen(!open)}>
        {statusIcon}
        {TOOL_ICON[it.name]}
        <span className="tname">{TOOL_LABEL[it.name] ?? it.name}</span>
        <span className="targ">{arg}</span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </div>
      {it.images?.map((src, i) => <img key={i} className="tool-img" src={src} onClick={() => onZoom(src)} alt="rendered PDF region" />)}
      {it.edit && (
        <div className="edit-summary">
          <a style={{ cursor: 'pointer', color: 'var(--accent)' }} onClick={() => void openFile(it.edit!.path)}>
            {projectRelative(it.edit.path)}
          </a>
          <span className="diff-add">+{it.edit.added}</span>
          <span className="diff-del">−{it.edit.removed}</span>
          <span style={{ flex: 1 }} />
          {it.edit.reverted ? (
            <span style={{ color: 'var(--text-faint)' }}>reverted</span>
          ) : (
            <button className="btn small" onClick={() => void revert(it.id, it.edit!)} title="Restore the file as it was before this edit">
              <RotateCcw size={12} /> Revert
            </button>
          )}
        </div>
      )}
      {open && <div className="tool-body">{it.result ?? it.inputJson}</div>}
    </div>
  )
}

function Thinking({ text }: { text: string }): ReactNode {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div className="thinking" onClick={() => setOpen(!open)}>
      <Brain size={12} style={{ verticalAlign: -2 }} /> {open ? text : text.split('\n')[0].slice(0, 120) + (text.length > 120 ? '…' : '')}
    </div>
  )
}

const SUGGESTIONS = [
  'Fix the build errors',
  'Look at the PDF and check my figures for layout problems',
  'Explain the first error in simple terms',
  'Improve the layout of this page'
]

export function AgentPanel(): ReactNode {
  const width = useStore((s) => s.sizes.agent)
  const hasKey = useStore((s) => s.hasApiKey)
  const canNote = useStore((s) => !!s.projectRoot && s.settings.aiProjectNotes)
  const ai = aiConfig(useStore((s) => s.settings))
  const { items, busy, usage } = useAgent()
  const [text, setText] = useState('')
  const [zoom, setZoom] = useState<string | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = scroll.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 240) el.scrollTop = el.scrollHeight
  }, [items])

  useEffect(() => {
    const onAsk = (e: Event): void => {
      const sel = (e as CustomEvent<string>).detail
      setText(sel ? `About this selection:\n\n${sel}\n\n` : '')
      setTimeout(() => input.current?.focus(), 50)
    }
    window.addEventListener('texide:ask', onAsk)
    return () => window.removeEventListener('texide:ask', onAsk)
  }, [])

  const send = (t = text): void => {
    if (!t.trim() || busy) return
    setText('')
    void sendToAgent(t.trim())
  }

  const modelLabel =
    ai.provider.id === 'anthropic'
      ? (AI_MODELS.find((m) => m.id === ai.model)?.label.replace(/ \(.*\)/, '') ?? ai.model)
      : `${ai.provider.label.replace(/ \(.*\)/, '')} · ${ai.model || 'no model'}`

  return (
    <div className="agent-col" style={{ width }}>
      <div className="panel-header">
        <Bot size={14} />
        <span>AI Assistant</span>
        <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400, color: 'var(--text-faint)' }}>· {modelLabel}</span>
        <span className="grow" />
        <button className="icon-btn small" title="New chat" aria-label="New chat" onClick={() => !busy && newChat()} disabled={busy}>
          <Plus size={15} />
        </button>
        {canNote && (
          <button className="icon-btn small" title="Open project notes (what the AI remembers about this project)" aria-label="Open project notes (what the AI remembers about this project)" onClick={() => void openNotes()}>
            <NotebookPen size={14} />
          </button>
        )}
        <button className="icon-btn small" title="AI settings" aria-label="AI settings" onClick={() => useStore.setState({ showSettings: true, settingsTab: 'ai' })}>
          <Settings size={14} />
        </button>
        <button className="icon-btn small" title="Close" aria-label="Close" onClick={() => useStore.setState({ showAgent: false })}>
          <X size={14} />
        </button>
      </div>
      <div className="agent-scroll" ref={scroll}>
        {items.length === 0 && (
          <div className="agent-empty">
            <h4>Your LaTeX co-pilot</h4>
            It can read and edit your files, compile, read the log, and <b>look at the rendered PDF</b> to check figures, plots, tables
            and layout that the log cannot describe.
            {!hasKey && (
              <div style={{ marginTop: 12 }}>
                <button className="btn primary" onClick={() => useStore.setState({ showSettings: true, settingsTab: 'ai' })}>
                  Add your {ai.provider.label.replace(/ \(.*\)/, '')} API key
                </button>
              </div>
            )}
          </div>
        )}
        {items.map((it) => {
          switch (it.kind) {
            case 'user':
              return (
                <div key={it.id} className="msg-user-wrap">
                  <div className="msg-user">{it.text}</div>
                  {!!it.attached?.length && (
                    <div className="msg-attached" title="Context sent with this message">
                      <Paperclip size={11} /> {it.attached.join(' · ')}
                    </div>
                  )}
                </div>
              )
            case 'text':
              return it.text.trim() ? (
                <div key={it.id} className="msg-assistant">
                  <Markdown text={it.text} />
                </div>
              ) : null
            case 'thinking':
              return <Thinking key={it.id} text={it.text} />
            case 'tool':
              return <ToolCard key={it.id} it={it} onZoom={setZoom} />
            case 'error':
              return (
                <div key={it.id} className="agent-err">
                  {it.text}
                  {it.action === 'settings' && (
                    <div style={{ marginTop: 6 }}>
                      <button className="btn small" onClick={() => useStore.setState({ showSettings: true, settingsTab: 'ai' })}>
                        Open AI settings
                      </button>
                    </div>
                  )}
                </div>
              )
            case 'info':
              return (
                <div key={it.id} style={{ color: 'var(--text-faint)', fontSize: 12 }}>
                  {it.text}
                </div>
              )
            case 'divider':
              return <Divider key={it.id} summary={it.summary} />
          }
        })}
        {busy && !items.some((i) => i.kind === 'tool' && (i.status === 'running' || i.status === 'streaming')) && (
          <div style={{ color: 'var(--text-faint)', fontSize: 12 }}>
            <Loader2 size={12} className="spin" style={{ verticalAlign: -2 }} /> Thinking…
          </div>
        )}
      </div>
      <div className="agent-input">
        {items.length === 0 && (
          <div className="agent-row">
            {SUGGESTIONS.map((s) => (
              <button key={s} className="suggest-chip" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={input}
          placeholder="Ask about your document, or describe a change… (Enter to send, Shift+Enter for a new line)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="agent-row">
          <span style={{ color: 'var(--text-faint)', fontSize: 11 }}>
            {usage.input + usage.output > 0 &&
              `${Math.round((usage.input + usage.cacheRead + usage.cacheWrite) / 1000)}k in (${Math.round(usage.cacheRead / 1000)}k cached) · ${Math.round(usage.output / 1000)}k out`}
          </span>
          <span className="grow" />
          {busy ? (
            <button className="btn small danger" onClick={() => stopAgent()}>
              <Square size={11} /> Stop
            </button>
          ) : (
            <button className="btn small primary" onClick={() => send()} disabled={!text.trim()}>
              <Send size={12} /> Send
            </button>
          )}
        </div>
      </div>
      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="zoomed render" />
        </div>
      )}
    </div>
  )
}

