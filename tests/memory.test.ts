// AI memory: error normalization, journal matching, fix recording, LRU cap, prompt budgets, notes edits.
import {
  addEntries,
  applyNotesOp,
  clipNotes,
  diffHunks,
  findFixes,
  fixesFromCompile,
  formatPastFixes,
  memoryBudget,
  normalizeError,
  type CompileFacts,
  type FixEntry,
  type PendingError
} from '../src/shared/memory'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

const BS = '\\'

function pend(message: string, file: string, line: number, context = '', source: string | null = null): PendingError {
  const n = normalizeError(message, context)
  return { message, key: n.key, command: n.command, source, file, line, context }
}

let ids = 0
function entry(message: string, context: string, before: string, after: string, extra: Partial<FixEntry> = {}): FixEntry {
  const n = normalizeError(message, context)
  return {
    id: `e${ids++}`,
    createdAt: 1000,
    errorMessage: message,
    normalizedError: n.key,
    command: n.command,
    source: null,
    errorContext: context,
    file: 'main.tex',
    before,
    after,
    fixedBy: 'user',
    engine: 'pdflatex',
    packages: [],
    uses: 0,
    lastUsed: 0,
    ...extra
  }
}

function facts(over: Partial<CompileFacts>): CompileFacts {
  let n = 0
  return { pending: [], errors: [], fatal: false, before: {}, now: {}, aiTouched: new Set(), engine: 'pdflatex', packages: ['amsmath'], time: 5000, newId: () => `n${n++}`, ...over }
}

