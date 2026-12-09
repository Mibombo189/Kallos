// Converts the agent's history (Anthropic content-block format) into
// OpenAI-style Chat Completions messages. No Electron imports: unit-tested.

export type Block = { type: string; [k: string]: unknown }
export type Msg = { role: 'user' | 'assistant'; content: string | Block[] }
export type OAMessage = Record<string, unknown>

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Block[])
    .filter((b) => b.type === 'text')
    .map((b) => b.text as string)
    .join('\n')
}

function imageUrl(b: Block): string | null {
  const src = b.source as { type: string; media_type?: string; data?: string; url?: string } | undefined
  if (!src) return null
  if (src.type === 'base64') return `data:${src.media_type ?? 'image/png'};base64,${src.data}`
  if (src.type === 'url') return src.url ?? null
  return null
}

/** Anthropic-format history to Chat Completions messages. */
export function toOpenAiMessages(system: string, messages: Msg[], vision: boolean): OAMessage[] {
  const out: OAMessage[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content })
      continue
    }
    if (m.role === 'assistant') {
      const text = m.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text as string)
        .join('')
      const calls = m.content
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }))
      const msg: OAMessage = { role: 'assistant', content: text || (calls.length ? null : '') }
      if (calls.length) msg.tool_calls = calls
      out.push(msg)
      continue
    }
    // User turn: tool results become "tool" messages; their images follow in a user message.
    const pendingImages: unknown[] = []
    for (const b of m.content) {
      if (b.type !== 'tool_result') continue
      const parts = Array.isArray(b.content) ? (b.content as Block[]) : []
      let text = typeof b.content === 'string' ? b.content : textOf(parts)
      const imgs = parts.filter((p) => p.type === 'image')
      if (imgs.length && !vision) text += `\n[${imgs.length} image(s) omitted: the selected model cannot see images. Use read_pdf_text instead.]`
      if (imgs.length && vision) {
        for (const im of imgs) {
          const url = imageUrl(im)
          if (url) pendingImages.push({ type: 'image_url', image_url: { url } })
        }
      }
      out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + (text || '(no output)') })
    }
    const rest = m.content.filter((b) => b.type !== 'tool_result')
    const parts: unknown[] = []
    if (pendingImages.length) parts.push({ type: 'text', text: 'Images returned by the tool calls above:' }, ...pendingImages)
    for (const b of rest) {
      if (b.type === 'text') parts.push({ type: 'text', text: b.text })
      else if (b.type === 'image') {
        const url = imageUrl(b)
        if (vision && url) parts.push({ type: 'image_url', image_url: { url } })
        else parts.push({ type: 'text', text: '[image omitted: the selected model cannot see images]' })
      }
    }
    if (!parts.length) continue
    const hasImage = parts.some((p) => (p as Block).type === 'image_url')
    // Plain strings are the most widely supported form; use parts only for images.
    out.push({ role: 'user', content: hasImage ? parts : parts.map((p) => (p as Block).text).join('\n\n') })
  }
  return out
}
