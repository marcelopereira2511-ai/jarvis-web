// Graceful shutdown that always ends: one Ctrl+C is enough, a second one exits at once.

export const SAVE_DEADLINE_MS = 3_000
export const FORCE_EXIT_MS = 5_000

export interface ShutdownDeps {
  /** Saves the unsaved conversation (a model call plus a write); null when there is nothing to save. */
  saveMemory: (() => Promise<void>) | null
  /** Closes the Socket.IO server (its websockets are not tracked by the HTTP server). */
  closeSockets: () => Promise<void>
  /** Stops accepting HTTP connections and drops the open ones; resolves when the server is closed. */
  closeHttp: () => Promise<void>
  exit: (code: number) => void
  log: (message: string) => void
  saveDeadlineMs?: number
  forceExitMs?: number
  /** Overridable so tests need no real timers. */
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
}

/** Resolves with the promise's value, or with `fallback` once `ms` have passed. */
function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  fallback: T,
  setTimer: NonNullable<ShutdownDeps['setTimer']>
): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimer(() => resolve(fallback), ms)
    timer.unref?.()
    work.then(resolve, () => resolve(fallback))
  })
}

export function createShutdown(deps: ShutdownDeps): (signal: string) => void {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const saveDeadlineMs = deps.saveDeadlineMs ?? SAVE_DEADLINE_MS
  const forceExitMs = deps.forceExitMs ?? FORCE_EXIT_MS
  let started = false

  return signal => {
    if (started) {
      deps.log(`[Jarvis] ${signal} again — exiting now`)
      deps.exit(1)
      return
    }
    started = true
    deps.log(`[Jarvis] ${signal} received — shutting down (press Ctrl+C again to exit at once)`)

    // Backstop: whatever hangs below, the process ends.
    setTimer(() => {
      deps.log('[Jarvis] Shutdown timed out — forcing exit')
      deps.exit(1)
    }, forceExitMs).unref?.()

    void (async () => {
      if (deps.saveMemory) {
        deps.log('[Jarvis] Saving memory before shutdown...')
        const saved = await withDeadline(
          deps.saveMemory().then(() => true),
          saveDeadlineMs,
          false,
          setTimer
        )
        if (!saved) deps.log('[Jarvis] Memory not saved in time — continuing shutdown')
      }
      // Sockets first: an open websocket keeps the HTTP server from ever closing.
      await deps.closeSockets().catch(() => undefined)
      await deps.closeHttp().catch(() => undefined)
      deps.exit(0)
    })()
  }
}
