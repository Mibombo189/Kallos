import { AlertCircle, AlertTriangle, Copy, FileText, Info, Lightbulb, WandSparkles, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { LogIssue } from '@shared/types'
import { errorSpot, webQuery } from '@shared/logParser'
import { closeTab, closeTabs, gotoIssue, openFile, projectRelative, setRootFile } from '../project'
import { api } from '../api'
import { isDirty } from '../editor/models'
import { moveTab, tabsToClose, type CloseMode } from '../util/tabOps'
import { useStore } from '../store'
import { useAgent } from '../agent/agentStore'
import { sendToAgent } from '../agent/loop'
import { basename, samePath } from '../util/paths'
import { Editor } from './Editor'
import { Splitter, useMenu, type MenuEntry } from './ui'
import { Welcome } from './Welcome'
import { SetupBanner } from './SetupBanner'
import { FileIcon } from './FileTree'
import { FileViewer } from './FileViewer'

function Tabs(): ReactNode {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const root = useStore((s) => s.rootFile)
  const [menu, openMenu] = useMenu()
  const [over, setOver] = useState<number | null>(null)
  if (!tabs.length) return null
  const paths = tabs.map((t) => t.path)
  const close = (target: string, mode: CloseMode): void => void closeTabs(tabsToClose(paths, target, mode, isDirty, samePath))
  const tabMenu = (p: string): MenuEntry[] => [
    { label: 'Close', shortcut: 'Ctrl+W', action: () => void closeTab(p) },
    { label: 'Close others', action: () => close(p, 'others'), disabled: tabs.length < 2 },
    { label: 'Close to the right', action: () => close(p, 'right'), disabled: samePath(paths[paths.length - 1], p) },
    { label: 'Close saved', action: () => close(p, 'saved'), disabled: !paths.some((x) => !isDirty(x)) },
    { label: 'Close all', action: () => close(p, 'all') },
    { separator: true },
    { label: 'Copy path', action: () => void copyText(p, 'the path') },
    { label: 'Copy relative path', action: () => void copyText(projectRelative(p), 'the relative path') },
    { label: 'Reveal in File Explorer', action: () => void api.fs.reveal(p) },
    { separator: true },
    { label: 'Set as main document', action: () => void setRootFile(p), disabled: !p.endsWith('.tex') }
  ]
  const TAB_TYPE = 'application/x-kallos-tab'
  return (
    <div
      className="tabs"
      ref={(el) => {
        // Keep the active tab visible when there are more tabs than fit.
        el?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }}
      onWheel={(e) => {
        if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      {tabs.map((t, idx) => (
        <div
          key={t.path}
          role="tab"
          aria-selected={samePath(t.path, active)}
          tabIndex={0}
          className={`tab ${samePath(t.path, active) ? 'active' : ''} ${t.dirty ? 'dirty' : ''} ${over === idx ? 'drop-target' : ''}`}
          title={t.path}
          draggable
          onDragStart={(e) => {
            // Its own data type: the file-drop overlay only reacts to "Files".
            e.dataTransfer.setData(TAB_TYPE, String(idx))
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(TAB_TYPE)) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (over !== idx) setOver(idx)
          }}
          onDragLeave={() => setOver((o) => (o === idx ? null : o))}
          onDragEnd={() => setOver(null)}
          onDrop={(e) => {
            const from = Number(e.dataTransfer.getData(TAB_TYPE))
            setOver(null)
            if (!e.dataTransfer.types.includes(TAB_TYPE) || Number.isNaN(from)) return
            e.preventDefault()
            useStore.setState({ tabs: moveTab(useStore.getState().tabs, from, idx) })
          }}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              void closeTab(t.path)
            } else if (e.button === 0) useStore.setState({ activeTab: t.path })
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              useStore.setState({ activeTab: t.path })
            }
          }}
          onContextMenu={(e) => openMenu(e, tabMenu(t.path))}
        >
          <FileIcon name={t.path} />
          <span>{basename(t.path)}</span>
          {samePath(t.path, root) && <span className="root-badge">MAIN</span>}
          <span
            className="tab-close"
            title="Close (Ctrl+W)"
            onMouseDown={(e) => {
              e.stopPropagation()
              if (e.button === 0) void closeTab(t.path)
            }}
          >
            {t.dirty ? <span className="dirty-dot" /> : <X size={13} />}
          </span>
        </div>
      ))}
      {menu}
    </div>
  )
}

