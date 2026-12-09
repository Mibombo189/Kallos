// Autosave (Settings > Editor): off, one second after typing stops, or when the editor or window loses focus.

import { onContentChange, saveAll } from './models'
import { getState } from '../store'

let timer: ReturnType<typeof setTimeout> | undefined
let warned = false

function save(): void {
  saveAll().catch((e) => {
    // One message per session; later failures show as the unsaved dot on the tab.
    if (warned) return
    warned = true
    getState().toast(`Autosave failed: ${(e as Error).message}`, 'error')
  })
}

export function initAutosave(): void {
  onContentChange(() => {
    if (getState().settings.autosave !== 'delay') return
    clearTimeout(timer)
    timer = setTimeout(save, 1000)
  })
  const onLeave = (): void => {
    if (getState().settings.autosave === 'focus') save()
  }
  window.addEventListener('blur', onLeave)
  // Focus moving from the editor to anything else in the window.
  document.addEventListener('focusout', (e) => {
    const from = e.target as HTMLElement | null
    const to = e.relatedTarget as HTMLElement | null
    if (from?.closest('.monaco-editor') && !to?.closest('.monaco-editor')) onLeave()
  })
}
