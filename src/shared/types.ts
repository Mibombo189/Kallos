// Types shared by the main process, the preload bridge and the renderer.

import type { Usage } from './latexScan'

export type EngineId =
  | 'pdflatex'
  | 'lualatex'
  | 'xelatex'
  | 'latexmk-pdf'
  | 'latexmk-lua'
  | 'latexmk-xe'

export const ENGINES: { id: EngineId; label: string; description: string }[] = [
  { id: 'pdflatex', label: 'pdfLaTeX', description: 'Fast, most compatible. Fixed memory pool.' },
  {
    id: 'lualatex',
    label: 'LuaLaTeX',
    description: 'Dynamic memory (big pgfplots/TikZ), Lua scripting, system fonts.'
  },
  { id: 'xelatex', label: 'XeLaTeX', description: 'Unicode + system fonts via fontspec.' },
  { id: 'latexmk-pdf', label: 'latexmk (pdf)', description: 'Runs pdfLaTeX + BibTeX/Biber as needed.' },
  { id: 'latexmk-lua', label: 'latexmk (lua)', description: 'Runs LuaLaTeX + BibTeX/Biber as needed.' },
  { id: 'latexmk-xe', label: 'latexmk (xe)', description: 'Runs XeLaTeX + BibTeX/Biber as needed.' }
]

export interface FileNode {
  name: string
  path: string // absolute
  type: 'file' | 'dir'
  children?: FileNode[]
}

export interface TexInfo {
  found: boolean
  distribution: 'MiKTeX' | 'TeX Live' | 'Unknown' | null
  binDir: string | null
  version: string | null
  tools: Record<string, string | null> // tool name -> absolute exe path or null
  perl: string | null
  problems: string[]
  /** MiKTeX is installed but refuses to run until its first-time setup is finished. */
  needsSetup?: boolean
}

export type IssueSeverity = 'error' | 'warning' | 'badbox' | 'info'

export interface LogIssue {
  severity: IssueSeverity
  /** File as reported by TeX, resolved to an absolute path when possible. */
  file: string | null
  line: number | null
  message: string
  /** Extra lines (TeX context, `l.N ...`). */
  context?: string
  /** Package or class that emitted the message, when known. */
  source?: string
  /** For "Runaway argument?" errors: the start of the runaway text TeX printed. */
  runaway?: string
}

export interface ParsedLog {
  issues: LogIssue[]
  fatal: boolean
  fatalReason: string | null
  pages: number | null
  outputFile: string | null
  rerunNeeded: boolean
  needsBiber: boolean
  needsBibtex: boolean
  capacityExceeded: boolean
  missingFiles: string[]
}

export interface RecoveredRegion {
  file: string // absolute path of the original file
  startLine: number
  endLine: number
  env: string | null
  reason: string
}

export interface CompileRequest {
  rootFile: string
  engine: EngineId
  tolerant: boolean
  shellEscape: boolean
  /** Request id so the renderer can match streamed output. */
  id: string
  /** Use (and prepare) the precompiled preamble. Default true. */
  fast?: boolean
  /** One pass only (live preview): no BibTeX/rerun passes. */
  quick?: boolean
}

export type CompileStatus = 'success' | 'warnings' | 'errors' | 'recovered' | 'failed' | 'stopped'

export interface CompileResult {
  id: string
  status: CompileStatus
  engine: EngineId
  rootFile: string
  /** PDF to display (may be the recovered PDF). */
  pdfPath: string | null
  /** True when pdfPath is the tolerant-mode recovery build. */
  recovered: boolean
  recoveredRegions: RecoveredRegion[]
  /** Maps recovery-dir paths back to project paths for SyncTeX. */
  recoveryDir: string | null
  logPath: string | null
  log: string
  parsed: ParsedLog
  durationMs: number
  passes: string[]
  hints: string[]
  /** The TeX distribution refused to run because its setup is unfinished (MiKTeX). */
  needsTexSetup?: boolean
}

