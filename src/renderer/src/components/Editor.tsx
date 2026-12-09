import { useEffect, useRef, type ReactNode } from 'react'
import { ensureModel, getEntry, onContentChange, setViewState } from '../editor/models'
import { monaco } from '../editor/monaco'
import { compileProject, forwardSync, openFile, registerEditorBridge, saveActive, saveEverything, updateSettings } from '../project'
import { isPreviewSource, livePreviewOn, livePreviewWait } from '../livePreview'
import { getState, useStore } from '../store'
import { dirname, extname, join, samePath } from '../util/paths'
import { api } from '../api'
import { canEdit, collabUndo } from '../collab/session'
import { dollarAction } from '../editor/dollar'
import { attachMathBubble } from '../editor/mathBubble'
import { attachSpellcheck, registerSpellActions } from '../editor/spell'
import { reindentLatex } from '../util/reindent'
import { showInsertGrid } from './InsertGrid'

let editorInstance: monaco.editor.IStandaloneCodeEditor | null = null
let bubbleRefresh: (() => void) | null = null

/** Turn the live math preview bubble on or off (Ctrl+Alt+M, View menu, Settings › Editor). */
export function toggleMathPreview(): void {
  const on = !getState().settings.mathPreview
  void updateSettings({ mathPreview: on }).then(() => bubbleRefresh?.())
  getState().toast(on ? 'Live math preview on (Ctrl+Alt+M to turn off).' : 'Live math preview off (Ctrl+Alt+M to turn on).')
}

export function runEditorAction(id: string): void {
  const ed = editorInstance
  if (!ed) return
  ed.focus()
  if (id === 'undo' || id === 'redo') {
    if (!collabUndo(ed.getModel(), id)) ed.trigger('menu', id, null)
  }
  else void ed.getAction(id)?.run()
}

export function getEditor(): monaco.editor.IStandaloneCodeEditor | null {
  return editorInstance
}

/** Insert text at the cursor of the open .tex file (menus: \ref, \cite). */
export function insertAtCursor(text: string): void {
  const ed = editorInstance
  const sel = ed?.getSelection()
  if (!ed || !ed.getModel() || !sel || getState().tabs.find((t) => samePath(t.path, getState().activeTab))?.kind !== 'text')
    return getState().toast('Open a text file to insert this.')
  ed.executeEdits('menu-insert', [{ range: sel, text, forceMoveMarkers: true }])
  ed.focus()
}

function autoCloseEnvironment(ed: monaco.editor.IStandaloneCodeEditor, e: monaco.editor.IModelContentChangedEvent): void {
  if (e.isUndoing || e.isRedoing || e.changes.length !== 1) return
  const ch = e.changes[0]
  if (!/^\r?\n[ \t]*$/.test(ch.text)) return
  const model = ed.getModel()
  if (!model) return
  const lineNo = ch.range.startLineNumber
  const line = model.getLineContent(lineNo)
  const m = /^(\s*)\\begin\{([^}]+)\}(?:\[[^\]]*\]|\{[^}]*\})*\s*$/.exec(line)
  if (!m || m[2] === 'document') return
  const env = m[2]
  const text = model.getValue()
  const begins = (text.match(new RegExp(`\\\\begin\\{${env.replace(/\*/g, '\\*')}\\}`, 'g')) ?? []).length
  const ends = (text.match(new RegExp(`\\\\end\\{${env.replace(/\*/g, '\\*')}\\}`, 'g')) ?? []).length
  if (ends >= begins) return
  const indent = m[1]
  setTimeout(() => {
    const pos = ed.getPosition()
    if (!pos) return
    const curLine = model.getLineContent(pos.lineNumber)
    const inner = curLine.length ? curLine : indent + '\t'
    ed.executeEdits('auto-end', [
      {
        range: new monaco.Range(pos.lineNumber, 1, pos.lineNumber, curLine.length + 1),
        text: `${inner}\n${indent}\\end{${env}}`
      }
    ])
    ed.setPosition({ lineNumber: pos.lineNumber, column: inner.length + 1 })
  }, 0)
}