function issueText(i: LogIssue): string {
  const loc = i.file ? `${projectRelative(i.file)}${i.line ? ':' + i.line : ''}` : ''
  return `[${i.severity.toUpperCase()}] ${loc ? loc + ': ' : ''}${i.message}${i.context ? '\n' + i.context : ''}`
}

/** Everything in the Problems tab as plain text (hints, skipped blocks, all issues). */
function problemsText(): string {
  const r = useStore.getState().lastResult
  if (!r) return ''
  const out: string[] = []
  for (const h of r.hints) out.push(`[HINT] ${h}`)
  for (const g of r.recoveredRegions) out.push(`[SKIPPED] ${projectRelative(g.file)}:${g.startLine}-${g.endLine}: ${g.env ?? 'line'} (${g.reason})`)
  for (const i of r.parsed.issues) out.push(issueText(i))
  return out.join('\n')
}

async function copyText(text: string, what: string): Promise<void> {
  await navigator.clipboard.writeText(text)
  useStore.getState().toast(`Copied ${what}.`, 'success')
}

function SevIcon({ s }: { s: LogIssue['severity'] }): ReactNode {
  if (s === 'error') return <AlertCircle size={14} className="sev-error" style={{ flex: 'none', marginTop: 2 }} />
  if (s === 'warning') return <AlertTriangle size={14} className="sev-warning" style={{ flex: 'none', marginTop: 2 }} />
  return <Info size={14} className="sev-info" style={{ flex: 'none', marginTop: 2 }} />
}

/** The source line with the token TeX stopped at marked; the raw TeX context when there is no "l.N" line. */
function IssueContext({ context }: { context: string }): ReactNode {
  const spot = errorSpot(context)
  if (!spot) return <div className="ctx">{context}</div>
  return (
    <div className="ctx">
      {spot.before}
      <mark className="err-token">{spot.token}</mark>
      {spot.after && ' ' + spot.after}
    </div>
  )
}

