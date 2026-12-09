// Live preview rules (no UI): when it is on, which files start a build, how long it waits,
// and how builds that overlap are merged.

/** Always on while collaborating. The saved setting is never changed, so it applies again afterwards. */
export const livePreviewOn = (setting: boolean, collab: object | null): boolean => setting || !!collab

export const isPreviewSource = (path: string): boolean => /\.(tex|bib|sty|cls|tikz)$/i.test(path)

/** Several people typing may never all pause, so a shared project builds at the latest this long after a change. */
const MAX_WAIT_MS = 5000

/** Wait before the next automatic build, `waited` ms after the first change it will include. */
export const livePreviewWait = (delay: number, waited: number, collaborating: boolean): number =>
  collaborating ? Math.max(0, Math.min(delay, MAX_WAIT_MS - waited)) : delay

/**
 * One build at a time. Requests made during a build share one more build after it, which is
 * quick only if all of them were; every caller gets the result of the build that served it.
 */
export function buildQueue<T>(run: (quick: boolean) => Promise<T>): (quick: boolean) => Promise<T> {
  let running: Promise<T> | null = null
  let next: { quick: boolean; result: Promise<T> } | null = null
  const start = (quick: boolean): Promise<T> =>
    (running = run(quick).finally(() => {
      running = null
    }))
  const startNext = (): Promise<T> => {
    const { quick } = next!
    next = null
    return start(quick)
  }
  return (quick) => {
    if (next) next.quick &&= quick
    else if (!running) return start(quick)
    else next = { quick, result: running.then(startNext, startNext) }
    return next.result
  }
}
