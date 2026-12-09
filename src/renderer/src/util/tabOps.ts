// Pure tab-list operations used by the tab menu, tab dragging and per-project tab restore.

export type CloseMode = 'others' | 'right' | 'all' | 'saved'

/** Tabs a "Close …" menu item closes, in tab order. */
export function tabsToClose(
  tabs: string[],
  target: string,
  mode: CloseMode,
  dirty: (p: string) => boolean,
  same: (a: string, b: string) => boolean = (a, b) => a === b
): string[] {
  const i = tabs.findIndex((t) => same(t, target))
  if (mode === 'all') return [...tabs]
  if (mode === 'saved') return tabs.filter((t) => !dirty(t))
  if (mode === 'others') return tabs.filter((t) => !same(t, target))
  return i < 0 ? [] : tabs.slice(i + 1)
}

/** The list with the item at `from` moved to index `to`. */
export function moveTab<T>(tabs: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= tabs.length || to < 0 || to >= tabs.length) return [...tabs]
  const out = [...tabs]
  const [t] = out.splice(from, 1)
  out.splice(to, 0, t)
  return out
}

/** Saved tabs that still exist; the active tab falls back to the last one. */
export function restoreTabs(saved: string[], active: string | undefined, exists: (p: string) => boolean): { tabs: string[]; active: string | null } {
  const tabs = saved.filter(exists)
  return { tabs, active: active && tabs.includes(active) ? active : (tabs[tabs.length - 1] ?? null) }
}
