// Bundles tests/*.test.ts with rolldown (path aliases resolved) and runs them in Node.
import { build } from 'rolldown'
import { readdirSync } from 'fs'
import { resolve } from 'path'
import { pathToFileURL } from 'url'

const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts'))
let failed = 0
for (const f of files) {
  const out = resolve('out-test', f.replace(/\.ts$/, '.mjs'))
  await build({
    input: resolve('tests', f),
    platform: 'node',
    // 'electron' is replaced by a stub so main-process modules load in plain Node.
    resolve: { alias: { '@shared': resolve('src/shared'), electron: resolve('tests/stubs/electron.ts') } },
    output: { file: out, format: 'esm' },
    logLevel: 'warn'
  })
  const mod = await import(pathToFileURL(out).href + '?t=' + Date.now())
  console.log(`\n# ${f}`)
  failed += await mod.default()
}
if (failed) {
  console.error(`\n${failed} test(s) failed`)
  process.exit(1)
}
console.log('\nall tests passed')
