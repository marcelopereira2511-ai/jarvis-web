import Firecrawl from '@mendable/firecrawl-js'
import {
  normalizeWebsite,
  normalizeWebsiteKey,
  detectToolsMentioned,
  createThrottle,
  createConcurrencyLimiter,
  throttledTavily,
} from './shared'
import { searchTavilyResults } from '../../tools/tavily'

export interface ScrapedSite {
  rawText: string
  toolsMentioned: string[]
  contactPageText: string | null
  /** False when even the homepage scrape failed (site down, DNS error, timeout) —
   *  distinguishes "couldn't reach the site" from "reached it, found nothing". */
  homepageReachable: boolean
  /** First useful email found (contact page preferred, home/about as fallback),
   *  or null when nothing was found. A null here is expected to flow through to
   *  the lead's outreach_email — the tracker is what marks it NEEDS_MANUAL_EMAIL,
   *  this module doesn't invent or guess an address to fill the gap. */
  emailAddress: string | null
}

const SCRAPE_TIMEOUT_MS = 5000

// Sessão A6 calibration: scrapeWebsite's 3 pages (home/about/contact) fired
// with zero throttling — 9 seeded companies × 3 concurrent calls = 27
// simultaneous Firecrawl requests, which blew through both the account's
// concurrency limit and its req/min rate limit ("exhausting your concurrent
// browsers limit", "Rate limit exceeded... Consumed 11-15 req/min" — every
// single scrape in that run failed). A start-time throttle alone (first fix)
// cut the failure rate from 20/27 to 11/27 in a real re-run but didn't
// eliminate it: individual scrapes routinely run longer than the 500ms pacing
// interval (up to the 5s timeout below), so several ended up in flight
// together anyway. Paired here with a concurrency limiter — maxConcurrent: 1
// means Firecrawl calls are effectively serialized, which is what actually
// closes out the "concurrent browsers limit" errors; the throttle still adds
// pacing on top for the req/min side. Both are dedicated to this module since
// it's Firecrawl's only caller (seeder.ts/enricher.ts have their own for
// OpenKvK/Tavily).
const FIRECRAWL_RATE_LIMIT_MS = 500 // ~2 req/s
const FIRECRAWL_MAX_CONCURRENT = 1
const throttledFirecrawl = createThrottle(FIRECRAWL_RATE_LIMIT_MS)
const concurrencyLimitedFirecrawl = createConcurrencyLimiter(FIRECRAWL_MAX_CONCURRENT)

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g

// Generic mailboxes, matched against the exact local part (before the @) —
// deprioritized but not discarded outright: a generic inbox someone actually
// reads still beats no contact at all when it's the only one found.
const GENERIC_LOCAL_PARTS = new Set(['noreply', 'no-reply', 'support', 'info'])

function isGenericAddress(email: string): boolean {
  const localPart = email.split('@')[0]?.toLowerCase() ?? ''
  return GENERIC_LOCAL_PARTS.has(localPart)
}

/**
 * Extracts the first useful email address from scraped text (typically the
 * contact page). A specific (non-generic) address is preferred when one is
 * present; a generic one (noreply@/support@/info@) is only returned when it's
 * the sole address found. Returns null when no valid email appears at all.
 *
 * When `expectedWebsite` is given, any candidate whose domain doesn't match
 * it is discarded outright rather than merely deprioritized — a page can
 * legitimately mention an unrelated third party's email (a press contact in
 * an article, a directory listing another business), and attaching that
 * address to *this* lead would be a wrong-company mix-up, not just a lower-
 * quality match. Returns null if nothing on the company's own domain is
 * found, even when other emails are present — the caller (scrapeWebsite)
 * falls back to the Tavily search from there.
 */
export function extractEmailFromText(text: string, expectedWebsite?: string): string | null {
  const matches = text.match(EMAIL_PATTERN) ?? []
  if (matches.length === 0) return null

  let candidates: string[] = matches
  if (expectedWebsite) {
    const expectedDomain = normalizeWebsiteKey(expectedWebsite)
    candidates = matches.filter(email => normalizeWebsiteKey(email.split('@')[1] ?? '') === expectedDomain)
    if (candidates.length === 0) return null
  }

  const specific = candidates.find(email => !isGenericAddress(email))
  return specific ?? candidates[0] ?? null
}

function getClient(): Firecrawl {
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (!apiKey) throw new Error('FIRECRAWL_API_KEY not configured')
  return new Firecrawl({ apiKey })
}

interface PageResult {
  ok: boolean
  markdown: string | null
}

