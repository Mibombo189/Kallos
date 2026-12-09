// File operations that work both in your own project and in a project shared
// with you (where the owner's Kallos applies them to the real files).

import { api } from '../api'
import { getState } from '../store'
import { isInside, relative } from '../util/paths'

function guestRel(abs: string): string | null {
  const g = getState().collabGuest
  if (!g?.mirror || g.phase === 'idle' || g.phase === 'ended' || !isInside(abs, g.mirror)) return null
  return relative(g.mirror, abs).replace(/\\/g, '/')
}

async function viaOwner(op: Record<string, unknown>): Promise<void> {
  const g = getState().collabGuest
  if (g?.me?.access !== 'write') throw new Error('You have read-only access to this shared project.')
  if (g.phase !== 'connected') throw new Error(`Not connected to ${g.ownerName ?? 'the owner'}.`)
  const r = await api.collab.guestFs(op)
  if (!r.ok) throw new Error(r.message ?? 'The owner could not apply the change.')
}

export async function createFile(p: string): Promise<void> {
  const rel = guestRel(p)
  if (rel) return viaOwner({ op: 'create', p: rel })
  return api.fs.create(p)
}

export async function makeDir(p: string): Promise<void> {
  const rel = guestRel(p)
  if (rel) return viaOwner({ op: 'mkdir', p: rel })
  return api.fs.mkdir(p)
}

export async function renamePath(a: string, b: string): Promise<void> {
  const ra = guestRel(a)
  if (ra) return viaOwner({ op: 'rename', p: ra, to: guestRel(b) })
  return api.fs.rename(a, b)
}

/** Deletes permanently; in a shared project the owner's Kallos sends it to their Recycle Bin. */
export async function deletePath(p: string): Promise<void> {
  const rel = guestRel(p)
  if (rel) return viaOwner({ op: 'delete', p: rel })
  return api.fs.remove(p)
}

/** For guests: the relative destination folder inside the shared project, else null. */
export function sharedDest(dir: string): string | null {
  const g = getState().collabGuest
  if (!g?.mirror || g.phase === 'idle' || g.phase === 'ended') return null
  if (dir.toLowerCase() === g.mirror.toLowerCase()) return ''
  return guestRel(dir)
}
