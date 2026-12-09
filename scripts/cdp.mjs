// Drives a development build for tests, over the local automation pipe (see
// src/main/automation.ts). Start the app with KALLOS_AUTOMATION=<name>; no
// remote debugging port is used (antivirus software flags that).
//
// Usage: node scripts/cdp.mjs <name> eval "<js expression>" | eval @file.js
//        node scripts/cdp.mjs <name> shot <out.png>
//        node scripts/cdp.mjs <name> raw @calls.json   (array of {method, params, wait})
import { readFileSync, writeFileSync } from 'fs'
import { connect } from 'net'

const [, , name = 'test', cmd = 'eval', rawArg = '1+1'] = process.argv
// "@file" reads the argument from a file (avoids shell quoting problems).
const arg = rawArg.startsWith('@') ? readFileSync(rawArg.slice(1), 'utf8') : rawArg
const pipe = `\\\\.\\pipe\\kallos-auto-${name}`

async function open() {
  for (let i = 0; i < 80; i++) {
    try {
      return await new Promise((res, rej) => {
        const s = connect(pipe, () => res(s))
        s.once('error', rej)
      })
    } catch {
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  throw new Error(`automation pipe ${pipe} not available (start the app with KALLOS_AUTOMATION=${name})`)
}

const sock = await open()
let id = 0
let buf = ''
const pending = new Map()
sock.on('data', (d) => {
  buf += d.toString('utf8')
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, nl))
    buf = buf.slice(nl + 1)
    pending.get(msg.id)?.(msg)
    pending.delete(msg.id)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const i = ++id
    pending.set(i, resolve)
    sock.write(JSON.stringify({ id: i, method, params }) + '\n')
  })

if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
  if (r.error) console.log('ERROR', r.error.message)
  else if (r.result?.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails))
  else console.log(typeof r.result?.result?.value === 'string' ? r.result.result.value : JSON.stringify(r.result?.result?.value, null, 1))
} else if (cmd === 'raw') {
  for (const c of JSON.parse(arg)) {
    const r = await send(c.method, c.params ?? {})
    console.log(c.method, JSON.stringify(r.error ?? r.result ?? {}).slice(0, 200))
    if (c.wait) await new Promise((res) => setTimeout(res, c.wait))
  }
} else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
  console.log('saved', arg)
}
sock.end()
