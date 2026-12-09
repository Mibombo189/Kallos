import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AI_MODELS, AI_PROVIDERS, aiConfig, ENGINES, type AiProvider, type EngineId, type LocalAiStatus, type Settings } from '@shared/types'
import { contextWindow } from '@shared/context'
import { clearJournal, journalCount } from '../agent/memory'
import { refreshAiReady } from '../agent/ready'
import { api } from '../api'
import { finishTexSetup, setShellEscape, updateSettings } from '../project'
import { useStore } from '../store'
import { updateStatusText, useUpdaterState } from '../updates'

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }): ReactNode {
  return (
    <div className="field">
      <label>{label}</label>
      <div>{children}</div>
      {help && <div className="help">{help}</div>}
    </div>
  )
}

/** `locked`: shown ticked and greyed out; the saved setting stays as it is. */
function Check({ k, label, locked = false }: { k: keyof Settings; label: string; locked?: boolean }): ReactNode {
  const v = useStore((s) => s.settings[k]) as boolean
  return (
    <label className="check">
      <input type="checkbox" checked={v || locked} disabled={locked} onChange={(e) => void updateSettings({ [k]: e.target.checked } as Partial<Settings>)} /> {label}
    </label>
  )
}

const ACCENTS: [string, string][] = [
  ['', 'Theme default'],
  ['#7aa2f7', 'Blue'],
  ['#9d7cd8', 'Purple'],
  ['#2ac3a2', 'Teal'],
  ['#9ece6a', 'Green'],
  ['#e0af68', 'Amber'],
  ['#ff9e64', 'Orange'],
  ['#f7768e', 'Rose']
]

const SCALE_MIN = 70
const SCALE_MAX = 200

/**
 * Interface scale slider. The real window zoom follows the slider live, so the whole
 * window (this dialog too) scales and the panels re-fit while dragging; the setting
 * is saved on release.
 *
 * The zoom also resizes the slider under the mouse, so a drag is tracked in screen
 * pixels (clientX × devicePixelRatio does not change with the zoom) from where it
 * started, not from the slider's current position: the value never fights the pointer.
 */
function ScaleControl({ pct }: { pct: number }): ReactNode {
  const [draft, setDraft] = useState<number | null>(null)
  const drag = useRef<{ x0: number; v0: number; pxPerPct: number; last: number } | null>(null)
  const frame = useRef(0)
  const [typed, setTyped] = useState<string | null>(null)
  const typedCancel = useRef(false)
  const shown = draft ?? pct
  const clamp = (v: number): number => Math.max(SCALE_MIN, Math.min(SCALE_MAX, Math.round(v)))

  const live = (v: number): void => {
    const next = clamp(v)
    if (drag.current) drag.current.last = next
    setDraft(next)
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => void api.app.zoom(next / 100))
  }
  const apply = (v: number): void => {
    cancelAnimationFrame(frame.current)
    drag.current = null
    document.body.classList.remove('scale-dragging')
    const next = clamp(v)
    setDraft(next)
    void updateSettings({ uiScale: next / 100 }).finally(() => setDraft(null))
  }
  // Closing the dialog mid-drag keeps the saved scale.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      if (drag.current) void api.app.zoom(useStore.getState().settings.uiScale || 1)
      document.body.classList.remove('scale-dragging')
    },
    []
  )

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <button className="btn small" title="Smaller" disabled={pct <= SCALE_MIN} onClick={() => apply(pct - 5)}>
        −
      </button>
      <input
        type="range"
        min={SCALE_MIN}
        max={SCALE_MAX}
        step={1}
        value={shown}
        style={{ flex: 1 }}
        aria-label="Interface scale"
        // Keyboard (arrows, Page Up/Down, Home/End): each step applies and saves.
        onChange={(e) => !drag.current && apply(Number(e.target.value))}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          // Replace the native thumb drag (it reads the slider's own, now moving, geometry).
          e.preventDefault()
          const el = e.currentTarget
          el.focus()
          el.setPointerCapture(e.pointerId)
          const r = el.getBoundingClientRect()
          const dpr = window.devicePixelRatio || 1
          const v0 = SCALE_MIN + ((e.clientX - r.left) / r.width) * (SCALE_MAX - SCALE_MIN)
          drag.current = { x0: e.clientX * dpr, v0, pxPerPct: (r.width * dpr) / (SCALE_MAX - SCALE_MIN), last: pct }
          document.body.classList.add('scale-dragging')
          live(v0)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) live(d.v0 + (e.clientX * (window.devicePixelRatio || 1) - d.x0) / d.pxPerPct)
        }}
        onPointerUp={() => drag.current && apply(drag.current.last)}
        onPointerCancel={() => drag.current && apply(drag.current.last)}
      />
      <button className="btn small" title="Larger" disabled={pct >= SCALE_MAX} onClick={() => apply(pct + 5)}>
        +
      </button>
      <span className="scale-input">
        <input
          type="number"
          min={SCALE_MIN}
          max={SCALE_MAX}
          aria-label="Interface scale in percent"
          value={typed ?? shown}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              // Revert, without closing the dialog.
              e.stopPropagation()
              typedCancel.current = true
              e.currentTarget.blur()
            }
          }}
          onBlur={() => {
            const v = Number(typed)
            if (!typedCancel.current && typed?.trim() && Number.isFinite(v)) apply(v)
            typedCancel.current = false
            setTyped(null)
          }}
        />
        %
      </span>
      <button className="btn small" onClick={() => apply(115)}>
        Reset
      </button>
    </div>
  )
}

