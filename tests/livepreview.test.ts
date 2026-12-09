// Live preview while collaborating: the lock, the build timing, the build queue, and the
// notice a collaborator's window gets when a file it does not have open changes.
import { existsSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WebSocketServer, type WebSocket } from 'ws'
import type { InvitePayload } from '@shared/collab'
import { deriveKeys, newNonce, parsePlain, plain, SecureChannel } from '../src/main/collab/channel'
import { joinSession, leave, setLive } from '../src/main/collab/guest'
import { buildQueue, isPreviewSource, livePreviewOn, livePreviewWait } from '../src/renderer/src/livePreview'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean): Promise<boolean> {
  for (let i = 0; i < 200 && !cond(); i++) await tick(10)
  return cond()
}

/** A build that runs until the test finishes it. */
function fakeBuilds(): { run: (quick: boolean) => Promise<string>; log: string[]; most: () => number; finish: (fail?: boolean) => Promise<void> } {
  const log: string[] = []
  const open: ((fail: boolean) => void)[] = []
  let now = 0
  let most = 0
  return {
    log,
    most: () => most,
    run: (quick) => {
      const name = `${quick ? 'quick' : 'full'}${log.length + 1}`
      log.push(name)
      most = Math.max(most, ++now)
      return new Promise((res, rej) => open.push((fail) => (now--, fail ? rej(new Error(name)) : res(name))))
    },
    finish: async (fail = false) => {
      open.shift()?.(fail)
      await tick()
    }
  }
}

async function queue(): Promise<void> {
  {
    const b = fakeBuilds()
    const build = buildQueue(b.run)
    const first = build(true)
    void build(true)
    void build(true)
    void build(true)
    await b.finish()
    check('automatic builds requested during a build become one more', b.log.join() === 'quick1,quick2', b.log)
    await b.finish()
    await b.finish()
    check('and that one stays a quick, quiet build', b.log.join() === 'quick1,quick2' && (await first) === 'quick1', b.log)
  }
  {
    const b = fakeBuilds()
    const build = buildQueue(b.run)
    void build(true)
    void build(true)
    const full = build(false)
    void build(true)
    await b.finish()
    await b.finish()
    check('a full build asked for during a build is not downgraded', b.log.join() === 'quick1,full2', b.log)
    check('and the caller gets the result of that full build', (await full) === 'full2')
  }
  {
    const b = fakeBuilds()
    const build = buildQueue(b.run)
    const first = build(true).catch((e: Error) => `crashed ${e.message}`)
    const next = build(false)
    await b.finish(true)
    await b.finish()
    check('a crashed build does not block the next one', (await first) === 'crashed quick1' && (await next) === 'full2', b.log)
  }
  {
    const b = fakeBuilds()
    const build = buildQueue(b.run)
    // Asks again the moment a build is done, which is when the waiting one is about to start.
    void build(true).finally(() => void build(true))
    void build(true)
    await b.finish()
    await b.finish()
    await b.finish()
    check('two builds never run at the same time', b.most() === 1, b.log)
    void build(false)
    await tick()
    check('an idle queue starts at once', b.log.at(-1)!.startsWith('full'), b.log)
  }
}

/** A minimal owner: sends the given frames to one collaborator over the real encrypted channel. */
async function collaborator(): Promise<void> {
  const root = join(tmpdir(), 'kallos-tests', 'shared', 'proj-live-test')
  rmSync(root, { recursive: true, force: true })
  const token = Buffer.from('a secret token for the test')
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  let chan: SecureChannel | null = null
  let sock: WebSocket | null = null
  const entry = (p: string, v: number): object => ({ p, size: 2, mtime: 1_700_000_000_000 + v * 1000 })
  const send = (m: unknown): void => sock!.send(chan!.seal(m))
  let version = 1
  server.on('connection', (ws) => {
    sock = ws
    const nonceH = newNonce()
    ws.on('message', (d: Buffer) => {
      if (!chan) {
        const hello = parsePlain(d)!
        const keys = deriveKeys(token, Buffer.from(String(hello.nonce), 'base64'), nonceH)
        chan = new SecureChannel(keys.h2g, keys.g2h)
        ws.send(plain({ t: 'challenge', nonce: nonceH.toString('base64') }))
        return
      }
      const m = chan.open(d)
      if (m.t === 'auth')
        send({
          t: 'welcome',
          you: { id: 'i1', name: 'Guest', access: 'read', color: '#fff' },
          connId: 'c1',
          project: { id: 'proj-live-test', name: 'Paper', rootRel: 'main.tex', engine: 'pdflatex' },
          owner: { name: 'Ada' },
          files: [entry('main.tex', 1), entry('ch1.tex', 1)]
        })
      if (m.t === 'get') send({ t: 'file', data: Buffer.from(`v${version}`).toString('base64'), ...entry(String(m.p), version) })
    })
  })
  const got: { t: string; p?: string }[] = []
  const wc = { isDestroyed: () => false, send: (ch: string, ...a: unknown[]) => void (ch === 'collab:msg' && got.push(a[2] as { t: string })) }
  const inv: InvitePayload = { v: 1, p: 'proj-live-test', n: 'Paper', o: 'Ada', i: 'i1', k: token.toString('base64url'), a: [`127.0.0.1:${(server.address() as { port: number }).port}`], access: 'read' }
  const files = (): string[] => got.filter((m) => m.t === 'file').map((m) => m.p!)
  const ch1 = join(root, 'Paper', 'ch1.tex')
  try {
    await joinSession(wc as never, inv, 'Guest')
    const ready = await until(() => got.some((m) => m.t === 'ready'))
    check('a collaborator downloads the project', ready && existsSync(ch1), got)
    check('the first download is not reported as edits', files().length === 0, files())

    version = 2
    setLive('main.tex', true) // open in the editor: synced live, never downloaded
    send({ t: 'tree', files: [entry('main.tex', 2), entry('ch1.tex', 2)] })
    await until(() => files().length > 0)
    check('an edit in a file that is not open is reported once it is on disk', files().join() === 'ch1.tex' && readFileSync(ch1, 'utf8') === 'v2', files())

    send({ t: 'file', p: 'ch1.tex', missing: true })
    send({ t: 'roster', people: [] })
    await tick(50)
    check('a file the owner could not send is not reported', files().length === 1, files())
  } finally {
    leave(true)
    server.close()
    for (const c of server.clients) c.terminate()
  }
}

export default async function run(): Promise<number> {
  // ---- the lock
  const session = { role: 'guest', access: 'read', online: 1 }
  check('off when working alone with the setting off', !livePreviewOn(false, null))
  check('on when the setting is on', livePreviewOn(true, null))
  check('on while collaborating, whatever the setting says', livePreviewOn(false, session) && livePreviewOn(true, session))

  // ---- which files start a build
  check('sources start a build', ['main.tex', 'a/refs.bib', 'x.STY', 'my.cls', 'plot.tikz'].every(isPreviewSource))
  check('build output and other files do not', !['main.pdf', 'main.aux', 'notes.md', 'fig.png', 'main.tex.bak'].some(isPreviewSource))

  // ---- timing
  check('alone: always wait for a pause in typing', livePreviewWait(1500, 60_000, false) === 1500)
  check('together: wait for a pause too', livePreviewWait(1500, 0, true) === 1500 && livePreviewWait(1500, 3000, true) === 1500)
  check('together: never more than 5 s after the first change', livePreviewWait(1500, 4200, true) === 800 && livePreviewWait(1500, 9000, true) === 0)
  check('together: a longer delay is cut to 5 s', livePreviewWait(10_000, 0, true) === 5000)

  await queue()
  await collaborator()
  return failed
}