/** Re-indent the selected lines, or the whole file; one undo step, only changed lines are touched. */
function fixIndentation(ed: monaco.editor.ICodeEditor): void {
  const model = ed.getModel()
  const sel = ed.getSelection()
  if (!model || !sel || ed.getOption(monaco.editor.EditorOption.readOnly)) return
  const o = model.getOptions()
  // The whole file is measured so a selection starts at its true depth.
  const lines = reindentLatex(model.getValue(), o.insertSpaces ? ' '.repeat(o.indentSize) : '\t')
  const [from, to] = sel.isEmpty() ? [1, model.getLineCount()] : [sel.startLineNumber, sel.endLineNumber]
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = []
  for (let n = from; n <= to; n++) {
    const now = model.getLineContent(n)
    if (lines[n - 1] !== undefined && lines[n - 1] !== now) edits.push({ range: new monaco.Range(n, 1, n, now.length + 1), text: lines[n - 1] })
  }
  if (!edits.length) return
  ed.pushUndoStop()
  ed.executeEdits('fix-indentation', edits)
  ed.pushUndoStop()
}

async function openLinkTarget(raw: string, cmd: string): Promise<void> {
  const st = getState()
  const from = st.activeTab ? dirname(st.activeTab) : st.projectRoot
  const roots = [st.rootFile ? dirname(st.rootFile) : null, from, st.projectRoot].filter(Boolean) as string[]
  const exts = cmd === 'includegraphics' ? ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps'] : cmd.startsWith('bib') || cmd === 'addbibresource' ? ['', '.bib'] : ['', '.tex']
  for (const r of roots) {
    for (const ext of exts) {
      const p = join(r, raw + (extname(raw) && ext === '' ? '' : ext))
      if (await api.fs.exists(p)) {
        await openFile(p)
        return
      }
    }
  }
  st.toast(`File not found: ${raw}`, 'error')
}