function Appearance(): ReactNode {
  const s = useStore((x) => x.settings)
  const pct = Math.round((s.uiScale || 1) * 100)
  return (
    <>
      <h3>Appearance</h3>
      <Field label="Theme">
        <select value={s.theme} onChange={(e) => void updateSettings({ theme: e.target.value as Settings['theme'] })}>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </select>
      </Field>
      <Field label="Interface scale" help="Size of everything in the window: menus, panels, editor and buttons. It changes live as you slide. Ctrl+= / Ctrl+- / Ctrl+0 also change it.">
        <ScaleControl pct={pct} />
      </Field>
      <Field label="Accent colour" help="Buttons, highlights and the active tab.">
        <div className="accent-row">
          {ACCENTS.map(([c, name]) => (
            <button
              key={name}
              title={name}
              aria-label={name}
              aria-pressed={s.accentColor === c}
              className={`accent-swatch ${s.accentColor === c ? 'selected' : ''}`}
              style={{ background: c || 'linear-gradient(135deg, #7aa2f7 50%, #2f6fe4 50%)' }}
              onClick={() => void updateSettings({ accentColor: c })}
            />
          ))}
          <input type="color" title="Custom colour" aria-label="Custom colour" value={s.accentColor || '#7aa2f7'} onChange={(e) => void updateSettings({ accentColor: e.target.value })} />
        </div>
      </Field>
      <Field label="Window">
        <Check k="showStatusBar" label="Show the status bar" />
      </Field>
      <Field label="PDF pages" help="Inverts page colours in the viewer only; the PDF file is unchanged.">
        <Check k="pdfDarkMode" label="Dark pages in the viewer" />
      </Field>
      <Field label="Explorer">
        <Check k="hideAuxFiles" label="Hide auxiliary files (.aux, .log, .synctex.gz, …)" />
      </Field>
    </>
  )
}

function Updates(): ReactNode {
  const u = useUpdaterState()
  if (!u) return null
  return (
    <>
      <h3>Updates</h3>
      <Field label={`Kallos ${u.version}`}>
        {u.reason !== 'portable' && u.reason !== 'dev' && <Check k="autoUpdate" label="Download updates in the background and install them when Kallos closes" />}
        <div className="update-row">
          <span>{updateStatusText(u)}</span>
          {u.phase === 'ready' ? (
            <button className="btn primary small" onClick={() => void api.updates.install()}>
              Restart and update
            </button>
          ) : (
            u.phase !== 'off' && (
              <button className="btn small" disabled={u.phase === 'checking' || u.phase === 'downloading'} onClick={() => void api.updates.check()}>
                Check now
              </button>
            )
          )}
        </div>
      </Field>
    </>
  )
}

