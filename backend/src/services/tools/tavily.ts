import type { ToolResult } from './gpt'
import { runGpt4oMini } from './gpt'

export interface TavilyResult {
  url: string
  title: string
  content: string
}

interface TavilyResponse {
  answer?: string
  results: TavilyResult[]
}

async function fetchTavily(
  query: string,
  maxResults: number,
  includeAnswer: boolean
): Promise<TavilyResponse> {
  const apiKey = process.env.TAVILY_API_KEY
  if (!apiKey) throw new Error('TAVILY_API_KEY not configured')

  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: maxResults,
      include_answer: includeAnswer,
    }),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Tavily search failed: ${res.status} — ${body}`)
  }

  return (await res.json()) as TavilyResponse
}

function requireResultsArray(data: TavilyResponse): TavilyResult[] {
  if (!Array.isArray(data.results)) {
    throw new Error('Tavily search failed: unexpected response shape (no results array)')
  }
  return data.results
}

export async function searchTavily(query: string): Promise<string> {
  const data = await fetchTavily(query, 5, true)

  // Only require a results array when we actually need to fall back to it —
  // a response carrying just `answer` (no/malformed `results`) is still valid.
  if (data.answer) return data.answer

  return requireResultsArray(data)
    .slice(0, 4)
    .map(r => `[${r.title}]\n${r.content}`)
    .join('\n\n---\n\n')
}

/** Raw Tavily results (url/title/content), for callers that need to parse them
 *  themselves rather than get an aggregated answer string. */
export async function searchTavilyResults(query: string, maxResults = 5): Promise<TavilyResult[]> {
  const data = await fetchTavily(query, maxResults, false)
  return requireResultsArray(data)
}

// Domains that are never a company's own site — filtered out of website-lookup results.
const NON_COMPANY_DOMAINS = [
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'kvk.nl',
  'overheid.io',
  'indeed.com',
  'glassdoor.com',
  'glassdoor.nl',
  'wikipedia.org',
  'google.com',
  'youtube.com',
  'clutch.co',
  'goodfirms.co',
]

// Directory/aggregator sites known by name, checked regardless of TLD — e.g.
// eventplanner.ie, eventplanner.nl and eventplanner.com all list businesses,
// none of them IS one. Matched against the domain's second-level label, so it
// doesn't false-positive on an unrelated domain that merely contains the string.
const AGGREGATOR_DOMAIN_BASES = ['eventplanner', 'yelp', 'houzz', 'trustpilot', 'gouden-gids', 'telefoonboek']

// Path segments that mark a URL as a directory/listing/profile page on some
// other site, rather than the company's own domain (e.g. eventplanner.ie/directory/...).
const DIRECTORY_PATH_SEGMENTS = ['directory', 'listing', 'profile', 'company']

// Dutch/English legal-entity suffixes stripped before checking whether the domain
// contains a significant word from the company's name — mirrors enricher.ts's
// stripLegalEntitySuffix, extended with a couple of common non-NL suffixes since
// this check runs on company names generally, not just Dutch KvK records.
const LEGAL_ENTITY_SUFFIX_PATTERN = /\s+(b\.?v\.?|n\.?v\.?|v\.?o\.?f\.?|ltd\.?|inc\.?|gmbh)$/i
const MIN_SIGNIFICANT_WORD_LENGTH = 3

function isAggregatorDomain(hostname: string): boolean {
  if (NON_COMPANY_DOMAINS.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))) return true
  const labels = hostname.split('.')
  const secondLevelLabel = labels.length >= 2 ? labels[labels.length - 2] : labels[0]
  return AGGREGATOR_DOMAIN_BASES.includes(secondLevelLabel)
}

function hasDirectoryPathSegment(pathname: string): boolean {
  return pathname
    .split('/')
    .filter(Boolean)
    .some(segment => DIRECTORY_PATH_SEGMENTS.includes(segment.toLowerCase()))
}

/** Words worth matching against a candidate domain — legal suffix stripped,
 *  short/generic tokens (< 3 chars) dropped since they'd match almost anything. */
function significantCompanyWords(companyName: string): string[] {
  return companyName
    .replace(LEGAL_ENTITY_SUFFIX_PATTERN, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length >= MIN_SIGNIFICANT_WORD_LENGTH)
}

/** A directory/aggregator page about a company (e.g. an eventplanner.ie listing)
 *  routinely outranks the company's own site in search results and, unlike the
 *  known aggregators above, can't be caught by a fixed domain list — this is the
 *  general-purpose fallback: reject any domain that shares no real word with the
 *  company name it's supposed to belong to. */
function hostnameMatchesCompanyName(hostname: string, companyName: string): boolean {
  const words = significantCompanyWords(companyName)
  // Nothing significant to check (e.g. a name made up only of short/legal
  // tokens) — don't reject on this criterion alone, the domain/path checks above
  // still apply.
  if (words.length === 0) return true
  const normalizedHost = hostname.replace(/[^a-z0-9]/g, '')
  return words.some(word => normalizedHost.includes(word))
}

function isCompanyDomain(url: string, companyName: string): boolean {
  try {
    const parsed = new URL(url)
    const hostname = parsed.hostname.replace(/^www\./, '')
    if (isAggregatorDomain(hostname)) return false
    if (hasDirectoryPathSegment(parsed.pathname)) return false
    return hostnameMatchesCompanyName(hostname, companyName)
  } catch {
    console.warn(`[Tavily] Could not parse result URL, treating as non-company: ${url}`)
    return false
  }
}

/**
 * Looks up a company's official website via Tavily search when a data source
 * (e.g. OpenKvK) doesn't have it on file. Returns the first result that isn't a
 * social network, directory/aggregator, or job board, and whose domain actually
 * shares a word with the company's name — or null if nothing usable was found.
 */
export async function findCompanyWebsite(companyName: string, city: string): Promise<string | null> {
  const results = await searchTavilyResults(`${companyName} ${city} official website`, 5)
  const match = results.find(r => isCompanyDomain(r.url, companyName))
  return match?.url ?? null
}

export async function runTavilySearch(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()

  const searchContext = await searchTavily(userText)
  const augmented = `Based on the following search results, answer the user's question concisely.\n\nSearch results:\n${searchContext}\n\nUser question: ${userText}`

  const gptResult = await runGpt4oMini(augmented, language)

  return {
    ...gptResult,
    model: 'openai/gpt-4o-mini',
    durationMs: Date.now() - start,
  }
}