export interface SyncTexForwardResult {
  page: number
  x: number
  y: number
  h: number
  v: number
  width: number
  height: number
}

export interface SyncTexInverseResult {
  file: string
  line: number
  column: number
}

export interface Settings {
  theme: 'dark' | 'light'
  /** Interface zoom (1 = 100%). */
  uiScale: number
  /** Accent colour (CSS colour); empty = theme default. */
  accentColor: string
  showStatusBar: boolean
  /** Editor line height in px; 0 = automatic. */
  editorLineHeight: number
  cursorStyle: 'line' | 'block' | 'underline' | 'line-thin'
  lineNumbers: 'on' | 'off' | 'relative'
  bracketColors: boolean
  renderWhitespace: 'none' | 'selection' | 'all'
  stickyScroll: boolean
  tabSize: number
  editorFontSize: number
  editorFontFamily: string
  wordWrap: boolean
  minimap: boolean
  defaultEngine: EngineId
  tolerantBuild: boolean
  shellEscape: boolean
  compileOnSave: boolean
  /** Save files by themselves: never, one second after typing stops, or when the editor/window loses focus. */
  autosave: 'off' | 'delay' | 'focus'
  /** Underline misspelled prose (nspell with the bundled Hunspell dictionaries). */
  spellcheck: boolean
  spellLang: string
  livePreview: boolean
  livePreviewDelayMs: number
  /** Precompile the preamble for faster builds (pdfLaTeX/XeLaTeX). */
  fastBuild: boolean
  /** Install packages/classes used by the document that are missing (MiKTeX/TeX Live). */
  autoInstallPackages: boolean
  /** Floating preview of the formula under the cursor. */
  mathPreview: boolean
  pdfDarkMode: boolean
  texBinDirOverride: string
  hideAuxFiles: boolean
  /** Master switch for every AI feature. Off by default. */
  aiEnabled: boolean
  /** Provider id from AI_PROVIDERS. */
  aiProvider: string
  /** Model for the Anthropic provider (kept for older settings files). */
  aiModel: string
  /** Chosen model per provider id. */
  aiModels: Record<string, string>
  /** Base URL overrides per provider id (required for "custom"). */
  aiBaseUrls: Record<string, string>
  /** "Model can see images" overrides per provider id. */
  aiVision: Record<string, boolean>
  aiEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  aiAutoApplyEdits: boolean
  /** Remember edits that fixed build errors and show them to the AI for similar errors. */
  aiLearnFixes: boolean
  /** Keep durable project facts in <project>/.kallos/notes.md and show them to the AI. */
  aiProjectNotes: boolean
  /** Let the AI search the web and read public pages (hidden sandboxed browser). */
  aiWebLookups: boolean
  /** Context window per provider id, in tokens (0 or missing: default). */
  aiContext: Record<string, number>
  /** Context size of the built-in model: 0 = pick from free memory. */
  aiLocalContext: number
  recentFolders: string[]
  lastFolder: string | null
  /** Where the last new project was created (default location for the next). */
  lastProjectParent: string | null
  /** Your name as collaborators see it (default: Windows user name). */
  collabName: string
  /** Per-project settings keyed by absolute folder path. */
  projects: Record<string, ProjectSettings>
  /** Download updates in the background and install them when Kallos closes (installed copy only). */
  autoUpdate: boolean
  /** The setup wizard's choices (local AI, taskbar tip) were applied for this user. */
  setupChoicesDone: boolean
}

/** Background updates (src/main/updater.ts). */
export interface UpdaterState {
  phase: 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'latest' | 'error'
  /** The running version. */
  version: string
  /** Why updates are off: portable copy, dev build, no update address yet, or turned off. */
  reason?: 'portable' | 'dev' | 'unconfigured' | 'disabled'
  /** The newer version being downloaded or ready to install. */
  available?: string
  percent?: number
  error?: string
}

