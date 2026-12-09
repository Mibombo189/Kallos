// Permanent deletion (no Recycle Bin) and the guard that keeps "Delete project"
// away from drive roots and the user's own folders. Runs on a temp folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { countFiles, deleteBlockReason, deleteProject, importPaths, remove } from '../src/main/files'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

const rejects = async (p: Promise<unknown>): Promise<boolean> => p.then(() => false, () => true)

export default async function run(): Promise<number> {
  // ---- guard (pure)
  const home = 'C:\\Users\\me'
  const guards = [home, `${home}\\Documents`, `${home}\\Desktop`, `${home}\\Downloads`]
  check('drive root blocked', deleteBlockReason('C:\\', guards) !== null)
  check('drive root without slash blocked', deleteBlockReason('D:', guards) !== null)
  check('home blocked', deleteBlockReason(home, guards) !== null)
  check('Documents blocked', deleteBlockReason(`${home}\\Documents`, guards) !== null)
  check('parent of home blocked', deleteBlockReason('C:\\Users', guards) !== null)
  check('case and trailing slash ignored', deleteBlockReason('c:\\users\\ME\\documents\\', guards) !== null)
  check('project inside Documents allowed', deleteBlockReason(`${home}\\Documents\\Lab Report`, guards) === null, deleteBlockReason(`${home}\\Documents\\Lab Report`, guards))
  check('name that only starts like a guard allowed', deleteBlockReason(`${home}\\Doc`, guards) === null)
  check('empty path blocked', deleteBlockReason('', guards) !== null)

  // ---- real files
  const base = mkdtempSync(join(tmpdir(), 'kallos-files-'))
  try {
    const f = join(base, 'a.tex')
    writeFileSync(f, 'x')
    await remove(f)
    check('file removed permanently', !existsSync(f))

    const d = join(base, 'figs')
    mkdirSync(join(d, 'sub'), { recursive: true })
    writeFileSync(join(d, 'sub', 'p.png'), 'x')
    await remove(d)
    check('folder with contents removed', !existsSync(d))
    check('missing path is an error', await rejects(remove(join(base, 'nope'))))

    const proj = join(base, 'Lab')
    mkdirSync(join(proj, 'sec'), { recursive: true })
    writeFileSync(join(proj, 'Lab.tex'), 'x')
    writeFileSync(join(proj, 'sec', 'a.tex'), 'x')
    mkdirSync(join(proj, '.git'))
    writeFileSync(join(proj, '.git', 'HEAD'), 'x')
    check('countFiles counts every file, hidden folders too', countFiles(proj) === 3, countFiles(proj))

    check('guarded project refused', await rejects(deleteProject(proj, [join(proj, 'sec')])))
    check('refused project left alone', existsSync(join(proj, 'Lab.tex')))
    check('a file is not a project', await rejects(deleteProject(join(proj, 'Lab.tex'), [])))
    await deleteProject(proj, [])
    check('project folder removed', !existsSync(proj))

    // "Replace" on a name clash overwrites for good (was: old file to the Recycle Bin).
    const src = join(base, 'src')
    const dst = join(base, 'dst')
    mkdirSync(src)
    mkdirSync(dst)
    writeFileSync(join(src, 'r.tex'), 'new')
    writeFileSync(join(dst, 'r.tex'), 'old')
    const res = await importPaths([join(src, 'r.tex')], dst, 'copy', async () => ({ choice: 'replace', forAll: false }))
    check('replace succeeds', res.imported.length === 1 && !res.errors.length, res)
    check('replaced file has the new content', readFileSync(join(dst, 'r.tex'), 'utf8') === 'new')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
  return failed
}
