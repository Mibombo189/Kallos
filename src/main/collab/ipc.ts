// IPC for collaboration (owner and collaborator sides).

import { ipcMain, type WebContents } from 'electron'
import { decodeInvite, type Access } from '@shared/collab'
import * as guest from './guest'
import * as host from './host'

export function registerCollabIpc(wc: () => WebContents): void {
  // Owner
  ipcMain.handle('collab:hostOpen', (_e, root: string) => host.hostOpen(wc(), root))
  ipcMain.handle('collab:hostClose', () => host.hostClose())
  ipcMain.handle('collab:hostState', () => host.hostState())
  ipcMain.handle('collab:setEnabled', (_e, on: boolean) => host.setEnabled(on))
  ipcMain.handle('collab:invite', (_e, email: string, access: Access) => host.createInvite(email, access))
  ipcMain.handle('collab:inviteLink', (_e, id: string) => host.inviteLink(id))
  ipcMain.handle('collab:setAccess', (_e, id: string, access: Access) => host.setAccess(id, access))
  ipcMain.handle('collab:removeInvite', (_e, id: string) => host.dropInvite(id))
  ipcMain.handle('collab:setNetwork', (_e, patch: { port?: number; publicAddress?: string; relayUrl?: string }) => host.setNetwork(patch))
  ipcMain.handle('collab:hostSend', (_e, to: string, msg: unknown, except?: string) => host.sendFromRenderer(to, msg, except))
  ipcMain.handle('collab:ownerName', () => host.ownerName())
  ipcMain.handle('collab:hostMeta', (_e, m: { rootFile: string | null; engine: string | null }) => host.setHostMeta(m))

  // Collaborator
  ipcMain.handle('collab:decodeInvite', (_e, text: string) => decodeInvite(text))
  ipcMain.handle('collab:join', (_e, text: string, name: string) => {
    const inv = decodeInvite(text)
    if (!inv) throw new Error('That does not look like a Kallos invitation link.')
    return guest.joinSession(wc(), inv, name)
  })
  ipcMain.handle('collab:rejoin', (_e, projectId: string, name: string) => {
    const inv = guest.joinedInvite(projectId)
    if (!inv) throw new Error('The saved invitation could not be read. Open the invitation link again.')
    return guest.joinSession(wc(), inv, name)
  })
  ipcMain.handle('collab:joined', () => guest.listJoined())
  ipcMain.handle('collab:forgetJoined', (_e, projectId: string) => guest.forgetJoined(projectId))
  ipcMain.handle('collab:leave', (_e, purge: boolean) => guest.leave(purge))
  ipcMain.handle('collab:guestSend', (_e, msg: unknown) => guest.sendToHost(msg))
  ipcMain.handle('collab:setLive', (_e, rel: string, on: boolean) => guest.setLive(rel, on))
  ipcMain.handle('collab:guestFs', (_e, op: Record<string, unknown>) => guest.guestFs(op))
  ipcMain.handle('collab:guestUpload', (_e, sources: string[], destRel: string, move: boolean) => guest.guestUpload(sources, destRel, move))
}

/** A kallos://join/… (or older texide://join/…) link from the command line (protocol activation). */
export function inviteFromArgv(argv: string[]): string | null {
  return argv.find((a) => /^(kallos|texide):\/\//.test(a)) ?? null
}
