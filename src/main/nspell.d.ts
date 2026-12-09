// The parts of nspell (pure-JS Hunspell, MIT) that Kallos uses; the package ships no types.
declare module 'nspell' {
  interface NSpell {
    correct(word: string): boolean
    suggest(word: string): string[]
    add(word: string): NSpell
  }
  function nspell(aff: string | Uint8Array, dic?: string | Uint8Array): NSpell
  export default nspell
}
