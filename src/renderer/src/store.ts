import { create } from 'zustand'
import type { CompileResult, EngineId, FileNode, Settings, TexInfo } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import type { TabKind } from './util/fileTypes'
import type { Access, GuestState, HostState } from '@shared/collab'
import type { Presence } from './collab/session'

export interface Tab {
  path: string
  dirty: boolean
  /** How the tab is shown: code editor, image/PDF viewer, or "cannot render". */
  kind: TabKind
}

export interface ForwardHighlight {
  page: number
  rects: { x: number; y: number; w: number; h: number }[]
  nonce: number
}

export type SidebarView = 'files' | 'outline' | 'people' | 'search' | 'references'
export type BottomView = 'problems' | 'log' | 'output'

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  text: string
}

export interface State {
  settings: Settings
  tex: TexInfo | null
  hasApiKey: boolean

  projectRoot: string | null
  tree: FileNode | null
  rootFile: string | null
  engine: EngineId

  tabs: Tab[]
  activeTab: string | null
  cursor: { line: number; column: number }
  /** Bumped when the outline should be recomputed. */
  outlineVersion: number
  /** Bumped per file (lower-case path) when a viewer tab's file changes on disk. */
  fileVersions: Record<string, number>

  compiling: boolean
  settingUpTex: boolean
  compileId: string | null
  compileOutput: string
  lastResult: CompileResult | null

  pdfPath: string | null
  pdfVersion: number
  pdfPage: number
  pdfPages: number
  forward: ForwardHighlight | null

  showSidebar: boolean
  sidebarView: SidebarView
  showBottom: boolean
  bottomView: BottomView
  showPdf: boolean
  showAgent: boolean
  showSettings: boolean
  settingsTab: 'general' | 'editor' | 'build' | 'ai'

  sizes: { sidebar: number; pdf: number; agent: number; bottom: number }
  toasts: Toast[]

  /** Collaboration summary: null when not collaborating. */
  collab: { role: 'host' | 'guest'; access: Access; online: number } | null
  collabHost: HostState | null
  collabGuest: GuestState | null
  /** Where the other people are (by connection id). */
  presence: Record<string, Presence>
  /** Bumped when shared documents change state (editor read-only checks). */
  collabTick: number
  /** Modal shown when you are removed from a shared project. */
  collabNotice: { title: string; message: string } | null
  /** Join dialog (optionally pre-filled with a link). */
  showJoin: { link?: string } | null
  /** Packages being installed in the background. */
  installing: string[]

  set: (patch: Partial<State>) => void
  /** Short message; `ms` keeps it up longer than the default 3.5 s (errors: 7 s). */
  toast: (text: string, kind?: Toast['kind'], ms?: number) => void
}

let toastId = 1

export const useStore = create<State>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  tex: null,
  hasApiKey: false,

  projectRoot: null,
  tree: null,
  rootFile: null,
  engine: 'pdflatex',

  tabs: [],
  activeTab: null,
  cursor: { line: 1, column: 1 },
  outlineVersion: 0,
  fileVersions: {},

  compiling: false,
  settingUpTex: false,
  compileId: null,
  compileOutput: '',
  lastResult: null,

  pdfPath: null,
  pdfVersion: 0,
  pdfPage: 1,
  pdfPages: 0,
  forward: null,

  showSidebar: true,
  sidebarView: 'files',
  showBottom: false,
  bottomView: 'problems',
  showPdf: true,
  showAgent: false,
  showSettings: false,
  settingsTab: 'general',

  sizes: { sidebar: 250, pdf: Math.round(window.innerWidth * 0.4), agent: 400, bottom: 220 },
  toasts: [],

  collab: null,
  collabHost: null,
  collabGuest: null,
  presence: {},
  collabTick: 0,
  collabNotice: null,
  showJoin: null,
  installing: [],

  set: (patch) => set(patch),
  toast: (text, kind = 'info', ms) => {
    const id = toastId++
    set({ toasts: [...get().toasts, { id, kind, text }] })
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), ms ?? (kind === 'error' ? 7000 : 3500))
  }
}))

export const getState = useStore.getState
