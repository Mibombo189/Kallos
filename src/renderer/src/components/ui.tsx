import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface MenuEntry {
  label?: string
  shortcut?: string
  icon?: ReactNode
  action?: () => void
  disabled?: boolean
  separator?: boolean
  checked?: boolean
}

export function PopupMenu({
  x,
  y,
  items,
  onClose,
  className = 'menu-pop'
}: {
  x: number
  y: number
  items: MenuEntry[]
  onClose: () => void
  className?: string
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  // Keyboard: the first item gets focus; on close, focus goes back to what opened the menu.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus()
    return () => {
      const a = document.activeElement
      if (opener?.isConnected && (!a || a === document.body || ref.current?.contains(a) || !a.isConnected)) opener.focus()
    }
  }, [])
  useEffect(() => {
    const el = ref.current
    if (el) {
      const r = el.getBoundingClientRect()
      setPos({ x: Math.min(x, window.innerWidth - r.width - 6), y: Math.min(y, window.innerHeight - r.height - 6) })
    }
    const close = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    setTimeout(() => window.addEventListener('mousedown', close), 0)
    window.addEventListener('keydown', esc)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', esc)
      window.removeEventListener('blur', onClose)
    }
  }, [x, y, onClose])
  return createPortal(
    <div
      ref={ref}
      className={className}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)') ?? [])]
        const i = list.indexOf(document.activeElement as HTMLButtonElement)
        const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null
        if (to === null) {
          if (e.key === 'Tab') onClose()
          return
        }
        e.preventDefault()
        list[(to + list.length) % list.length]?.focus()
      }}
    >
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" role="separator" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className="menu-item"
            disabled={it.disabled}
            onClick={() => {
              onClose()
              it.action?.()
            }}
          >
            <span style={{ width: 16, display: 'inline-grid', placeItems: 'center' }}>{it.checked ? '✓' : it.icon}</span>
            <span>{it.label}</span>
            {it.shortcut && <span className="shortcut">{it.shortcut}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  )
}

/** A right-click menu at the pointer (or where Shift+F10 opened it): `[element to render, open(event, items)]`. */
export function useMenu(): [ReactNode, (e: ReactMouseEvent, items: MenuEntry[]) => void] {
  const [m, setM] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null)
  const close = useCallback(() => setM(null), [])
  const open = useCallback((e: ReactMouseEvent, items: MenuEntry[]) => {
    e.preventDefault()
    e.stopPropagation()
    setM({ x: e.clientX, y: e.clientY, items })
  }, [])
  return [m && <PopupMenu x={m.x} y={m.y} items={m.items} onClose={close} />, open]
}

export function Splitter({
  onDrag,
  horizontal = false
}: {
  onDrag: (delta: number) => void
  horizontal?: boolean
}): ReactNode {
  const [dragging, setDragging] = useState(false)
  const last = useRef(0)
  return (
    <div
      className={`splitter ${horizontal ? 'horizontal' : ''} ${dragging ? 'dragging' : ''}`}
      onPointerDown={(e) => {
        ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
        last.current = horizontal ? e.clientY : e.clientX
        setDragging(true)
        document.body.style.cursor = horizontal ? 'row-resize' : 'col-resize'
      }}
      onPointerMove={(e) => {
        if (!dragging) return
        const v = horizontal ? e.clientY : e.clientX
        const d = v - last.current
        last.current = v
        if (d) onDrag(d)
      }}
      onPointerUp={(e) => {
        ;(e.target as HTMLElement).releasePointerCapture(e.pointerId)
        setDragging(false)
        document.body.style.cursor = ''
      }}
    />
  )
}
