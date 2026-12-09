// Interactive pdf.js view shared by the output pane and PDF file tabs.
//
// Each page gets three layers: the canvas, a text layer (selection, copy, find
// highlights) and an annotation layer (links, bookmarks targets, form fields).
// Pages are rendered lazily when they come near the viewport.

import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Maximize,
  MoveHorizontal,
  Search,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { AnnotationLayer, TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { SAFE_URL } from '@shared/types'
import { api } from '../api'
import { useMenu } from '../components/ui'
import { getState } from '../store'
import { saveProjectView } from '../project'
import './pdf-layers.css'

type Zoom = 'width' | 'page' | number

export interface Marks {
  page: number
  rects: { x: number; y: number; w: number; h: number }[]
  nonce: number
}

export interface PdfViewHandle {
  /** Scroll so that PDF point (x, y) of `page` (1-based, origin top-left) is a third down the view. */
  scrollToPoint(page: number, y: number): void
}

interface Props {
  path: string | null
  version: number
  dark: boolean
  load: (path: string, version: number) => Promise<PDFDocumentProxy>
  /** Destroy a document when it is replaced or the view unmounts (file tabs). */
  ownsDocuments?: boolean
  marks?: Marks | null
  /** Ctrl+click / double-click on a page (PDF points, origin top-left). */
  onInverse?: (page: number, x: number, y: number) => void
  onPage?: (page: number, pages: number) => void
  toolbarRight?: ReactNode
  banner?: ReactNode
  empty?: ReactNode
  className?: string
  style?: CSSProperties
  pageTitle?: string
  /** Remember zoom and scroll position of this PDF in the project's settings. */
  remember?: boolean
}

interface OutlineNode {
  title: string
  dest: unknown
  url?: string | null
  items: OutlineNode[]
  bold?: boolean
  italic?: boolean
}

interface Hit {
  page: number
  /** Pieces of the match: text item index and character range inside it. */
  parts: { item: number; start: number; end: number }[]
}

export const PdfView = forwardRef<PdfViewHandle, Props>(function PdfView(props, ref): ReactNode {
  const { path, version, dark, load, ownsDocuments, marks, onInverse, onPage } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const rendered = useRef<Map<number, string>>(new Map())
  const textLayers = useRef<Map<number, TextLayer>>(new Map())
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([])
  const [zoom, setZoom] = useState<Zoom>('width')
  const [containerW, setContainerW] = useState(600)
  const [containerH, setContainerH] = useState(800)
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<{ top: number; left: number }[]>([])
  const [outline, setOutline] = useState<OutlineNode[] | null>(null)
  const [showOutline, setShowOutline] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Hit[]>([])
  const [hitIdx, setHitIdx] = useState(0)
  const [layerTick, setLayerTick] = useState(0)
  const textCache = useRef<Map<number, string[]>>(new Map())
  const docKey = useRef('')
  const findInput = useRef<HTMLInputElement>(null)
  const [menu, openMenu] = useMenu()

  // ---------------------------------------------------------------- loading
  useEffect(() => {
    if (!path) {
      setDoc(null)
      setSizes([])
      docRef.current = null
      return
    }
    let cancelled = false
    const el = scrollRef.current
    const ratio = el && el.scrollHeight > 0 ? el.scrollTop / el.scrollHeight : 0
    const ratioX = el && el.scrollWidth > 0 ? el.scrollLeft / el.scrollWidth : 0
    load(path, version)
      .then(async (d) => {
        const s: { w: number; h: number }[] = []
        for (let i = 1; i <= d.numPages; i++) {
          const p = await d.getPage(i)
          const vp = p.getViewport({ scale: 1 })
          s.push({ w: vp.width, h: vp.height })
        }
        const ol = (await d.getOutline().catch(() => null)) as OutlineNode[] | null
        if (cancelled) {
          if (ownsDocuments) void d.loadingTask.destroy()
          return
        }
        const old = docRef.current
        docKey.current = `${path}#${version}`
        rendered.current.clear()
        textLayers.current.clear()
        textCache.current.clear()
        docRef.current = d
        setError(null)
        setDoc(d)
        setSizes(s)
        setOutline(ol && ol.length ? ol : null)
        onPage?.(1, d.numPages)
        if (ownsDocuments && old && old !== d) setTimeout(() => void old.loadingTask.destroy(), 1000)
        requestAnimationFrame(() => {
          const e2 = scrollRef.current
          if (e2) {
            e2.scrollTop = ratio * e2.scrollHeight
            e2.scrollLeft = ratioX * e2.scrollWidth
          }
        })
      })
      .catch((e) => !cancelled && setError(String(e?.message ?? e)))
    return () => {
      cancelled = true
    }
  }, [path, version]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => () => {
      if (ownsDocuments && docRef.current) void docRef.current.loadingTask.destroy()
    },
    [ownsDocuments]
  )

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setContainerW(el.clientWidth)
      setContainerH(el.clientHeight)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const maxW = sizes.reduce((m, s) => Math.max(m, s.w), 1)
  const firstH = sizes[0]?.h ?? 792
  const scale =
    zoom === 'width'
      ? Math.max(0.2, (containerW - 30) / maxW)
      : zoom === 'page'
        ? Math.max(0.2, Math.min((containerW - 30) / maxW, (containerH - 30) / firstH))
        : zoom
  const scaleRef = useRef(scale)
  scaleRef.current = scale

  // ---------------------------------------------------------------- zoom
  // Zooming keeps the document point under the cursor (or the view centre) where it is.
  const anchor = useRef<{ page: number; x: number; y: number; cx: number; cy: number } | null>(null)
  // The zoom asked for but not rendered yet: wheel events can arrive faster than renders.
  const pendingScale = useRef<number | null>(null)
  const zoomTo = (next: Zoom, cx?: number, cy?: number): void => {
    if (typeof next === 'number') next = Math.max(0.25, Math.min(6, next))
    if (next === zoom || next === (pendingScale.current ?? scale)) return
    const el = scrollRef.current
    if (el) {
      const r = el.getBoundingClientRect()
      const ax = cx ?? r.left + el.clientWidth / 2
      const ay = cy ?? r.top + el.clientHeight / 2
      let i = pageRefs.current.findIndex((p) => !!p && p.getBoundingClientRect().bottom >= ay)
      if (i < 0) i = sizes.length - 1
      const pr = pageRefs.current[i]?.getBoundingClientRect()
      if (pr) anchor.current = { page: i, x: (ax - pr.left) / scale, y: (ay - pr.top) / scale, cx: ax, cy: ay }
    }
    pendingScale.current = typeof next === 'number' ? next : null
    setZoom(next)
  }
  const zoomRef = useRef(zoomTo)
  zoomRef.current = zoomTo

  // Runs before paint, so a zoom step is one visual change.
  useLayoutEffect(() => {
    const a = anchor.current
    anchor.current = null
    pendingScale.current = null
    const el = scrollRef.current
    const pr = a && pageRefs.current[a.page]?.getBoundingClientRect()
    if (!a || !el || !pr) return
    el.scrollLeft += pr.left + a.x * scale - a.cx
    el.scrollTop += pr.top + a.y * scale - a.cy
  }, [scale, zoom])

  // Native and non-passive: React's wheel listeners are passive, so they cannot stop
  // the scroll that a Ctrl+wheel would otherwise also do.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const dy = Math.max(-100, Math.min(100, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY))
      // A mouse notch (100) is 10%; touchpad pinches send many small deltas.
      const base = pendingScale.current ?? scaleRef.current
      zoomRef.current(base * Math.pow(1.1, -dy / 100), e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ---------------------------------------------------------------- navigation
  const pageTop = (i: number): number => {
    const el = scrollRef.current
    const holder = pageRefs.current[i]
    if (!el || !holder) return 0
    return holder.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
  }

  const pushHistory = (): void => {
    const el = scrollRef.current
    if (el) setHistory((h) => [...h.slice(-49), { top: el.scrollTop, left: el.scrollLeft }])
  }

  const goBack = (): void => {
    setHistory((h) => {
      const last = h[h.length - 1]
      if (last && scrollRef.current) scrollRef.current.scrollTo({ top: last.top, left: last.left })
      return h.slice(0, -1)
    })
  }

  const gotoPage = (n: number, remember = false): void => {
    const idx = Math.max(0, Math.min(sizes.length - 1, n - 1))
    if (remember) pushHistory()
    scrollRef.current?.scrollTo({ top: pageTop(idx) - 8 })
  }

  const goToDestination = useCallback(async (dest: unknown): Promise<void> => {
    const d = docRef.current
    if (!d || dest == null) return
    const explicit = typeof dest === 'string' ? await d.getDestination(dest).catch(() => null) : dest
    if (!Array.isArray(explicit)) return
    const target = explicit[0]
    let pageIndex = -1
    if (target && typeof target === 'object') pageIndex = await d.getPageIndex(target as never).catch(() => -1)
    else if (Number.isInteger(target)) pageIndex = target as number
    if (pageIndex < 0 || pageIndex >= d.numPages) return
    const p = await d.getPage(pageIndex + 1)
    const vp = p.getViewport({ scale: scaleRef.current })
    const mode = (explicit[1] as { name?: string } | undefined)?.name
    let x: number | null = null
    let y: number | null = null
    if (mode === 'XYZ') {
      x = explicit[2] as number | null
      y = explicit[3] as number | null
    } else if (mode === 'FitH' || mode === 'FitBH') y = explicit[2] as number | null
    else if (mode === 'FitV' || mode === 'FitBV') x = explicit[2] as number | null
    else if (mode === 'FitR') {
      x = explicit[2] as number
      y = explicit[5] as number
    }
    const [vx, vy] = vp.convertToViewportPoint(x ?? 0, y ?? vp.viewBox[3])
    pushHistory()
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: pageTop(pageIndex) + (y != null ? vy : 0) - 8, left: x != null ? Math.max(0, vx - 20) : el.scrollLeft })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Minimal link service for pdf.js' AnnotationLayer.
  const linkService = useRef<Record<string, unknown>>({})
  linkService.current.externalLinkEnabled = true
  linkService.current.isInPresentationMode = false
  linkService.current.eventBus = undefined
  linkService.current.addLinkAttributes = (link: HTMLAnchorElement, url: string) => {
    link.href = SAFE_URL.test(url) ? url : '#'
    link.title = url
    link.rel = 'noopener noreferrer nofollow'
    link.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (SAFE_URL.test(url)) void api.shell.openExternal(url)
      return false
    }
  }
  linkService.current.getDestinationHash = () => '#'
  linkService.current.getAnchorUrl = (h: string) => '#' + h
  linkService.current.goToDestination = (dest: unknown) => goToDestination(dest)
  linkService.current.goToPage = (n: number) => gotoPage(n, true)
  linkService.current.executeNamedAction = (action: string) => {
    if (action === 'NextPage') gotoPage(page + 1)
    else if (action === 'PrevPage') gotoPage(page - 1)
    else if (action === 'FirstPage') gotoPage(1, true)
    else if (action === 'LastPage') gotoPage(sizes.length, true)
    else if (action === 'GoBack') goBack()
  }
  linkService.current.executeSetOCGState = () => undefined
  linkService.current.getAttachmentContent = async () => null
  Object.defineProperty(linkService.current, 'pagesCount', { get: () => docRef.current?.numPages ?? 0, configurable: true })
  Object.defineProperty(linkService.current, 'page', { get: () => page, set: (n: number) => gotoPage(n), configurable: true })
  Object.defineProperty(linkService.current, 'rotation', { get: () => 0, set: () => undefined, configurable: true })

  // ---------------------------------------------------------------- rendering
  const renderPage = useCallback(
    async (i: number) => {
      const d = docRef.current
      if (!d) return
      const key = `${docKey.current}@${scale.toFixed(3)}`
      if (rendered.current.get(i) === key) return
      rendered.current.set(i, key)
      const holder = pageRefs.current[i - 1]
      if (!holder) return
      const stale = (): boolean => rendered.current.get(i) !== key || docRef.current !== d
      try {
        const p = await d.getPage(i)
        const dpr = window.devicePixelRatio || 1
        const vpCss = p.getViewport({ scale })
        const vp = p.getViewport({ scale: scale * dpr })
        const canvas = document.createElement('canvas')
        canvas.width = Math.floor(vp.width)
        canvas.height = Math.floor(vp.height)
        await p.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: vp }).promise
        if (stale()) return
        // Swap only when the new bitmap is ready: no flicker on rebuild.
        holder.querySelector('canvas')?.remove()
        holder.prepend(canvas)

        textLayers.current.get(i)?.cancel()
        const textDiv = document.createElement('div')
        textDiv.className = 'textLayer'
        const tl = new TextLayer({ textContentSource: p.streamTextContent(), container: textDiv, viewport: vpCss })
        await tl.render()
        if (stale()) return
        holder.querySelector('.textLayer')?.remove()
        holder.querySelector('.annotationLayer')?.remove()
        canvas.after(textDiv)
        textLayers.current.set(i, tl)

        const annots = await p.getAnnotations({ intent: 'display' })
        if (stale()) return
        if (annots.length) {
          const annDiv = document.createElement('div')
          annDiv.className = 'annotationLayer'
          textDiv.after(annDiv)
          const avp = vpCss.clone({ dontFlip: true })
          const layer = new AnnotationLayer({
            div: annDiv,
            page: p,
            viewport: avp,
            linkService: linkService.current,
            annotationStorage: d.annotationStorage,
            accessibilityManager: null,
            annotationCanvasMap: null,
            annotationEditorUIManager: null,
            structTreeLayer: null,
            commentManager: null
          })
          await layer.render({
            annotations: annots,
            viewport: avp,
            div: annDiv,
            page: p,
            linkService: linkService.current,
            annotationStorage: d.annotationStorage,
            renderForms: true,
            enableScripting: false,
            imageResourcesPath: ''
          } as never)
        }
        setLayerTick((t) => t + 1)
      } catch {
        if (rendered.current.get(i) === key) rendered.current.delete(i)
      }
    },
    [doc, scale] // eslint-disable-line react-hooks/exhaustive-deps
  )

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !doc) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) void renderPage(Number((en.target as HTMLElement).dataset.page))
        }
      },
      { root: el, rootMargin: '600px 0px' }
    )
    pageRefs.current.forEach((p) => p && io.observe(p))
    return () => io.disconnect()
  }, [doc, renderPage, sizes])

  // ---------------------------------------------------------------- remembered view
  const viewPath = useRef<string | null>(null)
  const viewReady = useRef(false)
  const reportView = (): void => {
    const el = scrollRef.current
    if (!props.remember || !path || !viewReady.current || !el || !sizes.length) return
    let i = 0
    while (i < sizes.length - 1 && pageTop(i + 1) <= el.scrollTop) i++
    const h = pageRefs.current[i]?.offsetHeight || 1
    const offset = Math.max(0, Math.min(1, (el.scrollTop - pageTop(i)) / h))
    saveProjectView({ pdf: { [path]: { zoom, page: i + 1, offset: Math.round(offset * 1000) / 1000 } } })
  }
  // A newly opened PDF gets its saved zoom and position back, once.
  useEffect(() => {
    if (!doc || !path || viewPath.current === path) return
    viewPath.current = path
    viewReady.current = false
    const root = getState().projectRoot
    const v = props.remember && root ? getState().settings.projects[root]?.pdf?.[path] : undefined
    if (!v) {
      viewReady.current = true
      return
    }
    setZoom(v.zoom)
    const t = setTimeout(() => {
      const el = scrollRef.current
      const holder = pageRefs.current[Math.min(v.page, sizes.length) - 1]
      if (el && holder) el.scrollTop = pageTop(Math.min(v.page, sizes.length) - 1) + v.offset * holder.offsetHeight
      viewReady.current = true
    }, 120)
    return () => clearTimeout(t)
  }, [doc, path]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => reportView(), [zoom]) // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = (): void => {
    reportView()
    const el = scrollRef.current
    if (!el) return
    const mid = el.scrollTop + el.clientHeight / 3
    let acc = 14
    for (let i = 0; i < sizes.length; i++) {
      acc += sizes[i].h * scale + 12
      if (acc > mid) {
        if (page !== i + 1) {
          setPage(i + 1)
          setPageInput(String(i + 1))
          onPage?.(i + 1, sizes.length)
        }
        break
      }
    }
  }

  useImperativeHandle(ref, () => ({
    scrollToPoint(pg: number, y: number) {
      const el = scrollRef.current
      if (!el) return
      el.scrollTo({ top: pageTop(pg - 1) + y * scaleRef.current - el.clientHeight / 3, behavior: 'smooth' })
    }
  }))

  // Forward-search highlight scroll.
  useEffect(() => {
    if (!marks || !doc || !marks.rects[0]) return
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: pageTop(marks.page - 1) + marks.rects[0].y * scale - el.clientHeight / 3, behavior: 'smooth' })
  }, [marks, doc]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- find
  const itemsOf = async (i: number): Promise<string[]> => {
    const c = textCache.current.get(i)
    if (c) return c
    const d = docRef.current
    if (!d) return []
    const tc = await (await d.getPage(i)).getTextContent()
    const items = tc.items.filter((it) => 'str' in it).map((it) => (it as { str: string }).str)
    textCache.current.set(i, items)
    return items
  }

  useEffect(() => {
    if (!findOpen || !doc) return
    const q = query.trim().toLowerCase()
    if (!q) {
      setHits([])
      return
    }
    let cancelled = false
    const t = setTimeout(async () => {
      const out: Hit[] = []
      for (let i = 1; i <= doc.numPages && out.length < 2000; i++) {
        const items = await itemsOf(i)
        if (cancelled) return
        // Concatenate items; record where each starts.
        let s = ''
        const starts: number[] = []
        for (const it of items) {
          starts.push(s.length)
          s += it
        }
        const hay = s.toLowerCase()
        let from = 0
        for (;;) {
          const at = hay.indexOf(q, from)
          if (at < 0) break
          const end = at + q.length
          const parts: Hit['parts'] = []
          for (let k = 0; k < items.length; k++) {
            const a = starts[k]
            const b = a + items[k].length
            if (b <= at || a >= end) continue
            parts.push({ item: k, start: Math.max(0, at - a), end: Math.min(items[k].length, end - a) })
          }
          out.push({ page: i, parts })
          from = end
        }
      }
      if (cancelled) return
      setHits(out)
      // Start at the first hit on or after the current page.
      const first = out.findIndex((h) => h.page >= page)
      setHitIdx(first < 0 ? 0 : first)
      if (out.length) revealHit(out[first < 0 ? 0 : first])
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [query, findOpen, doc]) // eslint-disable-line react-hooks/exhaustive-deps

  const revealHit = (h: Hit): void => {
    const el = scrollRef.current
    if (!el) return
    const tl = textLayers.current.get(h.page)
    const span = tl?.textDivs[h.parts[0]?.item]
    const holder = pageRefs.current[h.page - 1]
    if (span && holder) {
      const top = span.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
      el.scrollTo({ top: top - el.clientHeight / 3 })
    } else {
      // Not rendered yet: go to the page; the highlight appears once it renders.
      el.scrollTo({ top: pageTop(h.page - 1) - 8 })
    }
  }

  const step = (dir: 1 | -1): void => {
    if (!hits.length) return
    const n = (hitIdx + dir + hits.length) % hits.length
    setHitIdx(n)
    revealHit(hits[n])
  }

  // Highlight rectangles for hits on rendered pages.
  const hitRects = (pageNo: number): { x: number; y: number; w: number; h: number; current: boolean }[] => {
    if (!findOpen || !hits.length) return []
    const tl = textLayers.current.get(pageNo)
    const holder = pageRefs.current[pageNo - 1]
    if (!tl || !holder) return []
    const base = holder.getBoundingClientRect()
    const out: { x: number; y: number; w: number; h: number; current: boolean }[] = []
    hits.forEach((h, idx) => {
      if (h.page !== pageNo) return
      for (const part of h.parts) {
        const node = tl.textDivs[part.item]?.firstChild
        if (!node || node.nodeType !== Node.TEXT_NODE) continue
        const r = document.createRange()
        try {
          r.setStart(node, Math.min(part.start, node.textContent!.length))
          r.setEnd(node, Math.min(part.end, node.textContent!.length))
        } catch {
          continue
        }
        for (const cr of r.getClientRects()) {
          out.push({ x: cr.left - base.left, y: cr.top - base.top, w: cr.width, h: cr.height, current: idx === hitIdx })
        }
      }
    })
    return out
  }
  void layerTick

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.ctrlKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      setFindOpen(true)
      setTimeout(() => findInput.current?.select(), 0)
    } else if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault()
      goBack()
    } else if (e.key === 'Escape' && findOpen) setFindOpen(false)
  }

  const onContextMenu = (e: React.MouseEvent): void => {
    // The toolbar and find bar keep the normal menu (text fields).
    if ((e.target as HTMLElement).closest('.pdf-toolbar, .pdf-find, .pdf-outline')) return
    const pageEl = (e.target as HTMLElement).closest<HTMLElement>('.pdf-page') ?? pageRefs.current[page - 1]
    const i = Number(pageEl?.dataset.page ?? page) - 1
    const r = pageEl?.getBoundingClientRect()
    const text = window.getSelection()?.toString() ?? ''
    openMenu(e, [
      { label: 'Copy', shortcut: 'Ctrl+C', disabled: !text.trim(), action: () => void navigator.clipboard.writeText(text) },
      ...(onInverse && r ? [{ label: 'Go to source', shortcut: 'Ctrl+click', action: () => onInverse(i + 1, (e.clientX - r.left) / scale, (e.clientY - r.top) / scale) }] : []),
      { separator: true },
      { label: 'Zoom in', shortcut: 'Ctrl+wheel', action: () => zoomTo(scale * 1.15) },
      { label: 'Zoom out', shortcut: 'Ctrl+wheel', action: () => zoomTo(scale / 1.15) },
      { label: 'Fit width', checked: zoom === 'width', action: () => zoomTo('width') },
      { label: 'Fit page', checked: zoom === 'page', action: () => zoomTo('page') },
      { separator: true },
      { label: 'Save a copy…', disabled: !path, action: () => void saveCopy() }
    ])
  }
  const saveCopy = async (): Promise<void> => {
    if (!path) return
    const dest = await api.dialog.saveFile(path.replace(/\.pdf$/i, ' (copy).pdf'))
    if (!dest) return
    try {
      await api.fs.copyFile(path, dest)
      getState().toast(`Saved a copy as ${dest}`, 'success')
    } catch (err) {
      getState().toast(`Could not save a copy: ${(err as Error).message}`, 'error')
    }
  }

  const onPageClick = (e: React.MouseEvent, i: number): void => {
    if (!onInverse) return
    if (!e.ctrlKey && e.detail < 2) return
    if ((e.target as Element).closest('.annotationLayer a, .annotationLayer input, .annotationLayer select, .annotationLayer textarea')) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    onInverse(i + 1, (e.clientX - r.left) / scale, (e.clientY - r.top) / scale)
  }

  return (
    <div
      className={`pdf-col ${props.className ?? ''}`}
      style={props.style}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      onMouseUp={(e) => {
        if (e.button === 3) goBack()
      }}
    >
      <div className="pdf-toolbar">
        {outline && (
          <button className={`icon-btn small ${showOutline ? 'active' : ''}`} title="Bookmarks" aria-label="Bookmarks" onClick={() => setShowOutline(!showOutline)}>
            <BookOpen size={15} />
          </button>
        )}
        <button className="icon-btn small" title="Back (Alt+Left)" aria-label="Back (Alt+Left)" disabled={!history.length} onClick={goBack}>
          <ArrowLeft size={15} />
        </button>
        <button className="icon-btn small" title="Previous page" aria-label="Previous page" onClick={() => gotoPage(page - 1)}>
          <ChevronUp size={15} />
        </button>
        <button className="icon-btn small" title="Next page" aria-label="Next page" onClick={() => gotoPage(page + 1)}>
          <ChevronDown size={15} />
        </button>
        <input
          className="page-input"
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && gotoPage(Number(pageInput) || 1, true)}
          onBlur={() => setPageInput(String(page))}
        />
        <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>/ {sizes.length || '–'}</span>
        <span className="sep" />
        <button className="icon-btn small" title="Zoom out (Ctrl+wheel)" aria-label="Zoom out (Ctrl+wheel)" onClick={() => zoomTo(scale / 1.15)}>
          <ZoomOut size={15} />
        </button>
        <span className="zoom-label">{sizes.length ? `${Math.round(scale * 100)}%` : '–'}</span>
        <button className="icon-btn small" title="Zoom in (Ctrl+wheel)" aria-label="Zoom in (Ctrl+wheel)" onClick={() => zoomTo(scale * 1.15)}>
          <ZoomIn size={15} />
        </button>
        <button className={`icon-btn small ${zoom === 'width' ? 'active' : ''}`} title="Fit width" aria-label="Fit width" onClick={() => zoomTo('width')}>
          <MoveHorizontal size={15} />
        </button>
        <button className={`icon-btn small ${zoom === 'page' ? 'active' : ''}`} title="Fit page" aria-label="Fit page" onClick={() => zoomTo('page')}>
          <Maximize size={14} />
        </button>
        <button
          className={`icon-btn small ${findOpen ? 'active' : ''}`}
          title="Find in PDF (Ctrl+F)" aria-label="Find in PDF (Ctrl+F)"
          onClick={() => {
            setFindOpen(!findOpen)
            setTimeout(() => findInput.current?.select(), 0)
          }}
        >
          <Search size={14} />
        </button>
        <span className="grow" />
        {props.toolbarRight}
      </div>
      {findOpen && (
        <div className="pdf-find">
          <input
            ref={findInput}
            autoFocus
            placeholder="Find in PDF"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') step(e.shiftKey ? -1 : 1)
              if (e.key === 'Escape') setFindOpen(false)
            }}
          />
          <span className="pdf-find-count">{query.trim() ? (hits.length ? `${hitIdx + 1} of ${hits.length}` : 'No results') : ''}</span>
          <button className="icon-btn small" title="Previous (Shift+Enter)" aria-label="Previous (Shift+Enter)" disabled={!hits.length} onClick={() => step(-1)}>
            <ChevronUp size={14} />
          </button>
          <button className="icon-btn small" title="Next (Enter)" aria-label="Next (Enter)" disabled={!hits.length} onClick={() => step(1)}>
            <ChevronDown size={14} />
          </button>
          <button className="icon-btn small" title="Close (Esc)" aria-label="Close (Esc)" onClick={() => setFindOpen(false)}>
            <X size={14} />
          </button>
        </div>
      )}
      {props.banner}
      <div className="pdf-body">
        {showOutline && outline && (
          <div className="pdf-outline">
            <OutlineList items={outline} depth={0} onPick={(n) => (n.url ? SAFE_URL.test(n.url) && void api.shell.openExternal(n.url) : void goToDestination(n.dest))} />
          </div>
        )}
        <div ref={scrollRef} className={`pdf-scroll ${dark ? 'pdf-dark' : ''}`} onScroll={onScroll}>
          {!path && props.empty}
          {error && <div className="pdf-empty">Could not open the PDF: {error}</div>}
          {doc && (
            <div className="pdf-pages">
              {sizes.map((s, i) => (
                <div
                  key={i}
                  data-page={i + 1}
                  ref={(el) => {
                    pageRefs.current[i] = el
                  }}
                  className="pdf-page"
                  style={
                    {
                      width: s.w * scale,
                      height: s.h * scale,
                      '--scale-factor': scale,
                      '--user-unit': 1,
                      '--total-scale-factor': 'calc(var(--scale-factor) * var(--user-unit))',
                      '--scale-round-x': '1px',
                      '--scale-round-y': '1px'
                    } as CSSProperties
                  }
                  onClick={(e) => onPageClick(e, i)}
                  title={props.pageTitle}
                >
                  {marks?.page === i + 1 &&
                    marks.rects.map((r, k) => (
                      <div
                        key={`${marks.nonce}-${k}`}
                        className="pdf-mark"
                        style={{ left: r.x * scale - 2, top: r.y * scale - 2, width: r.w * scale + 4, height: r.h * scale + 4 }}
                      />
                    ))}
                  {hitRects(i + 1).map((r, k) => (
                    <div key={'h' + k} className={`pdf-hit ${r.current ? 'current' : ''}`} style={{ left: r.x, top: r.y, width: r.w, height: r.h }} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {menu}
    </div>
  )
})

function OutlineList({ items, depth, onPick }: { items: OutlineNode[]; depth: number; onPick: (n: OutlineNode) => void }): ReactNode {
  return (
    <>
      {items.map((n, i) => (
        <OutlineItem key={i} node={n} depth={depth} onPick={onPick} />
      ))}
    </>
  )
}

function OutlineItem({ node, depth, onPick }: { node: OutlineNode; depth: number; onPick: (n: OutlineNode) => void }): ReactNode {
  const [open, setOpen] = useState(depth < 1)
  const has = node.items?.length > 0
  return (
    <>
      <div className="pdf-outline-row" style={{ paddingLeft: 6 + depth * 12 }} title={node.title}>
        <span className="chev" onClick={() => has && setOpen(!open)}>
          {has ? open ? <ChevronDown size={12} /> : <ChevronDown size={12} style={{ transform: 'rotate(-90deg)' }} /> : null}
        </span>
        <span
          className="t"
          style={{ fontWeight: node.bold ? 600 : undefined, fontStyle: node.italic ? 'italic' : undefined }}
          onClick={() => onPick(node)}
        >
          {node.title}
        </span>
      </div>
      {has && open && <OutlineList items={node.items} depth={depth + 1} onPick={onPick} />}
    </>
  )
}
