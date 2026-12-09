// "Join shared project" dialog and the notice shown when you are removed.

import { Users, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { InvitePayload } from '@shared/collab'
import { api } from '../api'
import { joinShared } from '../collab/open'
import { useStore } from '../store'

type Joined = { projectId: string; name: string; owner: string; access: string; joinedAt: number }

export function JoinDialog(): ReactNode {
  const show = useStore((s) => s.showJoin)
  const guest = useStore((s) => s.collabGuest)
  const savedName = useStore((s) => s.settings.collabName)
  const [link, setLink] = useState('')
  const [name, setName] = useState('')
  const [info, setInfo] = useState<InvitePayload | null>(null)
  const [joined, setJoined] = useState<Joined[]>([])
  const [error, setError] = useState<string | null>(null)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    if (!show) return
    setLink(show.link ?? '')
    setError(null)
    setStarted(false)
    void api.collab.joined().then(setJoined)
    if (savedName) setName(savedName)
    else void api.collab.ownerName().then((n) => setName(n))
  }, [show]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void api.collab.decodeInvite(link).then(setInfo)
  }, [link])

  if (!show) return null
  const close = (): void => {
    if (started && guest && guest.phase !== 'connected' && guest.phase !== 'idle') void api.collab.leave(false)
    useStore.setState({ showJoin: null })
  }
  const go = async (projectId?: string): Promise<void> => {
    setError(null)
    if (!name.trim()) return setError('Enter your name so the others know who you are.')
    try {
      setStarted(true)
      await joinShared({ link, projectId, name })
    } catch (e) {
      setStarted(false)
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  const phase = started ? guest?.phase : undefined
  const status =
    phase === 'connecting'
      ? 'Connecting…'
      : phase === 'syncing'
        ? 'Connected. Downloading the project…'
        : phase === 'waiting'
          ? guest?.message
          : phase === 'ended'
            ? guest?.message
            : null

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal new-project" style={{ width: 'min(600px, 94vw)' }} onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn modal-close" title="Close" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
        <h3>
          <Users size={16} style={{ verticalAlign: -3 }} /> Join a shared project
        </h3>
        <div className="field">
          <label>Invitation</label>
          <textarea rows={3} placeholder="Paste the texide://join/… link from the invitation e-mail" value={link} onChange={(e) => setLink(e.target.value)} />
        </div>
        <div className="np-preview">
          {info ? (
            <>
              “<b>{info.n}</b>” shared by <b>{info.o}</b> · {info.access === 'write' ? 'you can edit' : 'read-only'}
            </>
          ) : link.trim() ? (
            <span className="err">That does not look like a Kallos invitation link.</span>
          ) : (
            'The link is in the invitation e-mail. Clicking it there opens this dialog too.'
          )}
        </div>
        <div className="field">
          <label>Your name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="How the others see you" onKeyDown={(e) => e.key === 'Enter' && info && void go()} />
        </div>
        {status && <div className={`np-preview ${phase === 'ended' ? 'err' : ''}`}>{status}</div>}
        {error && <div className="agent-err" style={{ margin: '8px 0' }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!info || (started && phase !== 'ended' && phase !== 'waiting')} onClick={() => void go()}>
            {started && phase === 'waiting' ? 'Try again' : 'Join'}
          </button>
        </div>
        {joined.length > 0 && (
          <>
            <h3 style={{ marginTop: 22, fontSize: 13 }}>Shared with you before</h3>
            {joined.map((j) => (
              <div key={j.projectId} className="joined-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{j.name}</b> <span className="person-where off">by {j.owner}</span>
                </div>
                <button className="btn small" onClick={() => void go(j.projectId)}>
                  Open
                </button>
                <button
                  className="btn small ghost"
                  title="Forget this project on this computer"
                  onClick={async () => {
                    await api.collab.forgetJoined(j.projectId)
                    setJoined(await api.collab.joined())
                  }}
                >
                  Forget
                </button>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

export function CollabNotice(): ReactNode {
  const n = useStore((s) => s.collabNotice)
  if (!n) return null
  const close = (): void => useStore.setState({ collabNotice: null })
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal new-project" style={{ width: 'min(460px, 94vw)' }} onMouseDown={(e) => e.stopPropagation()}>
        <h3>{n.title}</h3>
        <p style={{ lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 16px' }}>{n.message}</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn primary" autoFocus onClick={close}>
            OK
          </button>
        </div>
      </div>
    </div>
  )
}
