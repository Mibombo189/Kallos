// Invite links, the encrypted collaboration channel, and the OpenAI-style message conversion.
import { decodeInvite, encodeInvite, isProtectedPath, UNSHARED, type InvitePayload } from '@shared/collab'
import { aiConfig, DEFAULT_SETTINGS, SAFE_URL } from '@shared/types'
import { deriveKeys, newNonce, SecureChannel } from '../src/main/collab/channel'
import { acceptsFromOwner } from '../src/main/collab/guest'
import { toOpenAiMessages } from '../src/main/aiConvert'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  // ---- invites
  const inv: InvitePayload = { v: 1, p: 'proj-1234-abcd', n: 'Lab Report é', o: 'Ada', i: 'inv1', k: 'c2VjcmV0LXRva2VuLWJ5dGVz', a: ['192.168.1.5:47860'], access: 'write' }
  const link = encodeInvite(inv)
  check('invite link prefix', link.startsWith('kallos://join/'))
  check('links from before the rename still work', decodeInvite(link.replace('kallos://', 'texide://'))?.i === 'inv1')
  check('invite round trip', JSON.stringify(decodeInvite(link)) === JSON.stringify(inv), decodeInvite(link))
  check('invite found inside an e-mail body', decodeInvite(`Hi,\n\nclick ${link}\n\nthanks`)?.n === 'Lab Report é')
  check('bare invite code accepted', decodeInvite(link.slice('texide://join/'.length))?.i === 'inv1')
  check('garbage rejected', decodeInvite('hello world') === null)

  // ---- unshared files
  check('aux files are not shared', UNSHARED.test('chapters/intro.aux') && UNSHARED.test('main.synctex.gz'))
  check('.git is not shared', UNSHARED.test('.git/config'))
  check('sources are shared', !UNSHARED.test('figures/plot.pdf') && !UNSHARED.test('main.tex') && !UNSHARED.test('refs.bib'))

  // ---- files a collaborator or the AI may not write
  const blocked = ['latexmkrc', '.latexmkrc', 'chapters/latexmkrc', 'LATEXMKRC', '.git/hooks/pre-commit', 'main.aux']
  check('latexmk rc files and unshared folders are protected', blocked.every(isProtectedPath), blocked.filter((p) => !isProtectedPath(p)))
  const allowed = ['main.tex', 'chapters/intro.tex', 'latexmkrc.tex', 'notes/latexmkrc-help.md', 'figures/plot.pdf']
  check('ordinary project files are not protected', !allowed.some(isProtectedPath), allowed.filter(isProtectedPath))

  // ---- a collaborator must not accept a latexmkrc (or other protected file) from the owner:
  // latexmk runs it as Perl on the auto-compile, which would be code execution on the collaborator.
  const fromOwnerBlocked = ['latexmkrc', '.latexmkrc', 'chapters/latexmkrc', 'LatexmkRC', '.git/config']
  check('collaborator refuses protected files from the owner', !fromOwnerBlocked.some(acceptsFromOwner), fromOwnerBlocked.filter(acceptsFromOwner))
  const fromOwnerOk = ['main.tex', 'chapters/intro.tex', 'figures/plot.pdf', 'refs.bib']
  check('collaborator accepts ordinary files from the owner', fromOwnerOk.every(acceptsFromOwner), fromOwnerOk.filter((p) => !acceptsFromOwner(p)))

  // ---- links handed to the system
  check('web and mail links open outside', ['https://ctan.org/pkg/x', 'http://example.com', 'mailto:a@b.c?subject=Hi'].every((u) => SAFE_URL.test(u)))
  check('file, script and app links do not', !['file:///C:/x.exe', 'javascript:alert(1)', 'kallos://join/x', 'C:\\x.bat'].some((u) => SAFE_URL.test(u)))

  // ---- secure channel
  const token = Buffer.from('0123456789abcdef0123456789abcdef')
  const ng = newNonce()
  const nh = newNonce()
  const g = deriveKeys(token, ng, nh)
  const guest = new SecureChannel(g.g2h, g.h2g)
  const host = new SecureChannel(g.h2g, g.g2h)
  const f1 = guest.seal({ t: 'auth', name: 'Ada' })
  check('host opens guest frame', host.open(f1).name === 'Ada')
  check('guest opens host frame', guest.open(host.seal({ t: 'welcome', n: 2 })).n === 2)
  let replay = false
  try {
    host.open(f1)
  } catch {
    replay = true
  }
  check('replayed frame rejected', replay)
  const wrong = deriveKeys(Buffer.from('ffffffffffffffffffffffffffffffff'), ng, nh)
  const intruder = new SecureChannel(wrong.g2h, wrong.h2g)
  const fresh = new SecureChannel(g.h2g, g.g2h)
  let forged = false
  try {
    fresh.open(intruder.seal({ t: 'auth', name: 'Mallory' }))
  } catch {
    forged = true
  }
  check('wrong token cannot authenticate', forged)
  const tampered = guest.seal({ t: 'y', u: 'abc' })
  tampered[10] ^= 1
  let tamper = false
  try {
    host.open(tampered)
  } catch {
    tamper = true
  }
  check('tampered frame rejected', tamper)

  // ---- AI provider config
  const c1 = aiConfig({ ...DEFAULT_SETTINGS })
  check('AI is off by default', DEFAULT_SETTINGS.aiEnabled === false)
  check('default provider is Anthropic', c1.provider.id === 'anthropic' && c1.model === 'claude-opus-5-5')
  const c2 = aiConfig({ ...DEFAULT_SETTINGS, aiProvider: 'deepseek' })
  check('DeepSeek defaults', c2.baseUrl === 'https://api.deepseek.com/v1' && c2.model === 'deepseek-chat' && !c2.vision)
  const c3 = aiConfig({ ...DEFAULT_SETTINGS, aiProvider: 'custom', aiBaseUrls: { custom: 'http://localhost:8000/v1/' }, aiModels: { custom: 'm' } })
  check('custom base URL trimmed', c3.baseUrl === 'http://localhost:8000/v1' && c3.model === 'm')

  // ---- message conversion
  const msgs = toOpenAiMessages(
    'SYS',
    [
      { role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'fix it' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'view_pdf_page', input: { page: 1 } }] },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [
              { type: 'text', text: 'page 1' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
            ]
          }
        ]
      }
    ],
    true
  ) as Record<string, unknown>[]
  check('system first', msgs[0].role === 'system' && msgs[0].content === 'SYS')
  check('user text joined as a string', msgs[1].role === 'user' && msgs[1].content === 'ctx\n\nfix it', msgs[1])
  const tc = (msgs[2].tool_calls as { id: string; function: { name: string; arguments: string } }[])?.[0]
  check('assistant tool call', msgs[2].content === 'Looking.' && tc?.id === 't1' && tc.function.name === 'view_pdf_page' && JSON.parse(tc.function.arguments).page === 1, msgs[2])
  check('tool result message', msgs[3].role === 'tool' && msgs[3].tool_call_id === 't1' && msgs[3].content === 'page 1', msgs[3])
  const img = msgs[4]?.content as { type: string; image_url?: { url: string } }[]
  check('tool image follows as user image', msgs[4]?.role === 'user' && Array.isArray(img) && img.some((p) => p.image_url?.url === 'data:image/png;base64,AAAA'), msgs[4])
  const noVision = toOpenAiMessages('S', [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'B' } }] }] }], false) as Record<string, unknown>[]
  check('images dropped for text-only models', noVision.length === 2 && String(noVision[1].content).includes('cannot see images'), noVision)
  return failed
}