/** Remembered per project: main file, engine, open tabs and the view. */
export interface ProjectSettings {
  rootFile?: string
  engine?: EngineId
  /** Open tabs in order (absolute paths) and the active one. */
  tabs?: string[]
  activeTab?: string
  sidebarView?: string
  /** Pane sizes in CSS pixels. */
  sizes?: { sidebar: number; pdf: number; agent: number; bottom: number }
  /** Per PDF (absolute path): zoom and the page and fraction of it at the top of the view. */
  pdf?: Record<string, PdfViewState>
}

export interface PdfViewState {
  zoom: 'width' | 'page' | number
  page: number
  offset: number
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  uiScale: 1.15,
  accentColor: '',
  showStatusBar: true,
  editorLineHeight: 0,
  cursorStyle: 'line',
  lineNumbers: 'on',
  bracketColors: true,
  renderWhitespace: 'selection',
  stickyScroll: true,
  tabSize: 2,
  editorFontSize: 15,
  editorFontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
  wordWrap: true,
  minimap: false,
  defaultEngine: 'pdflatex',
  tolerantBuild: true,
  shellEscape: false,
  compileOnSave: true,
  autosave: 'off',
  spellcheck: false,
  spellLang: 'en-US',
  livePreview: false,
  livePreviewDelayMs: 1500,
  fastBuild: true,
  autoInstallPackages: true,
  mathPreview: true,
  pdfDarkMode: false,
  texBinDirOverride: '',
  hideAuxFiles: true,
  aiEnabled: false,
  aiProvider: 'anthropic',
  aiModel: 'claude-opus-5-5',
  aiModels: {},
  aiBaseUrls: {},
  aiVision: {},
  aiEffort: 'high',
  aiAutoApplyEdits: true,
  aiLearnFixes: true,
  aiProjectNotes: true,
  aiWebLookups: true,
  aiContext: {},
  aiLocalContext: 0,
  recentFolders: [],
  lastFolder: null,
  lastProjectParent: null,
  collabName: '',
  projects: {},
  autoUpdate: true,
  setupChoicesDone: false
}

export const AI_MODELS: { id: string; label: string }[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (default)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (faster, cheaper)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, cheapest)' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (most capable, priciest)' }
]

export interface AppInfo {
  version: string
  platform: string
  userData: string
  resourcesDir: string
  documents: string
  electron: string
}

/** Model name the built-in local server answers to. */
export const LOCAL_MODEL_ID = 'qwen3.5-4b'

/** State of the built-in local AI (model download and server). */
export interface LocalAiStatus {
  installed: boolean
  downloading: boolean
  received: number
  total: number
  error: string | null
  running: boolean
  starting: boolean
  /** GPU name, or CPU. */
  device: string | null
  /** Context size (tokens) the running server was started with. */
  ctx: number | null
}

export interface AiProvider {
  id: string
  label: string
  /** Wire protocol: Anthropic Messages API, or OpenAI-style Chat Completions (most providers). */
  protocol: 'anthropic' | 'openai'
  baseUrl: string
  /** Where to create an API key. */
  keyUrl?: string
  /** Example model ids; "Load models" asks the provider for its current list. */
  models: string[]
  /** Default for "model can see images" (needed to look at rendered PDF pages). */
  vision: boolean
  needsKey: boolean
  /** Name of the output-length parameter, when the provider needs one. */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens'
  maxTokens?: number
  /** Send stream_options.include_usage for token counts. */
  streamUsage?: boolean
  /** Runs on this computer: small context, so the AI gets less memory text. */
  local?: boolean
  note?: string
}

