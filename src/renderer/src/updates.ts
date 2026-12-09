// Background update state from the main process (src/main/updater.ts), for Settings and the status bar.
import { useEffect, useState } from 'react'
import type { UpdaterState } from '@shared/types'
import { api } from './api'

export function useUpdaterState(): UpdaterState | null {
  const [u, setU] = useState<UpdaterState | null>(null)
  useEffect(() => {
    void api.updates.state().then(setU)
    return api.updates.onState(setU)
  }, [])
  return u
}

/** One line describing the update state. */
export function updateStatusText(u: UpdaterState): string {
  if (u.phase === 'off') {
    if (u.reason === 'portable') return 'This is the portable copy. It does not update itself: download the new zip when a new version is out.'
    if (u.reason === 'dev') return 'Development build: updates are off.'
    if (u.reason === 'unconfigured') return 'This build has no update address yet, so it cannot look for updates.'
    return 'Background updates are turned off.'
  }
  if (u.phase === 'checking' || u.phase === 'idle') return 'Looking for updates…'
  if (u.phase === 'latest') return 'Kallos is up to date.'
  if (u.phase === 'downloading') return `Downloading Kallos ${u.available ?? ''}… ${u.percent ?? 0}%`
  if (u.phase === 'ready') return `Kallos ${u.available ?? ''} is ready. It installs when Kallos closes.`
  return `Could not look for updates: ${u.error ?? 'unknown error'}`
}
