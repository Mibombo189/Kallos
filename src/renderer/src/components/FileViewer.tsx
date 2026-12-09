// Tabs for files that are not edited as text: images, PDFs, EPS, and a
// "Cannot Render File Type" page for everything else.

import { ExternalLink, FileQuestion, FileText, FolderOpen, Maximize, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import { PdfView } from '../pdf/PdfView'
import '../pdf/pdf'
import { useStore, type Tab } from '../store'
import { extOf, formatBytes, IMAGE_MIME } from '../util/fileTypes'
import { basename, key } from '../util/paths'
import type { PathStat } from '@shared/types'

async function openPdfDoc(path: string): Promise<PDFDocumentProxy> {
  const data = await api.fs.readBinary(path)
  return pdfjs.getDocument({ data }).promise
}

function useFileVersion(path: string): number {
  return useStore((s) => s.fileVersions[key(path)] ?? 0)
}

function useStat(path: string, version: number): PathStat | null {
  const [st, setSt] = useState<PathStat | null>(null)
  useEffect(() => {
    let live = true
    void api.fs.stat(path).then((s) => live && setSt(s))
    return () => {
      live = false
    }
  }, [path, version])
  return st
}

function FileActions({ path }: { path: string }): ReactNode {
  return (
    <>
      <button className="icon-btn small" title="Open with the default app" aria-label="Open with the default app" onClick={() => void api.shell.openPath(path)}>
        <ExternalLink size={14} />
      </button>
      <button className="icon-btn small" title="Show in File Explorer" aria-label="Show in File Explorer" onClick={() => void api.fs.reveal(path)}>
        <FolderOpen size={14} />
      </button>
    </>
  )
}

// ------------------------------------------------------------ images

async function decodeTiff(bytes: Uint8Array): Promise<Blob> {
  const UTIF = (await import('utif2')).default as unknown as {
    decode(b: ArrayBuffer): { width: number; height: number }[]
    decodeImage(b: ArrayBuffer, ifd: unknown): void
    toRGBA8(ifd: unknown): Uint8Array
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const ifds = UTIF.decode(buf)
  if (!ifds.length) throw new Error('No image in this TIFF file')
  UTIF.decodeImage(buf, ifds[0])
  const rgba = UTIF.toRGBA8(ifds[0])
  const { width, height } = ifds[0]
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba.subarray(0, width * height * 4)), width, height), 0, 0)
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not convert the TIFF image'))), 'image/png'))
}