function General(): ReactNode {
  return (
    <>
      <Appearance />
      <Updates />
    </>
  )
}

function EditorTab(): ReactNode {
  const s = useStore((x) => x.settings)
  const [langs, setLangs] = useState<string[]>([])
  useEffect(() => {
    void api.spell.languages().then(setLangs)
  }, [])
  return (
    <>
      <h3>Editor</h3>
      <Field label="Font size">
        <input type="number" min={9} max={32} value={s.editorFontSize} onChange={(e) => void updateSettings({ editorFontSize: Number(e.target.value) || 14 })} />
      </Field>
      <Field label="Font family">
        <input style={{ width: '100%' }} value={s.editorFontFamily} onChange={(e) => void updateSettings({ editorFontFamily: e.target.value })} />
      </Field>
      <Field label="Line height" help="0 = automatic (from the font size).">
        <input type="number" min={0} max={48} value={s.editorLineHeight} onChange={(e) => void updateSettings({ editorLineHeight: Math.max(0, Number(e.target.value) || 0) })} />
      </Field>
      <Field label="Tab size">
        <select value={s.tabSize} onChange={(e) => void updateSettings({ tabSize: Number(e.target.value) })}>
          {[2, 3, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n} spaces
            </option>
          ))}
        </select>
      </Field>
      <Field label="Cursor">
        <select value={s.cursorStyle} onChange={(e) => void updateSettings({ cursorStyle: e.target.value as Settings['cursorStyle'] })}>
          <option value="line">Line</option>
          <option value="line-thin">Thin line</option>
          <option value="block">Block</option>
          <option value="underline">Underline</option>
        </select>
      </Field>
      <Field label="Line numbers">
        <select value={s.lineNumbers} onChange={(e) => void updateSettings({ lineNumbers: e.target.value as Settings['lineNumbers'] })}>
          <option value="on">On</option>
          <option value="relative">Relative</option>
          <option value="off">Off</option>
        </select>
      </Field>
      <Field label="Show spaces">
        <select value={s.renderWhitespace} onChange={(e) => void updateSettings({ renderWhitespace: e.target.value as Settings['renderWhitespace'] })}>
          <option value="none">Never</option>
          <option value="selection">In the selection</option>
          <option value="all">Always</option>
        </select>
      </Field>
      <Field label="Layout">
        <Check k="wordWrap" label="Word wrap" />
        <div style={{ height: 6 }} />
        <Check k="minimap" label="Minimap" />
        <div style={{ height: 6 }} />
        <Check k="bracketColors" label="Colour matching brackets" />
        <div style={{ height: 6 }} />
        <Check k="stickyScroll" label="Keep the current section/environment header visible (sticky scroll)" />
      </Field>
      <Field label="Autosave" help="Off: files are saved only with Ctrl+S (or Save all).">
        <select value={s.autosave} onChange={(e) => void updateSettings({ autosave: e.target.value as Settings['autosave'] })}>
          <option value="off">Off</option>
          <option value="delay">After a 1-second pause in typing</option>
          <option value="focus">When the editor or window loses focus</option>
        </select>
      </Field>
      <Field
        label="Spell check"
        help="Underlines misspelled words in your text. Commands, environment names, labels, citation and reference keys, math and verbatim blocks are skipped. Uses the dictionaries that come with Kallos, so it works offline."
      >
        <Check k="spellcheck" label="Check spelling" />
        <div style={{ height: 6 }} />
        <select disabled={!s.spellcheck} value={s.spellLang} onChange={(e) => void updateSettings({ spellLang: e.target.value })} aria-label="Spell check language">
          {(langs.includes(s.spellLang) ? langs : [s.spellLang, ...langs]).map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Math preview" help="While the cursor is inside $…$, \[…\], \(…\) or a math environment (equation, align, …), a bubble above the cursor renders the formula as you type. Ctrl+Alt+M toggles it; Esc hides it for the current formula.">
        <Check k="mathPreview" label="Live math preview bubble" />
      </Field>
    </>
  )
}