function Problems(): ReactNode {
  const result = useStore((s) => s.lastResult)
  const [showBadboxes, setShowBadboxes] = useState(false)
  const aiOn = useStore((s) => s.settings.aiEnabled)
  const agentBusy = useAgent((s) => s.busy)
  const [menu, openMenu] = useMenu()
  const fix = (i: LogIssue): void => {
    useStore.setState({ showAgent: true })
    void sendToAgent(`Fix this error:\n${issueText(i)}`, i)
  }
  const issueMenu = (i: LogIssue): MenuEntry[] => [
    { label: 'Copy message', action: () => void copyText(issueText(i), 'the message') },
    { label: 'Go to line', action: () => gotoIssue(i), disabled: !i.file },
    ...(aiOn && i.severity === 'error' ? [{ separator: true }, { label: 'Fix this error', action: () => fix(i), disabled: agentBusy }] : [])
  ]
  if (!result) return <div className="empty-note">No build yet. Press F5 to compile.</div>
  const issues = result.parsed.issues.filter((i) => showBadboxes || i.severity !== 'badbox')
  const badboxes = result.parsed.issues.filter((i) => i.severity === 'badbox').length
  const order = { error: 0, warning: 1, badbox: 2, info: 3 }
  const sorted = [...issues].sort((a, b) => order[a.severity] - order[b.severity])
  return (
    <div>
      {result.hints.map((h, i) => (
        <div key={i} className="hint-bar">
          <Lightbulb size={14} color="var(--warn)" /> {h}
        </div>
      ))}
      {result.recoveredRegions.map((r, i) => (
        <div
          key={'r' + i}
          className="problem"
          tabIndex={0}
          onClick={() => void openFile(r.file, r.startLine)}
          onContextMenu={(e) =>
            openMenu(e, [
              { label: 'Copy message', action: () => void copyText(`Skipped ${r.env ?? 'a line'} in ${projectRelative(r.file)}:${r.startLine}-${r.endLine}: ${r.reason}`, 'the message') },
              { label: 'Go to line', action: () => void openFile(r.file, r.startLine) }
            ])
          }
        >
          <Info size={14} className="sev-warning" style={{ flex: 'none', marginTop: 2 }} />
          <div>
            Skipped {r.env ? <code>{r.env}</code> : 'a line'} in the tolerant build: {r.reason}
          </div>
          <span className="loc">
            {projectRelative(r.file)}:{r.startLine}–{r.endLine}
          </span>
        </div>
      ))}
      {sorted.length === 0 && !result.recoveredRegions.length && <div className="empty-note">No problems. 🎉</div>}
      {sorted.map((i, k) => (
        <div key={k} className="problem" tabIndex={0} onClick={() => gotoIssue(i)} onKeyDown={(e) => e.key === 'Enter' && gotoIssue(i)} onContextMenu={(e) => openMenu(e, issueMenu(i))}>
          <SevIcon s={i.severity} />
          <div style={{ minWidth: 0 }}>
            <div>{i.message}</div>
            {i.context && i.severity === 'error' && <IssueContext context={i.context} />}
          </div>
          <span className="loc">
            {i.file ? projectRelative(i.file) : ''}
            {i.line ? `:${i.line}` : ''}
          </span>
          {aiOn && i.severity === 'error' && (
            <button
              className="btn small fix-btn"
              disabled={agentBusy}
              title={agentBusy ? 'The AI assistant is busy' : 'Ask the AI assistant to fix this error'}
              onClick={(e) => {
                e.stopPropagation()
                fix(i)
              }}
            >
              <WandSparkles size={13} /> Fix this error
            </button>
          )}
          <button
            className="icon-btn small copy-btn"
            title="Copy message" aria-label="Copy message"
            onClick={(e) => {
              e.stopPropagation()
              void copyText(issueText(i), 'the message')
            }}
          >
            <Copy size={13} />
          </button>
        </div>
      ))}
      {badboxes > 0 && (
        <div className="empty-note" style={{ padding: '8px 12px' }}>
          <label className="check">
            <input type="checkbox" checked={showBadboxes} onChange={(e) => setShowBadboxes(e.target.checked)} /> Show {badboxes} over/underfull box warnings
          </label>
        </div>
      )}
      {menu}
    </div>
  )
}

function LogView({ text }: { text: string }): ReactNode {
  const ref = useRef<HTMLPreElement>(null)
  const lines = useMemo(() => text.split(/\r?\n/).slice(-4000), [text])
  const [menu, openMenu] = useMenu()
  // The line under the pointer; from the keyboard, the selected line or else the first error.
  const lineAt = (e: React.MouseEvent): string => {
    const pre = ref.current
    const hit = (e.target as HTMLElement).closest('.log-view > div')
    const sel = window.getSelection()?.anchorNode
    const selLine = sel && pre?.contains(sel) ? (sel instanceof HTMLElement ? sel : sel.parentElement)?.closest('.log-view > div') : null
    const el = hit ?? selLine ?? pre?.querySelector('.l-err')
    return el?.textContent?.trim() ?? ''
  }
  useEffect(() => {
    const el = ref.current?.parentElement
    if (el) el.scrollTop = el.scrollHeight
  }, [text])
  return (
    <pre
      className="log-view"
      ref={ref}
      tabIndex={0}
      onContextMenu={(e) => {
        const line = lineAt(e)
        openMenu(e, [
          { label: 'Copy line', action: () => void copyText(line, 'the line'), disabled: !line },
          { label: 'Copy all', action: () => void copyText(text, 'everything'), disabled: !text },
          { separator: true },
          {
            label: 'Search the web for this error',
            action: () => void api.shell.openExternal('https://www.google.com/search?q=' + encodeURIComponent(webQuery(line))),
            disabled: !webQuery(line)
          }
        ])
      }}
    >
      {lines.map((l, i) => (
        <div
          key={i}
          className={
            /^\S.*:\d+: |^! /.test(l) ? 'l-err' : /Warning/.test(l) ? 'l-warn' : l.startsWith('[Kallos]') || l.startsWith('$ ') ? 'l-ide' : undefined
          }
        >
          {l || ' '}
        </div>
      ))}
      {menu}
    </pre>
  )
}

