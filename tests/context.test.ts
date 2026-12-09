// AI context: token estimates, budgets, trimming old tool results, compaction,
// session summaries (.kallos/sessions.md) and the built-in model's context size.
import {
  appendSession,
  compactMessages,
  compactionHead,
  contextWindow,
  estimateTokens,
  isContextError,
  lastSession,
  messageBudget,
  needsCompaction,
  summaryRequest,
  trimMessages,
  type Msg
} from '../src/shared/context'
import { DEFAULT_SETTINGS, providerById, type Settings } from '../src/shared/types'
import { pickLocalCtx } from '../src/main/localAi'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

const BIG = 'some line of LaTeX\n'.repeat(80) // 1520 chars, 80 lines
const IMG = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo' } }
const IDE = '<ide_state>\nProject folder: C:/p\n</ide_state>'

const user = (text: string, ide = IDE): Msg => ({ role: 'user', content: [...(ide ? [{ type: 'text', text: ide }] : []), { type: 'text', text }] })
const call = (id: string, name: string, input: Record<string, unknown>): Msg => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] })
const result = (id: string, content: unknown): Msg => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] })
const say = (text: string): Msg => ({ role: 'assistant', content: [{ type: 'text', text }] })

type B = Record<string, unknown>
const blocks = (m: Msg): B[] => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as B[]))
function resultOf(msgs: Msg[], id: string): B | undefined {
  for (const m of msgs) for (const b of blocks(m)) if (b.type === 'tool_result' && b.tool_use_id === id) return b
  return undefined
}
const resultText = (b: B | undefined): string =>
  !b ? '' : typeof b.content === 'string' ? b.content : (b.content as B[]).filter((c) => c.type === 'text').map((c) => c.text as string).join('\n')
const hasImage = (b: B | undefined): boolean => !!b && Array.isArray(b.content) && (b.content as B[]).some((c) => c.type === 'image')

/** Both protocols: starts with user, every tool_use is answered in the next message and every tool_result has its tool_use. */
function validPairs(msgs: Msg[]): string | null {
  if (msgs[0]?.role !== 'user') return 'does not start with a user message'
  for (let i = 0; i < msgs.length; i++) {
    const uses = blocks(msgs[i]).filter((b) => b.type === 'tool_use').map((b) => b.id as string)
    if (msgs[i].role === 'assistant' && uses.length) {
      const next = msgs[i + 1]
      const answered = next ? blocks(next).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id as string) : []
      for (const u of uses) if (!answered.includes(u)) return `tool_use ${u} has no result`
    }
    for (const b of blocks(msgs[i]).filter((x) => x.type === 'tool_result')) {
      const prev = msgs[i - 1]
      if (!prev || !blocks(prev).some((x) => x.type === 'tool_use' && x.id === b.tool_use_id)) return `tool_result ${b.tool_use_id as string} has no tool_use`
    }
  }
  return null
}

