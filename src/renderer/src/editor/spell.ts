// Spell check for prose in LaTeX files: the bundled Hunspell dictionaries (main/spell.ts) through the
// preload, shown as Monaco markers with quick fixes. Which words are prose comes from prose.ts and the
// completion files (see proseRules in completion.ts). Only the visible lines are checked.

import type * as Monaco from 'monaco-editor'
import { monaco } from './monaco'
import { api } from '../api'
import { getState, useStore } from '../store'
import { proseWords } from './prose'
import { proseRules } from './completion'

const OWNER = 'spell'
const ADD_CMD = 'kallos.spell.add'
const added = new Set<string>()
const checkers = new Set<() => void>()

/** Acronyms (ABC) and mixed case (LaTeX, iPhone) are not checked. */
const checkable = (w: string): boolean => !/^[A-Z]+$/.test(w) && !/[a-z][A-Z]/.test(w) && !added.has(w.toLowerCase())

export function attachSpellcheck(ed: Monaco.editor.IStandaloneCodeEditor): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let run = 0
  const check = async (): Promise<void> => {
    const mine = ++run
    const model = ed.getModel()
    if (!model) return
    const s = getState().settings
    if (!s.spellcheck || model.getLanguageId() !== 'latex') {
      monaco.editor.setModelMarkers(model, OWNER, [])
      return
    }
    const vis = ed.getVisibleRanges()
    if (!vis.length) return
    const first = vis[0].startLineNumber
    const last = vis[vis.length - 1].endLineNumber
    const from = model.getOffsetAt({ lineNumber: first, column: 1 })
    const to = model.getOffsetAt({ lineNumber: last, column: model.getLineMaxColumn(last) })
    // shortcut: rescans the text up to the visible lines each time; fine for normal chapter files.
    const words = proseWords(model.getValue(), proseRules(), from, to).filter((w) => checkable(w.word))
    const uniq = [...new Set(words.map((w) => w.word))]
    const flags = await api.spell.check(uniq)
    // A newer check (edit, scroll, setting change) has started meanwhile: its result wins.
    if (mine !== run || ed.getModel() !== model) return
    const bad = new Set(uniq.filter((_, i) => flags[i]))
    const markers = words
      .filter((w) => bad.has(w.word))
      .map((w) => {
        const a = model.getPositionAt(w.start)
        const b = model.getPositionAt(w.start + w.word.length)
        return {
          severity: monaco.MarkerSeverity.Info,
          message: `"${w.word}" is not in the ${s.spellLang} dictionary`,
          source: 'Spelling',
          startLineNumber: a.lineNumber,
          startColumn: a.column,
          endLineNumber: b.lineNumber,
          endColumn: b.column
        }
      })
    monaco.editor.setModelMarkers(model, OWNER, markers)
  }
  const soon = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void check(), 300)
  }
  checkers.add(soon)
  ed.onDidChangeModelContent(soon)
  ed.onDidScrollChange(soon)
  ed.onDidChangeModel(soon)
  useStore.subscribe((st, prev) => {
    if (st.settings.spellcheck !== prev.settings.spellcheck || st.settings.spellLang !== prev.settings.spellLang) soon()
  })
  ed.onDidDispose(() => checkers.delete(soon))
}

let registered = false
/** Quick fixes on spelling markers: suggestions and "Add to dictionary". */
export function registerSpellActions(): void {
  if (registered) return
  registered = true
  monaco.editor.registerCommand(ADD_CMD, (_acc, word: string) => {
    added.add(word.toLowerCase())
    void api.spell.add(word)
    checkers.forEach((c) => c())
  })
  monaco.languages.registerCodeActionProvider('latex', {
    async provideCodeActions(model, _range, context) {
      const actions: Monaco.languages.CodeAction[] = []
      for (const m of context.markers.filter((x) => x.source === 'Spelling')) {
        const word = model.getValueInRange(m)
        const suggestions = await api.spell.suggest(word)
        suggestions.slice(0, 5).forEach((s, i) =>
          actions.push({
            title: `Change to "${s}"`,
            kind: 'quickfix',
            diagnostics: [m],
            isPreferred: i === 0,
            edit: { edits: [{ resource: model.uri, textEdit: { range: m, text: s }, versionId: model.getVersionId() }] }
          })
        )
        actions.push({ title: `Add "${word}" to the dictionary`, kind: 'quickfix', diagnostics: [m], command: { id: ADD_CMD, title: 'Add to dictionary', arguments: [word] } })
      }
      return { actions, dispose: () => undefined }
    }
  })
}
