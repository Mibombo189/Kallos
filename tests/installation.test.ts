// How the app works with its installer: files opened from Explorer, the portable copy,
// the choices made in the setup wizard, the list of folders "Remove everything" deletes,
// and when background updates run.
import {
  addFootprint,
  fileFromArgv,
  firstRunActions,
  kallosDirOf,
  parseChoices,
  portableDataDir,
  updateFeedConfigured,
  updatesAllowed,
  vcRuntimeMissing
} from '../src/main/installation'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, JSON.stringify(detail ?? '').slice(0, 300))
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export default async function run(): Promise<number> {
  console.log('files opened from Explorer')
  const files = new Set(['C:\\work\\thesis\\main.tex', 'C:\\work\\refs.bib', 'C:\\Program Files\\Kallos\\Kallos.exe'])
  const isFile = (p: string): boolean => files.has(p)
  check('double-clicked .tex', fileFromArgv(['C:\\Program Files\\Kallos\\Kallos.exe', 'C:\\work\\thesis\\main.tex'], isFile) === 'C:\\work\\thesis\\main.tex')
  check('dev build (electron .)', fileFromArgv(['electron.exe', '.', 'C:\\work\\refs.bib'], isFile) === 'C:\\work\\refs.bib')
  check('Chromium switches of a second launch are skipped', fileFromArgv(['Kallos.exe', '--allow-file-access-from-files', '--original-process-start-time=1', 'C:\\work\\refs.bib'], isFile) === 'C:\\work\\refs.bib')
  check('no file: null', fileFromArgv(['Kallos.exe', '--updated', '--kallos-profile=t1'], isFile) === null)
  check('missing file: null', fileFromArgv(['Kallos.exe', 'C:\\gone.tex'], isFile) === null)
  check('invitation link is not a file', fileFromArgv(['Kallos.exe', 'kallos://join/abc'], isFile) === null)
  check('the exe itself is never opened', fileFromArgv(['Kallos.exe', 'C:\\Program Files\\Kallos\\Kallos.exe'], isFile) === null)

  console.log('portable copy')
  const has = (set: string[]) => (p: string): boolean => set.includes(p)
  check('installed (uninstaller beside the exe): normal profile', portableDataDir('C:\\Program Files\\Kallos\\Kallos.exe', true, has(['C:\\Program Files\\Kallos\\Uninstall Kallos.exe'])) === null)
  check('unzipped copy: data folder beside the exe', portableDataDir('D:\\usb\\Kallos\\Kallos.exe', true, has([])) === 'D:\\usb\\Kallos\\data')
  check('dev build: normal profile', portableDataDir('C:\\x\\electron.exe', false, has([])) === null)

  console.log('setup wizard choices')
  check('parse', same(parseChoices('localAi=yes\r\npinTaskbar=no\r\n'), { localAi: true, pinTaskbar: false }))
  check('missing or junk means no', same(parseChoices('garbage\nlocalAi=maybe'), { localAi: false, pinTaskbar: false }))
  const yes = { localAi: true, pinTaskbar: true }
  check('local AI chosen, model missing: turn on, download, pin tip', same(firstRunActions(yes, false, false), { settings: { aiEnabled: true, aiProvider: 'kallos' }, download: true, pinTip: true }))
  check('local AI chosen, model already there: no download', firstRunActions(yes, false, true).download === false)
  check('local AI declined: nothing turned on', same(firstRunActions({ localAi: false, pinTaskbar: false }, false, false), { settings: {}, download: false, pinTip: false }))
  check('done before (or another user already did it): nothing', firstRunActions(yes, true, false) === null)
  check('no installer (portable/dev): nothing', firstRunActions(null, false, false) === null)

  console.log('folders "Remove everything" deletes')
  check('project notes folder', kallosDirOf('C:\\p\\thesis\\.kallos\\notes.md') === 'C:\\p\\thesis\\.kallos')
  check('forward slashes', kallosDirOf('C:/p/thesis/.kallos/sessions.md') === 'C:\\p\\thesis\\.kallos')
  check('not a .kallos path', kallosDirOf('C:\\p\\thesis\\main.tex') === null)
  check('.kallosX is not .kallos', kallosDirOf('C:\\p\\.kallosX\\a.txt') === null)
  check('first entry is added', addFootprint('', 'C:\\p\\.kallos') === 'C:\\p\\.kallos\r\n')
  check('same folder (any case) once', addFootprint('C:\\p\\.kallos\r\n', 'c:\\P\\.kallos') === null)
  check('second folder appended', addFootprint('C:\\p\\.kallos\r\n', 'C:\\q\\.kallos') === 'C:\\p\\.kallos\r\nC:\\q\\.kallos\r\n')

  console.log('Visual C++ runtime for the local AI')
  const sys = 'C:\\Windows\\System32'
  const llama = 'C:\\K\\resources\\llama'
  const all = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
  check('all in System32: nothing missing', same(vcRuntimeMissing([llama, sys], has(all.map((n) => `${sys}\\${n}`))), []))
  check('next to llama-server also counts', same(vcRuntimeMissing([llama, sys], has(all.map((n) => `${llama}\\${n}`))), []))
  check('clean PC: all three missing', same(vcRuntimeMissing([llama, sys], has([])), all))
  check('one missing', same(vcRuntimeMissing([llama, sys], has([`${sys}\\msvcp140.dll`, `${sys}\\vcruntime140.dll`])), ['vcruntime140_1.dll']))

  console.log('background updates')
  check('placeholder address: off', updateFeedConfigured('https://updates.kallos.invalid/') === false)
  check('empty: off', updateFeedConfigured('') === false)
  check('real address: on', updateFeedConfigured('https://example.com/kallos/') === true)
  const base = { packaged: true, portable: false, configured: true, enabled: true }
  check('installed, configured, on', updatesAllowed(base) === true)
  check('setting off', updatesAllowed({ ...base, enabled: false }) === false)
  check('portable copy', updatesAllowed({ ...base, portable: true }) === false)
  check('dev build', updatesAllowed({ ...base, packaged: false }) === false)
  check('no update address yet', updatesAllowed({ ...base, configured: false }) === false)
  return failed
}
