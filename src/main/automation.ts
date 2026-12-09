// Development-only test automation, replacing Chromium's --remote-debugging-port.
//
// A remote debugging port is a known malware technique (cookie theft), so
// antivirus software flags Chromium/Electron processes started with it. Instead,
// when KALLOS_AUTOMATION=<name> is set and the app is NOT packaged, the main
// process listens on the local named pipe \\.\pipe\kallos-auto-<name> and
// forwards DevTools-protocol commands to the window through Electron's in-process
// debugger. No network port is opened; packaged builds never enable this.

import { app, dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'
import { createServer, type Server } from 'net'
import { log } from './log'

let server: Server | null = null
// Tests answer native message boxes through the pipe (they cannot click them).
const answers: number[] = []
const shown: { message: string; detail?: string; buttons?: string[] }[] = []
const savePaths: string[] = []

/** The next queued Save-dialog answer from a test, if any (development pipe only). */
export function takeSavePath(): string | undefined {
  return savePaths.shift()
}

/** dialog.showMessageBox, or the next queued test answer (development pipe only). */
export async function messageBox(win: BrowserWindow, opts: MessageBoxOptions): Promise<number> {
  const a = answers.shift()
  if (a !== undefined) {
    shown.push({ message: opts.message, detail: opts.detail, buttons: opts.buttons })
    return a
  }
  return (await dialog.showMessageBox(win, opts)).response
}

export function startAutomation(getWin: () => BrowserWindow | null): void {
  const name = process.env.KALLOS_AUTOMATION || process.env.TEXIDE_AUTOMATION
  if (!name || app.isPackaged || server) return
  const pipe = `\\\\.\\pipe\\kallos-auto-${name.replace(/[^\w-]/g, '')}`
  server = createServer((sock) => {
    let buf = ''
    sock.on('data', async (d) => {
      buf += d.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let msg: { id: number; method: string; params?: Record<string, unknown> }
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        const win = getWin()
        let reply: unknown
        try {
          if (!win) throw new Error('no window')
          if (msg.method.startsWith('Kallos.')) {
            reply = { id: msg.id, result: kallosCommand(win, msg.method, msg.params ?? {}) }
            sock.write(JSON.stringify(reply) + '\n')
            continue
          }
          const dbg = win.webContents.debugger
          if (!dbg.isAttached()) dbg.attach('1.3')
          reply = { id: msg.id, result: await dbg.sendCommand(msg.method, msg.params ?? {}) }
        } catch (e) {
          reply = { id: msg.id, error: { message: (e as Error).message } }
        }
        sock.write(JSON.stringify(reply) + '\n')
      }
    })
    sock.on('error', () => undefined)
  })
  server.on('error', (e) => log('warn', 'automation pipe error', String(e)))
  server.listen(pipe, () => log('info', 'automation pipe listening', { pipe }))
}

/** Main-process test commands: queue message-box answers, read what was shown, close the window like its X button. */
function kallosCommand(win: BrowserWindow, method: string, params: Record<string, unknown>): unknown {
  if (method === 'Kallos.answerDialogs') answers.push(...((params.answers as number[]) ?? []))
  else if (method === 'Kallos.answerSave') savePaths.push(String(params.path))
  else if (method === 'Kallos.dialogs') return { shown: shown.splice(0), pending: answers.length }
  else if (method === 'Kallos.close') win.close()
  else throw new Error(`unknown ${method}`)
  return {}
}
