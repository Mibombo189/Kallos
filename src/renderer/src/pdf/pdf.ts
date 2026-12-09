import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { api } from '../api'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

let cache: { path: string; version: number; doc: PDFDocumentProxy } | null = null

export async function loadPdf(path: string, version: number): Promise<PDFDocumentProxy> {
  if (cache && cache.path === path && cache.version === version) return cache.doc
  const data = await api.fs.readBinary(path)
  const doc = await pdfjs.getDocument({ data }).promise
  const old = cache
  cache = { path, version, doc }
  // Let the viewer swap first, then free the old document.
  if (old && old.doc !== doc) setTimeout(() => void old.doc.loadingTask.destroy(), 2000)
  return doc
}

export interface Region {
  /** Fractions of the page, origin top-left. */
  x: number
  y: number
  width: number
  height: number
}

/**
 * Render a page (optionally a sub-region) to PNG for the AI agent.
 * The long side of the output is limited to `maxDim` pixels.
 */
export async function renderPagePng(
  doc: PDFDocumentProxy,
  pageNumber: number,
  opts: { region?: Region; maxDim?: number; dark?: boolean } = {}
): Promise<{ base64: string; width: number; height: number; pageWidthPt: number; pageHeightPt: number }> {
  const page = await doc.getPage(pageNumber)
  const base = page.getViewport({ scale: 1 })
  const maxDim = opts.maxDim ?? 1568
  const r = opts.region ?? { x: 0, y: 0, width: 1, height: 1 }
  const rw = Math.max(0.02, Math.min(1, r.width))
  const rh = Math.max(0.02, Math.min(1, r.height))
  // Scale so that the region's long side hits maxDim (cap zoom at 8x).
  const scale = Math.min(8, maxDim / Math.max(base.width * rw, base.height * rh))
  const vp = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(vp.width)
  canvas.height = Math.ceil(vp.height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise
  const sx = Math.floor(Math.max(0, r.x) * canvas.width)
  const sy = Math.floor(Math.max(0, r.y) * canvas.height)
  const sw = Math.min(canvas.width - sx, Math.ceil(rw * canvas.width))
  const sh = Math.min(canvas.height - sy, Math.ceil(rh * canvas.height))
  const out = document.createElement('canvas')
  out.width = Math.max(1, sw)
  out.height = Math.max(1, sh)
  out.getContext('2d')!.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
  const dataUrl = out.toDataURL('image/png')
  return {
    base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
    width: out.width,
    height: out.height,
    pageWidthPt: base.width,
    pageHeightPt: base.height
  }
}

export async function pageText(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const page = await doc.getPage(pageNumber)
  const tc = await page.getTextContent()
  let out = ''
  for (const it of tc.items) {
    if ('str' in it) out += it.str + (it.hasEOL ? '\n' : ' ')
  }
  return out.replace(/[ \t]+/g, ' ').trim()
}
