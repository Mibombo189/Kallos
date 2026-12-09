// Collaboration: types shared by the main process and the UI, and the invite format.
//
// Model: the project owner's Kallos is the server. Collaborators connect to it
// directly (same network, VPN such as Tailscale, or a forwarded port) or through
// a relay server, over an end-to-end encrypted channel keyed by their secret
// invite token. Text is shared live with Yjs; other files are mirrored into a
// local cache folder on the collaborator's computer so they can compile.

export type Access = 'read' | 'write'

export interface InviteView {
  id: string
  email: string
  access: Access
  status: 'pending' | 'accepted'
  /** Display name the collaborator chose (once accepted). */
  name?: string
  color: string
  createdAt: number
  acceptedAt?: number
  lastSeen?: number
}

/** A person in the session, as shown in the People panel. */
export interface PersonView {
  /** Invite id for collaborators; "owner" for the project owner. */
  id: string
  name: string
  email?: string
  role: 'owner' | 'collaborator'
  access: Access
  online: boolean
  color: string
}

export interface HostState {
  projectRoot: string | null
  projectId: string | null
  /** Master switch for this project. */
  enabled: boolean
  /** Server (or relay link) is up. */
  running: boolean
  port: number
  /** Addresses put into invite links (ip:port). */
  addresses: string[]
  publicAddress: string
  relayUrl: string
  relayConnected: boolean
  error: string | null
  invites: InviteView[]
  people: PersonView[]
}

export type GuestPhase = 'idle' | 'connecting' | 'syncing' | 'connected' | 'waiting' | 'ended'

export interface GuestState {
  phase: GuestPhase
  projectId: string | null
  projectName: string | null
  ownerName: string | null
  mirror: string | null
  rootRel: string | null
  engine: string | null
  me: { id: string; name: string; access: Access; color: string } | null
  people: PersonView[]
  message: string | null
}

/** What an invite link carries. The token is the secret; treat the link like a password. */
export interface InvitePayload {
  v: 1
  /** Project id. */
  p: string
  /** Project name (for display). */
  n: string
  /** Owner's display name. */
  o: string
  /** Invite id. */
  i: string
  /** Secret token (base64url, 32 bytes). */
  k: string
  /** Direct addresses (host:port), tried in order. */
  a: string[]
  /** Optional relay server URL (ws:// or wss://). */
  r?: string
  access: Access
}

export const INVITE_PREFIX = 'kallos://join/'

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64urlDecode(s: string): string {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  const bin = atob(pad)
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}

export function encodeInvite(p: InvitePayload): string {
  return INVITE_PREFIX + b64urlEncode(JSON.stringify(p))
}

/** Accepts the full link, the bare code, or text that contains the link (e.g. a pasted email). */
export function decodeInvite(text: string): InvitePayload | null {
  // texide:// links come from before the app was renamed.
  const m = /(?:kallos|texide):\/\/join\/([A-Za-z0-9_-]+)/.exec(text) ?? /^\s*([A-Za-z0-9_-]{40,})\s*$/.exec(text)
  if (!m) return null
  try {
    const p = JSON.parse(b64urlDecode(m[1])) as InvitePayload
    if (p.v !== 1 || !p.p || !p.i || !p.k) return null
    return p
  } catch {
    return null
  }
}

/** Build outputs and editor clutter that are never shared. */
export const UNSHARED =
  /(^|\/)(\.git|\.svn|\.kallos|\.texide|node_modules|__pycache__)(\/|$)|\.(aux|log|synctex\.gz|synctex|fls|fdb_latexmk|out|toc|bbl|blg|bcf|run\.xml|nav|snm|xdv|lof|lot|idx|ilg|ind|glo|gls|glg|ist|vrb|dvi)$|(^|\/)(~\$[^/]*|\.DS_Store|Thumbs\.db)$/i

/**
 * Project paths ("a/b.tex") that a collaborator or the AI may not write: unshared folders (a .git hook runs
 * on the owner's next commit) and latexmk's rc file (Perl that latexmk runs on every build).
 */
export const isProtectedPath = (rel: string): boolean => UNSHARED.test(rel) || /(^|\/)\.?latexmkrc$/i.test(rel)

export interface ManifestEntry {
  /** Project-relative path with forward slashes. */
  p: string
  dir?: boolean
  size: number
  mtime: number
}

export const PALETTE = ['#e06c75', '#61afef', '#98c379', '#c678dd', '#e5c07b', '#56b6c2', '#f78c6c', '#bb80b3', '#7fdbca', '#ff9cac']

export const COLLAB_DEFAULT_PORT = 47860