export function Editor(): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  // Only text tabs use the code editor; viewer tabs (images, PDFs) are drawn by FileViewer.
  const activeTab = useStore((s) => {
    const t = s.tabs.find((x) => samePath(x.path, s.activeTab))
    return t && t.kind === 'text' ? t.path : null
  })
  const settings = useStore((s) => s.settings)
  const collaborating = useStore((s) => !!s.collab)
  const livePreview = useStore((s) => livePreviewOn(s.settings.livePreview, s.collab))
  const current = useRef<string | null>(null)

  useEffect(() => {
    if (!host.current) return
    const s = getState().settings
    const ed = monaco.editor.create(host.current, {
      model: null,
      theme: s.theme === 'dark' ? 'texide-dark' : 'texide-light',
      fontSize: s.editorFontSize,
      fontFamily: s.editorFontFamily,
      fontLigatures: false,
      wordWrap: s.wordWrap ? 'on' : 'off',
      minimap: { enabled: s.minimap },
      automaticLayout: true,
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      cursorBlinking: 'smooth',
      renderWhitespace: s.renderWhitespace,
      bracketPairColorization: { enabled: s.bracketColors },
      guides: { bracketPairs: 'active', indentation: true },
      stickyScroll: { enabled: s.stickyScroll },
      quickSuggestions: { other: true, comments: false, strings: false },
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: 'off',
      suggest: { showWords: false, preview: true, snippetsPreventQuickSuggestions: false, localityBonus: true },
      // Enter accepts a suggestion only when it changes the text; otherwise it is a new line.
      acceptSuggestionOnEnter: 'smart',
      autoIndent: 'full',
      lineHeight: s.editorLineHeight || 0,
      cursorStyle: s.cursorStyle,
      lineNumbers: s.lineNumbers,
      tabSize: s.tabSize || 2,
      insertSpaces: true,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
      padding: { top: 8 },
      scrollBeyondLastLine: true,
      fixedOverflowWidgets: true,
      links: true
    })
    editorInstance = ed
    ;(window as unknown as { __texideEditor?: monaco.editor.ICodeEditor }).__texideEditor = ed
    // Shared files undo only your own edits (Yjs); others use Monaco's undo stack.
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ, () => {
      if (!collabUndo(ed.getModel(), 'undo')) ed.trigger('keyboard', 'undo', null)
    })
    for (const kb of [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ]) {
      ed.addCommand(kb, () => {
        if (!collabUndo(ed.getModel(), 'redo')) ed.trigger('keyboard', 'redo', null)
      })
    }

    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveActive())
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS, () => void saveEverything())
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => void compileProject())
    ed.addCommand(monaco.KeyCode.F5, () => void compileProject())
    ed.addAction({
      id: 'texide.forwardSync',
      label: 'Show in PDF',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyJ],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 0,
      run: (e) => {
        const p = e.getPosition()
        if (p) void forwardSync(undefined, p.lineNumber, p.column)
      }
    })
    const aiKey = ed.createContextKey('texideAi', getState().settings.aiEnabled)
    useStore.subscribe((s) => aiKey.set(s.settings.aiEnabled))
    ed.addAction({
      id: 'texide.askAI',
      label: 'Ask AI about selection',
      precondition: 'texideAi',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1,
      run: (e) => {
        const sel = e.getSelection()
        const text = sel ? e.getModel()?.getValueInRange(sel) : ''
        useStore.setState({ showAgent: true })
        window.dispatchEvent(new CustomEvent('texide:ask', { detail: text }))
      }
    })
    ed.addAction({
      id: 'kallos.fixIndentation',
      label: 'Fix indentation',
      keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 0,
      run: (e) => fixIndentation(e)
    })
    ed.addAction({
      id: 'kallos.toggleComment',
      label: 'Toggle comment',
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1,
      run: (e) => e.trigger('contextmenu', 'editor.action.commentLine', null)
    })
    ed.addAction({
      id: 'kallos.insertGrid',
      label: 'Insert table or matrix…',
      contextMenuGroupId: '2_insert',
      contextMenuOrder: 0,
      run: () => showInsertGrid()
    })
    ed.addAction({
      id: 'kallos.insertCitation',
      label: 'Insert citation…',
      contextMenuGroupId: '2_insert',
      contextMenuOrder: 1,
      run: () => {
        useStore.setState({ showSidebar: true, sidebarView: 'references' })
        setTimeout(() => window.dispatchEvent(new Event('kallos:focus-references')), 30)
      }
    })
    ed.addAction({
      id: 'texide.wrapBold',
      label: 'Bold',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB],
      run: (e) => wrapSelection(e, '\\textbf{', '}')
    })
    ed.addAction({
      id: 'texide.wrapItalic',
      label: 'Italic',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI],
      run: (e) => wrapSelection(e, '\\emph{', '}')
    })

    const linkOpener = monaco.editor.registerLinkOpener({
      async open(resource) {
        if (resource.scheme !== 'texide-open') return false
        const raw = decodeURIComponent(resource.path)
        const cmd = new URLSearchParams(resource.query).get('cmd') ?? 'input'
        await openLinkTarget(raw, cmd)
        return true
      }
    })

    ed.onDidChangeCursorPosition((e) => {
      useStore.setState({ cursor: { line: e.position.lineNumber, column: e.position.column } })
    })
    ed.onDidChangeModelContent((e) => autoCloseEnvironment(ed, e))
    // Live math preview bubble (Ctrl+Alt+M toggles it).
    const bubble = attachMathBubble(ed)
    bubbleRefresh = bubble.refresh
    registerSpellActions()
    attachSpellcheck(ed)
    ed.addAction({
      id: 'kallos.toggleMathPreview',
      label: 'Toggle live math preview',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
      run: () => toggleMathPreview()
    })
    // "$" pairs only when it starts inline math; when a formula is open it closes it (or steps over the closing "$").
    ed.onKeyDown((e) => {
      if (e.browserEvent.key !== '$' || e.metaKey || (e.ctrlKey && !e.altKey)) return
      const model = ed.getModel()
      const sels = ed.getSelections()
      if (!model || !sels || sels.length !== 1 || !sels[0].isEmpty() || ed.getOption(monaco.editor.EditorOption.readOnly)) return
      const pos = sels[0].getPosition()
      const line = model.getLineContent(pos.lineNumber)
      const before = model.getValueInRange({ startLineNumber: Math.max(1, pos.lineNumber - 200), startColumn: 1, endLineNumber: pos.lineNumber, endColumn: pos.column })
      const act = dollarAction(before, line.slice(0, pos.column - 1), line[pos.column - 1] ?? '')
      if (act.kind === 'default') return
      e.preventDefault()
      e.stopPropagation()
      if (act.kind === 'skip') ed.setPosition({ lineNumber: pos.lineNumber, column: pos.column + 1 })
      else {
        ed.executeEdits('dollar', [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: '$$' }])
        ed.setPosition({ lineNumber: pos.lineNumber, column: pos.column + 1 })
      }
    })

    const flash = ed.createDecorationsCollection()
    let flashTimer: ReturnType<typeof setTimeout> | undefined
    registerEditorBridge(
      (path, line, column) => {
        if (!samePath(current.current, path)) return
        ed.revealLineInCenter(line)
        ed.setPosition({ lineNumber: line, column: column ?? 1 })
        ed.focus()
        // A short highlight so the eye finds the line after a jump (PDF inverse search, Problems, outline).
        flash.clear()
        flash.set([{ range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: 'line-flash' } }])
        clearTimeout(flashTimer)
        flashTimer = setTimeout(() => flash.clear(), 1500)
      },
      () => ed.focus()
    )

    return () => {
      bubble.dispose()
      linkOpener.dispose()
      ed.dispose()
      editorInstance = null
    }
  }, [])

  // Switch models when the active tab changes.
  useEffect(() => {
    const ed = editorInstance
    if (!ed) return
    const prev = current.current
    if (prev && getEntry(prev)) setViewState(prev, ed.saveViewState())
    current.current = activeTab
    if (!activeTab) {
      ed.setModel(null)
      return
    }
    void ensureModel(activeTab).then((model) => {
      if (current.current !== activeTab) return
      ed.setModel(model)
      const vs = getEntry(activeTab)?.viewState
      if (vs) ed.restoreViewState(vs)
      ed.focus()
    })
  }, [activeTab])

  // Read-only while a shared file is syncing, offline, or when you only have view access.
  const collabTick = useStore((s) => s.collabTick)
  const collabGuest = useStore((s) => s.collabGuest)
  useEffect(() => {
    const ro = !canEdit(activeTab)
    const g = collabGuest
    const why =
      g && g.me?.access !== 'write'
        ? `Read-only: ${g.ownerName ?? 'the owner'} gave you view access.`
        : g && g.phase !== 'connected'
          ? `Read-only until ${g.ownerName ?? 'the owner'} is back online.`
          : 'Loading the shared file…'
    editorInstance?.updateOptions({ readOnly: ro, readOnlyMessage: { value: why } })
  }, [activeTab, collabTick, collabGuest])

  // Settings that affect the editor.
  useEffect(() => {
    editorInstance?.updateOptions({
      fontSize: settings.editorFontSize,
      fontFamily: settings.editorFontFamily,
      wordWrap: settings.wordWrap ? 'on' : 'off',
      minimap: { enabled: settings.minimap }
    })
  }, [settings.editorFontSize, settings.editorFontFamily, settings.wordWrap, settings.minimap])

  // Live preview: compile shortly after typing stops.
  useEffect(() => {
    if (!livePreview) return
    let t: ReturnType<typeof setTimeout> | null = null
    let first = 0
    const off = onContentChange((p) => {
      if (!isPreviewSource(p)) return
      if (t) clearTimeout(t)
      else first = Date.now()
      t = setTimeout(
        () => {
          t = null
          void compileProject({ quick: true })
        },
        livePreviewWait(settings.livePreviewDelayMs, Date.now() - first, collaborating)
      )
    })
    return () => {
      off()
      if (t) clearTimeout(t)
    }
  }, [livePreview, collaborating, settings.livePreviewDelayMs])

  return <div ref={host} className="editor-host" style={{ display: activeTab ? 'block' : 'none' }} />
}

function wrapSelection(ed: monaco.editor.ICodeEditor, before: string, after: string): void {
  const sel = ed.getSelection()
  const model = ed.getModel()
  if (!sel || !model) return
  const text = model.getValueInRange(sel)
  ed.executeEdits('wrap', [{ range: sel, text: before + text + after }])
  if (!text) ed.setPosition({ lineNumber: sel.startLineNumber, column: sel.startColumn + before.length })
}