/** Links Kallos hands to the system (browser, mail app). Never file: or app links, which could run programs. */
export const SAFE_URL = /^(https?:|mailto:)/i

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    models: AI_MODELS.map((m) => m.id),
    vision: true,
    needsKey: true
  },
  {
    id: 'openai',
    label: 'OpenAI (ChatGPT)',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-5', 'gpt-5-mini'],
    vision: true,
    needsKey: true,
    maxTokensParam: 'max_completion_tokens',
    maxTokens: 32000,
    streamUsage: true
  },
  {
    id: 'google',
    label: 'Google (Gemini)',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    vision: true,
    needsKey: true
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    vision: false,
    needsKey: true,
    maxTokensParam: 'max_tokens',
    maxTokens: 8000,
    streamUsage: true
  },
  {
    id: 'qwen',
    label: 'Qwen (Alibaba Cloud Model Studio)',
    protocol: 'openai',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://modelstudio.console.alibabacloud.com/',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-vl-max'],
    vision: false,
    needsKey: true,
    streamUsage: true,
    note: 'Accounts in mainland China use https://dashscope.aliyuncs.com/compatible-mode/v1 as the base URL. Turn on "can see images" for qwen-vl models.'
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai/',
    models: [],
    vision: true,
    needsKey: true
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
    models: ['mistral-large-latest', 'mistral-medium-latest', 'codestral-latest'],
    vision: false,
    needsKey: true
  },
  {
    id: 'moonshot',
    label: 'Moonshot AI (Kimi)',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.ai/v1',
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
    models: [],
    vision: false,
    needsKey: true
  },
  {
    id: 'zhipu',
    label: 'Z.ai / Zhipu (GLM)',
    protocol: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    models: [],
    vision: false,
    needsKey: true,
    note: 'Accounts on open.bigmodel.cn use https://open.bigmodel.cn/api/paas/v4 as the base URL.'
  },
  {
    id: 'groq',
    label: 'Groq',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    models: [],
    vision: false,
    needsKey: true
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (many providers, one key)',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    models: [],
    vision: true,
    needsKey: true
  },
  {
    id: 'together',
    label: 'Together AI',
    protocol: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    models: [],
    vision: false,
    needsKey: true
  },
  {
    id: 'kallos',
    label: 'Kallos built-in (local, offline)',
    protocol: 'openai',
    // Set when the built-in server starts (random port on 127.0.0.1).
    baseUrl: '',
    models: [LOCAL_MODEL_ID],
    vision: true,
    needsKey: false,
    local: true,
    maxTokensParam: 'max_tokens',
    maxTokens: 4096,
    streamUsage: true,
    note: 'Runs Qwen3.5 4B on this computer: no account, no internet, nothing leaves your PC. Uses the graphics card when it has enough memory, otherwise the processor (slower).'
  },
  {
    id: 'ollama',
    label: 'Ollama (local, offline)',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    models: [],
    vision: false,
    needsKey: false,
    local: true,
    note: 'Runs models on this computer. Use a model that supports tool calling.'
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local, offline)',
    protocol: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    models: [],
    vision: false,
    needsKey: false,
    local: true
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp server (local, offline)',
    protocol: 'openai',
    baseUrl: 'http://localhost:8080/v1',
    models: [],
    vision: false,
    needsKey: false,
    local: true,
    note: 'Start llama-server with --jinja so small models (Phi, Qwen) can call tools. Only the assistant uses it; autocomplete never does.'
  },
  {
    id: 'custom',
    label: 'Other (OpenAI-compatible API)',
    protocol: 'openai',
    baseUrl: '',
    models: [],
    vision: false,
    needsKey: false,
    note: 'Any service with an OpenAI-compatible /chat/completions endpoint that supports tool calling (for example Azure OpenAI, vLLM, Fireworks or Perplexity). Enter its base URL and, if it needs one, an API key.'
  }
]

export function providerById(id: string): AiProvider {
  return AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0]
}

/** Effective model, base URL and vision support for the chosen provider. */
export function aiConfig(s: Settings): { provider: AiProvider; model: string; baseUrl: string; vision: boolean } {
  const provider = providerById(s.aiProvider)
  const chosen = provider.id === 'anthropic' ? s.aiModels.anthropic || s.aiModel : s.aiModels[provider.id]
  const model = chosen || provider.models[0] || ''
  const baseUrl = (s.aiBaseUrls[provider.id] || provider.baseUrl).trim().replace(/\/+$/, '')
  const vision = s.aiVision[provider.id] ?? provider.vision
  return { provider, model, baseUrl, vision }
}

