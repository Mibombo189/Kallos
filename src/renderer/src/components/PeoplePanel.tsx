// Collaboration sidebar: master switch, invitations, people with access level,
// who is in the project right now and where their cursor is.

import { Copy, LogOut, Mail, MoreHorizontal, Power, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Access, InviteView, PersonView } from '@shared/collab'
import { api } from '../api'
import { closeSharedFolder } from '../collab/open'
import { openFile, updateSettings } from '../project'
import { useStore, type State } from '../store'
import { basename, join } from '../util/paths'
import { PopupMenu, type MenuEntry } from './ui'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function initials(name: string): string {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

function Avatar({ name, color, online }: { name: string; color: string; online?: boolean }): ReactNode {
  return (
    <span className="avatar" style={{ background: color }}>
      {initials(name)}
      {online !== undefined && <span className={`presence-dot ${online ? 'on' : ''}`} />}
    </span>
  )
}

/** Where a person is: file and line from their latest cursor update. */
function useWhere(personId: string): { file: string | null; line?: number } | null {
  const presence = useStore((s) => s.presence)
  return useMemo(() => {
    const mine = Object.values(presence)
      .filter((p) => p.person === personId)
      .sort((a, b) => b.at - a.at)[0]
    return mine ? { file: mine.file, line: mine.line } : null
  }, [presence, personId])
}

function Location({ personId, root }: { personId: string; root: string | null }): ReactNode {
  const where = useWhere(personId)
  if (!where?.file) return <span className="person-where">In the project</span>
  return (
    <a
      className="person-where link"
      title="Go to their cursor"
      onClick={() => root && void openFile(join(root, where.file!.replace(/\//g, '\\')), where.line ?? 1)}
    >
      Editing {basename(where.file)}
      {where.line ? `:${where.line}` : ''}
    </a>
  )
}

function inviteText(owner: string, project: string, access: Access, link: string): { subject: string; body: string } {
  return {
    subject: `${owner} invited you to collaborate on “${project}” in Kallos`,
    body:
      `Hi,\n\n${owner} invited you to work on the LaTeX project “${project}” in Kallos (${access === 'write' ? 'you can edit' : 'read-only'}).\n\n` +
      `1. Install Kallos and open it.\n2. Click the link below, or choose File › Join Shared Project… in Kallos and paste it:\n\n${link}\n\n` +
      `Keep this link to yourself: it works like a password for this project. ${owner} needs Kallos open with the project for you to connect.\n`
  }
}

async function sendInviteEmail(email: string, access: Access, link: string, st: State): Promise<void> {
  const owner = await api.collab.ownerName()
  const project = st.projectRoot ? basename(st.projectRoot) : 'project'
  const { subject, body } = inviteText(owner, project, access, link)
  await navigator.clipboard.writeText(link).catch(() => undefined)
  await api.shell.openExternal(`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`)
  st.toast(`Invitation for ${email} opened in your e-mail app. The link is also on the clipboard.`, 'success')
}

function HostView(): ReactNode {
  const st = useStore()
  const h = st.collabHost
  const [email, setEmail] = useState('')
  const [access, setAccess] = useState<Access>('write')
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null)
  const [showNet, setShowNet] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!h && st.projectRoot) void api.collab.hostState().then((s) => useStore.setState({ collabHost: s }))
  }, [h, st.projectRoot])

  if (!st.projectRoot) return <div className="empty-note">Open a project to share it.</div>
  if (!h) return <div className="empty-note">Loading…</div>

  const people = h.people.filter((p) => p.role === 'collaborator')
  const pending = h.invites.filter((i) => i.status === 'pending')
  const emailOk = EMAIL.test(email.trim())

  const invite = async (): Promise<void> => {
    if (!emailOk) return
    setBusy(true)
    try {
      const r = await api.collab.invite(email.trim(), access)
      await sendInviteEmail(email.trim(), access, r.link, st)
      setEmail('')
    } catch (e) {
      st.toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const resend = async (inv: InviteView): Promise<void> => {
    const link = await api.collab.inviteLink(inv.id)
    if (link) await sendInviteEmail(inv.email, inv.access, link, st)
  }

  const copy = async (inv: InviteView): Promise<void> => {
    const link = await api.collab.inviteLink(inv.id)
    if (link) {
      await navigator.clipboard.writeText(link)
      st.toast(`Invitation link for ${inv.email} copied. Share it privately.`, 'success')
    }
  }

  const remove = async (id: string, label: string): Promise<void> => {
    if (await api.dialog.confirm(`Remove ${label}?`, 'They are disconnected at once and their invitation stops working. You can invite them again later.')) {
      await api.collab.removeInvite(id)
    }
  }

  const personMenu = (e: React.MouseEvent, p: PersonView): void => {
    const inv = h.invites.find((i) => i.id === p.id)!
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Copy invitation link', action: () => void copy(inv) },
        { label: 'E-mail the invitation again', action: () => void resend(inv) },
        { separator: true },
        { label: 'Remove from project', action: () => void remove(p.id, p.name) }
      ]
    })
  }

  return (
    <div className="people">
      <div className={`collab-switch ${h.enabled ? 'on' : ''}`}>
        <Power size={16} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>Collaboration {h.enabled ? 'on' : 'off'}</b>
          <div className="sub">
            {h.enabled
              ? h.error
                ? h.error
                : h.running
                  ? `Collaborators can connect${h.relayUrl ? (h.relayConnected ? ' (also via relay)' : ' (relay not connected)') : ''}.`
                  : 'Starting…'
              : 'Nobody can open this project. Invitations are kept for when you turn it back on.'}
          </div>
        </div>
        <label className="switch" title={h.enabled ? 'Turn collaboration off (disconnects everyone)' : 'Turn collaboration on'}>
          <input
            type="checkbox"
            checked={h.enabled}
            onChange={async (e) => {
              const on = e.target.checked
              if (!on && people.some((p) => p.online)) {
                if (!(await api.dialog.confirm('Turn collaboration off?', 'Everyone who has the project open is disconnected with a message. Their access comes back when you turn it on again.'))) return
              }
              const s = await api.collab.setEnabled(on)
              useStore.setState({ collabHost: s })
            }}
          />
          <span />
        </label>
      </div>

      <div className="people-section">
        <div className="people-head">
          <UserPlus size={13} /> Invite by e-mail
        </div>
        <input
          className="filter-input"
          style={{ margin: 0, width: '100%' }}
          placeholder="name@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void invite()}
        />
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <select value={access} onChange={(e) => setAccess(e.target.value as Access)} style={{ flex: 1 }}>
            <option value="write">Can edit</option>
            <option value="read">Read only</option>
          </select>
          <button className="btn primary small" disabled={!emailOk || busy} onClick={() => void invite()}>
            <Mail size={13} /> Invite
          </button>
        </div>
        {!h.enabled && <div className="people-hint">Turn collaboration on so invited people can join.</div>}
      </div>

      <div className="people-section">
        <div className="people-head">
          <Users size={13} /> People ({people.length + 1})
        </div>
        <div className="person">
          <Avatar name={h.people[0]?.name ?? 'You'} color={h.people[0]?.color ?? '#7aa2f7'} online />
          <div className="person-main">
            <div className="person-name">
              {h.people[0]?.name ?? 'You'} <span className="tag">you · owner</span>
            </div>
            <NameEditor />
          </div>
        </div>
        {people.length === 0 && <div className="people-hint">Nobody has accepted an invitation yet.</div>}
        {people.map((p) => (
          <div key={p.id} className="person" onContextMenu={(e) => (e.preventDefault(), personMenu(e, p))}>
            <Avatar name={p.name} color={p.color} online={p.online} />
            <div className="person-main">
              <div className="person-name" title={p.email}>
                {p.name}
                {p.email && p.email !== p.name && <span className="person-email">{p.email}</span>}
              </div>
              {p.online ? <Location personId={p.id} root={st.projectRoot} /> : <span className="person-where off">Not in the project</span>}
            </div>
            <select
              className="access-select"
              value={p.access}
              title="Access level (changes immediately)"
              onChange={(e) => void api.collab.setAccess(p.id, e.target.value as Access)}
            >
              <option value="write">Can edit</option>
              <option value="read">Read only</option>
            </select>
            <button className="icon-btn small" title="More" aria-label="More" onClick={(e) => personMenu(e, p)}>
              <MoreHorizontal size={14} />
            </button>
          </div>
        ))}
      </div>

      {pending.length > 0 && (
        <div className="people-section">
          <div className="people-head">Invited, not joined yet ({pending.length})</div>
          {pending.map((i) => (
            <div key={i.id} className="person pending">
              <Avatar name={i.email} color={i.color} />
              <div className="person-main">
                <div className="person-name">{i.email}</div>
                <span className="person-where off">{i.access === 'write' ? 'Can edit' : 'Read only'} · invited {new Date(i.createdAt).toLocaleDateString()}</span>
              </div>
              <button className="icon-btn small" title="E-mail again" aria-label="E-mail again" onClick={() => void resend(i)}>
                <RefreshCw size={13} />
              </button>
              <button className="icon-btn small" title="Copy invitation link" aria-label="Copy invitation link" onClick={() => void copy(i)}>
                <Copy size={13} />
              </button>
              <button className="icon-btn small" title="Cancel invitation" aria-label="Cancel invitation" onClick={() => void remove(i.id, `the invitation for ${i.email}`)}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="people-section">
        <button className="people-head as-button" onClick={() => setShowNet(!showNet)}>
          {showNet ? '▾' : '▸'} Connection
        </button>
        {showNet && <NetworkSettings />}
      </div>
      {menu && <PopupMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}

function NameEditor(): ReactNode {
  const name = useStore((s) => s.settings.collabName)
  return (
    <input
      className="name-input"
      placeholder="Your name as others see it"
      defaultValue={name}
      onBlur={(e) => {
        if (e.target.value.trim() !== name) void updateSettings({ collabName: e.target.value.trim() }).then(() => api.collab.hostState().then((s) => useStore.setState({ collabHost: s })))
      }}
    />
  )
}

function NetworkSettings(): ReactNode {
  const h = useStore((s) => s.collabHost)!
  const save = async (patch: { port?: number; publicAddress?: string; relayUrl?: string }): Promise<void> => {
    const s = await api.collab.setNetwork(patch)
    useStore.setState({ collabHost: s })
  }
  return (
    <div className="net-settings">
      <div className="people-hint" style={{ marginTop: 0 }}>
        Invitations try these addresses: {h.addresses.length ? h.addresses.join(', ') : 'none (no network)'}. People on the same network (or a VPN such as
        Tailscale) connect directly. Windows may ask you to allow Kallos through the firewall.
      </div>
      <label>Port</label>
      <input type="number" defaultValue={h.port} onBlur={(e) => Number(e.target.value) !== h.port && void save({ port: Number(e.target.value) })} />
      <label>Public address</label>
      <input
        placeholder="e.g. my-pc.example.net:47860"
        defaultValue={h.publicAddress}
        onBlur={(e) => e.target.value.trim() !== h.publicAddress && void save({ publicAddress: e.target.value })}
      />
      <div className="people-hint">For people outside your network when you forward the port on your router.</div>
      <label>Relay server</label>
      <input placeholder="wss://relay.example.com" defaultValue={h.relayUrl} onBlur={(e) => e.target.value.trim() !== h.relayUrl && void save({ relayUrl: e.target.value })} />
      <div className="people-hint">
        Optional: a Kallos relay (relay/kallos-relay.mjs) lets people connect from anywhere without port forwarding. The relay cannot read the
        project: everything is end-to-end encrypted. Send invitations again after changing these settings.
      </div>
    </div>
  )
}

function GuestView(): ReactNode {
  const g = useStore((s) => s.collabGuest)!
  const root = g.mirror
  const others = g.people.filter((p) => p.id !== g.me?.id)
  return (
    <div className="people">
      <div className={`collab-switch ${g.phase === 'connected' ? 'on' : ''}`}>
        <Users size={16} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{g.projectName}</b>
          <div className="sub">
            Shared by {g.ownerName} · you {g.me?.access === 'write' ? 'can edit' : 'have read-only access'}
          </div>
          {g.phase !== 'connected' && <div className="sub warn">{g.message ?? (g.phase === 'syncing' ? 'Downloading files…' : 'Connecting…')}</div>}
        </div>
      </div>
      <div className="people-section">
        <div className="people-head">
          <Users size={13} /> People
        </div>
        {g.me && (
          <div className="person">
            <Avatar name={g.me.name} color={g.me.color} online />
            <div className="person-main">
              <div className="person-name">
                {g.me.name} <span className="tag">you</span>
              </div>
              <span className="person-where off">{g.me.access === 'write' ? 'Can edit' : 'Read only'}</span>
            </div>
          </div>
        )}
        {others.map((p) => (
          <div key={p.id} className="person">
            <Avatar name={p.name} color={p.color} online={p.online} />
            <div className="person-main">
              <div className="person-name">
                {p.name} {p.role === 'owner' && <span className="tag">owner</span>}
              </div>
              {p.online ? <Location personId={p.id} root={root} /> : <span className="person-where off">Not in the project</span>}
            </div>
            <span className="person-access">{p.role === 'owner' ? '' : p.access === 'write' ? 'Can edit' : 'Read only'}</span>
          </div>
        ))}
      </div>
      <div className="people-section">
        <div className="people-hint" style={{ marginTop: 0 }}>
          Edits are saved to {g.ownerName}'s project as you type. You compile on your own computer with your TeX distribution.
        </div>
        <button className="btn" style={{ marginTop: 8 }} onClick={() => void closeSharedFolder(false)}>
          <LogOut size={13} /> Leave project
        </button>
      </div>
    </div>
  )
}

export function PeoplePanel(): ReactNode {
  const guest = useStore((s) => s.collabGuest)
  if (guest && guest.phase !== 'idle' && guest.phase !== 'ended') return <GuestView />
  return <HostView />
}