/** Scrapes a single page as markdown. Timeouts/errors resolve to { ok: false } instead of throwing. */
async function scrapePage(client: Firecrawl, url: string): Promise<PageResult> {
  try {
    const doc = await client.scrape(url, {
      formats: ['markdown'],
      timeout: SCRAPE_TIMEOUT_MS,
    })
    return { ok: true, markdown: doc?.markdown ?? null }
  } catch (err) {
    console.error(
      `[Sales] Firecrawl scrape failed for ${url}:`,
      err instanceof Error ? err.message : err
    )
    return { ok: false, markdown: null }
  }
}

/**
 * Scrapes a company's homepage, /about and /contact pages via Firecrawl.
 * Returns clean text, any known tools mentioned (signals of manual/generic-stack
 * operations), and the contact page text (used later to find an outreach email).
 * `homepageReachable: false` means the site itself couldn't be scraped at all —
 * callers should treat that differently from "reached it, no useful content".
 */
export async function scrapeWebsite(website: string): Promise<ScrapedSite> {
  const client = getClient()
  const base = normalizeWebsite(website)

  const [home, about, contact] = await Promise.all([
    throttledFirecrawl(() => concurrencyLimitedFirecrawl(() => scrapePage(client, base))),
    throttledFirecrawl(() => concurrencyLimitedFirecrawl(() => scrapePage(client, new URL('/about', base).toString()))),
    throttledFirecrawl(() => concurrencyLimitedFirecrawl(() => scrapePage(client, new URL('/contact', base).toString()))),
  ])

  const rawText = [home.markdown, about.markdown]
    .filter((text): text is string => Boolean(text))
    .join('\n\n')

  // Contact page first — an email found there is far more likely to be the
  // right one than one incidentally mentioned on the homepage/about page.
  // Both calls pass `website` so an address on someone else's domain (a news
  // article's press contact, a directory listing) gets discarded rather than
  // wrongly attached to this lead.
  const emailAddress =
    (contact.markdown && extractEmailFromText(contact.markdown, website)) || extractEmailFromText(rawText, website)

  return {
    rawText,
    toolsMentioned: detectToolsMentioned([rawText, contact.markdown].filter(Boolean).join('\n\n')),
    contactPageText: contact.markdown,
    homepageReachable: home.ok,
    emailAddress,
  }
}

export interface HomepageScrape {
  rawText: string
  homepageReachable: boolean
}

/**
 * Scrapes only the homepage (not /about or /contact) — used by /pipeline's generate action
 * (etapa 1b), which needs a fresh site excerpt to draft with, not a full re-qualification.
 * Lighter than scrapeWebsite: one Firecrawl call instead of three.
 */
export async function scrapeHomepage(website: string): Promise<HomepageScrape> {
  const client = getClient()
  const base = normalizeWebsite(website)
  const home = await throttledFirecrawl(() => concurrencyLimitedFirecrawl(() => scrapePage(client, base)))
  return { rawText: home.markdown ?? '', homepageReachable: home.ok }
}

/**
 * Fallback for when scrapeWebsite() found no email in the scraped text at
 * all — common for sites that only offer a contact *form*, not a plain-text
 * address. Searches Tavily for `"[company] email contact [country]"` and
 * reuses extractEmailFromText on the combined result snippets (same
 * specific-over-generic preference as the scrape path). Returns null rather
 * than throwing on a Tavily failure — this is already a fallback, so the
 * caller's own "no email resolved" handling still applies either way.
 *
 * `expectedWebsite`, when given, is forwarded to extractEmailFromText so a
 * third party's address incidentally present in a search result snippet
 * (a directory listing, a press mention on someone else's domain — this is
 * a general web search, not a scrape of the company's own site) gets
 * discarded instead of wrongly attached to this lead. Previously omitted
 * here entirely, unlike the scrapeWebsite() path, which is why third-party
 * domains (e.g. a news site's press contact) were slipping through only on
 * this fallback.
 */
export async function findEmailViaTavily(
  companyName: string,
  country = 'NL',
  expectedWebsite?: string | null
): Promise<string | null> {
  try {
    const results = await throttledTavily(() => searchTavilyResults(`${companyName} email contact ${country}`, 5))
    const combinedText = results.map(r => `${r.title}\n${r.content}`).join('\n\n')
    return extractEmailFromText(combinedText, expectedWebsite ?? undefined)
  } catch (err) {
    console.error(
      `[Sales] Tavily email fallback failed for "${companyName}":`,
      err instanceof Error ? err.message : err
    )
    return null
  }
}
