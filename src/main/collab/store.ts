// Persistent collaboration settings of the projects this user owns:
// master switch, network options and invites (tokens encrypted with DPAPI).

import { app, safeStorage } from 'electron'
import { randomBytes, randomUUID } from 'crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { COLLAB_DEFAULT_PORT, PALETTE, type Access, type InviteView } from '@shared/collab'

export interface StoredInvite extends InviteView {
  /** Token, encrypted with safeStorage (base64), or "plain:<base64url>" when encryption is unavailable. */
  tokenEnc: string
}

export interface StoredProject {
  projectId: string
  enabled: boolean
  port: number
  publicAddress: string
  relayUrl: string
  /** Secret that proves to the relay server that we own this project's room. */
  relayKey: string
  invites: StoredInvite[]
}

interface StoreFile {
  projects: Record<string, StoredProject>
}

const file = (): string => join(app.getPath('userData'), 'collab.json')
let cache: StoreFile | null = null

function load(): StoreFile {
  if (cache) return cache
  try {
    cache = JSON.parse(readFileSync(file(), 'utf8')) as StoreFile
    cache.projects ??= {}
  } catch {
    cache = { projects: {} }
  }
  return cache
}

function save(): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file(), JSON.stringify(load(), null, 2), 'utf8')
}

const keyOf = (root: string): string => resolve(root).replace(/[\\/]+$/, '').toLowerCase()

export function getProject(root: string, create = true): StoredProject | null {
  const s = load()
  const k = keyOf(root)
  if (!s.projects[k] && create) {
    s.projects[k] = {
      projectId: randomUUID(),
      enabled: false,
      port: COLLAB_DEFAULT_PORT,
      publicAddress: '',
      relayUrl: '',
      relayKey: randomBytes(24).toString('base64url'),
      invites: []
    }
    save()
  }
  return s.projects[k] ?? null
}

export function updateProject(root: string, patch: Partial<StoredProject>): StoredProject {
  const p = getProject(root)!
  Object.assign(p, patch)
  save()
  return p
}

function encToken(token: Buffer): string {
  if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(token.toString('base64url')).toString('base64')
  return 'plain:' + token.toString('base64url')
}

export function tokenOf(inv: StoredInvite): Buffer {
  if (inv.tokenEnc.startsWith('plain:')) return Buffer.from(inv.tokenEnc.slice(6), 'base64url')
  return Buffer.from(safeStorage.decryptString(Buffer.from(inv.tokenEnc, 'base64')), 'base64url')
}

export function addInvite(root: string, email: string, access: Access): StoredInvite {
  const p = getProject(root)!
  const used = new Set(p.invites.map((i) => i.color))
  const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[p.invites.length % PALETTE.length]
  const inv: StoredInvite = {
    id: randomBytes(9).toString('base64url'),
    email: email.trim(),
    access,
    status: 'pending',
    color,
    createdAt: Date.now(),
    tokenEnc: encToken(randomBytes(32))
  }
  p.invites.push(inv)
  save()
  return inv
}

export function patchInvite(root: string, id: string, patch: Partial<StoredInvite>): StoredInvite | null {
  const p = getProject(root)!
  const inv = p.invites.find((i) => i.id === id)
  if (!inv) return null
  Object.assign(inv, patch)
  save()
  return inv
}

export function removeInvite(root: string, id: string): void {
  const p = getProject(root)!
  p.invites = p.invites.filter((i) => i.id !== id)
  save()
}

export function viewOf(inv: StoredInvite): InviteView {
  const { tokenEnc: _t, ...v } = inv
  void _t
  return v
}
