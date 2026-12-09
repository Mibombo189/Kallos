import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as T))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    setTheme: (t: 'dark' | 'light') => ipcRenderer.invoke('win:theme', t),
    toggleDevTools: () => ipcRenderer.invoke('win:toggleDevTools'),
    zoom: (f: number) => ipcRenderer.invoke('win:zoom', f),
    log: (level: string, msg: string, extra?: unknown) => ipcRenderer.invoke('app:log', level, msg, extra),
    logPath: () => ipcRenderer.invoke('app:logPath'),
    bootStatus: (text: string) => ipcRenderer.invoke('app:bootStatus', text),
    ready: () => ipcRenderer.invoke('app:ready'),
    onCloseRequest: (cb: () => void) => on('app:close-request', cb),
    closeNow: () => ipcRenderer.invoke('app:closeNow'),
    pendingFile: () => ipcRenderer.invoke('app:pendingFile'),
    onOpenFile: (cb: (path: string) => void) => on('app:openFile', cb),
    firstRun: () => ipcRenderer.invoke('app:firstRun')
  },
  updates: {
    state: () => ipcRenderer.invoke('updates:state'),
    check: () => ipcRenderer.invoke('updates:check'),
    install: () => ipcRenderer.invoke('updates:install'),
    onState: (cb: (s: unknown) => void) => on('updates:state', cb)
  },
  dialog: {
    openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
    openFile: (filters?: { name: string; extensions: string[] }[]) => ipcRenderer.invoke('dialog:openFile', filters),
    openFiles: (title?: string) => ipcRenderer.invoke('dialog:openFiles', title),
    openFolders: (title?: string) => ipcRenderer.invoke('dialog:openFolders', title),
    saveFile: (defaultPath?: string) => ipcRenderer.invoke('dialog:saveFile', defaultPath),
    confirm: (message: string, detail?: string, danger?: string) => ipcRenderer.invoke('dialog:confirm', message, detail, danger),
    choose: (message: string, detail: string | undefined, buttons: string[]) => ipcRenderer.invoke('dialog:choose', message, detail, buttons)
  },
  fs: {
    tree: (root: string) => ipcRenderer.invoke('fs:tree', root),
    read: (p: string) => ipcRenderer.invoke('fs:read', p),
    readBinary: (p: string) => ipcRenderer.invoke('fs:readBinary', p),
    write: (p: string, c: string) => ipcRenderer.invoke('fs:write', p, c),
    create: (p: string) => ipcRenderer.invoke('fs:create', p),
    mkdir: (p: string) => ipcRenderer.invoke('fs:mkdir', p),
    rename: (a: string, b: string) => ipcRenderer.invoke('fs:rename', a, b),
    remove: (p: string) => ipcRenderer.invoke('fs:remove', p),
    copyFile: (src: string, dest: string) => ipcRenderer.invoke('fs:copyFile', src, dest),
    startDrag: (paths: string[]) => ipcRenderer.invoke('fs:startDrag', paths),
    projectDeleteInfo: (dir: string) => ipcRenderer.invoke('project:deleteInfo', dir),
    deleteProject: (dir: string) => ipcRenderer.invoke('project:delete', dir),
    exists: (p: string) => ipcRenderer.invoke('fs:exists', p),
    stat: (p: string) => ipcRenderer.invoke('fs:stat', p),
    search: (root: string, q: string, opts: unknown) => ipcRenderer.invoke('fs:search', root, q, opts),
    import: (sources: string[], destDir: string, mode: 'move' | 'copy') => ipcRenderer.invoke('fs:import', sources, destDir, mode),
    epsPreview: (p: string) => ipcRenderer.invoke('fs:epsPreview', p),
    pathForFile: (f: File) => webUtils.getPathForFile(f),
    watch: (root: string | null) => ipcRenderer.invoke('fs:watch', root),
    reveal: (p: string) => ipcRenderer.invoke('fs:reveal', p),
    onChanged: (cb: (paths: string[]) => void) => on('fs:changed', cb)
  },
  spell: {
    check: (words: string[]) => ipcRenderer.invoke('spell:check', words),
    suggest: (word: string) => ipcRenderer.invoke('spell:suggest', word),
    languages: () => ipcRenderer.invoke('spell:languages'),
    add: (word: string) => ipcRenderer.invoke('spell:add', word)
  },
  shell: {
    openPath: (p: string) => ipcRenderer.invoke('shell:openPath', p),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url)
  },
  tex: {
    detect: (force?: boolean) => ipcRenderer.invoke('tex:detect', force),
    compile: (req: unknown) => ipcRenderer.invoke('tex:compile', req),
    stop: () => ipcRenderer.invoke('tex:stop'),
    finishSetup: (id: string) => ipcRenderer.invoke('tex:finishSetup', id),
    forward: (pdf: string, source: string, line: number, col: number, map?: unknown) =>
      ipcRenderer.invoke('tex:forward', pdf, source, line, col, map),
    inverse: (pdf: string, page: number, x: number, y: number, map?: unknown) =>
      ipcRenderer.invoke('tex:inverse', pdf, page, x, y, map),
    searchPackage: (pkg: string, pattern: string, max?: number) => ipcRenderer.invoke('tex:searchPackage', pkg, pattern, max),
    srcIndex: (req: unknown) => ipcRenderer.invoke('tex:srcIndex', req),
    docSearch: (packages: string[], query: string, max?: number) => ipcRenderer.invoke('tex:docSearch', packages, query, max),
    docKeys: (packages: string[], target: string) => ipcRenderer.invoke('tex:docKeys', packages, target),
    packageFolder: (cwlName: string) => ipcRenderer.invoke('tex:packageFolder', cwlName),
    missingPackages: (files: string[]) => ipcRenderer.invoke('tex:missingPackages', files),
    installPackage: (file: string) => ipcRenderer.invoke('tex:installPackage', file),
    onOutput: (cb: (id: string, chunk: string) => void) => on('tex:output', cb)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
    setKey: (provider: string, key: string | null) => ipcRenderer.invoke('settings:setKey', provider, key),
    hasKey: (provider: string) => ipcRenderer.invoke('settings:hasKey', provider),
    listModels: (provider: string) => ipcRenderer.invoke('ai:listModels', provider)
  },
  web: {
    search: (q: string) => ipcRenderer.invoke('web:search', q),
    fetch: (url: string, shot: boolean, maxDim: number) => ipcRenderer.invoke('web:fetch', url, shot, maxDim)
  },
  localAi: {
    status: () => ipcRenderer.invoke('localAi:status'),
    download: () => ipcRenderer.invoke('localAi:download'),
    cancel: () => ipcRenderer.invoke('localAi:cancel'),
    remove: () => ipcRenderer.invoke('localAi:delete'),
    onStatus: (cb: (s: unknown) => void) => on('localAi:status', cb)
  },
  localProvider: {
    setup: (providerId: string, name: string) => ipcRenderer.invoke('localProvider:setup', providerId, name),
    cancel: () => ipcRenderer.invoke('localProvider:cancel'),
    onProgress: (cb: (p: unknown) => void) => on('localProvider:progress', cb)
  },
  memory: {
    read: () => ipcRenderer.invoke('memory:read'),
    write: (entries: unknown) => ipcRenderer.invoke('memory:write', entries)
  },
  completion: {
    list: () => ipcRenderer.invoke('completion:list'),
    load: (name: string) => ipcRenderer.invoke('completion:load', name)
  },
  collab: {
    hostOpen: (root: string) => ipcRenderer.invoke('collab:hostOpen', root),
    hostClose: () => ipcRenderer.invoke('collab:hostClose'),
    hostState: () => ipcRenderer.invoke('collab:hostState'),
    setEnabled: (on: boolean) => ipcRenderer.invoke('collab:setEnabled', on),
    invite: (email: string, access: string) => ipcRenderer.invoke('collab:invite', email, access),
    inviteLink: (id: string) => ipcRenderer.invoke('collab:inviteLink', id),
    setAccess: (id: string, access: string) => ipcRenderer.invoke('collab:setAccess', id, access),
    removeInvite: (id: string) => ipcRenderer.invoke('collab:removeInvite', id),
    setNetwork: (patch: unknown) => ipcRenderer.invoke('collab:setNetwork', patch),
    hostSend: (to: string, msg: unknown, except?: string) => ipcRenderer.invoke('collab:hostSend', to, msg, except),
    ownerName: () => ipcRenderer.invoke('collab:ownerName'),
    hostMeta: (m: unknown) => ipcRenderer.invoke('collab:hostMeta', m),
    decodeInvite: (text: string) => ipcRenderer.invoke('collab:decodeInvite', text),
    join: (text: string, name: string) => ipcRenderer.invoke('collab:join', text, name),
    rejoin: (projectId: string, name: string) => ipcRenderer.invoke('collab:rejoin', projectId, name),
    joined: () => ipcRenderer.invoke('collab:joined'),
    forgetJoined: (projectId: string) => ipcRenderer.invoke('collab:forgetJoined', projectId),
    leave: (purge: boolean) => ipcRenderer.invoke('collab:leave', purge),
    guestSend: (msg: unknown) => ipcRenderer.invoke('collab:guestSend', msg),
    setLive: (rel: string, on: boolean) => ipcRenderer.invoke('collab:setLive', rel, on),
    guestFs: (op: unknown) => ipcRenderer.invoke('collab:guestFs', op),
    guestUpload: (sources: string[], destRel: string, move: boolean) => ipcRenderer.invoke('collab:guestUpload', sources, destRel, move),
    pendingInvite: () => ipcRenderer.invoke('app:pendingInvite'),
    onHostState: (cb: (s: unknown) => void) => on('collab:hostState', cb),
    onGuestState: (cb: (s: unknown) => void) => on('collab:guestState', cb),
    onMessage: (cb: (from: string, person: string, msg: unknown) => void) => on('collab:msg', cb),
    onInviteLink: (cb: (link: string) => void) => on('collab:inviteLink', cb)
  },
  agent: {
    turn: (id: string, params: unknown) => ipcRenderer.invoke('agent:turn', id, params),
    abort: (id: string) => ipcRenderer.invoke('agent:abort', id),
    contextWindow: () => ipcRenderer.invoke('agent:contextWindow'),
    onEvent: (cb: (id: string, event: unknown) => void) => on('agent:event', cb)
  }
}

contextBridge.exposeInMainWorld('api', api)