/** Provider-neutral request for one agent step (messages use the Anthropic content-block format). */
export interface AgentRequest {
  system: string
  tools: { name: string; description: string; input_schema: unknown }[]
  messages: unknown[]
  effort: Settings['aiEffort']
}

/** Serializable error returned by the agent proxy. */
export interface AgentTurnError {
  kind: 'auth' | 'rate_limit' | 'bad_request' | 'overloaded' | 'api' | 'network' | 'aborted' | 'no_key' | 'retryable'
  message: string
  status?: number
}

export interface PackageSearchHit {
  file: string
  line: number
  text: string
}

export interface PathStat {
  exists: boolean
  isDir: boolean
  size: number
  mtimeMs: number
  /** Heuristic: the first 8 KB contain NUL bytes or many control characters. */
  binary: boolean
}

export type ConflictChoice = 'replace' | 'keep-both' | 'skip' | 'cancel'

export interface ImportResult {
  /** Final paths inside the destination. */
  imported: { from: string; to: string }[]
  skipped: string[]
  errors: string[]
  cancelled: boolean
}

/** An option key found in an installed package's source. */
export interface SrcKey {
  /** Full path, e.g. "/pgfplots/contour/levels", "/siunitx/round-mode", "/xkv/Gin/width". */
  p: string
  /** flag: no value; value: takes a value; style: takes a key list; choice: one of c; bool: true/false. */
  k: 'flag' | 'value' | 'style' | 'choice' | 'bool'
  c?: string[]
  /** Has a default value (may be used without "="). */
  d?: boolean
  /** A choice of its parent key: not listed as a key of its own. */
  h?: boolean
  pkg: string
}

/** A passage of a package manual (main/docs.ts). */
export interface DocHit {
  pkg: string
  pdf: string
  page: number
  text: string
  score: number
}

/** A key seen in a manual example of a target: \cmd[key=value]. */
export interface DocKey {
  key: string
  values: string[]
  count: number
  /** The example it was seen in. */
  example: string
  pkg: string
}

export interface SrcIndexRequest {
  /** Ignore cached results (after a package was installed). */
  force?: boolean
  packages: string[]
  classes: string[]
  /** Library loads: \usetikzlibrary{calc} -> { stem: "tikz", name: "calc" } (see latexScan.scanLibraryRefs). */
  libraries: { stem: string; name: string }[]
}

export interface SrcIndex {
  keys: SrcKey[]
  /** pgfkeys ".search also" relations, e.g. /pgfplots -> [/tikz]. */
  searchAlso: Record<string, string[]>
  /** Package options declared with \DeclareOption and friends. */
  options: Record<string, string[]>
  /** Public commands with their argument signature ("" when none is known): "\\foo" -> "[opt]{arg2}". */
  commands: Record<string, string>
  /** Macros with @ in their name (shown between \makeatletter and \makeatother). */
  internals: string[]
  /** Named things by kind, most declared first: "shape" -> [rectangle, circle, ...]. */
  names: Record<string, string[]>
  /** Commands that set keys, with the key path they set: "\\tikzset" -> "/tikz". */
  setters: Record<string, string>
  /** Grammar words of keyword parsers by source file: "tikz" -> [circle, rectangle, node, ...]. */
  keywords: Record<string, string[]>
  /** Usage patterns in the sources (statements, "(name.part)", punctuation-led options). */
  usage: Usage
  /** Words used in the extra groups of multi-group values (e.g. colormap specs). */
  vocab: Record<string, string[]>
  /** Package (source file name) that defines a command or "\\begin{env}", for files that also define keys. */
  defs: Record<string, string>
  /** xkeyval families by explicit prefix, e.g. psset -> [pstricks, pst-fractal]: one command sets them all. */
  xkvPrefixes: Record<string, string[]>
  files: number
}
