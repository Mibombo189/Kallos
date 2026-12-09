// electron-builder afterPack hook: remove helpers the app folder does not need.
// elevate.exe (a UAC elevation helper) is a common antivirus false positive. The
// installer adds its own copy for all-users updates (NsisTarget packs it separately),
// so the plain folder and the portable zip never carry it.
const { existsSync, readFileSync, rmSync, writeFileSync } = require('fs')
const { join } = require('path')

exports.default = async function afterPack(context) {
  for (const f of ['resources/elevate.exe']) {
    const p = join(context.appOutDir, f)
    if (existsSync(p)) {
      rmSync(p, { force: true })
      console.log(`  • removed ${f}`)
    }
  }
}

/**
 * Complete the executable's version information (electron-builder leaves
 * OriginalFilename empty). Programs with missing or inconsistent file metadata look
 * more suspicious to antivirus heuristics. Rewriting the file drops its signature,
 * so the afterSign hook calls this before signing. Returns the exe path, or null.
 */
exports.setVersionInfo = function setVersionInfo(context) {
  const name = context.packager.appInfo.productFilename
  const exePath = join(context.appOutDir, `${name}.exe`)
  if (!existsSync(exePath)) return null
  const ResEdit = require('resedit')
  const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true })
  const res = ResEdit.NtExecutableResource.from(exe)
  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries)
  if (!vi) return exePath
  const version = context.packager.appInfo.version
  const values = {
    CompanyName: 'Pantheon Labs',
    FileDescription: 'Kallos LaTeX editor',
    InternalName: name,
    OriginalFilename: `${name}.exe`,
    ProductName: 'Kallos',
    LegalCopyright: `Copyright © ${new Date().getFullYear()} Pantheon Labs (GPL-3.0-or-later)`,
    Comments: 'A LaTeX editor with error-tolerant builds, package-aware completion and live collaboration.',
    ProductVersion: version,
    FileVersion: version
  }
  const langs = vi.getAllLanguagesForStringValues()
  for (const lang of langs.length ? langs : [{ lang: 1033, codepage: 1200 }]) vi.setStringValues(lang, values)
  vi.outputToResourceEntries(res.entries)
  res.outputResource(exe)
  writeFileSync(exePath, Buffer.from(exe.generate()))
  console.log(`  • set version information of ${name}.exe`)
  return exePath
}
