// Spell checking for the editor with Hunspell dictionaries shipped in resources/dictionaries/<lang>/
// (index.aff + index.dic), read by nspell. Electron's own checker is not used for this: on Windows it hands
// languages to the Windows spell checker, and the renderer's webFrame.isWordMisspelled then calls every word correct.

import nspell from 'nspell'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'

export interface Speller {
  /** True for each word the dictionary does not know. */
  check(words: readonly string[]): boolean[]
  suggest(word: string): string[]
  /** Accept a word from now on and in later sessions (kept in the personal word file). */
  add(word: string): void
}

const files = (dir: string, lang: string): string[] => [join(dir, lang, 'index.aff'), join(dir, lang, 'index.dic')]

/** Languages with a dictionary: sub-folders holding index.aff and index.dic. */
export function spellLanguages(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && files(dir, e.name).every((f) => existsSync(f)))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

/** A word worth keeping: letters, apostrophes, hyphens, dots; no line breaks or paths. */
const WORD = /^[\p{L}\p{M}'’.-]{1,64}$/u

export function loadSpeller(dir: string, lang: string, personalFile: string): Speller | null {
  // Only listed languages: also keeps a crafted name from reaching outside the folder.
  if (!spellLanguages(dir).includes(lang)) return null
  const [aff, dic] = files(dir, lang)
  const sp = nspell(readFileSync(aff), readFileSync(dic))
  try {
    for (const w of readFileSync(personalFile, 'utf8').split(/\r?\n/)) if (WORD.test(w.trim())) sp.add(w.trim())
  } catch {
    // no personal words yet
  }
  return {
    check: (words) => words.map((w) => !sp.correct(w)),
    suggest: (w) => sp.suggest(w),
    add: (w) => {
      const word = w.trim()
      if (!WORD.test(word)) return
      sp.add(word)
      mkdirSync(dirname(personalFile), { recursive: true })
      appendFileSync(personalFile, word + '\n')
    }
  }
}
