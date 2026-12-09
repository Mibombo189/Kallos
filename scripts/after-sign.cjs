// electron-builder afterSign hook (electron-builder has already edited and signed Kallos.exe).
// 1. Write the full version strings, which drops the signature, then sign Kallos.exe again.
// 2. Sign every other .exe/.dll that has no signature yet (llama.cpp, Chromium's DLLs).
//    Files that already carry one, such as Microsoft's runtime DLLs, keep it.
// Without CSC_LINK, packager.signIf() signs nothing and the build stays unsigned.
const { closeSync, openSync, readSync, readdirSync } = require('fs')
const { join } = require('path')
const { setVersionInfo } = require('./after-pack.cjs')

/** True when a PE file has an Authenticode signature (its security data directory is not empty). */
function isSigned(file) {
  const b = Buffer.alloc(4096)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, b, 0, b.length, 0)
  } finally {
    closeSync(fd)
  }
  const pe = b.readUInt32LE(0x3c)
  const dirs = pe + 24 + (b.readUInt16LE(pe + 24) === 0x20b ? 112 : 96) // PE32+ : PE32 optional header
  return b.readUInt32LE(dirs + 4 * 8 + 4) > 0 // data directory 4 = security, +4 = size
}

function* binaries(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* binaries(p)
    else if (/\.(exe|dll)$/i.test(e.name)) yield p
  }
}

exports.default = async function afterSign(context) {
  const exe = setVersionInfo(context)
  if (exe) await context.packager.signIf(exe)
  for (const file of binaries(context.appOutDir)) {
    if (file !== exe && !isSigned(file)) await context.packager.signIf(file)
  }
}

exports.isSigned = isSigned
