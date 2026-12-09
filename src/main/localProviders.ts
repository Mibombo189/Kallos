// Installing a model in a local AI app the user already runs (Ollama, LM Studio)
// through that app's own REST API: download it by name, read what it can do
// (images, tool calls) and load it with the context size Kallos plans for.
// Formats: docs.ollama.com/api and lmstudio.ai/docs/developer/rest.

export interface SetupResult {
  /** Model id to use for chat requests. */
  model: string
  vision: boolean | null
  tools: boolean | null
  /** Context size (tokens) the model really runs with. */
  ctx: number
  warning: string | null
}
export type Progress = (p: { done: number; total: number; status: string }) => void

const NO_TOOLS = 'This model does not support tool calling, which the assistant needs to read and edit files. Choose a model that lists "tools".'

/** API root of the app from the OpenAI-compatible base URL (".../v1"). */
export const nativeRoot = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')

/** Ollama name of Kallos's copy of a model (same files, context size set): the tag gets "-kallos". */
export function ollamaVariant(name: string): string {
  return name.lastIndexOf(':') > name.lastIndexOf('/') ? `${name}-kallos` : `${name}:kallos`
}

async function errorText(res: Response): Promise<string> {
  const t = await res.text().catch(() => '')
  try {
    const e = (JSON.parse(t) as { error?: string | { message?: string } }).error
    return (typeof e === 'string' ? e : e?.message) || t || `HTTP ${res.status}`
  } catch {
    return t || `HTTP ${res.status}`
  }
}

async function post(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  if (!res.ok) throw new Error(await errorText(res))
  return res
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Stopped.'))), { once: true })
  })

/** Pull `name`, check its capabilities and make a copy that runs with `ctx` tokens. */
export async function setupOllama(base: string, name: string, ctx: number, progress: Progress, signal?: AbortSignal): Promise<SetupResult> {
  const root = nativeRoot(base)
  const res = await post(`${root}/api/pull`, { model: name }, signal)
  const layers = new Map<string, { total: number; completed: number }>()
  let finished = false
  const onLine = (line: string): void => {
    if (!line.trim()) return
    const ev = JSON.parse(line) as { status?: string; digest?: string; total?: number; completed?: number; error?: string }
    if (ev.error) throw new Error(ev.error)
    if (ev.digest && ev.total) layers.set(ev.digest, { total: ev.total, completed: ev.completed ?? 0 })
    if (ev.status === 'success') finished = true
    let done = 0
    let total = 0
    for (const l of layers.values()) (done += l.completed), (total += l.total)
    progress({ done, total, status: ev.status ?? '' })
  }
  const dec = new TextDecoder()
  let buf = ''
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, nl))
      buf = buf.slice(nl + 1)
    }
  }
  onLine(buf)
  if (!finished) throw new Error('Ollama stopped before the download finished.')

  type Shown = { capabilities?: string[]; parameters?: string }
  const show = async (model: string): Promise<Shown> => (await (await post(`${root}/api/show`, { model }, signal)).json()) as Shown
  const caps = (await show(name)).capabilities
  const vision = caps ? caps.includes('vision') : null
  const tools = caps ? caps.includes('tools') : null
  const warnings = tools === false ? [NO_TOOLS] : []

  // Ollama's OpenAI endpoint ignores context settings (4096 tokens on most GPUs),
  // which would silently cut the start of the assistant's prompt.
  const variant = ollamaVariant(name)
  let model = name
  try {
    await post(`${root}/api/create`, { model: variant, from: name, parameters: { num_ctx: ctx }, stream: false }, signal)
    if (new RegExp(`^num_ctx\\s+${ctx}\\s*$`, 'm').test((await show(variant)).parameters ?? '')) model = variant
  } catch (e) {
    if (signal?.aborted) throw e
  }
  if (model !== variant) warnings.push(`Ollama did not take the context size. Set the environment variable OLLAMA_CONTEXT_LENGTH=${ctx}, restart Ollama and install again; until then Kallos assumes 4096 tokens.`)
  return { model, vision, tools, ctx: model === variant ? ctx : 4096, warning: warnings.join(' ') || null }
}

/** Download `name` in LM Studio (catalog id or Hugging Face link), then load it with `ctx` tokens. */
export async function setupLmStudio(base: string, name: string, ctx: number, progress: Progress, signal?: AbortSignal, pollMs = 1000): Promise<SetupResult> {
  const root = nativeRoot(base)
  type Job = { job_id?: string; status: string; total_size_bytes?: number; downloaded_bytes?: number }
  let job = (await (await post(`${root}/api/v1/models/download`, { model: name }, signal)).json()) as Job
  while (job.status === 'downloading') {
    progress({ done: job.downloaded_bytes ?? 0, total: job.total_size_bytes ?? 0, status: job.status })
    await sleep(pollMs, signal)
    const r = await fetch(`${root}/api/v1/models/download/status/${encodeURIComponent(job.job_id ?? '')}`, { signal })
    if (!r.ok) throw new Error(await errorText(r))
    job = (await r.json()) as Job
  }
  if (job.status === 'failed') throw new Error('LM Studio reports that the download failed.')
  if (job.status === 'paused') throw new Error('The download is paused in LM Studio. Resume it there, then install again.')
  if (job.total_size_bytes) progress({ done: job.total_size_bytes, total: job.total_size_bytes, status: job.status })

  const loaded = (await (await post(`${root}/api/v1/models/load`, { model: name, context_length: ctx }, signal)).json()) as { instance_id?: string }
  const model = loaded.instance_id || name
  type Listed = { key: string; loaded_instances?: { id: string }[]; capabilities?: { vision?: boolean; trained_for_tool_use?: boolean } }
  const list = (await fetch(`${root}/api/v1/models`, { signal })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))) as { models?: Listed[] }
  const entry = list.models?.find((m) => m.key === name || m.loaded_instances?.some((i) => i.id === model))
  const tools = entry?.capabilities?.trained_for_tool_use ?? null
  return { model, vision: entry?.capabilities?.vision ?? null, tools, ctx, warning: tools === false ? NO_TOOLS : null }
}
