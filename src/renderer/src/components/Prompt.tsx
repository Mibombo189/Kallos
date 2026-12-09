import { useEffect, useRef, type ReactNode } from 'react'
import { create } from 'zustand'

interface PromptState {
  open: boolean
  title: string
  value: string
  resolve: ((v: string | null) => void) | null
}

const usePrompt = create<PromptState>(() => ({ open: false, title: '', value: '', resolve: null }))

/** Electron has no window.prompt(); this is a small replacement. */
export function askText(title: string, value = ''): Promise<string | null> {
  return new Promise((resolve) => {
    usePrompt.getState().resolve?.(null)
    usePrompt.setState({ open: true, title, value, resolve })
  })
}

export function PromptHost(): ReactNode {
  const st = usePrompt()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (st.open) {
      setTimeout(() => {
        input.current?.focus()
        const v = input.current?.value ?? ''
        const dot = v.lastIndexOf('.')
        input.current?.setSelectionRange(0, dot > 0 ? dot : v.length)
      }, 0)
    }
  }, [st.open])
  if (!st.open) return null
  const done = (v: string | null): void => {
    st.resolve?.(v)
    usePrompt.setState({ open: false, resolve: null })
  }
  return (
    <div className="modal-backdrop" onMouseDown={() => done(null)}>
      <div
        className="modal"
        style={{ display: 'block', width: 420, height: 'auto', padding: 18 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={{ marginBottom: 10 }}>{st.title}</div>
        <input
          ref={input}
          style={{ width: '100%' }}
          defaultValue={st.value}
          onKeyDown={(e) => {
            if (e.key === 'Enter') done((e.target as HTMLInputElement).value.trim() || null)
            if (e.key === 'Escape') done(null)
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button className="btn" onClick={() => done(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => done(input.current?.value.trim() || null)}>
            OK
          </button>
        </div>
      </div>
    </div>
  )
}
