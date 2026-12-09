// Manual keyword index: chunking, BM25 ranking, example keys, and finding manuals in the doc tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { bm25, buildIndex, chunkText, exampleKeys, pdfsNear } from '../src/main/docs'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  const text = [
    'The package draws fractals.\n\nUse \\psfractal[type=Julia, dIter=30](0,0)(1,1) for Julia sets.',
    'Colours are set with\n\n\\psfractal[type=Mandel,xWidth=4cm]\n\nand \\psfractal[ type = Julia ].',
    'An unrelated page about tables and rules.'
  ].join('\f')
  const chunks = chunkText(text)
  check('chunks carry pages', chunks.length >= 3 && chunks[0].page === 1 && chunks[chunks.length - 1].page === 3, chunks)

  const ix = buildIndex('pst-fractal', { pdf: 'x.pdf', mtime: 0, chunks })
  const hits = bm25(ix, ['psfractal', 'julia'])
  check('bm25 ranks the matching passage first', hits.length > 0 && chunks[hits[0].i].text.includes('Julia sets'), hits)
  check('bm25 skips passages without the words', !hits.some((h) => chunks[h.i].page === 3), hits)

  const keys = exampleKeys(chunks, '\\psfractal', 'pst-fractal')
  const type = keys.find((k) => k.key === 'type')
  check('example keys counted', type?.count === 3 && keys[0].key === 'type', keys)
  check('example values collected', !!type && type.values.includes('Julia') && type.values.includes('Mandel'), type)
  check('example keys of other forms', keys.some((k) => k.key === 'dIter') && keys.some((k) => k.key === 'xWidth'), keys)
  check('no keys for an unknown target', exampleKeys(chunks, '\\nothing', 'x').length === 0)

  // TeX Directory Structure: tex/<format>/<folder>/x.sty -> doc/<any format>/<folder>/*.pdf, own name first.
  const root = mkdtempSync(join(tmpdir(), 'kallos-docs-'))
  try {
    mkdirSync(join(root, 'tex', 'latex', 'pst-fractal'), { recursive: true })
    mkdirSync(join(root, 'doc', 'generic', 'pst-fractal'), { recursive: true })
    writeFileSync(join(root, 'tex', 'latex', 'pst-fractal', 'pst-fractal.sty'), '')
    writeFileSync(join(root, 'doc', 'generic', 'pst-fractal', 'other.pdf'), '')
    writeFileSync(join(root, 'doc', 'generic', 'pst-fractal', 'pst-fractal-doc.pdf'), '')
    const pdfs = pdfsNear(join(root, 'tex', 'latex', 'pst-fractal', 'pst-fractal.sty'), 'pst-fractal')
    check('manual found in another format folder', pdfs.length === 2 && pdfs[0].endsWith('pst-fractal-doc.pdf'), pdfs)
    check('no doc tree, no manuals', pdfsNear(join(root, 'elsewhere', 'x.sty'), 'x').length === 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  return failed
}
