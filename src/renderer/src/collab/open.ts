// Opening and closing a project someone shared with you.

import type { GuestState } from '@shared/collab'
import type { EngineId } from '@shared/types'
import { api } from '../api'
import { closeProject, compileProject, openFile, openFolder } from '../project'
import { getState, useStore } from '../store'
import { join } from '../util/paths'

export async function openSharedFolder(g: GuestState): Promise<void> {
  if (!g.mirror) return
  await openFolder(g.mirror, { shared: true })
  if (g.engine) useStore.setState({ engine: g.engine as EngineId })
  // The owner's main document, or the one detected in the copy.
  const root = g.rootRel ? join(g.mirror, g.rootRel.replace(/\//g, '\\')) : getState().rootFile
  if (root && (await api.fs.exists(root))) {
    useStore.setState({ rootFile: root })
    await openFile(root)
  }
  useStore.setState({ showSidebar: true, sidebarView: 'people', showJoin: null })
  getState().toast(`Opened “${g.projectName}”, shared by ${g.ownerName}.`, 'success')
  // Build once so the PDF is there straight away (on this computer, with your TeX).
  if (getState().tex?.found && !getState().tex?.needsSetup) setTimeout(() => void compileProject(), 1500)
}

/** Leave the shared project (optionally deleting the local copy) and close it. */
export async function closeSharedFolder(purge: boolean): Promise<void> {
  const g = getState().collabGuest
  const wasOpen = !!g?.mirror && getState().projectRoot === g.mirror
  await api.collab.leave(purge)
  if (wasOpen) await closeProject(true)
}

/** Close whatever project is open and go back to the home screen (a guest leaves and keeps the copy). */
export async function closeCurrentProject(): Promise<void> {
  if (getState().collab?.role === 'guest') await closeSharedFolder(false)
  else await closeProject()
}

/** Join from an invitation link (or a saved "shared with me" entry). */
export async function joinShared(opts: { link?: string; projectId?: string; name: string }): Promise<void> {
  const name = opts.name.trim()
  if (name && name !== getState().settings.collabName) {
    const s = await api.settings.set({ collabName: name })
    useStore.setState({ settings: s })
  }
  if (opts.projectId) await api.collab.rejoin(opts.projectId, name)
  else await api.collab.join(opts.link ?? '', name)
}
