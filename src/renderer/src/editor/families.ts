// Key families for key=value completion, derived from the cwl data of any package.

import type { CwlKey, CwlPackage } from './cwl'

/**
 * Build key families for any package, from the completion data alone:
 *  1. Targets listed together in one #keyvals block, or sharing a target with
 *     another block, belong to the same family (union-find). E.g. every block
 *     that targets \tcbset, \begin{tcolorbox} or \newtcolorbox ends up together.
 *  2. A family inherits another family when its package loads the other's
 *     package (#include) and they share many keys, i.e. it is built on that key
 *     system (a plotting package built on a drawing package, for instance).
 */
export function buildFamilies(
  pkgs: CwlPackage[],
  includesOf: (name: string) => string[]
): { familyByTarget: Map<string, CwlKey[]>; styleTargets: Set<string> } {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r) ?? (parent.set(r, r), r)
    parent.set(x, r)
    return r
  }
  const union = (a: string, b: string): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }
  for (const p of pkgs) for (const b of p.keyvals) for (const t of b.targets) {
    if (!parent.has(t)) parent.set(t, t)
    union(t, b.targets[0])
  }
  const famKeys = new Map<string, Map<string, CwlKey>>()
  const famPkgs = new Map<string, Set<string>>()
  for (const p of pkgs) for (const b of p.keyvals) {
    const r = find(b.targets[0])
    const km = famKeys.get(r) ?? new Map<string, CwlKey>()
    for (const k of b.keys) if (!km.has(k.name)) km.set(k.name, k)
    famKeys.set(r, km)
    const ps = famPkgs.get(r) ?? new Set<string>()
    ps.add(p.name)
    famPkgs.set(r, ps)
  }
  // Inheritance by #include + key overlap.
  const closure = new Map<string, Set<string>>()
  const includesClosure = (n: string): Set<string> => {
    const c = closure.get(n)
    if (c) return c
    const out = new Set<string>()
    closure.set(n, out)
    const stack = [...includesOf(n)]
    while (stack.length) {
      const x = stack.pop()!
      if (out.has(x)) continue
      out.add(x)
      stack.push(...includesOf(x))
    }
    return out
  }
  const roots = [...famKeys.keys()]
  const merged = new Map<string, CwlKey[]>()
  for (const a of roots) {
    const keys = new Map(famKeys.get(a)!)
    const incl = new Set<string>()
    for (const p of famPkgs.get(a)!) for (const x of includesClosure(p)) incl.add(x)
    for (const b of roots) {
      if (a === b) continue
      if (![...famPkgs.get(b)!].some((p) => incl.has(p))) continue
      let overlap = 0
      for (const k of famKeys.get(b)!.keys()) if (famKeys.get(a)!.has(k)) overlap++
      if (overlap < 8) continue
      for (const [n, k] of famKeys.get(b)!) if (!keys.has(n)) keys.set(n, k)
    }
    merged.set(a, [...keys.values()])
  }
  const familyByTarget = new Map<string, CwlKey[]>()
  const styleTargets = new Set<string>()
  for (const t of parent.keys()) {
    const keys = merged.get(find(t)) ?? []
    familyByTarget.set(t, keys)
    if (keys.some((k) => /\/\.(style|append style|code)/.test(k.name))) styleTargets.add(t)
  }
  return { familyByTarget, styleTargets }
}
