import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, session, shell, nativeTheme } from 'electron'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, isAbsolute, join } from 'path'
import type { CompileRequest, Settings, SrcIndexRequest } from '@shared/types'
import { buildSrcIndex } from './srcindex'
import { docKeys, docSearch, invalidateDocs } from './docs'
import { installFor, missingFiles } from './pkginstall'
import { aiConfig, SAFE_URL } from '@shared/types'
import { contextWindow } from '@shared/context'
import { setupLmStudio, setupOllama } from './localProviders'
import { abortTurn, listModels, resetClient, runTurn } from './agent'
import { compile, stopCompile } from './compiler'
import {
  countFiles,
  createDir,
  createFile,
  deleteBlockReason,
  deleteProject,
  epsPreview,
  importPaths,
  searchProject,
  statPath,
  listTree,
  readBinary,
  readText,
  remove,
  rename,
  searchPackageSource,
  watchFolder,
  writeText
} from './files'
import { hasApiKey, loadSettings, saveSettings, setApiKey } from './settings'
import { readJournal, writeJournal } from './memory'
import { cancelDownload, deleteModel, downloadModel, ensureServer, localAiStatus, stopServer } from './localAi'
import { closeWebWindow, fetchPage, webSearch } from './webTools'
import type { FixEntry } from '@shared/memory'
import { forward, inverse } from './synctex'
import { detectTex, finishMikTexSetup, packageFolder } from './tex'
import { log, logPath } from './log'
import { loadSpeller, spellLanguages, type Speller } from './spell'
import { inviteFromArgv, registerCollabIpc } from './collab/ipc'
import { messageBox, startAutomation, takeSavePath } from './automation'
import * as collabHost from './collab/host'
import * as collabGuest from './collab/guest'
import { addFootprint, fileFromArgv, firstRunActions, kallosDirOf, parseChoices, portableDataDir } from './installation'
import { initUpdater, updaterState, checkForUpdates, installUpdateNow } from './updater'

// The portable copy (the zip) keeps all its data in a "data" folder beside Kallos.exe.
const portableDir = (() => {
  const d = portableDataDir(process.execPath, app.isPackaged, existsSync)
  if (!d) return null
  try {
    mkdirSync(d, { recursive: true })
    app.setPath('userData', d)
    return d
  } catch {
    return null // read-only folder (e.g. unzipped into Program Files): use the normal profile
  }
})()

// "--kallos-profile=<name>" runs a separate profile (own settings, recent
// folders and collaboration identity), e.g. to try collaboration on one PC.
// ("--texide-profile=" from before the rename still works.)
const profileArg = process.argv.find((a) => /^--(kallos|texide)-profile=/.test(a))
if (profileArg) {
  const name = profileArg.replace(/^--(kallos|texide)-profile=/, '').replace(/[^\w-]/g, '') || 'alt'
  app.setPath('userData', join(app.getPath('appData'), `Kallos-${name}`))
}

// The app was called TeXIDE before: bring its own data (settings, API keys,
// collaboration invitations, "shared with me") over to the new profile once.
//
// Only Kallos's own files are copied, never the Chromium files of the old
// profile ("Local State", cookies, storage). Reading another Chromium profile's
// "Local State" is what password stealers do, and antivirus identity-protection
// engines block a program that does it (Norton: IDP.ALEXA).
const MIGRATE = ['settings.json', 'collab.json', 'shared-with-me.json', 'anthropic.key', 'keys']
;(() => {
  const now = app.getPath('userData')
  if (portableDir && !profileArg) return
  const old = join(app.getPath('appData'), basename(now).replace(/^Kallos/, 'TeXIDE'))
  if (existsSync(join(now, 'settings.json')) || !existsSync(join(old, 'settings.json'))) return
  try {
    mkdirSync(now, { recursive: true })
    for (const item of MIGRATE) {
      const from = join(old, item)
      if (existsSync(from) && !existsSync(join(now, item))) cpSync(from, join(now, item), { recursive: true })
    }
  } catch {
    /* start fresh if the copy fails */
  }
})()

