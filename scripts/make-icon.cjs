// Renders the Kallos logo with Electron and writes build/icon.ico + resources/icon.png.
// Run: electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { mkdirSync, writeFileSync } = require('fs')
const { join } = require('path')

// The logo lives in resources/kallos-logo.svg (also used by the title bar, welcome page and splash).
const svg = require('fs').readFileSync(join(__dirname, '..', 'resources', 'kallos-logo.svg'), 'utf8')

function ico(pngs) {
  const count = pngs.length
  const header = Buffer.alloc(6 + 16 * count)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  let offset = header.length
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i
    header.writeUInt8(size >= 256 ? 0 : size, e)
    header.writeUInt8(size >= 256 ? 0 : size, e + 1)
    header.writeUInt8(0, e + 2)
    header.writeUInt8(0, e + 3)
    header.writeUInt16LE(1, e + 4)
    header.writeUInt16LE(32, e + 6)
    header.writeUInt32LE(data.length, e + 8)
    header.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...pngs.map((p) => p.data)])
}

/** 24-bit bottom-up BMP from Electron's top-down BGRA bitmap (rows padded to 4 bytes). */
function bmp24(bgra, w, h) {
  const row = Math.ceil((w * 3) / 4) * 4
  const out = Buffer.alloc(54 + row * h)
  out.write('BM', 0)
  out.writeUInt32LE(out.length, 2)
  out.writeUInt32LE(54, 10)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(w, 18)
  out.writeInt32LE(h, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(row * h, 34)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4
      const d = 54 + (h - 1 - y) * row + x * 3
      out[d] = bgra[s]
      out[d + 1] = bgra[s + 1]
      out[d + 2] = bgra[s + 2]
    }
  }
  return out
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`))
  await new Promise((r) => setTimeout(r, 400))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 })
  const root = join(__dirname, '..')
  mkdirSync(join(root, 'build'), { recursive: true })
  writeFileSync(join(root, 'resources', 'icon.png'), img.resize({ width: 256, height: 256, quality: 'best' }).toPNG())
  writeFileSync(join(root, 'build', 'icon.png'), img.toPNG())
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const pngs = sizes.map((size) => ({ size, data: img.resize({ width: size, height: size, quality: 'best' }).toPNG() }))
  writeFileSync(join(root, 'build', 'icon.ico'), ico(pngs))

  // Installer pictures (NSIS wants 24-bit BMP): the tall welcome/finish sidebar and the page header.
  const logo = svg.replace(/width="512" height="512"/, 'width="100%" height="100%"')
  const page = (w, h, body) =>
    `<html><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden;font-family:'Segoe UI Variable Display','Segoe UI',sans-serif">${body}</body></html>`
  const shots = [
    [
      'installerSidebar.bmp', 164, 314,
      page(164, 314, `<div style="position:relative;height:100%;background:linear-gradient(160deg,#1e1438,#181a20 60%,#0f2a33);color:#e8eaf0;text-align:center">
        <div style="width:96px;height:96px;margin:0 auto;padding-top:70px">${logo}</div>
        <div style="font:600 26px/1 inherit;margin-top:22px;letter-spacing:.5px">Kallos</div>
        <div style="font-size:11px;color:#a9aec0;margin-top:8px">LaTeX editor</div>
        <div style="font-size:10px;color:#80869a;position:absolute;bottom:14px;width:164px">Pantheon Labs</div></div>`)
    ],
    [
      'installerHeader.bmp', 150, 57,
      page(150, 57, `<div style="height:100%;background:#fff;display:flex;align-items:center;gap:10px;padding-left:10px;color:#1e2230">
        <div style="width:38px;height:38px">${logo}</div><div style="font:600 20px/1 inherit">Kallos</div></div>`)
    ]
  ]
  for (const [file, w, h, html] of shots) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 400))
    const shot = (await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })).resize({ width: w, height: h, quality: 'best' })
    writeFileSync(join(root, 'build', file), bmp24(shot.toBitmap(), w, h))
  }
  console.log('icons written')
  app.quit()
})