export default function run(): number {
  // ---- token estimates and budgets
  check('text ~ chars/3.5', estimateTokens('x'.repeat(350), true) === 100, estimateTokens('x'.repeat(350), true))
  check('image fixed cost (local)', estimateTokens([IMG], true) === 1100, estimateTokens([IMG], true))
  check('image fixed cost (API)', estimateTokens([IMG], false) === 2600, estimateTokens([IMG], false))
  check('messages add up', estimateTokens([user('x'.repeat(350), ''), say('y'.repeat(350))], true) >= 200)

  const s = (patch: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...patch })
  check('built-in uses the server ctx', contextWindow(providerById('kallos'), s({}), 32768) === 32768)
  check('built-in before start: 8k', contextWindow(providerById('kallos'), s({}), null) === 8192)
  check('Ollama default 8k', contextWindow(providerById('ollama'), s({}), null) === 8192)
  check('Ollama setting wins', contextWindow(providerById('ollama'), s({ aiContext: { ollama: 16384 } }), null) === 16384)
  check('custom default 8k', contextWindow(providerById('custom'), s({}), null) === 8192)
  check('API default 128k', contextWindow(providerById('anthropic'), s({}), null) === 128000)
  check('API override', contextWindow(providerById('groq'), s({ aiContext: { groq: 8192 } }), null) === 8192)
  check('local budget reserves 2048', messageBudget(16384, true, 3000) === 11336, messageBudget(16384, true, 3000))
  check('API budget reserves 8192', messageBudget(128000, false, 5000) === 114808, messageBudget(128000, false, 5000))

  // ---- trimming
  const conv: Msg[] = [
    user('Fix the layout.'),
    call('t1', 'read_file', { path: 'a.tex' }),
    result('t1', BIG),
    call('t2', 'read_file', { path: 'b.tex' }),
    result('t2', BIG),
    call('t3', 'read_file', { path: 'a.tex' }),
    result('t3', BIG),
    call('t4', 'read_file', { path: 'c.tex' }),
    result('t4', BIG),
    call('t5', 'read_log', {}),
    result('t5', BIG),
    call('t6', 'view_pdf_page', { page: 1 }),
    result('t6', [{ type: 'text', text: 'Page 1 of 2; image 792x1024px' }, IMG]),
    call('t7', 'read_log', {}),
    result('t7', BIG),
    call('t8', 'edit_file', { path: 'a.tex', old_string: 'x', new_string: 'y' }),
    result('t8', 'ok'),
    call('t9', 'view_pdf_page', { page: 2 }),
    result('t9', [{ type: 'text', text: 'Page 2 of 2; image 792x1024px' }, IMG])
  ]
  const before = JSON.stringify(conv)
  const t = trimMessages(conv, { local: true, budget: 100000 })
  check('input not mutated', JSON.stringify(conv) === before)
  check('same messages, same roles', t.length === conv.length && t.every((m, i) => m.role === conv[i].role))
  check('pairs stay valid', validPairs(t) === null, validPairs(t))
  check('newest read of c.tex kept', resultText(resultOf(t, 't4')) === BIG)
  check('newest read of a.tex kept', resultText(resultOf(t, 't3')) === BIG)
  check('third file stubbed', /read_file b\.tex/.test(resultText(resultOf(t, 't2'))) && /removed/.test(resultText(resultOf(t, 't2'))), resultText(resultOf(t, 't2')))
  check('older read of the same file stubbed', resultText(resultOf(t, 't1')).length < 200, resultText(resultOf(t, 't1')))
  check('latest log kept', resultText(resultOf(t, 't7')) === BIG)
  check('older log stubbed', resultText(resultOf(t, 't5')).length < 200)
  check('latest image kept', hasImage(resultOf(t, 't9')))
  check('older image removed, its text kept', !hasImage(resultOf(t, 't6')) && /Page 1 of 2/.test(resultText(resultOf(t, 't6'))))
  check('short results kept', resultText(resultOf(t, 't8')) === 'ok')
  check('deterministic', JSON.stringify(trimMessages(conv, { local: true, budget: 100000 })) === JSON.stringify(t))

  // Old IDE states go, the current one and the last session survive.
  const two: Msg[] = [user('first', IDE.replace('</ide_state>', '<last_session>left off at fig 2</last_session>\n</ide_state>')), say('ok'), user('second')]
  const t2 = trimMessages(two, { local: true, budget: 100000 })
  const firstText = blocks(t2[0]).map((b) => b.text).join('\n')
  check('old IDE state stubbed', !/Project folder/.test(firstText), firstText)
  check('last session kept from old IDE state', /left off at fig 2/.test(firstText), firstText)
  check('current IDE state kept', /Project folder/.test(blocks(t2[2]).map((b) => b.text).join('\n')))

  // Big inputs of older tool calls shrink; the latest call stays whole.
  const writes: Msg[] = [user('go'), call('w1', 'write_file', { path: 'a.tex', content: BIG }), result('w1', 'ok'), call('w2', 'write_file', { path: 'a.tex', content: BIG }), result('w2', 'ok')]
  const tw = trimMessages(writes, { local: true, budget: 100000 })
  const in1 = (blocks(tw[1])[0].input as B)
  const in2 = (blocks(tw[3])[0].input as B)
  check('old tool input shrunk', String(in1.content).length < 100 && in1.path === 'a.tex', in1)
  check('latest tool input whole', in2.content === BIG)

  // One huge result can never take more than a quarter of the budget.
  const huge: Msg[] = [user('read'), call('h1', 'read_file', { path: 'big.tex' }), result('h1', 'x'.repeat(20000))]
  const th = trimMessages(huge, { local: true, budget: 400 })
  const hText = resultText(resultOf(th, 'h1'))
  check('huge result capped', hText.length <= 400 && /truncated/.test(hText), hText.length)

  // ---- compaction
  check('compaction above 75% only', needsCompaction(751, 1000) && !needsCompaction(750, 1000))

  const head = compactionHead(conv)
  check('head = everything before the last exchange', head.length === conv.length - 2, head.length)
  const c = compactMessages(conv, 'Goal: fix layout.')
  check('compacted: summary + prompt + last exchange', c.length === 3, c.length)
  check('compacted pairs valid', validPairs(c) === null, validPairs(c))
  check('summary is in the first message', /<session_summary>\nGoal: fix layout\.\n<\/session_summary>/.test(blocks(c[0]).map((b) => b.text).join('\n')))
  check('user request kept', blocks(c[0]).some((b) => b.text === 'Fix the layout.'))
  check('last exchange kept', resultOf(c, 't9') !== undefined)

  const fresh: Msg[] = [user('p1'), say('a1'), user('p2')]
  const cf = compactMessages(fresh, 'S')
  check('new prompt: one user message', cf.length === 1 && cf[0].role === 'user', cf)
  check('new prompt keeps its text', blocks(cf[0]).some((b) => b.text === 'p2'))
  check('new prompt head', compactionHead(fresh).length === 2)

  const req = summaryRequest(conv, 100000)
  const reqText = blocks(req[0]).map((b) => b.text).join('\n')
  check('summary request is one tool-free user message', req.length === 1 && req[0].role === 'user' && !/tool_use/.test(JSON.stringify(req)))
  check('summary request asks for the goal and next steps', /goal/i.test(reqText) && /next steps/i.test(reqText))
  const small = summaryRequest(conv, 600)
  check('summary request fits its budget', estimateTokens(small, true) <= 600, estimateTokens(small, true))
  check('summary request drops the oldest part', /older part omitted/.test(blocks(small[0]).map((b) => b.text).join('\n')))

  check('context errors recognized', isContextError('request (16646 tokens) exceeds the available context size (16384 tokens), try increasing it') && isContextError("This model's maximum context length is 8192 tokens") && isContextError('prompt is too long: 210000 tokens > 200000 maximum'))
  check('other errors not', !isContextError('Invalid API key.') && !isContextError('rate limited'))

  // ---- session summaries
  let file = ''
  for (let k = 1; k <= 7; k++) file = appendSession(file, `Summary ${k}.`, `2026-12-0${k} 10:00`)
  check('sessions file keeps the last 5', !/Summary 2\./.test(file) && /Summary 3\./.test(file) && /Summary 7\./.test(file), file)
  check('newest last', file.indexOf('Summary 3.') < file.indexOf('Summary 7.'))
  check('date headings', (file.match(/^## /gm) ?? []).length === 5)
  check('last session = newest', /Summary 7\./.test(lastSession(file, 800)) && !/Summary 6\./.test(lastSession(file, 800)))
  const long = appendSession('', 'word '.repeat(2000), '2026-12-05 10:00')
  const clipped = lastSession(long, 100)
  check('last session respects its cap', clipped.length <= 100 * 3.5 + 80 && /truncated/.test(clipped), clipped.length)
  check('no sessions yet', lastSession('', 800) === '')
  const again = appendSession(appendSession(appendSession('', 'Old chat.', 'd0'), 'First summary.', 'd1'), 'Second summary.', 'd2', 5, true)
  check('the same chat updates its own entry', !/First summary/.test(again) && /Second summary/.test(again) && /Old chat/.test(again) && (again.match(/^## /gm) ?? []).length === 2, again)

  // ---- built-in model context size (MiB of free GPU memory; null = CPU only)
  check('CPU only: 8k', pickLocalCtx(null, 0) === 8192)
  check('8 GB GPU: 32k', pickLocalCtx(7000, 0) === 32768)
  check('tight GPU: 16k', pickLocalCtx(4800, 0) === 16384)
  check('small GPU: 8k', pickLocalCtx(3000, 0) === 8192)
  check('override wins', pickLocalCtx(7000, 65536) === 65536 && pickLocalCtx(null, 16384) === 16384)

  return failed
}