// One window per profile; a second launch (clicking an invitation link, double-clicking
// a .tex/.bib file) is handed to the running instance.
const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}
let pendingInvite: string | null = inviteFromArgv(process.argv)
let pendingFile: string | null = fileFromArgv(process.argv, isFile)
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    const link = inviteFromArgv(argv)
    const file = fileFromArgv(argv, isFile)
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
      if (link) win.webContents.send('collab:inviteLink', link)
      if (file) win.webContents.send('app:openFile', file)
    } else {
      if (link) pendingInvite = link
      if (file) pendingFile = file
    }
  })
}
// kallos:// and texide:// invitation links and the .tex/.bib associations are registered by
// the installer (electron-builder.yml), never at start-up: registry writes by a starting app
// count against it in antivirus heuristics, and the portable copy must not write any.

/** Remember each project ".kallos" folder Kallos creates, so "Remove everything" can delete it. */
function recordFootprint(p: string): void {
  const dir = kallosDirOf(p)
  if (!dir) return
  // UTF-16LE: the uninstaller (FileReadUTF16LE in build/installer.nsh) reads it without
  // mangling folder names in other scripts.
  const file = join(app.getPath('userData'), 'footprint.txt')
  try {
    const next = addFootprint(existsSync(file) ? readFileSync(file, 'utf16le') : '', dir)
    if (next !== null) writeFileSync(file, next, 'utf16le')
  } catch {
    /* best effort: a missing entry only means the folder survives a full removal */
  }
}

let win: BrowserWindow | null = null
// The renderer answers close requests (unsaved changes) once it has started and while it is alive.
let allowClose = false
let rendererUp = false
let rendererHung = false

const OVERLAY = {
  dark: { color: '#181a20', symbolColor: '#c9ced8', height: 38 },
  light: { color: '#eef0f4', symbolColor: '#2b2f38', height: 38 }
}

function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
}

let dragImage: Electron.NativeImage | null = null
const dragIcon = (): Electron.NativeImage => (dragImage ??= nativeImage.createFromPath(join(resourcesDir(), 'icon.png')).resize({ width: 32 }))

/** Folders "Delete project" refuses to delete (or any folder containing them). */
const protectedFolders = (): string[] => [
  ...(['home', 'desktop', 'documents', 'downloads', 'userData'] as const).map((n) => app.getPath(n)),
  dirname(app.getPath('exe')),
  app.getAppPath()
]

/** Interface scale: zoom the page and keep the window buttons the same height as the title bar. */
function applyZoom(factor: number): void {
  const f = Math.max(0.7, Math.min(2.5, factor || 1))
  if (!win || win.isDestroyed()) return
  win.webContents.setZoomFactor(f)
  // The layout needs about 783 x 487 CSS px (900 x 560 at the default 115%): grow the minimum window with the scale.
  const area = screen.getDisplayMatching(win.getBounds()).workAreaSize
  const k = Math.max(f, 1.15)
  win.setMinimumSize(Math.min(area.width, Math.round(783 * k)), Math.min(area.height, Math.round(487 * k)))
  try {
    const theme = loadSettings().theme
    win.setTitleBarOverlay({ ...OVERLAY[theme], height: Math.round(38 * f) })
  } catch {
    /* not supported */
  }
}

// ------------------------------------------------------------ splash screen

let splash: BrowserWindow | null = null
let splashShownAt = 0
let mainShown = false

