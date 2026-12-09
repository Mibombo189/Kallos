import { AlertTriangle, Loader2, Wrench } from 'lucide-react'
import type { ReactNode } from 'react'
import { finishTexSetup } from '../project'
import { useStore } from '../store'

/** Shown when MiKTeX is installed but refuses to compile until its setup is finished. */
export function SetupBanner(): ReactNode {
  const tex = useStore((s) => s.tex)
  const busy = useStore((s) => s.settingUpTex)
  if (!tex?.needsSetup) return null
  return (
    <div className="setup-banner">
      <AlertTriangle size={15} />
      <span>
        <b>MiKTeX is installed but has not finished its first-time setup</b>, so it refuses to compile. Kallos can finish it
        for you (registers the installation, refreshes the package database, enables automatic package installs).
      </span>
      <button className="btn primary small" disabled={busy} onClick={() => void finishTexSetup()}>
        {busy ? <Loader2 size={12} className="spin" /> : <Wrench size={12} />} {busy ? 'Working…' : 'Finish MiKTeX setup'}
      </button>
    </div>
  )
}
