// Client-side budget for the pipeline's read endpoints (GET /pipeline/stats and /pipeline/leads...).
// Several components watch the same socket ticks and each refetches, so one finishing run can fire
// a burst of identical requests; the backend's security monitor counts every request from one IP
// (>30 req/min = suspicious alert, >100 = ban). Normal use must stay well under that, WITHOUT
// touching the monitor's thresholds. Requests are:
//   - coalesced: the same key queued twice becomes one request (stats read by 3 hooks = 1 call);
//   - debounced: a request waits DEBOUNCE_MS so same-tick duplicates can join it;
//   - superseded: a newer request in the same group (one hook instance) replaces an older one that
//     has not started (typing in a filter box);
//   - budgeted: at most MAX_REQUESTS per WINDOW_MS go out; the rest wait for a free slot.

export const REQUEST_WINDOW_MS = 60_000
export const MAX_REQUESTS_PER_WINDOW = 15
export const REQUEST_DEBOUNCE_MS = 300

export class SupersededError extends Error {
  constructor() {
    super('Superseded by a newer request')
    this.name = 'SupersededError'
  }
}

export function isSuperseded(err: unknown): boolean {
  return err instanceof Error && err.name === 'SupersededError'
}

interface Entry {
  key: string
  group: string | undefined
  readyAt: number
  run: () => Promise<unknown>
  promise: Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

interface BudgetOptions {
  maxRequests?: number
  windowMs?: number
  debounceMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export function createRequestBudget(options: BudgetOptions = {}) {
  const maxRequests = options.maxRequests ?? MAX_REQUESTS_PER_WINDOW
  const windowMs = options.windowMs ?? REQUEST_WINDOW_MS
  const debounceMs = options.debounceMs ?? REQUEST_DEBOUNCE_MS
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  let queue: Entry[] = []
  const sentAt: number[] = []
  let timer: unknown = null

  function schedule(delayMs: number): void {
    if (timer !== null) clearTimer(timer)
    timer = setTimer(() => {
      timer = null
      drain()
    }, Math.max(0, delayMs))
  }

  function drain(): void {
    const current = now()
    while (sentAt.length > 0 && current - sentAt[0] >= windowMs) sentAt.shift()

    const ready = queue.filter(entry => entry.readyAt <= current)
    let slots = maxRequests - sentAt.length
    for (const entry of ready) {
      if (slots <= 0) break
      slots -= 1
      queue = queue.filter(other => other !== entry)
      sentAt.push(current)
      entry.run().then(entry.resolve, entry.reject)
    }

    if (queue.length === 0) return
    const nextReady = Math.min(...queue.map(entry => entry.readyAt))
    const budgetFreeAt = sentAt.length >= maxRequests ? sentAt[0] + windowMs : 0
    schedule(Math.max(nextReady, budgetFreeAt) - current)
  }

  function request<T>(key: string, run: () => Promise<T>, group?: string): Promise<T> {
    const queued = queue.find(entry => entry.key === key)
    if (queued) return queued.promise as Promise<T>

    if (group) {
      for (const stale of queue.filter(entry => entry.group === group)) {
        stale.reject(new SupersededError())
        queue = queue.filter(entry => entry !== stale)
      }
    }

    let resolve!: (value: unknown) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej })
    queue.push({ key, group, readyAt: now() + debounceMs, run, promise, resolve, reject })
    drain()
    return promise as Promise<T>
  }

  return { request }
}

/** The one budget shared by every /pipeline/stats and /pipeline/leads read. */
export const pipelineRequestBudget = createRequestBudget()
