// Installs packages and classes the document uses but the TeX distribution lacks,
// while you type: \usepackage{listings} -> MiKTeX installs listings in the
// background and completion picks up its commands and keys.
//
// A name is only acted on after it has stayed the same for a moment, so typing
// "\usepackage{lis" on the way to "listings" installs nothing.

import { api } from './api'
import { merged } from './editor/projectIndex'
import { invalidateSrcIndex } from './editor/srcCompletion'
import { getState, useStore } from './store'

const known = new Map<string, 'ok' | 'installing' | 'failed'>()
let timer: ReturnType<typeof setTimeout> | null = null
let running = false

export function schedulePackageCheck(delay = 2500): void {
  if (!getState().settings.autoInstallPackages) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void check(), delay)
}

function wanted(): string[] {
  const f = merged()
  const files = f.packages.map((p) => `${p}.sty`)
  if (f.documentClass) files.push(`${f.documentClass}.cls`)
  return [...new Set(files)].filter((x) => /^[A-Za-z][\w.-]{0,60}\.(sty|cls)$/.test(x))
}

function stillUsed(file: string): boolean {
  return wanted().includes(file)
}

async function check(): Promise<void> {
  const st = getState()
  if (!st.settings.autoInstallPackages || !st.tex?.found || st.tex.needsSetup || !st.projectRoot) return
  if (running) {
    schedulePackageCheck()
    return
  }
  const files = wanted().filter((x) => !known.has(x))
  if (!files.length) return
  running = true
  try {
    const missing = await api.tex.missingPackages(files)
    for (const x of files) if (!missing.includes(x)) known.set(x, 'ok')
    for (const file of missing) {
      // The user may have kept typing while we checked.
      if (!stillUsed(file)) continue
      const name = file.replace(/\.(sty|cls)$/, '')
      known.set(file, 'installing')
      useStore.setState({ installing: [...getState().installing, name] })
      const r = await api.tex.installPackage(file).catch((e) => ({ ok: false, message: String((e as Error).message) }))
      useStore.setState({ installing: getState().installing.filter((n) => n !== name) })
      known.set(file, r.ok ? 'ok' : 'failed')
      if (r.ok) {
        getState().toast(`${name} installed. Its commands and options are now suggested.`, 'success')
        invalidateSrcIndex()
      } else if (stillUsed(file)) getState().toast(r.message, 'error')
    }
  } catch (e) {
    void api.app.log('warn', 'package check failed', String(e))
  } finally {
    running = false
  }
}

/** Watch the project for new \usepackage / \documentclass names. */
export function initPackageWatch(): void {
  useStore.subscribe((s, p) => {
    if (s.outlineVersion !== p.outlineVersion || s.projectRoot !== p.projectRoot || s.tex !== p.tex) schedulePackageCheck()
  })
}
