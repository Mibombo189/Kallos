import { AlertCircle, AlertTriangle, Bot, CheckCircle2, CircleSlash, Cpu, Loader2, RotateCcw, ShieldAlert, XCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { engineLabel, setShellEscape } from '../project'
import { useStore } from '../store'
import { basename } from '../util/paths'
import { useAgent } from '../agent/agentStore'
import { api } from '../api'
import { useUpdaterState } from '../updates'

export function StatusBar(): ReactNode {
  const st = useStore()
  const agentBusy = useAgent((s) => s.busy)
  const update = useUpdaterState()
  const r = st.lastResult
  const errors = r?.parsed.issues.filter((i) => i.severity === 'error').length ?? 0
  const warnings = r?.parsed.issues.filter((i) => i.severity === 'warning').length ?? 0
  const openProblems = (): void => useStore.setState({ showBottom: true, bottomView: 'problems' })

  let build: ReactNode = <span className="status-item">Ready</span>
  if (st.compiling) {
    build = (
      <button className="status-item" onClick={() => useStore.setState({ showBottom: true, bottomView: 'output' })}>
        <Loader2 size={12} className="spin" /> Building with {engineLabel(st.engine)}…
      </button>
    )
  } else if (r) {
    const secs = (r.durationMs / 1000).toFixed(1)
    const icon =
      r.status === 'success' ? (
        <CheckCircle2 size={12} className="ok" />
      ) : r.status === 'recovered' ? (
        <RotateCcw size={12} className="warn" />
      ) : r.status === 'failed' ? (
        <XCircle size={12} className="err" />
      ) : r.status === 'stopped' ? (
        <CircleSlash size={12} />
      ) : (
        <AlertTriangle size={12} className="warn" />
      )
    const label =
      r.status === 'success'
        ? 'Build succeeded'
        : r.status === 'recovered'
          ? 'Rendered with errors'
          : r.status === 'failed'
            ? 'Build failed'
            : r.status === 'stopped'
              ? 'Build stopped'
              : r.status === 'errors'
                ? 'Built with errors'
                : 'Built with warnings'
    build = (
      <button className="status-item" onClick={openProblems} title={r.passes.join(' → ')}>
        {icon} {label} · {secs}s
      </button>
    )
  }

  return (
    <div className="statusbar">
      <button className="status-item" title={st.tex?.version ?? ''} onClick={() => useStore.setState({ showSettings: true, settingsTab: 'build' })}>
        <Cpu size={12} className={st.tex?.found && !st.tex.needsSetup ? 'ok' : 'err'} />
        {st.tex ? (st.tex.found ? (st.tex.needsSetup ? `${st.tex.distribution}: setup needed` : `${st.tex.distribution}`) : 'No TeX distribution') : 'Detecting TeX…'}
      </button>
      {build}
      {st.installing.length > 0 && (
        <span className="status-item" title="Installing missing packages in the background">
          <Loader2 size={12} className="spin" /> Installing {st.installing.join(', ')}…
        </span>
      )}
      {r && (
        <button
          className="status-item"
          title={`${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}: show problems`}
          aria-label={`${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}: show problems`}
          onClick={openProblems}
        >
          <AlertCircle size={12} className={errors ? 'err' : ''} /> {errors}
          <AlertTriangle size={12} className={warnings ? 'warn' : ''} style={{ marginLeft: 4 }} /> {warnings}
        </button>
      )}
      <span className="grow" />
      {agentBusy && (
        <button className="status-item" onClick={() => useStore.setState({ showAgent: true })}>
          <Bot size={12} /> AI working…
        </button>
      )}
      {st.activeTab && (
        <span className="status-item">
          Ln {st.cursor.line}, Col {st.cursor.column}
        </span>
      )}
      {update?.phase === 'ready' && (
        <button className="status-item" title="Close Kallos (unsaved files are asked about first) and install the update" onClick={() => void api.updates.install()}>
          <RotateCcw size={13} /> Update {update.available} ready
        </button>
      )}
      {st.rootFile && <span className="status-item">Main: {basename(st.rootFile)}</span>}
      {st.settings.shellEscape && (
        <button className="status-item" title="Shell escape is on: compiled documents can run programs. Click to turn it off." onClick={() => void setShellEscape(false)}>
          <ShieldAlert size={12} className="warn" /> Shell escape on
        </button>
      )}
      <span className="status-item">{engineLabel(st.engine)}</span>
      {st.pdfPages > 0 && st.pdfPath && (
        <button className="status-item" title={st.showPdf ? 'Hide PDF viewer (Ctrl+Alt+P)' : 'Show PDF viewer (Ctrl+Alt+P)'} onClick={() => useStore.setState({ showPdf: !st.showPdf })}>
          PDF {st.pdfPage}/{st.pdfPages}
        </button>
      )}
    </div>
  )
}