function Build(): ReactNode {
  const s = useStore((x) => x.settings)
  const tex = useStore((x) => x.tex)
  const settingUp = useStore((x) => x.settingUpTex)
  const collaborating = useStore((x) => !!x.collab)
  const [detecting, setDetecting] = useState(false)
  const redetect = async (): Promise<void> => {
    setDetecting(true)
    const t = await api.tex.detect(true)
    useStore.setState({ tex: t })
    setDetecting(false)
  }
  return (
    <>
      <h3>Build</h3>
      <div className="info-box">
        {tex?.found && !tex.needsSetup ? (
          <>
            <div>
              <b className="ok">✓ {tex.distribution}</b> — {tex.version}
            </div>
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>{tex.binDir}</div>
            <div style={{ marginTop: 6, fontSize: 12 }}>
              {Object.entries(tex.tools).map(([k, v]) => (
                <span key={k} style={{ marginRight: 10 }} className={v ? 'ok' : 'err'}>
                  {v ? '✓' : '✗'} {k}
                </span>
              ))}
              <span className={tex.perl ? 'ok' : 'warn'}>{tex.perl ? '✓' : '–'} perl</span>
            </div>
          </>
        ) : (
          <div className="err">{tex?.found ? `✗ ${tex.distribution} found in ${tex.binDir}, but it is not ready to compile.` : "✗ No TeX distribution found. Install MiKTeX from miktex.org, or point to its bin folder below."}</div>
        )}
        {tex?.problems.map((p, i) => (
          <div key={i} className="warn" style={{ fontSize: 12, marginTop: 4 }}>
            • {p}
          </div>
        ))}
        {tex?.distribution === 'MiKTeX' && (
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
            <button className="btn small" disabled={settingUp} onClick={() => void finishTexSetup()}>
              {settingUp ? 'Working…' : 'Finish / repair MiKTeX setup'}
            </button>
            <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>
              Registers the installation, refreshes the package database, enables automatic package installs.
            </span>
          </div>
        )}
      </div>
      <Field label="TeX bin folder" help="Leave empty to auto-detect (PATH, MiKTeX, TeX Live).">
        <div style={{ display: 'flex', gap: 6 }}>
          <input style={{ flex: 1 }} value={s.texBinDirOverride} placeholder="auto" onChange={(e) => void updateSettings({ texBinDirOverride: e.target.value })} />
          <button className="btn" onClick={() => void redetect()} disabled={detecting}>
            {detecting ? 'Detecting…' : 'Re-detect'}
          </button>
        </div>
      </Field>
      <Field label="Default engine" help="Per-project choice and % !TeX program = … magic comments take priority.">
        <select value={s.defaultEngine} onChange={(e) => void updateSettings({ defaultEngine: e.target.value as EngineId })}>
          {ENGINES.map((e) => (
            <option key={e.id} value={e.id}>
              {e.label} — {e.description}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Run even with errors" help="When a build fails, Kallos skips the broken blocks (environments, tables, equations, figures, unclosed environments) in a shadow copy and still renders the rest. Your files are never modified.">
        <Check k="tolerantBuild" label="Tolerant build" />
      </Field>
      <Field label="Triggers" help={collaborating ? 'Live preview is always on while you collaborate. Your own setting comes back when collaboration ends.' : undefined}>
        <Check k="compileOnSave" label="Compile on save" />
        <div style={{ height: 6 }} />
        <Check k="livePreview" label="Live preview: compile automatically while typing" locked={collaborating} />
      </Field>
      <Field
        label="Fast builds"
        help="pdfLaTeX/XeLaTeX: after a build, the preamble (everything before \begin{document}) is precompiled in the background. Later builds skip loading the packages, often 2-4x faster. It is rebuilt automatically when the preamble changes, and Kallos falls back to a normal build if anything goes wrong. Live preview builds also skip extra passes."
      >
        <Check k="fastBuild" label="Precompile the preamble" />
      </Field>
      <Field
        label="Missing packages"
        help="When a \usepackage{…} or \documentclass{…} names something that is not installed, Kallos installs it in the background (MiKTeX installs on the fly; TeX Live uses tlmgr) and completion picks up its commands. Names are acted on once you stop typing them."
      >
        <Check k="autoInstallPackages" label="Install missing packages and classes automatically" />
      </Field>
      <Field label="Live preview delay (ms)">
        <input type="number" min={300} max={10000} step={100} value={s.livePreviewDelayMs} onChange={(e) => void updateSettings({ livePreviewDelayMs: Number(e.target.value) || 1500 })} />
      </Field>
      <Field label="Shell escape" help="Needed by packages that run external programs (e.g. minted, gnuplot, externalization). Only enable for documents you trust.">
        <label className="check">
          <input type="checkbox" checked={s.shellEscape} onChange={(e) => void setShellEscape(e.target.checked)} /> Allow -shell-escape (off by default)
        </label>
      </Field>
    </>
  )
}

const gb = (n: number): string => (n / 1e9).toFixed(2)

/** Download, progress and removal of the built-in local model. */
function LocalModel(): ReactNode {
  const ctxSetting = useStore((x) => x.settings.aiLocalContext)
  const [st, setSt] = useState<LocalAiStatus | null>(null)
  useEffect(() => {
    void api.localAi.status().then(setSt)
    return api.localAi.onStatus(setSt)
  }, [])
  if (!st) return null
  const pct = st.total ? Math.floor((st.received / st.total) * 100) : 0
  const del = async (): Promise<void> => {
    if (await api.dialog.confirm('Delete the built-in AI model?', 'This removes about 3.4 GB from this computer. You can download it again later.')) setSt(await api.localAi.remove())
  }
  return (
    <>
    <Field label="Built-in model" help="Qwen3.5 4B with vision, about 3.4 GB, downloaded once from Hugging Face into %LOCALAPPDATA%\Kallos\models and checked with SHA-256.">
      {st.downloading ? (
        <div className="local-model">
          <progress max={100} value={pct} />
          <span>
            {pct}% · {gb(st.received)} of {gb(st.total)} GB
          </span>
          <button className="btn small" onClick={() => void api.localAi.cancel()}>
            Pause
          </button>
        </div>
      ) : st.installed ? (
        <div className="local-model">
          <span>
            ✓ Installed
            {st.running ? ` · running on ${st.device} · context: ${Math.round((st.ctx ?? 0) / 1024)}k tokens` : st.starting ? ' · starting…' : ' · starts with your first message'}
          </span>
          <button className="btn small danger" onClick={() => void del()}>
            Delete model…
          </button>
        </div>
      ) : (
        <div className="local-model">
          <button className="btn primary" onClick={() => void api.localAi.download()}>
            {st.received > 0 ? 'Resume download' : 'Download model (3.4 GB)'}
          </button>
        </div>
      )}
      {st.error && <div className="warn" style={{ fontSize: 12, marginTop: 6 }}>{st.error}</div>}
    </Field>
    <Field
      label="Context size"
      help="How much text the built-in model takes in at once. Auto picks 32k or 16k tokens when the graphics card has room for it, and 8k on the processor, which reads long prompts slowly. Changing it restarts the model."
    >
      <select value={ctxSetting} onChange={(e) => void updateSettings({ aiLocalContext: Number(e.target.value) })}>
        <option value={0}>Auto</option>
        {[8192, 16384, 32768, 65536].map((n) => (
          <option key={n} value={n}>
            {n / 1024}k tokens
          </option>
        ))}
      </select>
    </Field>
    </>
  )
}

/** Ollama / LM Studio: type a model name; Kallos downloads and sets it up through that app. */
function LocalInstall({ p, current }: { p: AiProvider; current: string }): ReactNode {
  const s = useStore((x) => x.settings)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [prog, setProg] = useState<{ done: number; total: number; status: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => api.localProvider.onProgress(setProg), [])
  const app = p.label.replace(/ \(.*/, '')
  const install = async (): Promise<void> => {
    if (!name.trim() || busy) return
    setBusy(true)
    setMsg(null)
    setProg(null)
    try {
      const r = await api.localProvider.setup(p.id, name.trim())
      await updateSettings({
        aiModels: { ...s.aiModels, [p.id]: r.model },
        aiContext: { ...s.aiContext, [p.id]: r.ctx },
        ...(r.vision !== null ? { aiVision: { ...s.aiVision, [p.id]: r.vision } } : {})
      })
      setMsg({ ok: !r.warning, text: `Installed ${r.model} · context ${Math.round(r.ctx / 1024)}k tokens${r.vision ? ' · can see images' : ''}.${r.warning ? ` ${r.warning}` : ''}` })
      setName('')
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    } finally {
      setBusy(false)
    }
  }
  const pct = prog?.total ? Math.floor((prog.done / prog.total) * 100) : 0
  const example = p.id === 'ollama' ? 'ollama.com/library, for example qwen3:8b' : "LM Studio's model catalog, for example qwen/qwen3-8b"
  return (
    <Field label="Model" help={`Copy a model name from ${example}. Kallos downloads it in ${app} (which must be running) and sets it up with the context size below. Choose a model with tool calling.`}>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          style={{ flex: 1 }}
          placeholder={current ? `In use: ${current}` : 'model name'}
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void install()}
        />
        {busy ? (
          <button className="btn" onClick={() => void api.localProvider.cancel()}>
            Cancel
          </button>
        ) : (
          <button className="btn primary" disabled={!name.trim()} onClick={() => void install()}>
            Install
          </button>
        )}
      </div>
      {busy && (
        <div className="local-model" style={{ marginTop: 6 }}>
          <progress max={100} value={pct} />
          <span>{prog?.total ? `${pct}% · ${gb(prog.done)} of ${gb(prog.total)} GB` : prog?.status || 'Starting…'}</span>
        </div>
      )}
      {msg && (
        <div className={msg.ok ? 'help' : 'warn'} style={{ fontSize: 12, marginTop: 6 }}>
          {msg.text}
        </div>
      )}
    </Field>
  )
}

/** Fix journal size and the button that clears it. */
function FixJournal(): ReactNode {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => void journalCount().then(setCount), [])
  const clear = async (): Promise<void> => {
    if (!(await api.dialog.confirm('Clear the fix journal?', 'The assistant forgets every fix it has learned. Project notes are not affected.'))) return
    await clearJournal()
    setCount(0)
  }
  return (
    <div className="local-model" style={{ marginTop: 6 }}>
      <span className="help" style={{ margin: 0 }}>
        {count === null ? '' : count === 1 ? '1 fix stored' : `${count} fixes stored`}
      </span>
      <button className="btn small" disabled={!count} onClick={() => void clear()}>
        Clear fix journal…
      </button>
    </div>
  )
}

function AI(): ReactNode {
  const s = useStore((x) => x.settings)
  const ready = useStore((x) => x.hasApiKey)
  const cfg = aiConfig(s)
  const p = cfg.provider
  const [key, setKey] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [hasKey, setHasKey] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setStatus(null)
    setModels([])
    setKey('')
    void api.settings.hasKey(p.id).then(setHasKey)
    void refreshAiReady()
  }, [p.id])

  const loadModels = async (): Promise<void> => {
    setLoading(true)
    const r = await api.settings.listModels(p.id)
    setLoading(false)
    setStatus((r.ok ? '✓ ' : '✗ ') + r.message)
    if (r.ok) setModels(r.models)
  }
  const save = async (): Promise<void> => {
    if (!key.trim()) return
    await api.settings.setKey(p.id, key.trim())
    setKey('')
    setHasKey(true)
    await refreshAiReady()
    setStatus('Saved. Testing…')
    await loadModels()
  }
  const remove = async (): Promise<void> => {
    await api.settings.setKey(p.id, null)
    setHasKey(await api.settings.hasKey(p.id))
    await refreshAiReady()
    setStatus('Key removed.')
  }
  const setModel = (m: string): void => {
    const patch: Partial<Settings> = { aiModels: { ...s.aiModels, [p.id]: m } }
    if (p.id === 'anthropic') patch.aiModel = m
    void updateSettings(patch)
  }
  const suggestions = [...new Set([...p.models, ...models])]
  const off = !s.aiEnabled
  const builtIn = p.id === 'kallos'
  const installable = p.id === 'ollama' || p.id === 'lmstudio'

  return (
    <>
      <h3>AI assistant</h3>
      <Field label="AI features" help="Off by default. When off, Kallos hides the assistant and never contacts any AI service.">
        <label className="check">
          <input
            type="checkbox"
            checked={s.aiEnabled}
            onChange={(e) => {
              void updateSettings({ aiEnabled: e.target.checked })
              if (!e.target.checked) useStore.setState({ showAgent: false })
            }}
          />{' '}
          Enable the AI assistant
        </label>
      </Field>
      <fieldset className="ai-fields" disabled={off} style={{ opacity: off ? 0.5 : 1 }}>
        <div className="info-box">
          The assistant uses an AI service of your choice with your own API key (or a local model). It can read and edit
          files in the open project, compile, read the log and, with a model that can see images, look at rendered PDF
          pages. Requests go to the provider only when you send a message.
        </div>
        <Field label="Provider" help={p.note}>
          <select value={p.id} onChange={(e) => void updateSettings({ aiProvider: e.target.value }).then(() => refreshAiReady())}>
            {AI_PROVIDERS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </Field>
        {builtIn && <LocalModel />}
        {!builtIn && (p.protocol === 'openai' || s.aiBaseUrls[p.id]) && (
          <Field label="Base URL" help={p.baseUrl ? `Default: ${p.baseUrl}` : 'For example https://my-service.example.com/v1'}>
            <input
              style={{ width: '100%' }}
              placeholder={p.baseUrl || 'https://…/v1'}
              defaultValue={s.aiBaseUrls[p.id] ?? ''}
              key={p.id}
              onBlur={(e) => void updateSettings({ aiBaseUrls: { ...s.aiBaseUrls, [p.id]: e.target.value.trim() } })}
            />
          </Field>
        )}
        {!builtIn && !p.local && (
          <Field
            label="API key"
            help={`${p.needsKey ? '' : 'Optional for this provider. '}Stored encrypted with Windows DPAPI in your user profile.${p.keyUrl ? '' : ''}`}
          >
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="password"
                style={{ flex: 1 }}
                placeholder={hasKey ? '•••••••• (saved)' : p.needsKey ? 'Paste your API key' : 'Not needed'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void save()}
              />
              <button className="btn primary" onClick={() => void save()} disabled={!key.trim()}>
                Save
              </button>
              {hasKey && (
                <button className="btn danger" onClick={() => void remove()}>
                  Remove
                </button>
              )}
            </div>
            {p.keyUrl && (
              <div className="help" style={{ marginTop: 4 }}>
                Get a key:{' '}
                <a href="#" onClick={(e) => (e.preventDefault(), void api.shell.openExternal(p.keyUrl!))}>
                  {p.keyUrl.replace(/^https:\/\//, '')}
                </a>
              </div>
            )}
          </Field>
        )}
        {status && <div style={{ margin: '-4px 0 12px 202px', fontSize: 12 }}>{status}</div>}
        {installable && <LocalInstall key={p.id} p={p} current={cfg.model} />}
        {!builtIn && !installable && (
          <Field label="Model" help="Pick an example or type any model id the provider offers. “Load models” lists what your key can use.">
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                list="ai-model-list"
                style={{ flex: 1 }}
                placeholder="model id"
                defaultValue={cfg.model}
                key={p.id + cfg.model}
                onBlur={(e) => e.target.value.trim() !== cfg.model && setModel(e.target.value.trim())}
                onKeyDown={(e) => e.key === 'Enter' && setModel((e.target as HTMLInputElement).value.trim())}
              />
              <datalist id="ai-model-list">
                {suggestions.map((m) => (
                  <option key={m} value={m}>
                    {p.id === 'anthropic' ? AI_MODELS.find((x) => x.id === m)?.label : undefined}
                  </option>
                ))}
              </datalist>
              <button className="btn" disabled={loading || (p.needsKey && !hasKey)} onClick={() => void loadModels()}>
                {loading ? 'Loading…' : 'Load models'}
              </button>
            </div>
          </Field>
        )}
        {!builtIn && (
          <Field
            label="Context size (tokens)"
            help={`How much text the model takes in at once; Kallos trims older tool results and summarizes long chats to stay inside it. Empty: ${contextWindow(p, { ...s, aiContext: {} }, null).toLocaleString('en-US')}.${installable ? ' Installing a model sets it up with this size (16,384 when empty).' : ''}`}
          >
            <input
              type="number"
              min={2048}
              step={1024}
              style={{ width: 130 }}
              placeholder={String(contextWindow(p, { ...s, aiContext: {} }, null))}
              defaultValue={s.aiContext[p.id] || ''}
              key={`${p.id}:${s.aiContext[p.id] ?? ''}`}
              onBlur={(e) => {
                const v = Math.floor(Number(e.target.value) || 0)
                void updateSettings({ aiContext: { ...s.aiContext, [p.id]: v > 0 ? Math.max(2048, v) : 0 } })
              }}
            />
          </Field>
        )}
        {p.protocol === 'openai' && !builtIn && (
          <Field label="Images" help="Needed for the assistant to look at rendered PDF pages. Turn on only if the model accepts images.">
            <label className="check">
              <input type="checkbox" checked={cfg.vision} onChange={(e) => void updateSettings({ aiVision: { ...s.aiVision, [p.id]: e.target.checked } })} /> The
              model can see images
            </label>
          </Field>
        )}
        <Field label="Effort" help="Higher effort thinks longer and is better at tricky layouts and figures, but is slower and uses more tokens (models that support it).">
          <select value={s.aiEffort} onChange={(e) => void updateSettings({ aiEffort: e.target.value as Settings['aiEffort'] })}>
            {['low', 'medium', 'high', 'xhigh', 'max'].map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Edits" help="When off, the assistant describes changes instead of writing files.">
          <Check k="aiAutoApplyEdits" label="Let the assistant edit project files (each edit can be reverted from the chat)" />
        </Field>
        <Field label="Memory" help="Fixes are stored on this computer and shown to the assistant for similar errors. Notes live in .kallos/notes.md inside each project (open them from the assistant panel); summaries of finished chats go to .kallos/sessions.md, and a new chat starts from the latest one.">
          <Check k="aiLearnFixes" label="Learn from fixes that made a build succeed" />
          <Check k="aiProjectNotes" label="Use project notes and session summaries" />
          <FixJournal />
        </Field>
        <Field label="Online lookups" help="Web search (DuckDuckGo) and reading public pages in a hidden, sandboxed browser that keeps no cookies.">
          <Check k="aiWebLookups" label="Allow online lookups" />
        </Field>
        {!ready && s.aiEnabled && <div className="warn" style={{ fontSize: 12 }}>Add an API key for {p.label} to use the assistant.</div>}
      </fieldset>
    </>
  )
}

export function SettingsDialog(): ReactNode {
  const open = useStore((s) => s.showSettings)
  const tab = useStore((s) => s.settingsTab)
  useEffect(() => {
    if (!open) return
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') useStore.setState({ showSettings: false })
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [open])
  if (!open) return null
  const tabs: [typeof tab, string][] = [
    ['general', 'General'],
    ['editor', 'Editor'],
    ['build', 'Build & TeX'],
    ['ai', 'AI assistant']
  ]
  // Rendered outside .app: while the interface-scale slider previews a new size the
  // app behind it zooms live, but the dialog (and the slider under the mouse) stays put.
  return createPortal(
    <div className="modal-backdrop settings-backdrop" onMouseDown={() => useStore.setState({ showSettings: false })}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-nav">
          <h2>Settings</h2>
          {tabs.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => useStore.setState({ settingsTab: id })}>
              {label}
            </button>
          ))}
        </div>
        <div className="modal-body">
          <button className="icon-btn modal-close" title="Close (Esc)" aria-label="Close (Esc)" onClick={() => useStore.setState({ showSettings: false })}>
            <X size={16} />
          </button>
          {tab === 'general' && <General />}
          {tab === 'editor' && <EditorTab />}
          {tab === 'build' && <Build />}
          {tab === 'ai' && <AI />}
        </div>
      </div>
    </div>,
    document.body
  )
}

