import { searchTavilyResults, type TavilyResult } from '../../tools/tavily'
import { throttledTavily, detectToolsMentioned } from './shared'

export interface EnrichmentResult {
  /** LinkedIn's own headcount bucket text (e.g. "11-50", "10,001+") — not
   *  normalized to the Spec's headcount_estimate categories; see qualifier. */
  headcountEstimate: string | null
  decisionMakerName: string | null
  decisionMakerTitle: string | null
  decisionMakerLinkedin: string | null
  companyLinkedinUrl: string | null
  toolsMentioned: string[]
}

// LinkedIn's canonical "X-Y employees" bucket, or the open-ended "N+ employees" one.
const HEADCOUNT_RANGE_PATTERN = /\b([\d,]+)\s*(?:-|–|to)\s*([\d,]+)\s+employees\b/i
const HEADCOUNT_PLUS_PATTERN = /\b([\d,]+)\+\s+employees\b/i

// Word-boundary matched so e.g. "Homeowner Association Director" doesn't
// false-positive on "owner" the way a plain substring check would.
const DECISION_MAKER_TITLE_PATTERNS = [
  /\bCEO\b/i,
  /\bFounder\b/i,
  /\bOprichter\b/i,
  /\bOwner\b/i,
  /\bEigenaar\b/i,
  /\bManaging Director\b/i,
  /\bDirector\b/i,
]

function isLinkedinUrl(url: string, pathPrefix: string): boolean {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname
    // Covers locale subdomains too (nl.linkedin.com, au.linkedin.com, ...),
    // common in Tavily results for a Dutch-market search like this pipeline's.
    const isLinkedin = host === 'linkedin.com' || host.endsWith('.linkedin.com')
    return isLinkedin && parsed.pathname.startsWith(pathPrefix)
  } catch {
    return false
  }
}

// Dutch legal-entity suffixes that OpenKvK's official company name often carries
// (e.g. "Fixers Group B.V.") but that a LinkedIn page or trade listing usually
// drops (just "Fixers Group") — stripped before the relevance check below so a
// real match isn't discarded over a suffix mismatch.
const LEGAL_ENTITY_SUFFIX_PATTERN = /\s+(b\.?v\.?|n\.?v\.?|v\.?o\.?f\.?)$/i

function stripLegalEntitySuffix(name: string): string {
  return name.replace(LEGAL_ENTITY_SUFFIX_PATTERN, '').trim()
}

// A generic company-name search (e.g. "Fixers Group") returns namesake companies
// worldwide — a Toronto PR firm, an unrelated Denver real-estate exec, etc. — not
// just the one we mean. Requiring the company name to actually appear in the
// candidate's own text is a cheap but meaningful guard against attaching the
// wrong company's decision maker/headcount to this lead. It can't catch a
// genuine namesake with the identical name — `city` in the search query is the
// (probabilistic) defense against that.
function mentionsCompany(text: string, companyName: string): boolean {
  return text.toLowerCase().includes(stripLegalEntitySuffix(companyName).toLowerCase())
}

function extractHeadcount(text: string): string | null {
  const range = text.match(HEADCOUNT_RANGE_PATTERN)
  if (range) return `${range[1]}-${range[2]}`

  const plus = text.match(HEADCOUNT_PLUS_PATTERN)
  if (plus) return `${plus[1]}+`

  return null
}

/** Strips a trailing "| LinkedIn" suffix and anything from " at <company>" onward,
 *  so "Founder at Fixers Group | LinkedIn" cleans down to just "Founder". */
function cleanTitle(raw: string): string {
  return raw
    .replace(/\s*\|\s*LinkedIn\s*$/i, '')
    .split(/\s+at\s+/i)[0]
    .trim()
}

/**
 * Parses a LinkedIn people-search result title, typically formatted like
 * "Jane Doe - Founder - Fixers Group | LinkedIn" or "Jane Doe - Founder at
 * Fixers Group | LinkedIn". Returns null if it doesn't follow that
 * "Name - Title..." shape or the title isn't a recognized role.
 */
function parseDecisionMaker(result: TavilyResult): { name: string; title: string } | null {
  const segments = result.title.split(' - ')
  if (segments.length < 2) return null

  const name = segments[0].trim()
  const title = cleanTitle(segments[1])
  const isRecognizedTitle = DECISION_MAKER_TITLE_PATTERNS.some(pattern => pattern.test(title))

  return isRecognizedTitle ? { name, title } : null
}

interface DecisionMakerMatch {
  url: string | null
  name: string | null
  title: string | null
}

/**
 * Picks the first person result that's both a LinkedIn profile and actually
 * mentions this company (see mentionsCompany). Among relevant candidates,
 * prefers one whose title cleanly parses into a name+title; if none parse,
 * still surfaces the first relevant profile's URL rather than discarding it.
 */
function selectDecisionMaker(personResults: TavilyResult[], companyName: string): DecisionMakerMatch {
  const relevant = personResults.filter(
    r => isLinkedinUrl(r.url, '/in/') && mentionsCompany(`${r.title}\n${r.content}`, companyName)
  )
  if (relevant.length === 0) return { url: null, name: null, title: null }

  for (const candidate of relevant) {
    const parsed = parseDecisionMaker(candidate)
    if (parsed) return { url: candidate.url, name: parsed.name, title: parsed.title }
  }

  return { url: relevant[0].url, name: null, title: null }
}

/** Runs one of the two Tavily searches; a failure here degrades to an empty
 *  result for that search alone, so the *other* search's data isn't discarded
 *  along with it (a plain Promise.all would reject entirely on either failing). */
async function searchOrEmpty(label: string, query: string): Promise<TavilyResult[]> {
  try {
    return await throttledTavily(() => searchTavilyResults(query, 5))
  } catch (err) {
    console.error(
      `[Sales] Tavily ${label} search failed:`,
      err instanceof Error ? err.message : err
    )
    return []
  }
}

/**
 * Enriches a company with LinkedIn signals via two Tavily searches: one for the
 * company page (headcount, tools mentioned), one for a decision maker's personal
 * profile (name, title). `city` disambiguates common company names from unrelated
 * namesakes elsewhere — a plain name search for e.g. "Fixers Group" or "Club
 * Classic Events" reliably surfaces similarly-named companies in other countries.
 * The two searches fail independently — one search's Tavily error doesn't erase
 * the other's good data — and any missing signal comes back as null/[] rather
 * than throwing, per the pipeline's "don't block" rule.
 */
export async function enrichCompany(companyName: string, city: string): Promise<EnrichmentResult> {
  const [companyResults, personResults] = await Promise.all([
    searchOrEmpty('company-page', `"${companyName}" ${city} LinkedIn site:linkedin.com/company`),
    searchOrEmpty(
      'decision-maker',
      `"${companyName}" ${city} CEO OR founder OR owner OR "managing director" site:linkedin.com/in`
    ),
  ])

  const companyPage =
    companyResults.find(
      r => isLinkedinUrl(r.url, '/company/') && mentionsCompany(`${r.title}\n${r.content}`, companyName)
    ) ?? null
  const companyText = companyResults.map(r => `${r.title}\n${r.content}`).join('\n\n')

  const decisionMaker = selectDecisionMaker(personResults, companyName)

  return {
    headcountEstimate: extractHeadcount(companyText),
    decisionMakerName: decisionMaker.name,
    decisionMakerTitle: decisionMaker.title,
    decisionMakerLinkedin: decisionMaker.url,
    companyLinkedinUrl: companyPage?.url ?? null,
    toolsMentioned: detectToolsMentioned(companyText),
  }
}
