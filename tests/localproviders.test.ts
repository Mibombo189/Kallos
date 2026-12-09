// Setting up a model in Ollama / LM Studio through their own REST APIs, against a
// fake local server that speaks the documented formats (docs.ollama.com/api,
// lmstudio.ai/docs/developer/rest).
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { type AddressInfo } from 'net'
import { nativeRoot, ollamaVariant, setupLmStudio, setupOllama } from '../src/main/localProviders'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

interface Mode {
  pullError?: string
  caps: string[]
  ignoreCreate?: boolean
  lmsAlready?: boolean
  lmsFail?: boolean
}
const mode: Mode = { caps: [] }
const seen: { path: string; body: Record<string, unknown> }[] = []
let polls = 0

const body = (req: IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => resolve(s ? JSON.parse(s) : {}))
  })
const json = (res: ServerResponse, code: number, v: unknown): void => {
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(v))
}
const created = new Map<string, number>()

const server = createServer((req, res) => {
  void body(req).then((b) => {
    const path = req.url ?? ''
    seen.push({ path, body: b })
    // ---- Ollama
    if (path === '/api/pull') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      if (mode.pullError) return res.end(JSON.stringify({ error: mode.pullError }) + '\n')
      const lines = [
        { status: 'pulling manifest' },
        { status: 'pulling aaa', digest: 'aaa', total: 1000 },
        { status: 'pulling aaa', digest: 'aaa', total: 1000, completed: 1000 },
        { status: 'pulling bbb', digest: 'bbb', total: 500, completed: 250 },
        { status: 'pulling bbb', digest: 'bbb', total: 500, completed: 500 },
        { status: 'verifying sha256 digest' },
        { status: 'writing manifest' },
        { status: 'success' }
      ]
      return res.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    }
    if (path === '/api/show') {
      const ctx = created.get(String(b.model))
      return json(res, 200, { capabilities: mode.caps, parameters: ctx ? `temperature 0.7\nnum_ctx ${ctx}` : 'temperature 0.7', model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 } })
    }
    if (path === '/api/create') {
      const p = b.parameters as { num_ctx?: number } | undefined
      if (!mode.ignoreCreate && p?.num_ctx) created.set(String(b.model), p.num_ctx)
      return json(res, 200, { status: 'success' })
    }
    // ---- LM Studio
    if (path === '/api/v1/models/download') {
      if (mode.lmsAlready) return json(res, 200, { status: 'already_downloaded' })
      return json(res, 200, { job_id: 'job_1', status: 'downloading', total_size_bytes: 2000, started_at: '2026-12-05T10:00:00Z' })
    }
    if (path === '/api/v1/models/download/status/job_1') {
      polls++
      if (mode.lmsFail) return json(res, 200, { job_id: 'job_1', status: 'failed' })
      return polls < 2
        ? json(res, 200, { job_id: 'job_1', status: 'downloading', total_size_bytes: 2000, downloaded_bytes: 1000 })
        : json(res, 200, { job_id: 'job_1', status: 'completed', total_size_bytes: 2000, downloaded_bytes: 2000 })
    }
    if (path === '/api/v1/models/load') return json(res, 200, { type: 'llm', instance_id: String(b.model), load_time_seconds: 1.2, status: 'loaded' })
    if (path === '/api/v1/models') {
      return json(res, 200, {
        models: [{ type: 'llm', key: 'ibm/granite-4-micro', loaded_instances: [{ id: 'ibm/granite-4-micro', config: { context_length: 16384 } }], capabilities: { vision: false, trained_for_tool_use: true } }]
      })
    }
    json(res, 404, { error: 'not found' })
  })
})

export default async function run(): Promise<number> {
  check('native root strips /v1', nativeRoot('http://localhost:11434/v1') === 'http://localhost:11434' && nativeRoot('http://localhost:1234/v1/') === 'http://localhost:1234')
  check('native root without /v1', nativeRoot('http://host:8080') === 'http://host:8080')
  check('variant of a tagged name', ollamaVariant('qwen3:8b') === 'qwen3:8b-kallos')
  check('variant of an untagged name', ollamaVariant('qwen3') === 'qwen3:kallos')
  check('variant with a registry port', ollamaVariant('host:5000/u/r') === 'host:5000/u/r:kallos')

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  const prog: { done: number; total: number }[] = []
  try {
    // Ollama: pull, read capabilities, make the variant with the context size.
    mode.caps = ['completion', 'tools', 'vision']
    const r = await setupOllama(base, 'qwen3:8b', 16384, (p) => prog.push(p))
    check('ollama uses the variant', r.model === 'qwen3:8b-kallos', r)
    check('ollama context set', r.ctx === 16384 && r.warning === null, r)
    check('ollama capabilities read', r.vision === true && r.tools === true, r)
    check('ollama progress reaches the end', prog.length > 0 && prog[prog.length - 1].done === 1500 && prog[prog.length - 1].total === 1500, prog.slice(-2))
    const create = seen.find((x) => x.path === '/api/create')
    check('ollama create body', create?.body.from === 'qwen3:8b' && (create?.body.parameters as { num_ctx: number }).num_ctx === 16384, create)

    // Ollama ignored the context size: fall back to its 4k default and say how to fix it.
    mode.ignoreCreate = true
    const r2 = await setupOllama(base, 'llama3.2', 16384, () => undefined)
    check('ollama fallback model', r2.model === 'llama3.2' && r2.ctx === 4096, r2)
    check('ollama fallback explains', /OLLAMA_CONTEXT_LENGTH/.test(r2.warning ?? ''), r2.warning)
    mode.ignoreCreate = false

    // A model without tool calling still installs, with a warning.
    mode.caps = ['completion']
    const r3 = await setupOllama(base, 'gemma3:1b', 8192, () => undefined)
    check('ollama no tools warns', r3.tools === false && /tool/i.test(r3.warning ?? ''), r3)

    // Pull errors reach the user.
    mode.pullError = 'pull model manifest: file does not exist'
    let msg = ''
    await setupOllama(base, 'nope', 8192, () => undefined).catch((e: Error) => (msg = e.message))
    check('ollama pull error surfaces', /file does not exist/.test(msg), msg)
    mode.pullError = undefined

    // LM Studio: download job, poll, load with the context size, read capabilities.
    seen.length = 0
    prog.length = 0
    const l = await setupLmStudio(base, 'ibm/granite-4-micro', 16384, (p) => prog.push(p), undefined, 5)
    check('lmstudio model id', l.model === 'ibm/granite-4-micro', l)
    check('lmstudio capabilities', l.vision === false && l.tools === true, l)
    check('lmstudio progress', prog.some((p) => p.done === 1000) && prog[prog.length - 1].done === 2000, prog)
    const load = seen.find((x) => x.path === '/api/v1/models/load')
    check('lmstudio loads with the context size', load?.body.context_length === 16384, load)

    mode.lmsAlready = true
    polls = 0
    seen.length = 0
    const l2 = await setupLmStudio(base, 'ibm/granite-4-micro', 8192, () => undefined, undefined, 5)
    check('lmstudio already downloaded: no polling', polls === 0 && l2.ctx === 8192 && !seen.some((x) => x.path.includes('/status/')), { polls, l2 })
    mode.lmsAlready = false

    mode.lmsFail = true
    polls = 0
    let lmsg = ''
    await setupLmStudio(base, 'ibm/granite-4-micro', 8192, () => undefined, undefined, 5).catch((e: Error) => (lmsg = e.message))
    check('lmstudio failed download surfaces', /fail/i.test(lmsg), lmsg)
  } finally {
    server.close()
  }
  return failed
}
