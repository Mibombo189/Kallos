// Typed view of the preload bridge (window.api).
import type {
  AgentTurnError,
  AppInfo,
  CompileRequest,
  CompileResult,
  DocHit,
  DocKey,
  FileNode,
  ImportResult,
  LocalAiStatus,
  PathStat,
  PackageSearchHit,
  Settings,
  SrcIndex,
  SrcIndexRequest,
  SyncTexForwardResult,
  SyncTexInverseResult,
  TexInfo,
  UpdaterState
} from '@shared/types'
import type { FixEntry } from '@shared/memory'
import type { Access, GuestState, HostState, InvitePayload } from '@shared/collab'
import type { BetaMessage, BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages'

export interface RecoveryMap {
  recoveryDir: string
  projectDir: string
}

export interface Api {
  app: {
    info(): Promise<AppInfo>
    setTheme(t: 'dark' | 'light'): Promise<void>
    toggleDevTools(): Promise<void>
    zoom(factor: number): Promise<void>
    log(level: 'info' | 'warn' | 'error', msg: string, extra?: unknown): Promise<void>
    logPath(): Promise<string>
    /** Text under the splash screen while starting. */
    bootStatus(text: string): Promise<void>
    /** Start-up finished: show the window. */
    ready(): Promise<void>
    /** The window is closing (X, Alt+F4, taskbar, File > Exit): answer with closeNow() or do nothing to keep it open. */
    onCloseRequest(cb: () => void): () => void
    closeNow(): Promise<void>
    /** A .tex/.bib Windows asked Kallos to open at start (double-click, Open with). */
    pendingFile(): Promise<string | null>
    /** The same, while Kallos is already running. */
    onOpenFile(cb: (path: string) => void): () => void
    /** Apply the setup wizard's choices once (null when there is nothing to do). */
    firstRun(): Promise<{ settings: Partial<Settings>; download: boolean; pinTip: boolean } | null>
  }
  updates: {
    state(): Promise<UpdaterState>
    check(): Promise<UpdaterState>
    /** Close Kallos (with the save prompt) and install the downloaded update. */
    install(): Promise<void>
    onState(cb: (s: UpdaterState) => void): () => void
  }
  dialog: {
    openFolder(): Promise<string | null>
    openFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null>
    openFiles(title?: string): Promise<string[]>
    openFolders(title?: string): Promise<string[]>
    saveFile(defaultPath?: string): Promise<string | null>
    /** `danger` = label of a destructive button (Cancel becomes the default). */
    confirm(message: string, detail?: string, danger?: string): Promise<boolean>
    /** Native box with several buttons; the last one is Cancel (and Escape). Resolves to the button index. */
    choose(message: string, detail: string | undefined, buttons: string[]): Promise<number>
  }
  fs: {
    tree(root: string): Promise<FileNode>
    read(p: string): Promise<string>
    readBinary(p: string): Promise<Uint8Array>
    write(p: string, c: string): Promise<void>
    create(p: string): Promise<void>
    mkdir(p: string): Promise<void>
    rename(a: string, b: string): Promise<void>
    /** Deletes permanently (no Recycle Bin). */
    remove(p: string): Promise<void>
    copyFile(src: string, dest: string): Promise<void>
    /** Native drag of files out of the window; resolves when the drag ends. */
    startDrag(paths: string[]): Promise<void>
    /** Whether a folder may be deleted as a project, and how many files it holds. */
    projectDeleteInfo(dir: string): Promise<{ blocked: string | null; files: number }>
    deleteProject(dir: string): Promise<void>
    exists(p: string): Promise<boolean>
    stat(p: string): Promise<PathStat>
    search(
      root: string,
      q: string,
      opts: { regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; unsaved?: Record<string, string> }
    ): Promise<{ hits: { file: string; line: number; col: number; len: number; text: string }[]; truncated: boolean; error?: string }>
    import(sources: string[], destDir: string, mode: 'move' | 'copy'): Promise<ImportResult>
    epsPreview(p: string): Promise<string>
    /** Absolute path of a File from a drag-and-drop (Electron webUtils). */
    pathForFile(f: File): string
    watch(root: string | null): Promise<void>
    reveal(p: string): Promise<void>
    onChanged(cb: (paths: string[]) => void): () => void
  }
  spell: {
    /** True for each word the dictionary does not know (all false when the language has no dictionary). */
    check(words: string[]): Promise<boolean[]>
    suggest(word: string): Promise<string[]>
    /** Languages with a bundled dictionary. */
    languages(): Promise<string[]>
    add(word: string): Promise<void>
  }
  shell: {
    openPath(p: string): Promise<string>
    openExternal(url: string): Promise<void>
  }
  tex: {
    detect(force?: boolean): Promise<TexInfo>
    compile(req: CompileRequest): Promise<CompileResult>
    stop(): Promise<void>
    finishSetup(id: string): Promise<TexInfo>
    forward(pdf: string, source: string, line: number, col: number, map?: RecoveryMap): Promise<SyncTexForwardResult[]>
    inverse(pdf: string, page: number, x: number, y: number, map?: RecoveryMap): Promise<SyncTexInverseResult | null>
    searchPackage(pkg: string, pattern: string, max?: number): Promise<{ files: string[]; hits: PackageSearchHit[] }>
    srcIndex(req: SrcIndexRequest): Promise<SrcIndex | null>
    /** Best passages of the installed manuals of these packages (keyword index, main/docs.ts). */
    docSearch(packages: string[], query: string, max?: number): Promise<DocHit[]>
    /** Keys used with a target in the manuals examples: \cmd[key=value]. */
    docKeys(packages: string[], target: string): Promise<DocKey[]>
    /** The folder of the package a completion file describes: other TeX file names (no extension) and the stems its source builds file names from. */
    packageFolder(cwlName: string): Promise<{ files: string[]; stems: string[] }>
    /** Which of these files (listings.sty, beamer.cls) are not installed. */
    missingPackages(files: string[]): Promise<string[]>
    /** Install the package/class providing a file (MiKTeX on-the-fly installer / tlmgr). */
    installPackage(file: string): Promise<{ ok: boolean; message: string }>
    onOutput(cb: (id: string, chunk: string) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
    setKey(provider: string, key: string | null): Promise<void>
    hasKey(provider: string): Promise<boolean>
    listModels(provider: string): Promise<{ ok: boolean; models: string[]; message: string }>
  }
  web: {
    search(q: string): Promise<{ title: string; url: string; snippet: string }[]>
    fetch(url: string, screenshot: boolean, maxDim: number): Promise<{ title: string; url: string; text: string; png?: string }>
  }
  localAi: {
    status(): Promise<LocalAiStatus>
    download(): Promise<LocalAiStatus>
    cancel(): Promise<void>
    remove(): Promise<LocalAiStatus>
    onStatus(cb: (s: LocalAiStatus) => void): () => void
  }
  localProvider: {
    /** Download `name` in Ollama / LM Studio and load it with Kallos's context size. */
    setup(providerId: string, name: string): Promise<{ model: string; vision: boolean | null; tools: boolean | null; ctx: number; warning: string | null }>
    cancel(): Promise<void>
    onProgress(cb: (p: { done: number; total: number; status: string }) => void): () => void
  }
  memory: {
    read(): Promise<FixEntry[]>
    write(entries: FixEntry[]): Promise<void>
  }
  completion: {
    list(): Promise<string[]>
    load(name: string): Promise<string | null>
  }
  collab: {
    hostOpen(root: string): Promise<HostState>
    hostClose(): Promise<void>
    hostState(): Promise<HostState>
    setEnabled(on: boolean): Promise<HostState>
    invite(email: string, access: Access): Promise<{ link: string; id: string }>
    inviteLink(id: string): Promise<string | null>
    setAccess(id: string, access: Access): Promise<void>
    removeInvite(id: string): Promise<void>
    setNetwork(patch: { port?: number; publicAddress?: string; relayUrl?: string }): Promise<HostState>
    hostSend(to: string, msg: unknown, except?: string): Promise<void>
    ownerName(): Promise<string>
    hostMeta(m: { rootFile: string | null; engine: string | null }): Promise<void>
    decodeInvite(text: string): Promise<InvitePayload | null>
    join(text: string, name: string): Promise<GuestState>
    rejoin(projectId: string, name: string): Promise<GuestState>
    joined(): Promise<{ projectId: string; name: string; owner: string; access: string; joinedAt: number }[]>
    forgetJoined(projectId: string): Promise<void>
    leave(purge: boolean): Promise<void>
    guestSend(msg: unknown): Promise<void>
    setLive(rel: string, on: boolean): Promise<void>
    guestFs(op: Record<string, unknown>): Promise<{ ok: boolean; message?: string }>
    guestUpload(sources: string[], destRel: string, move: boolean): Promise<{ imported: number; errors: string[] }>
    pendingInvite(): Promise<string | null>
    onHostState(cb: (s: HostState) => void): () => void
    onGuestState(cb: (s: GuestState) => void): () => void
    onMessage(cb: (from: string, person: string, msg: Record<string, unknown>) => void): () => void
    onInviteLink(cb: (link: string) => void): () => void
  }
  agent: {
    turn(id: string, params: unknown): Promise<{ message?: BetaMessage; error?: AgentTurnError }>
    abort(id: string): Promise<void>
    /** Context window (tokens) of the chosen provider; starts the built-in model's server. */
    contextWindow(): Promise<number>
    onEvent(cb: (id: string, event: BetaRawMessageStreamEvent) => void): () => void
  }
}

declare global {
  interface Window {
    api: Api
  }
}

export const api: Api = window.api
