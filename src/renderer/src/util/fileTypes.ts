// How Kallos opens a file in a tab.

import { api } from '../api'
import { extname } from './paths'

export type TabKind = 'text' | 'image' | 'pdf' | 'eps' | 'binary'

/** Opened in the code editor. */
const TEXT = new Set(
  (
    'tex ltx sty cls bib bbx cbx lbx dtx ins drv txt text md markdown rst org csv tsv dat json jsonc yaml yml toml ini cfg conf xml ' +
    'html htm css js mjs cjs ts tsx jsx py r m jl lua sh bash zsh bat cmd ps1 c h cpp hpp cc java kt rs go rb pl pm tcl ' +
    'def clo fd ldf tikz pgf gnuplot gp asy mp mf bst ist idx ind glo gls log aux toc lof lot out nav snm vrb bbl blg bcf fls ' +
    'latexmkrc gitignore gitattributes editorconfig env properties svg-text sql diff patch'
  ).split(' ')
)

/** Shown with the image viewer (Chromium decodes these; TIFF is decoded in JS). */
export const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.pjpeg': 'image/jpeg',
  '.pjp': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.dib': 'image/bmp',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.cur': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff'
}

export function extOf(path: string): string {
  return extname(path).toLowerCase()
}

/** Decide quickly from the extension; sniff the content when unknown. */
export async function tabKindOf(path: string): Promise<TabKind> {
  const ext = extOf(path)
  if (ext === '.pdf') return 'pdf'
  if (ext === '.eps' || ext === '.ps' || ext === '.epsi' || ext === '.epsf') return 'eps'
  if (IMAGE_MIME[ext]) return 'image'
  if (TEXT.has(ext.slice(1))) return 'text'
  if (/\.synctex(\.gz)?$/i.test(path)) return 'binary'
  const st = await api.fs.stat(path)
  if (!st.exists || st.isDir) return 'binary'
  // Unknown extension: plain text if it looks like text and is not huge.
  return !st.binary && st.size < 20 * 1024 * 1024 ? 'text' : 'binary'
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