function ImageView({ path }: { path: string }): ReactNode {
  const version = useFileVersion(path)
  const stat = useStat(path, version)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState<'fit' | number>('fit')
  const [box, setBox] = useState({ w: 800, h: 600 })
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    let made: string | null = null
    setError(null)
    void (async () => {
      try {
        const bytes = await api.fs.readBinary(path)
        const ext = extOf(path)
        const blob = ext === '.tif' || ext === '.tiff' ? await decodeTiff(bytes) : new Blob([bytes as BlobPart], { type: IMAGE_MIME[ext] ?? 'application/octet-stream' })
        made = URL.createObjectURL(blob)
        if (live) setUrl(made)
      } catch (e) {
        if (live) setError((e as Error).message)
      }
    })()
    return () => {
      live = false
      if (made) setTimeout(() => URL.revokeObjectURL(made!), 1000)
    }
  }, [path, version])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fitScale = natural ? Math.min(1, (box.w - 40) / natural.w, (box.h - 40) / natural.h) : 1
  const scale = zoom === 'fit' ? fitScale : zoom

  return (
    <div className="viewer">
      <div className="pdf-toolbar">
        <button className="icon-btn small" title="Zoom out" aria-label="Zoom out" onClick={() => setZoom(Math.max(0.05, scale / 1.25))}>
          <ZoomOut size={15} />
        </button>
        <span className="zoom-label">{natural ? `${Math.round(scale * 100)}%` : '–'}</span>
        <button className="icon-btn small" title="Zoom in" aria-label="Zoom in" onClick={() => setZoom(Math.min(32, scale * 1.25))}>
          <ZoomIn size={15} />
        </button>
        <button className={`icon-btn small ${zoom === 'fit' ? 'active' : ''}`} title="Fit to window" aria-label="Fit to window" onClick={() => setZoom('fit')}>
          <Maximize size={14} />
        </button>
        <button className={`icon-btn small ${zoom === 1 ? 'active' : ''}`} title="Actual size (100%)" aria-label="Actual size (100%)" onClick={() => setZoom(1)}>
          <Scan size={14} />
        </button>
        <span className="viewer-info">
          {natural ? `${natural.w} × ${natural.h} px` : ''}
          {stat?.exists ? ` · ${formatBytes(stat.size)}` : ''}
          {` · ${extOf(path).slice(1).toUpperCase()}`}
        </span>
        <span className="grow" />
        <FileActions path={path} />
      </div>
      <div
        ref={scroller}
        className="viewer-scroll checker"
        onWheel={(e) => {
          if (!e.ctrlKey) return
          e.preventDefault()
          setZoom(Math.max(0.05, Math.min(32, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15))))
        }}
      >
        {error && <div className="pdf-empty">Could not show {basename(path)}: {error}</div>}
        {url && !error && (
          <div className="viewer-center">
            <img
              src={url}
              alt={basename(path)}
              draggable={false}
              onLoad={(e) => {
                const im = e.currentTarget
                // SVGs without a size report 0: give them a sensible box.
                setNatural({ w: im.naturalWidth || 800, h: im.naturalHeight || 600 })
              }}
              style={natural ? { width: natural.w * scale, height: natural.h * scale, imageRendering: scale >= 3 ? 'pixelated' : 'auto' } : { visibility: 'hidden' }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------ PDF / EPS

function PdfTab({ path }: { path: string }): ReactNode {
  const version = useFileVersion(path)
  const dark = useStore((s) => s.settings.pdfDarkMode)
  return (
    <PdfView
      className="viewer"
      path={path}
      version={version}
      dark={dark}
      load={(p) => openPdfDoc(p)}
      ownsDocuments
      remember
      toolbarRight={<FileActions path={path} />}
    />
  )
}

function EpsTab({ path }: { path: string }): ReactNode {
  const version = useFileVersion(path)
  const dark = useStore((s) => s.settings.pdfDarkMode)
  const [pdf, setPdf] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setError(null)
    api.fs
      .epsPreview(path)
      .then((p) => live && setPdf(p))
      .catch((e) => live && setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
    return () => {
      live = false
    }
  }, [path, version])
  if (error) return <CannotRender path={path} reason={`The EPS preview failed: ${error}`} />
  return (
    <PdfView
      className="viewer"
      path={pdf}
      version={version}
      dark={dark}
      load={(p) => openPdfDoc(p)}
      ownsDocuments
      empty={<div className="pdf-empty">Converting {basename(path)} for preview…</div>}
      toolbarRight={<FileActions path={path} />}
    />
  )
}

// ------------------------------------------------------------ fallback

function CannotRender({ path, reason }: { path: string; reason?: string }): ReactNode {
  const version = useFileVersion(path)
  const stat = useStat(path, version)
  const ext = extOf(path)
  const tabs = useStore((s) => s.tabs)
  const openAsText = (): void => {
    useStore.setState({ tabs: tabs.map((t) => (t.path === path ? { ...t, kind: 'text' } : t)) })
    // Re-open through the normal path so the editor model is created.
    void import('../project').then((m) => m.openFile(path))
  }
  return (
    <div className="viewer cannot-render">
      <div className="cannot-card">
        <FileQuestion size={44} strokeWidth={1.4} />
        <h2>Cannot Render File Type</h2>
        <p className="file-name">{basename(path)}</p>
        <p>{reason ?? (ext ? `Kallos cannot display ${ext.slice(1).toUpperCase()} files.` : 'Kallos cannot display this file.')} It stays in your project, so LaTeX and other tools can still use it.</p>
        {stat?.exists && (
          <p className="meta">
            {formatBytes(stat.size)} · modified {new Date(stat.mtimeMs).toLocaleString()}
          </p>
        )}
        <div className="cannot-actions">
          <button className="btn primary" onClick={() => void api.shell.openPath(path)}>
            <ExternalLink size={14} /> Open with default app
          </button>
          <button className="btn" onClick={() => void api.fs.reveal(path)}>
            <FolderOpen size={14} /> Show in File Explorer
          </button>
          {stat?.exists && stat.size < 5 * 1024 * 1024 && (
            <button className="btn" onClick={openAsText}>
              <FileText size={14} /> Open as text anyway
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export function FileViewer({ tab }: { tab: Tab }): ReactNode {
  if (tab.kind === 'image') return <ImageView key={tab.path} path={tab.path} />
  if (tab.kind === 'pdf') return <PdfTab key={tab.path} path={tab.path} />
  if (tab.kind === 'eps') return <EpsTab key={tab.path} path={tab.path} />
  return <CannotRender key={tab.path} path={tab.path} />
}