/** A small animated window shown while the editor loads (resources/splash.html). */
function createSplash(): void {
  const file = join(resourcesDir(), 'splash.html')
  if (!existsSync(file)) return
  splash = new BrowserWindow({
    width: 540,
    height: 360,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    center: true,
    show: false,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    icon: join(resourcesDir(), 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  splash.once('ready-to-show', () => {
    splash?.show()
    splashShownAt = Date.now()
  })
  splash.on('closed', () => (splash = null))
  void splash.loadFile(file)
}

function splashStatus(text: string): void {
  if (splash && !splash.isDestroyed()) void splash.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(text)})`).catch(() => undefined)
}

/** Show the editor and fade the splash out (it stays at least ~1.6 s so its animation can finish). */
function revealMain(): void {
  if (mainShown || !win || win.isDestroyed()) return
  const wait = splash ? Math.max(0, 1600 - (Date.now() - (splashShownAt || Date.now()))) : 0
  setTimeout(() => {
    if (mainShown || !win || win.isDestroyed()) return
    mainShown = true
    win.show()
    win.focus()
    const s = splash
    if (s && !s.isDestroyed()) {
      void s.webContents.executeJavaScript('window.fadeOut && window.fadeOut()').catch(() => undefined)
      setTimeout(() => !s.isDestroyed() && s.close(), 280)
    }
  }, wait)
}

function createWindow(): void {
  const settings = loadSettings()
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: settings.theme === 'dark' ? '#14161b' : '#f6f7f9',
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...OVERLAY[settings.theme], height: Math.round(38 * (settings.uiScale || 1)) },
    icon: join(resourcesDir(), 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // On only when the setting is (applySpellcheck); then prose fields are checked too.
      spellcheck: true
    }
  })
  // Shown when the renderer reports it has finished starting (app:ready), with a fallback.
  win.once('ready-to-show', () => {
    if (!splash) revealMain()
    setTimeout(revealMain, 20000)
  })
  win.webContents.on('did-finish-load', () => applyZoom(loadSettings().uiScale))
  // The assistant's hidden browser window must not keep the app running.
  win.on('closed', closeWebWindow)
  // X button, Alt+F4, taskbar close and File > Exit all arrive here: the renderer asks about unsaved files.
  win.on('close', (e) => {
    if (allowClose || !rendererUp || rendererHung || win!.webContents.isCrashed()) return
    e.preventDefault()
    win!.webContents.send('app:close-request')
  })
  win.on('unresponsive', () => (rendererHung = true))
  win.on('responsive', () => (rendererHung = false))
  win.webContents.on('did-start-loading', () => (rendererUp = false))
  // Ctrl+wheel and Ctrl+= zoom are handled by the app (interface scale setting).
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (SAFE_URL.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file://')) {
      e.preventDefault()
      if (SAFE_URL.test(url)) void shell.openExternal(url)
    }
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** Plain text fields use Chromium's checker (on Windows: the Windows spell checker), on only while the setting is. */
function applySpellcheck(s: Settings): void {
  const ses = session.defaultSession
  ses.setSpellCheckerEnabled(s.spellcheck)
  if (s.spellcheck && ses.availableSpellCheckerLanguages.includes(s.spellLang)) ses.setSpellCheckerLanguages([s.spellLang])
}

const dictionariesDir = (): string => join(resourcesDir(), 'dictionaries')
let spellCache: { lang: string; sp: Speller | null } | undefined
/** The editor's speller for the chosen language, loaded on first use (about 0.1 s). */
function speller(): Speller | null {
  const lang = loadSettings().spellLang
  if (spellCache?.lang !== lang) spellCache = { lang, sp: loadSpeller(dictionariesDir(), lang, join(app.getPath('userData'), 'dictionary.txt')) }
  return spellCache.sp
}

function registerIpc(): void {
  const wc = (): Electron.WebContents => win!.webContents

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    userData: app.getPath('userData'),
    resourcesDir: resourcesDir(),
    documents: app.getPath('documents'),
    electron: process.versions.electron
  }))
  ipcMain.handle('win:theme', (_e, theme: 'dark' | 'light') => {
    nativeTheme.themeSource = theme
    try {
      win?.setTitleBarOverlay({ ...OVERLAY[theme], height: Math.round(38 * (loadSettings().uiScale || 1)) })
    } catch {
      /* not supported */
    }
  })
  ipcMain.handle('win:zoom', (_e, factor: number) => applyZoom(factor))
  ipcMain.handle('win:toggleDevTools', () => win?.webContents.toggleDevTools())

  ipcMain.handle('dialog:openFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:openFile', async (_e, filters?: Electron.FileFilter[]) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:openFiles', async (_e, title?: string) => {
    const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('dialog:openFolders', async (_e, title?: string) => {
    const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'multiSelections'] })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('dialog:saveFile', async (_e, defaultPath?: string) => {
    const test = takeSavePath()
    if (test) return test
    const r = await dialog.showSaveDialog(win!, { defaultPath })
    return r.canceled ? null : r.filePath
  })
  // `danger` names the button of a destructive action; Cancel is then the default.
  ipcMain.handle('dialog:confirm', async (_e, message: string, detail?: string, danger?: string) => {
    const r = await messageBox(win!, {
      type: danger ? 'warning' : 'question',
      buttons: [danger || 'OK', 'Cancel'],
      defaultId: danger ? 1 : 0,
      cancelId: 1,
      message,
      detail
    })
    return r === 0
  })
  // Several choices; the last button is Cancel (also Escape). Returns the button index.
  ipcMain.handle('dialog:choose', (_e, message: string, detail: string | undefined, buttons: string[]) =>
    messageBox(win!, { type: 'question', buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true, message, detail })
  )
  ipcMain.handle('app:closeNow', () => {
    allowClose = true
    win?.close()
  })

  ipcMain.handle('fs:tree', (_e, root: string) => listTree(root))
  ipcMain.handle('fs:read', (_e, p: string) => readText(p))
  ipcMain.handle('fs:readBinary', (_e, p: string) => readBinary(p))
  ipcMain.handle('fs:write', async (_e, p: string, c: string) => {
    const r = await writeText(p, c)
    recordFootprint(p)
    return r
  })
  ipcMain.handle('fs:create', async (_e, p: string) => {
    const r = await createFile(p)
    recordFootprint(p)
    return r
  })
  ipcMain.handle('fs:mkdir', async (_e, p: string) => {
    const r = await createDir(p)
    recordFootprint(join(p, 'x'))
    return r
  })
  ipcMain.handle('fs:rename', (_e, a: string, b: string) => rename(a, b))
  ipcMain.handle('fs:remove', (_e, p: string) => remove(p))
  ipcMain.handle('fs:copyFile', (_e, src: string, dest: string) => {
    if (!isAbsolute(src) || !isAbsolute(dest)) throw new Error('Absolute paths expected')
    copyFileSync(src, dest)
  })
  // Native drag so files can leave the window (Explorer gets a copy); resolves when the drag ends.
  ipcMain.handle('fs:startDrag', (e, paths: string[]) => {
    const files = paths.filter((p) => typeof p === 'string' && isAbsolute(p) && existsSync(p))
    if (files.length) e.sender.startDrag({ file: files[0], files, icon: dragIcon() })
  })
  ipcMain.handle('project:deleteInfo', (_e, dir: string) => {
    const blocked = deleteBlockReason(dir, protectedFolders())
    return { blocked, files: blocked ? 0 : countFiles(dir) }
  })
  ipcMain.handle('project:delete', (_e, dir: string) => deleteProject(dir, protectedFolders()))
  ipcMain.handle('fs:exists', (_e, p: string) => existsSync(p))
  ipcMain.handle('fs:stat', (_e, p: string) => statPath(p))
  ipcMain.handle('fs:search', (_e, root: string, q: string, opts: { regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; unsaved?: Record<string, string> }) => searchProject(root, q, opts))
  ipcMain.handle('fs:import', (_e, sources: string[], destDir: string, mode: 'move' | 'copy') =>
    importPaths(sources, destDir, mode, async (name, remaining) => {
      const r = await dialog.showMessageBox(win!, {
        type: 'question',
        message: `"${name}" already exists in this folder.`,
        detail: 'Replace deletes the existing item permanently.',
        buttons: ['Replace', 'Keep both', 'Skip', 'Cancel'],
        defaultId: 1,
        cancelId: 3,
        checkboxLabel: remaining > 0 ? `Do this for the other ${remaining} item(s)` : undefined,
        checkboxChecked: false
      })
      const choice = (['replace', 'keep-both', 'skip', 'cancel'] as const)[r.response]
      return { choice, forAll: r.checkboxChecked }
    })
  )
  ipcMain.handle('fs:epsPreview', async (_e, p: string) => epsPreview(await detectTex(loadSettings().texBinDirOverride), p))
  ipcMain.handle('fs:watch', (_e, root: string | null) => watchFolder(root, wc()))
  ipcMain.handle('fs:reveal', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('shell:openPath', (_e, p: string) => shell.openPath(p))
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (SAFE_URL.test(url)) return shell.openExternal(url)
    return undefined
  })

  ipcMain.handle('tex:detect', async (_e, force?: boolean) => {
    const info = await detectTex(loadSettings().texBinDirOverride, !!force)
    log('info', 'tex:detect', { found: info.found, binDir: info.binDir, version: info.version, problems: info.problems })
    return info
  })
  ipcMain.handle('tex:compile', async (_e, req: CompileRequest) => {
    // Re-detect if the cached result says "not found" (e.g. TeX installed after start-up).
    let info = await detectTex(loadSettings().texBinDirOverride)
    if (!info.found) info = await detectTex(loadSettings().texBinDirOverride, true)
    log('info', 'tex:compile start', { root: req.rootFile, engine: req.engine, tolerant: req.tolerant, found: info.found })
    try {
      const r = await compile(req, info, (chunk) => {
        if (!wc().isDestroyed()) wc().send('tex:output', req.id, chunk)
      })
      log('info', 'tex:compile done', { status: r.status, passes: r.passes, ms: r.durationMs, fatal: r.parsed.fatalReason })
      return r
    } catch (e) {
      log('error', 'tex:compile crashed', e)
      throw e
    }
  })
  ipcMain.handle('tex:finishSetup', async (_e, id: string) => {
    const info = await detectTex(loadSettings().texBinDirOverride, true)
    log('info', 'tex:finishSetup start', { binDir: info.binDir, needsSetup: info.needsSetup })
    const ok = await finishMikTexSetup(info, (chunk) => {
      if (!wc().isDestroyed()) wc().send('tex:output', id, chunk)
    })
    const after = await detectTex(loadSettings().texBinDirOverride, true)
    log('info', 'tex:finishSetup done', { ok, needsSetup: after.needsSetup, problems: after.problems })
    return after
  })
  ipcMain.handle('app:log',(_e, level: 'info' | 'warn' | 'error', msg: string, extra?: unknown) => log(level, `[ui] ${msg}`, extra))
  ipcMain.handle('app:logPath', () => logPath())
  ipcMain.handle('app:bootStatus', (_e, text: string) => splashStatus(String(text).slice(0, 80)))
  ipcMain.handle('app:ready', () => {
    rendererUp = true
    revealMain()
  })
  ipcMain.handle('tex:stop', () => stopCompile())
  ipcMain.handle(
    'tex:forward',
    async (_e, pdf: string, source: string, line: number, col: number, map?: { recoveryDir: string; projectDir: string }) =>
      forward(await detectTex(loadSettings().texBinDirOverride), pdf, source, line, col, map)
  )
  ipcMain.handle(
    'tex:inverse',
    async (_e, pdf: string, page: number, x: number, y: number, map?: { recoveryDir: string; projectDir: string }) =>
      inverse(await detectTex(loadSettings().texBinDirOverride), pdf, page, x, y, map)
  )
  ipcMain.handle('tex:missingPackages', async (_e, files: string[]) => missingFiles(await detectTex(loadSettings().texBinDirOverride), files))
  ipcMain.handle('tex:installPackage', async (_e, file: string) => {
    const r = await installFor(await detectTex(loadSettings().texBinDirOverride), file, (s) => {
      if (!wc().isDestroyed()) wc().send('tex:output', 'install', s)
    })
    if (r.ok) invalidateDocs()
    return r
  })
  ipcMain.handle('tex:docSearch', async (_e, packages: string[], query: string, max?: number) =>
    docSearch(await detectTex(loadSettings().texBinDirOverride), packages, query, max).catch(() => [])
  )
  ipcMain.handle('tex:docKeys', async (_e, packages: string[], target: string) =>
    docKeys(await detectTex(loadSettings().texBinDirOverride), packages, target).catch(() => [])
  )
  ipcMain.handle('tex:packageFolder', async (_e, cwlName: string) =>
    packageFolder(await detectTex(loadSettings().texBinDirOverride), String(cwlName)).catch(() => ({ files: [], stems: [] }))
  )
  ipcMain.handle('tex:srcIndex', async (_e, req: SrcIndexRequest) => {
    try {
      return await buildSrcIndex(await detectTex(loadSettings().texBinDirOverride), req)
    } catch (e) {
      log('warn', 'srcindex failed', String(e))
      return null
    }
  })
  ipcMain.handle('tex:searchPackage', async (_e, pkg: string, pattern: string, max?: number) =>
    searchPackageSource(await detectTex(loadSettings().texBinDirOverride), pkg, pattern, max)
  )

  ipcMain.handle('memory:read', () => readJournal())
  ipcMain.handle('memory:write', (_e, entries: FixEntry[]) => writeJournal(entries))
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('spell:languages', () => spellLanguages(dictionariesDir()))
  ipcMain.handle('spell:check', (_e, words: unknown) => {
    const list = Array.isArray(words) ? words.slice(0, 5000).map(String) : []
    return speller()?.check(list) ?? list.map(() => false)
  })
  ipcMain.handle('spell:suggest', (_e, word: unknown) => speller()?.suggest(String(word).slice(0, 64)).slice(0, 8) ?? [])
  ipcMain.handle('spell:add', (_e, word: unknown) => speller()?.add(String(word)))
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => {
    const s = saveSettings(patch)
    if ('spellcheck' in patch || 'spellLang' in patch) applySpellcheck(s)
    if ('autoUpdate' in patch) initUpdater()
    // The built-in AI runs only while it is the chosen provider and AI is on; a new context size needs a restart.
    if (!s.aiEnabled || s.aiProvider !== 'kallos' || 'aiLocalContext' in patch) stopServer()
    return s
  })
  // Context window of the chosen provider; for the built-in model this starts its server.
  ipcMain.handle('agent:contextWindow', async () => {
    const s = loadSettings()
    const { provider } = aiConfig(s)
    const ctx = provider.id === 'kallos' && s.aiEnabled ? await ensureServer().then((x) => x.ctx, () => null) : null
    return contextWindow(provider, s, ctx)
  })
  let setupCtrl: AbortController | null = null
  ipcMain.handle('localProvider:setup', async (e, providerId: string, name: string) => {
    const s = loadSettings()
    if (!s.aiEnabled) throw new Error('The AI assistant is turned off in Settings › AI assistant.')
    const { provider, baseUrl } = aiConfig({ ...s, aiProvider: String(providerId) })
    const setup = provider.id === 'ollama' ? setupOllama : provider.id === 'lmstudio' ? setupLmStudio : null
    if (!setup || !String(name).trim()) throw new Error(`Enter a model name to install in ${provider.label}.`)
    setupCtrl?.abort()
    const ctrl = new AbortController()
    setupCtrl = ctrl
    try {
      return await setup(baseUrl, String(name).trim(), s.aiContext[provider.id] || 16384, (p) => e.sender.send('localProvider:progress', p), ctrl.signal)
    } catch (err) {
      const m = (err as Error).message
      throw new Error(/fetch failed|ECONNREFUSED/i.test(m) ? `Could not reach ${provider.label} at ${baseUrl}. Start ${provider.label.replace(/ \(.*/, '')} and try again.` : m)
    } finally {
      if (setupCtrl === ctrl) setupCtrl = null
    }
  })
  ipcMain.handle('localProvider:cancel', () => setupCtrl?.abort())
  const lookupsOn = (): boolean => loadSettings().aiEnabled && loadSettings().aiWebLookups
  ipcMain.handle('web:search', (_e, q: string) => {
    if (!lookupsOn()) throw new Error('Online lookups are turned off in Settings › AI assistant.')
    return webSearch(String(q))
  })
  ipcMain.handle('web:fetch', (_e, url: string, shot: boolean, maxDim: number) => {
    if (!lookupsOn()) throw new Error('Online lookups are turned off in Settings › AI assistant.')
    return fetchPage(String(url), !!shot, Math.min(1568, Math.max(256, Number(maxDim) || 1024)))
  })
  ipcMain.handle('localAi:status', () => localAiStatus())
  ipcMain.handle('localAi:download', () => downloadModel())
  ipcMain.handle('localAi:cancel', () => cancelDownload())
  ipcMain.handle('localAi:delete', () => deleteModel())
  ipcMain.handle('settings:setKey', (_e, provider: string, key: string | null) => {
    setApiKey(provider, key)
    resetClient()
  })
  ipcMain.handle('settings:hasKey', (_e, provider: string) => hasApiKey(provider))
  ipcMain.handle('ai:listModels', (_e, provider: string) => listModels(provider))

  const cwlDir = (): string => join(resourcesDir(), 'completion')
  ipcMain.handle('completion:list', () => {
    try {
      return readdirSync(cwlDir())
        .filter((f) => f.endsWith('.cwl'))
        .map((f) => f.slice(0, -4))
    } catch {
      return []
    }
  })
  ipcMain.handle('completion:load', (_e, name: string) => {
    if (!/^[\w.+-]+$/.test(name)) return null
    const p = join(cwlDir(), `${name}.cwl`)
    return existsSync(p) ? readFileSync(p, 'utf8') : null
  })

  ipcMain.handle('app:pendingInvite', () => {
    const l = pendingInvite
    pendingInvite = null
    return l
  })
  ipcMain.handle('app:pendingFile', () => {
    const f = pendingFile
    pendingFile = null
    return f
  })
  // The setup wizard's choices (resources\installer-choices.ini), applied once per user profile.
  ipcMain.handle('app:firstRun', () => {
    const ini = join(resourcesDir(), 'installer-choices.ini')
    const choices = existsSync(ini) ? parseChoices(readFileSync(ini, 'utf8')) : null
    const act = firstRunActions(choices, loadSettings().setupChoicesDone, localAiStatus().installed)
    if (!act) return null
    saveSettings({ ...act.settings, setupChoicesDone: true })
    log('info', 'first run after setup', act)
    if (act.download) void downloadModel()
    return act
  })
  ipcMain.handle('updates:state', () => updaterState())
  ipcMain.handle('updates:check', () => checkForUpdates())
  ipcMain.handle('updates:install', () => installUpdateNow())
  registerCollabIpc(wc)

  ipcMain.handle('agent:turn', (_e, id: string, params) => runTurn(wc(), id, params))
  ipcMain.handle('agent:abort', (_e, id: string) => abortTurn(id))
}

process.on('uncaughtException', (e) => log('error', 'uncaughtException', e))
process.on('unhandledRejection', (e) => log('error', 'unhandledRejection', e))

app.whenReady().then(() => {
  app.setAppUserModelId('org.kallos.app')
  log('info', `start v${app.getVersion()} electron ${process.versions.electron}`, {
    packaged: app.isPackaged,
    cwd: process.cwd(),
    exe: process.execPath,
    localAppData: process.env.LOCALAPPDATA,
    path: process.env.PATH
  })
  registerIpc()
  // The title bar draws its own menus. Electron's default menu would add Ctrl+R (reload, dropping unsaved
  // edits without the save prompt), Ctrl+W (close the window) and Ctrl+Shift+I to the release.
  Menu.setApplicationMenu(null)
  applySpellcheck(loadSettings())
  session.defaultSession.on('spellcheck-dictionary-download-failure', (_e, lang) => log('warn', 'spell check dictionary download failed', lang))
  createSplash()
  createWindow()
  startAutomation(() => win)
  initUpdater()
  win?.webContents.on('console-message', (event) => {
    const e = event as unknown as { level: string | number; message: string; sourceId?: string; lineNumber?: number }
    if (e.level === 'error' || e.level === 'warning' || e.level === 2 || e.level === 3) {
      log(e.level === 'error' || e.level === 3 ? 'error' : 'warn', `[renderer] ${e.message}`, e.sourceId ? `${e.sourceId}:${e.lineNumber}` : undefined)
    }
  })
  win?.webContents.on('render-process-gone', (_e, d) => log('error', 'render-process-gone', d))
  win?.webContents.on('did-fail-load', (_e, code, desc) => log('error', 'did-fail-load', { code, desc }))
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', stopServer)

app.on('window-all-closed', () => {
  stopCompile()
  collabHost.hostClose()
  collabGuest.leave(false)
  if (process.platform !== 'darwin') app.quit()
})