export default async function run(): Promise<number> {
  // ---- normalization
  const undef1 = normalizeError('Undefined control sequence.', `l.5 ${BS}undefinedmacro`)
  const undef2 = normalizeError('Undefined control sequence.', `l.212 Some text ${BS}undefinedmacro`)
  check('same error on other lines: same key', undef1.key === undef2.key && undef1.key === 'undefined control sequence', [undef1, undef2])
  check('the command is kept apart', undef1.command === BS + 'undefinedmacro', undef1)
  const nf1 = normalizeError("LaTeX Error: File `C:/Users/a/proj/fancy.sty' not found.")
  const nf2 = normalizeError("LaTeX Error: File `./sub/fancy.sty' not found.")
  check('paths and names stripped from the key', nf1.key === nf2.key && !/fancy|users/.test(nf1.key), [nf1.key, nf2.key])
  check('quoted name becomes the identifier', nf1.command === 'C:/Users/a/proj/fancy.sty' && nf2.command === './sub/fancy.sty', [nf1.command, nf2.command])
  const env1 = normalizeError(`LaTeX Error: ${BS}begin{itemize} on input line 12 ended by ${BS}end{document}.`)
  const env2 = normalizeError(`LaTeX Error: ${BS}begin{enumerate} on input line 99 ended by ${BS}end{proof}.`)
  check('environment names and line numbers stripped', env1.key === env2.key, [env1.key, env2.key])
  check('key is lower-case', normalizeError('Missing $ inserted.').key === 'missing $ inserted')

  // ---- matching and scoring
  const journal = [
    entry('Missing $ inserted.', 'l.4 x^', 'x^2', '$x^2$'),
    entry('Undefined control sequence.', `l.5 ${BS}undefinedmacro`, `Text ${BS}undefinedmacro here`, `${BS}newcommand{${BS}undefinedmacro}{X}\nText ${BS}undefinedmacro here`),
    entry('Undefined control sequence.', `l.9 ${BS}othermacro`, `${BS}othermacro`, `${BS}usepackage{other}`),
    entry("LaTeX Error: Environment proof undefined.", '', `${BS}begin{proof}`, `${BS}usepackage{amsthm}`)
  ]
  const q = pend('Undefined control sequence.', 'chapter.tex', 30, `l.30 ${BS}undefinedmacro`)
  const hits = findFixes(journal, q)
  check('same command ranks first', hits[0]?.id === journal[1].id && hits.length === 2, hits.map((h) => h.id))
  const unrelated = findFixes(journal, pend('Paragraph ended before \\@caption was complete.', 'main.tex', 3))
  check('unrelated error gets no match', unrelated.length === 0, unrelated.map((h) => h.normalizedError))
  const envHit = findFixes(journal, pend('LaTeX Error: Environment lemma undefined.', 'main.tex', 3))
  check('same error about another name matches', envHit[0]?.id === journal[3].id, envHit.map((h) => h.id))

  // ---- diff
  const h = diffHunks('a\nb\nc\nd\ne', 'a\nb\nX\nd\ne')
  check('one-line change gives one hunk with context', h.length === 1 && h[0].before === 'b\nc\nd' && h[0].after === 'b\nX\nd' && h[0].start === 2, h)
  const far = diffHunks(['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('\n'), ['X', '2', '3', '4', '5', '6', '7', '8', 'Y'].join('\n'))
  check('distant changes give separate hunks', far.length === 2, far)
  const big = diffHunks('a', Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n'))
  check('huge change is left out', big.length === 0, big.length)

  // ---- recording
  const src = `${BS}documentclass{article}\n${BS}begin{document}\nHello ${BS}undefinedmacro.\n${BS}end{document}\n`
  const fixed = src.replace(`${BS}undefinedmacro`, 'world')
  const err = pend('Undefined control sequence.', 'main.tex', 3, `l.3 Hello ${BS}undefinedmacro`)
  const rec = fixesFromCompile(facts({ pending: [err], errors: [], before: { 'main.tex': src }, now: { 'main.tex': fixed } }))
  check('error then success records exactly one entry', rec.length === 1, rec)
  check('entry holds the snippet, not the file', rec[0]?.before.includes(BS + 'undefinedmacro') && rec[0]?.after.includes('world') && !rec[0]?.before.includes('documentclass'), rec[0])
  check('entry fields', rec[0]?.fixedBy === 'user' && rec[0]?.file === 'main.tex' && rec[0]?.command === BS + 'undefinedmacro' && rec[0]?.uses === 0 && rec[0]?.packages[0] === 'amsmath', rec[0])
  const byAi = fixesFromCompile(facts({ pending: [err], before: { 'main.tex': src }, now: { 'main.tex': fixed }, aiTouched: new Set(['main.tex']) }))
  check('AI edit is credited to the AI', byAi[0]?.fixedBy === 'ai', byAi[0])
  const undone = fixesFromCompile(facts({ pending: [err], before: { 'main.tex': src }, now: { 'main.tex': src } }))
  check('undone edit (same text at the build) records nothing', undone.length === 0, undone)
  const stillThere = fixesFromCompile(facts({ pending: [err], errors: [pend('Undefined control sequence.', 'main.tex', 4, `l.4 ${BS}undefinedmacro`)], before: { 'main.tex': src }, now: { 'main.tex': 'x\n' + src } }))
  check('error that only moved is not fixed', stillThere.length === 0, stillThere)
  const fatal = fixesFromCompile(facts({ pending: [err], fatal: true, before: { 'main.tex': src }, now: { 'main.tex': fixed } }))
  check('fatal build proves nothing', fatal.length === 0)
  const huge = fixesFromCompile(facts({ pending: [err], before: { 'main.tex': src }, now: { 'main.tex': src.replace('Hello', Array.from({ length: 80 }, () => 'para').join('\n')).replace(`${BS}undefinedmacro`, '') } }))
  check('huge change records nothing', huge.length === 0, huge)
  // The fix is in another file: \newcommand added to the preamble of main.tex for an error in chapter.tex.
  const chapter = `Text ${BS}foo here.\n`
  const preamble = `${BS}documentclass{article}\n${BS}begin{document}\n${BS}input{chapter}\n${BS}end{document}\n`
  const withDef = preamble.replace(`${BS}begin{document}`, `${BS}newcommand{${BS}foo}{F}\n${BS}begin{document}`)
  const cross = fixesFromCompile(
    facts({
      pending: [pend('Undefined control sequence.', 'chapter.tex', 1, `l.1 Text ${BS}foo`)],
      before: { 'main.tex': preamble, 'chapter.tex': chapter },
      now: { 'main.tex': withDef, 'chapter.tex': chapter }
    })
  )
  check('fix in another file is found through the command', cross.length === 1 && cross[0].file === 'main.tex' && cross[0].after.includes(`${BS}newcommand{${BS}foo}`), cross)
  // Same error twice, one edit fixes both: one entry.
  const twice = fixesFromCompile(
    facts({
      pending: [pend('Undefined control sequence.', 'chapter.tex', 1, `l.1 Text ${BS}foo`), pend('Undefined control sequence.', 'chapter.tex', 1, `l.1 Text ${BS}foo`)],
      before: { 'main.tex': preamble, 'chapter.tex': chapter },
      now: { 'main.tex': withDef, 'chapter.tex': chapter }
    })
  )
  check('repeated error gives one entry', twice.length === 1, twice.length)

  // ---- cap and LRU
  const many = Array.from({ length: 10 }, (_, i) => entry(`Error number ${i} kind${i}.`, '', `b${i}`, `a${i}`, { createdAt: 100 + i, lastUsed: i === 0 ? 9999 : 0 }))
  const capped = addEntries([], many, 5)
  check('cap keeps the limit', capped.length === 5, capped.length)
  check('recently used survives, oldest unused go', capped.some((e) => e.before === 'b0') && !capped.some((e) => e.before === 'b1') && capped.some((e) => e.before === 'b9'), capped.map((e) => e.before))
  const dup = addEntries([{ ...journal[1], uses: 3 }], [{ ...journal[1], id: 'new', createdAt: 7000 }])
  check('same fix again replaces the old entry and keeps its uses', dup.length === 1 && dup[0].uses === 3 && dup[0].createdAt === 7000, dup)

  // ---- budget
  const longJournal = Array.from({ length: 6 }, (_, i) =>
    entry('Undefined control sequence.', `l.1 ${BS}undefinedmacro`, Array.from({ length: 40 }, (_, k) => `before line ${k} of fix ${i}`).join('\n'), Array.from({ length: 40 }, (_, k) => `after line ${k} of fix ${i}`).join('\n'))
  )
  const errs = [q, pend('Undefined control sequence.', 'b.tex', 2, `l.2 ${BS}undefinedmacro`), pend('Undefined control sequence.', 'c.tex', 3, `l.3 ${BS}undefinedmacro`)]
  for (const local of [false, true]) {
    const budget = memoryBudget(local).fixes
    const out = formatPastFixes(errs.map((e) => ({ error: e, entries: findFixes(longJournal, e) })), budget)
    check(`past fixes fit the ${local ? 'local' : 'API'} budget (${budget})`, out.text.length > 0 && out.text.length <= budget && out.ids.length >= 1, out.text.length)
    check(`past fixes text shape (${local ? 'local' : 'API'})`, out.text.startsWith('<past_fixes>') && out.text.endsWith('</past_fixes>') && out.text.includes('(before)') && out.text.includes('(after)'))
  }
  check('local budget is smaller', memoryBudget(true).fixes < memoryBudget(false).fixes && memoryBudget(true).notes < memoryBudget(false).notes)
  check('nothing to inject gives empty text', formatPastFixes([{ error: q, entries: [] }], 1500).text === '')

  // ---- notes
  let notes = ''
  const a1 = applyNotesOp(notes, 'append', '- Engine: LuaLaTeX')
  notes = 'text' in a1 ? a1.text : ''
  const a2 = applyNotesOp(notes, 'append', '- Bibliography: biber\n- Macro \\R means the reals')
  notes = 'text' in a2 ? a2.text : ''
  check('append adds lines', notes === '- Engine: LuaLaTeX\n- Bibliography: biber\n- Macro \\R means the reals\n', notes)
  const r = applyNotesOp(notes, 'replace_line', '- Engine: XeLaTeX', 1)
  notes = 'text' in r ? r.text : notes
  check('replace_line swaps one line', notes.split('\n')[0] === '- Engine: XeLaTeX' && notes.split('\n').length === 4, notes)
  const d = applyNotesOp(notes, 'remove_line', '', 2)
  notes = 'text' in d ? d.text : notes
  check('remove_line deletes one line', notes === '- Engine: XeLaTeX\n- Macro \\R means the reals\n', notes)
  check('bad line number is an error', 'error' in applyNotesOp(notes, 'remove_line', '', 9))
  check('empty append is an error', 'error' in applyNotesOp(notes, 'append', '  '))
  const longNotes = Array.from({ length: 300 }, (_, i) => `- fact number ${i}`).join('\n')
  for (const local of [false, true]) {
    const cap = memoryBudget(local).notes
    const c = clipNotes(longNotes, cap)
    check(`notes truncated at the ${local ? 'local' : 'API'} cap`, c.length <= cap && c.includes('truncated') && c.startsWith('- fact number 0'), c.length)
  }
  check('short notes are not truncated', clipNotes('- a\n- b\n', 2000) === '- a\n- b')

  return failed
}
