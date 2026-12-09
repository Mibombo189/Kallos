// Background updates for the installed copy (electron-updater). The address comes from
// resources\app-update.yml, which electron-builder writes from "publish" in electron-builder.yml.
// Checks at start and every 6 hours, downloads quietly, installs when Kallos closes.
// Before installing, electron-updater checks that the download is signed by "Pantheon Labs".
// KALLOS_UPDATE_URL overrides the address (used to test against a local server).

import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { UpdaterState } from '@shared/types'
import { portableDataDir, updateFeedConfigured, updatesAllowed } from './installation'
import { loadSettings } from './settings'
import { log } from './log'

let st: UpdaterState = { phase: 'off', version: app.getVersion() }
let wired = false

function set(next: Partial<UpdaterState>): UpdaterState {
  st = { ...st, ...next }
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('updates:state', st)
  return st
}

function feedUrl(): string {
  if (process.env.KALLOS_UPDATE_URL) return process.env.KALLOS_UPDATE_URL
  const yml = join(process.resourcesPath, 'app-update.yml')
  return existsSync(yml) ? (/^url:\s*['"]?([^'"\s]+)/m.exec(readFileSync(yml, 'utf8'))?.[1] ?? '') : ''
}

export function updaterState(): UpdaterState {
  return st
}

/** Start (or stop) background updates according to where Kallos runs and the setting. */
export function initUpdater(): void {
  const url = feedUrl()
  const testing = !!process.env.KALLOS_UPDATE_URL
  const portable = portableDataDir(process.execPath, app.isPackaged, existsSync) !== null
  const configured = updateFeedConfigured(url)
  const enabled = loadSettings().autoUpdate
  if (!updatesAllowed({ packaged: app.isPackaged || testing, portable, configured, enabled })) {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    const reason = portable ? 'portable' : !app.isPackaged && !testing ? 'dev' : !configured ? 'unconfigured' : 'disabled'
    set({ phase: 'off', reason, error: undefined })
    return
  }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  if (!wired) {
    wired = true
    autoUpdater.logger = {
      info: (m: unknown) => log('info', `[updater] ${String(m)}`),
      warn: (m: unknown) => log('warn', `[updater] ${String(m)}`),
      error: (m: unknown) => log('error', `[updater] ${String(m)}`),
      debug: () => undefined
    }
    if (testing) {
      autoUpdater.setFeedURL({ provider: 'generic', url })
      if (!app.isPackaged) autoUpdater.forceDevUpdateConfig = true
    }
    autoUpdater.on('checking-for-update', () => set({ phase: 'checking', error: undefined }))
    autoUpdater.on('update-available', (i) => set({ phase: 'downloading', available: i.version, percent: 0 }))
    autoUpdater.on('download-progress', (p) => set({ percent: Math.round(p.percent) }))
    autoUpdater.on('update-downloaded', (i) => set({ phase: 'ready', available: i.version }))
    autoUpdater.on('update-not-available', () => set({ phase: 'latest' }))
    autoUpdater.on('error', (e) => set({ phase: 'error', error: e?.message ?? String(e) }))
    setInterval(() => void checkForUpdates(), 6 * 3600_000).unref()
  }
  set({ phase: 'idle', reason: undefined })
  void checkForUpdates()
}

export async function checkForUpdates(): Promise<UpdaterState> {
  if (st.phase === 'off' || st.phase === 'checking' || st.phase === 'downloading' || st.phase === 'ready') return st
  try {
    await autoUpdater.checkForUpdates()
  } catch (e) {
    set({ phase: 'error', error: (e as Error).message })
  }
  return st
}

/** Close Kallos (the unsaved-changes prompt still runs) and install the downloaded update. */
export function installUpdateNow(): void {
  if (st.phase === 'ready') autoUpdater.quitAndInstall(false, true)
}
