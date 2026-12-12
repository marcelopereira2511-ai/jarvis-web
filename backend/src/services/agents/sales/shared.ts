// Small helpers shared across the sales pipeline stages (seeder, scraper, enricher, ...).

import { createTrackedClient, type TrackedClient, type TrackedClientOptions } from '../../trackedClient'

/** THE way to get an OpenRouter client, for the whole backend (the sales pipeline, the router,
 *  the summarizer, ...). Every call made through it is recorded in jarvis_usage with its real
 *  cost under `taskType` (e.g. 'qualifier', 'matcher', 'drafter_sales', 'router'). Never build a
 *  `new OpenAI(...)` for OpenRouter directly: that call would not be tracked. */
export function getSonnetClient(taskType: string, options?: TrackedClientOptions): TrackedClient {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw new Error('OPENROUTER_API_KEY not configured')
  return createTrackedClient(apiKey, taskType, options)
}

/** Strips a leading/trailing markdown code fence (```json ... ``` or ``` ... ```)
 *  before JSON.parse — Claude sometimes wraps JSON output in one despite being
 *  asked not to. Shared by every module that parses a Claude JSON response. */
export function parseClaudeJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
  return JSON.parse(cleaned)
}

export function normalizeWebsite(website: string): string {
  return /^https?:\/\//i.test(website) ? website : `https://${website}`
}

/** Canonical comparison key for a company website: lowercase hostname only,
 *  with any protocol, "www." prefix, path, query string and trailing slash
 *  stripped — "https://WWW.Example.nl/en/", "http://example.nl", and
 *  "example.nl" all normalize to the same "example.nl". Used both to dedupe
 *  leads by company_website (tracker.saveLeads) and to check whether a
 *  scraped/searched email's domain matches the company's own site
 *  (scraper.extractEmailFromText). Falls back to a plain string
 *  normalization if URL parsing fails (e.g. an already-bare domain with an
 *  unusual character) rather than throwing. */
export function normalizeWebsiteKey(input: string): string {
  try {
    const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`
    return new URL(withProtocol).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return input.toLowerCase().replace(/^www\./, '').replace(/\/+$/, '')
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Returns a `throttled(fn)` wrapper that paces calls passed through it to one
 * per `rateLimitMs`, across concurrent callers — not just within one caller's
 * own loop. Only the *start* of each call is serialized/delayed; fn() itself
 * runs independently once released, so two calls queued via Promise.all still
 * run concurrently (just with staggered start times), instead of the second
 * call waiting for the first's entire round-trip to finish.
 * Each createThrottle() call is independent; give each external service its
 * own instance (they have separate rate limits).
 */
export function createThrottle(rateLimitMs: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let queue: Promise<void> = Promise.resolve()
  let lastStartedAt = 0

  return function throttled<T>(fn: () => Promise<T>): Promise<T> {
    // Reserve this call's turn: resolves once pacing allows it to start — never
    // waits for a previous call's fn() to finish, only for its start-time delay.
    const myTurn = queue.then(() => {
      const wait = Math.max(0, lastStartedAt + rateLimitMs - Date.now())
      return wait > 0 ? sleep(wait) : Promise.resolve()
    })
    queue = myTurn

    return myTurn.then(() => {
      lastStartedAt = Date.now()
      return fn()
    })
  }
}

/**
 * Returns a `limited(fn)` wrapper that allows at most `maxConcurrent` calls
 * in flight at once — calls beyond that queue (FIFO) until a slot frees up.
 * Complements createThrottle: that paces *start* times only, which isn't
 * enough on its own when fn() routinely runs longer than the pacing interval
 * (e.g. a multi-second scrape throttled at 500ms) — several can still end up
 * in flight together even though each one *started* on schedule. This caps
 * how many are ever running at once, regardless of how they were paced.
 * Each createConcurrencyLimiter() call is independent — share one instance
 * across every caller that draws on the same external concurrency limit.
 */
export function createConcurrencyLimiter(maxConcurrent: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  const queue: (() => void)[] = []

  function release(): void {
    active--
    const next = queue.shift()
    if (next) {
      active++
      next()
    }
  }

  return function limited<T>(fn: () => Promise<T>): Promise<T> {
    const admitted = new Promise<void>(resolve => {
      if (active < maxConcurrent) {
        active++
        resolve()
      } else {
        queue.push(resolve)
      }
    })

    return admitted.then(() => fn().finally(release))
  }
}

// One shared instance for every Tavily caller (seeder's website fallback,
// enricher's LinkedIn lookups, ...) — they're all the same external service
// with the same account-wide rate limit, so they must share one clock.
export const throttledTavily = createThrottle(1000)

// Word-boundary matched so short/common names don't false-positive on substrings
// (e.g. "sap" inside "disappointed"). "excel" is matched case-sensitively as
// "Excel" only, to avoid matching the ordinary verb "to excel".
const KNOWN_TOOLS: { name: string; pattern: RegExp }[] = [
  { name: 'whatsapp', pattern: /\bwhatsapp\b/i },
  { name: 'excel', pattern: /\bExcel\b/ },
  { name: 'monday.com', pattern: /\bmonday\.com\b/i },
  { name: 'salesforce', pattern: /\bsalesforce\b/i },
  { name: 'sap', pattern: /\bsap\b/i },
  { name: 'servicenow', pattern: /\bservicenow\b/i },
  { name: 'workday', pattern: /\bworkday\b/i },
  { name: 'hubspot', pattern: /\bhubspot\b/i },
  { name: 'slack', pattern: /\bslack\b/i },
]

export function detectToolsMentioned(text: string): string[] {
  return KNOWN_TOOLS.filter(tool => tool.pattern.test(text)).map(tool => tool.name)
}
