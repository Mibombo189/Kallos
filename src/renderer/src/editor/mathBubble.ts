// Live math preview: a bubble next to the cursor that renders the formula you
// are typing (KaTeX), resizing with it. Toggle: Ctrl+Alt+M or Settings › Editor.

import katex from 'katex'
import 'katex/dist/katex.min.css'
import { getState } from '../store'
import { getOpenText } from './models'
import { monaco } from './monaco'
import { katexMacros, katexSource, mathAt, type MathRegion } from './mathRegion'

const ID = 'kallos.mathPreview'

export function attachMathBubble(ed: monaco.editor.ICodeEditor): monaco.IDisposable & { refresh(): void } {
  const dom = document.createElement('div')
  dom.className = 'math-bubble'
  const inner = document.createElement('div')
  inner.className = 'math-bubble-body'
  const note = document.createElement('div')
  note.className = 'math-bubble-note'
  dom.append(inner, note)

  let position: monaco.IPosition | null = null
  let shown = false
  let lastGood: { start: number; html: string } | null = null
  let dismissedAt: number | null = null // region start the user dismissed with Escape
  let timer: ReturnType<typeof setTimeout> | null = null
  let macros: Record<string, string> = {}
  let macrosFor = -1

  const widget: monaco.editor.IContentWidget = {
    allowEditorOverflow: true,
    suppressMouseDown: true,
    getId: () => ID,
    getDomNode: () => dom,
    getPosition: () =>
      position
        ? {
            position,
            // Above the line, so it never covers the completion list (which opens below).
            preference: [monaco.editor.ContentWidgetPositionPreference.ABOVE, monaco.editor.ContentWidgetPositionPreference.BELOW]
          }
        : null
  }

  const hide = (): void => {
    if (!shown) return
    shown = false
    dom.classList.remove('visible')
    ed.removeContentWidget(widget)
  }

  const refreshMacros = (): void => {
    const v = getState().outlineVersion
    if (v === macrosFor) return
    macrosFor = v
    const st = getState()
    const texts = [st.rootFile && getOpenText(st.rootFile), ed.getModel()?.getValue()].filter(Boolean) as string[]
    macros = {}
    for (const t of texts) Object.assign(macros, katexMacros(t))
  }

  const render = (r: MathRegion): void => {
    refreshMacros()
    const src = katexSource(r)
    if (!src.trim()) {
      inner.innerHTML = '<span class="math-bubble-empty">Type a formula…</span>'
      note.textContent = ''
      dom.classList.remove('stale')
      return
    }
    try {
      const html = katex.renderToString(src, { displayMode: r.display, throwOnError: true, strict: 'ignore', trust: false, macros: { ...macros }, output: 'html' })
      inner.innerHTML = html
      note.textContent = ''
      dom.classList.remove('stale')
      lastGood = { start: r.start, html }
    } catch (e) {
      // Half-typed formula: keep the last good rendering, dimmed.
      if (lastGood && lastGood.start === r.start) inner.innerHTML = lastGood.html
      else inner.textContent = src
      dom.classList.add('stale')
      note.textContent = String((e as Error).message ?? e)
        .replace(/^KaTeX parse error:\s*/, '')
        .slice(0, 120)
    }
  }

  const update = (): void => {
    timer = null
    const model = ed.getModel()
    const pos = ed.getPosition()
    const sel = ed.getSelection()
    if (!getState().settings.mathPreview || !model || !pos || !ed.hasTextFocus() || (sel && !sel.isEmpty()) || model.getLanguageId() !== 'latex') return hide()
    const r = mathAt(model.getValue(), model.getOffsetAt(pos))
    if (!r || r.start === dismissedAt) return hide()
    dismissedAt = null
    render(r)
    position = pos
    if (!shown) {
      shown = true
      ed.addContentWidget(widget)
      requestAnimationFrame(() => dom.classList.add('visible'))
    } else ed.layoutContentWidget(widget)
  }

  const schedule = (): void => {
    if (timer) return
    timer = setTimeout(update, 40)
  }

  const subs = [
    ed.onDidChangeCursorPosition(schedule),
    ed.onDidChangeModelContent(schedule),
    ed.onDidFocusEditorText(schedule),
    ed.onDidBlurEditorText(() => setTimeout(() => !ed.hasTextFocus() && hide(), 100)),
    ed.onDidChangeModel(() => {
      lastGood = null
      hide()
    }),
    ed.onKeyDown((e) => {
      if (e.keyCode === monaco.KeyCode.Escape && shown) {
        const model = ed.getModel()
        const pos = ed.getPosition()
        if (model && pos) dismissedAt = mathAt(model.getValue(), model.getOffsetAt(pos))?.start ?? null
        hide()
      }
    })
  ]
  return {
    refresh: schedule,
    dispose: () => {
      subs.forEach((s) => s.dispose())
      hide()
    }
  }
}