function BottomPanel(): ReactNode {
  const st = useStore()
  const errors = st.lastResult?.parsed.issues.filter((i) => i.severity === 'error').length ?? 0
  const warnings = st.lastResult?.parsed.issues.filter((i) => i.severity === 'warning').length ?? 0
  return (
    <div className="bottom-panel" style={{ height: st.sizes.bottom }}>
      <div className="bottom-tabs">
        <button className={`bottom-tab ${st.bottomView === 'problems' ? 'active' : ''}`} onClick={() => useStore.setState({ bottomView: 'problems' })}>
          Problems
          {errors + warnings > 0 && <span className={`ide-count ${errors ? 'err' : ''}`}>{errors + warnings}</span>}
        </button>
        <button className={`bottom-tab ${st.bottomView === 'log' ? 'active' : ''}`} onClick={() => useStore.setState({ bottomView: 'log' })}>
          Log
        </button>
        <button className={`bottom-tab ${st.bottomView === 'output' ? 'active' : ''}`} onClick={() => useStore.setState({ bottomView: 'output' })}>
          Output
        </button>
        <div style={{ flex: 1 }} />
        <button
          className="btn small ghost"
          title={`Copy everything in the ${st.bottomView === 'problems' ? 'Problems' : st.bottomView === 'log' ? 'Log' : 'Output'} tab`}
          onClick={() => {
            const text = st.bottomView === 'problems' ? problemsText() : st.bottomView === 'log' ? (st.lastResult?.log ?? '') : st.compileOutput
            if (!text) useStore.getState().toast('Nothing to copy yet.')
            else void copyText(text, st.bottomView === 'problems' ? 'all problems' : st.bottomView === 'log' ? 'the log' : 'the output')
          }}
        >
          <Copy size={13} /> Copy all
        </button>
        <button className="icon-btn small" title="Close panel (Ctrl+J)" aria-label="Close panel (Ctrl+J)" onClick={() => useStore.setState({ showBottom: false })}>
          <X size={14} />
        </button>
      </div>
      <div className="bottom-body">
        {st.bottomView === 'problems' && <Problems />}
        {st.bottomView === 'log' && <LogView text={st.lastResult?.log ?? ''} />}
        {st.bottomView === 'output' && <LogView text={st.compileOutput} />}
      </div>
    </div>
  )
}

export function EditorColumn(): ReactNode {
  const st = useStore()
  const active = st.tabs.find((t) => samePath(t.path, st.activeTab))
  const viewerTab = active && active.kind !== 'text' ? active : null
  return (
    <div className="editor-col">
      <SetupBanner />
      <Tabs />
      <Editor />
      {viewerTab && <FileViewer tab={viewerTab} />}
      {!st.activeTab && (st.projectRoot ? <NoTabHint /> : <Welcome />)}
      {st.showBottom && (
        <>
          <Splitter horizontal onDrag={(d) => useStore.setState({ sizes: { ...st.sizes, bottom: Math.max(80, Math.min(window.innerHeight - 200, st.sizes.bottom - d)) } })} />
          <BottomPanel />
        </>
      )}
    </div>
  )
}

function NoTabHint(): ReactNode {
  return (
    <div className="pdf-empty" style={{ flex: 1 }}>
      <div>
        <FileText size={30} style={{ opacity: 0.5 }} />
        <div>Open a file from the sidebar.</div>
        <div style={{ fontSize: 12 }}>F5 compiles · Ctrl+Shift+A opens the AI assistant</div>
      </div>
    </div>
  )
}
