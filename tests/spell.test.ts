// Spell checking with bundled Hunspell dictionaries (resources/dictionaries/<lang>/index.aff + index.dic).
// Electron's own checker cannot be used on Windows: there it hands languages to the Windows spell checker,
// and the renderer's webFrame.isWordMisspelled then calls every word correct.
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { loadSpeller, spellLanguages } from '../src/main/spell'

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
  const dir = resolve('resources/dictionaries')
  const tmp = mkdtempSync(join(tmpdir(), 'kallos-spell-'))
  try {
    console.log('languages')
    check('bundled languages are listed', spellLanguages(dir).includes('en-US'), spellLanguages(dir))
    check('a missing folder lists none', same(spellLanguages(join(tmp, 'none')), []))
    const junk = join(tmp, 'dicts')
    writeFileSync(join(tmp, 'x'), '')
    check('a folder without .aff/.dic is not a language', same(spellLanguages(tmp), []), spellLanguages(tmp))
    check('an unknown language loads nothing', loadSpeller(dir, 'xx-XX', join(junk, 'words.txt')) === null)

    console.log('checking words')
    const personal = join(tmp, 'words.txt')
    const t0 = Date.now()
    const sp = loadSpeller(dir, 'en-US', personal)
    console.log(`  (loaded in ${Date.now() - t0} ms)`)
    check('en-US loads', sp !== null)
    if (!sp) return failed
    const words = ['Helo', 'wrld', 'tset', 'spel', 'hello', 'world', 'checker', 'Introduction', "don't", 'colour']
    const flags = sp.check(words)
    check('misspellings are flagged', same(flags.slice(0, 4), [true, true, true, true]), flags)
    check('correct words pass, capitalised and with apostrophes', same(flags.slice(4, 9), [false, false, false, false, false]), flags)
    check('en-US flags British spelling', flags[9] === true, flags)
    check('suggestions for a typo', sp.suggest('Helo').includes('Hello'), sp.suggest('Helo'))
    check('a correct word has no suggestions needed', sp.check(['hello'])[0] === false)

    console.log('personal words')
    check('an unknown name is flagged first', sp.check(['Kallos'])[0] === true)
    sp.add('Kallos')
    check('an added word passes', sp.check(['Kallos'])[0] === false)
    const again = loadSpeller(dir, 'en-US', personal)
    check('added words are kept for the next start', again?.check(['Kallos'])[0] === false)
    check('other typos still flagged after adding', again?.check(['wrld'])[0] === true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return failed
}
