// How Kallos works with its installer (build/installer.nsh). Pure functions; index.ts,
// localAi.ts and updater.ts wire them up.

import { basename, dirname, join } from 'path'

/**
 * The file Windows asked Kallos to open (double-click on a .tex/.bib, "Open with"):
 * the first argument after the program that is an existing file. Switches (also the
 * ones Chromium adds to a second launch), links and the exe itself are skipped.
 */
export function fileFromArgv(argv: string[], isFile: (p: string) => boolean): string | null {
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-') || /^[a-z][\w+.-]*:\/\//i.test(a) || /\.exe$/i.test(a)) continue
    if (isFile(a)) return a
  }
  return null
}

/**
 * The portable copy (the zip) keeps all its data in a "data" folder beside Kallos.exe.
 * An installed copy is recognised by the uninstaller next to it; dev builds are never portable.
 */
export function portableDataDir(exePath: string, packaged: boolean, exists: (p: string) => boolean): string | null {
  if (!packaged) return null
  const dir = dirname(exePath)
  const name = basename(exePath, '.exe')
  return exists(join(dir, `Uninstall ${name}.exe`)) ? null : join(dir, 'data')
}

export interface SetupChoices {
  localAi: boolean
  pinTaskbar: boolean
}

/** The installer writes resources\installer-choices.ini as "key=yes|no" lines; anything else means no. */
export function parseChoices(text: string): SetupChoices {
  const yes = (k: string): boolean => new RegExp(`^${k}=yes\\s*$`, 'mi').test(text)
  return { localAi: yes('localAi'), pinTaskbar: yes('pinTaskbar') }
}

/**
 * What the first start after installation does with the wizard's choices, once per
 * user profile (`done`). Choosing the local AI turns the AI on with the built-in
 * provider and downloads the model if it is not on this PC yet.
 */
export function firstRunActions(
  choices: SetupChoices | null,
  done: boolean,
  modelInstalled: boolean
): { settings: { aiEnabled?: boolean; aiProvider?: string }; download: boolean; pinTip: boolean } | null {
  if (!choices || done) return null
  return {
    settings: choices.localAi ? { aiEnabled: true, aiProvider: 'kallos' } : {},
    download: choices.localAi && !modelInstalled,
    pinTip: choices.pinTaskbar
  }
}

/** The project's ".kallos" folder a written path lies in (Windows separators), or null. */
export function kallosDirOf(path: string): string | null {
  const parts = path.replace(/\//g, '\\').split('\\')
  const i = parts.lastIndexOf('.kallos')
  return i > 0 && i < parts.length - 1 ? parts.slice(0, i + 1).join('\\') : null
}

/**
 * footprint.txt lists every ".kallos" folder Kallos created in a project, one per line,
 * so "Remove everything" can delete them. Returns the new text, or null if already listed.
 */
export function addFootprint(text: string, dir: string): string | null {
  const lines = text.split(/\r?\n/).filter(Boolean)
  if (lines.some((l) => l.toLowerCase() === dir.toLowerCase())) return null
  return [...lines, dir].map((l) => l + '\r\n').join('')
}

/** The Microsoft Visual C++ runtime DLLs llama-server (the local AI) loads; Windows does not always have them. */
export const VC_RUNTIME = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']

/** The runtime DLLs found in none of `dirs` (llama-server's own folder, then System32). */
export function vcRuntimeMissing(dirs: string[], exists: (p: string) => boolean): string[] {
  return VC_RUNTIME.filter((n) => !dirs.some((d) => exists(join(d, n))))
}

/** The update address in electron-builder.yml is a placeholder until the real one is decided. */
export function updateFeedConfigured(url: string): boolean {
  try {
    return !new URL(url).hostname.endsWith('.invalid')
  } catch {
    return false
  }
}

/** Background updates: installed copies only (not portable, not dev), with an address, and the setting on. */
export function updatesAllowed(o: { packaged: boolean; portable: boolean; configured: boolean; enabled: boolean }): boolean {
  return o.packaged && !o.portable && o.configured && o.enabled
}
