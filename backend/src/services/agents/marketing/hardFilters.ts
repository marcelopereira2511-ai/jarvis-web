import type { OpportunityRaw } from './tracker'
import { matchTitleFilter, type TitleFilterCode, type TitleFilterOptions } from './titleFilter'

// Bloco 2 — hard filters extracted from matcher.ts and renamed from the old
// H-codes to the descriptive names the 20260927000001 migration already
// renamed existing rows to (STALE_POSTING, NOT_REMOTE, OFF_PROFILE_STACK,
// NON_EU_ONLY, EXCLUDED_KEYWORD) plus two new employment-only filters
// (NO_WORK_AUTHORIZATION, LANGUAGE_NOT_SPOKEN). H1 (rate/budget floor) stays
// disabled — never wired into either entry point below, same as before. H5
// (already seen) is still deduplicator.ts's job, checked upstream of this
// module entirely.
//
// PERMANENT_POSITION (the old H3) is REMOVED as a hard filter — per the
// user's own decision, a permanent/full-time posting is no longer a reject
// reason, it's a signal the classifier uses to route the opportunity to
// inbound_employment instead (see classifier.ts). That detection logic
// (PERMANENT_POSITION_PATTERNS, the full-time exemption carve-out) moved
// there with it; nothing here still checks for it.
export type HardFilterCode =
  | 'STALE_POSTING'
  | 'NOT_REMOTE'
  | 'OFF_PROFILE_STACK'
  | 'NON_EU_ONLY'
  | 'EXCLUDED_KEYWORD'
  | 'NO_WORK_AUTHORIZATION'
  | 'LANGUAGE_NOT_SPOKEN'
  | TitleFilterCode

/**
 * Switches for the Phase 4 filters. `titleFilter` carries the title rules' own enabled flags and the
 * exception list (titleFilter.ts; every rule ships disabled). LANGUAGE_NOT_SPOKEN is true here because
 * it was already live in the employment chain before this switch existed; setting it to false is a
 * configuration change.
 */
export interface HardFilterConfig {
  titleFilter: TitleFilterOptions
  languageFilterEnabled: boolean
}

export const HARD_FILTER_CONFIG: HardFilterConfig = { titleFilter: {}, languageFilterEnabled: true }

export interface HardFilterResult {
  rejected: boolean
  filter: HardFilterCode | null
}

// STALE_POSTING's threshold is now type-dependent (user's exact numbers):
// freelance gigs go stale fast (14 days), employment postings stay open
// much longer (30 days) — a month-old remote job listing is still routinely
// live, unlike a month-old freelance gig.
const FREELANCE_STALE_DAYS = 14
const EMPLOYMENT_STALE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

/** A null posted_at (unknown) is given the benefit of the doubt — never
 *  rejected purely because staleness couldn't be determined. */
function isStale(postedAt: Date | null, maxAgeDays: number): boolean {
  if (!postedAt) return false
  return Date.now() - postedAt.getTime() > maxAgeDays * DAY_MS
}

// Stack completely outside the freelancer's profile. A title match alone
// isn't enough to reject — a job titled "Java Developer" that also mentions
// our core stack (n8n/Supabase/React/AI) is a mixed-stack opportunity, not
// "completely outside profile", so the core-stack check below must also come
// back empty before this rejects. Shared unchanged by both freelance and
// employment (a Java/PHP/.NET/mobile/DevOps role is off-profile regardless
// of contract type).
const OFF_PROFILE_TITLE_PATTERNS: RegExp[] = [
  /\bjava\b(?!\s*script)/i, // "Java enterprise" — deliberately excludes "javascript"
  /\bphp\b/i, // "PHP legacy"
  /\.net\b/i, // ".NET Framework"
  /\b(ios|android|swift(?!\s*ui)|kotlin|react native|flutter|mobile app)\b/i, // "mobile nativo"
  /\b(devops|sre|site reliability|infrastructure engineer|sysadmin|systems administrator|platform engineer)\b/i, // "DevOps/infra pura"
]
const CORE_STACK_PATTERN = /\b(n8n|supabase|react|ai|llm|gpt|claude|openai|anthropic|automation|ai agent|agentic)\b/i

function isOffProfileStack(title: string, description: string): boolean {
  if (!OFF_PROFILE_TITLE_PATTERNS.some(pattern => pattern.test(title))) return false
  return !CORE_STACK_PATTERN.test(title) && !CORE_STACK_PATTERN.test(description)
}

// Remote in name only — candidate must be physically based in a specific
// non-EU region/country to qualify. By the time this check runs, NOT_REMOTE
// has already ruled out opportunity.remote === false, so a positive match
// here specifically means "remote, but geographically gated to somewhere
// outside the EU". Shared unchanged by both branches — the same signal that
// says "not eligible from PT/EU" for freelance also disqualifies employment
// (decision #15 in the Lead Pipeline doc: employment requires remote AND
// eligible from Portugal/EU, which is exactly this check).
const NON_EU_ONLY_LOCATION_PATTERN =
  /\b(USA?|United States|Canada|LatAm|Latin America|APAC|Asia Pacific|Australia|UK|United Kingdom)\b[^,]{0,20}\b(only|required|based)\b/i

function isNonEuOnlyLocation(location: string | null): boolean {
  if (!location) return false
  return NON_EU_ONLY_LOCATION_PATTERN.test(location)
}

// Explicit exclusion keywords from the original brief. Deliberately narrow —
// a broader "anything off-domain" classifier would be guesswork; jobs that
// are off-domain in some other way are left to Claude's own scoring to score
// low naturally, not hard-rejected here. Shared unchanged.
const EXCLUDED_KEYWORD_PATTERNS: RegExp[] = [/\bsurvey\b/i, /\bmystery shopping\b/i, /\bvoice bank\b/i]

function hasExcludedKeyword(title: string, description: string): boolean {
  const text = `${title}\n${description}`
  return EXCLUDED_KEYWORD_PATTERNS.some(pattern => pattern.test(text))
}

// ─── NO_WORK_AUTHORIZATION (new, employment-only) ────────────────────────
// The freelancer works from Portugal/EU with no US/other-country work permit
// or clearance — a posting demanding one is a hard no regardless of how good
// the role/skills fit looks. Exact phrasings per the user's own list, plus a
// couple of very close variants (US-specific citizenship/GC requirements are
// the same signal under a different name) so a minor wording difference
// doesn't slip through.
const WORK_AUTHORIZATION_PATTERNS: RegExp[] = [
  /\bauthorized to work in the (us|u\.s\.|usa|united states)\b/i,
  /\bright to work in\b/i,
  /\bsecurity clearance\b/i,
  /\b(us|u\.s\.) citizenship (required|only)\b/i,
  /\bgreen card\b/i,
  /\bwork (permit|visa) (required|sponsorship)\b/i,
]

function requiresWorkAuthorizationElsewhere(title: string, description: string): boolean {
  const text = `${title}\n${description}`
  return WORK_AUTHORIZATION_PATTERNS.some(pattern => pattern.test(text))
}

// ─── LANGUAGE_NOT_SPOKEN (new, employment-only, "opcional") ──────────────
// The user's own CV proficiency levels: Portuguese native, English C2,
// Spanish C1 in conversation / B2 in a technical or professional tech context,
// Italian B1, French/Dutch A2. Spanish stays 'sufficient' here whatever the
// context (decision: the technical B2 does not make it insufficient). 'sufficient' means the freelancer
// can credibly claim fluency if a posting demands it; 'insufficient' means a
// "fluent/native X required" posting for that language is a real mismatch.
// Any language not in this map at all (German being the explicit example in
// the brief, but anything else too) is treated as insufficient by default.
type LanguageProficiency = 'sufficient' | 'insufficient'
const KNOWN_LANGUAGE_PROFICIENCY: Record<string, LanguageProficiency> = {
  portuguese: 'sufficient',
  english: 'sufficient',
  spanish: 'sufficient',
  italian: 'insufficient', // B1 — not fluent/native
  french: 'insufficient', // A2
  dutch: 'insufficient', // A2
}

// Every pattern below only counts when the language is on a closed list (LANGUAGE_NAMES), so
// "AI-native builder", "cloud-native infrastructure" and "fluent in the language, architecture
// and components" are not language requirements. Matches "fluent <lang>", "native[-level] <lang>",
// "<lang> (fluent|native|C1|C2)" and "<lang> fluency|proficiency required".
// Marked "opcional" in the brief — kept as a real, wired filter (not disabled like H1) but the
// last-checked, lowest-confidence one in the employment chain.
const OTHER_LANGUAGE_NAMES = [
  'german', 'mandarin', 'chinese', 'japanese', 'korean', 'russian', 'polish', 'swedish', 'danish', 'norwegian',
  'finnish', 'czech', 'greek', 'turkish', 'arabic', 'hindi', 'hebrew', 'romanian', 'hungarian', 'ukrainian',
  'bulgarian', 'croatian', 'serbian', 'catalan', 'flemish', 'slovak', 'slovenian', 'lithuanian', 'latvian',
  'estonian', 'albanian', 'macedonian', 'icelandic', 'afrikaans', 'swahili', 'vietnamese', 'thai', 'indonesian',
  'malay', 'tagalog', 'farsi', 'persian', 'urdu', 'bengali', 'luxembourgish', 'irish',
]
const LANGUAGE_NAMES: readonly string[] = [...Object.keys(KNOWN_LANGUAGE_PROFICIENCY), ...OTHER_LANGUAGE_NAMES]

function buildLanguageRequirementPattern(): RegExp {
  const lang = `(${LANGUAGE_NAMES.join('|')})`
  return new RegExp(
    String.raw`\bfluent\s+(?:in\s+)?${lang}\b|\bnative(?:[-\s]level)?\s+(?:in\s+)?${lang}\b|\b${lang}\s*\((?:fluent|native|C1|C2)\)|\b${lang}\s+(?:fluency|proficiency)\s+(?:required|needed)\b`,
    'gi'
  )
}
const LANGUAGE_REQUIREMENT_PATTERN = buildLanguageRequirementPattern()

export interface LanguageRequirement {
  /** The text that matched, e.g. "Fluent German". */
  text: string
  language: string
  sufficient: boolean
}

/** Every closed-list language requirement in the title and description, with whether the CV covers it. */
export function findLanguageRequirements(title: string, description: string): LanguageRequirement[] {
  return [...`${title}\n${description}`.matchAll(LANGUAGE_REQUIREMENT_PATTERN)].map(match => {
    const language = (match[1] ?? match[2] ?? match[3] ?? match[4]).toLowerCase()
    return { text: match[0], language, sufficient: KNOWN_LANGUAGE_PROFICIENCY[language] === 'sufficient' }
  })
}

function hasUnspokenLanguageRequirement(title: string, description: string): boolean {
  return findLanguageRequirements(title, description).some(requirement => !requirement.sufficient)
}

/**
 * Freelance branch: STALE_POSTING (14d) → NOT_REMOTE → OFF_PROFILE_STACK →
 * NON_EU_ONLY → EXCLUDED_KEYWORD → title filter (disabled by default). No PERMANENT_POSITION check — that's the
 * classifier's job now, not a rejection reason (see module docstring).
 */
export function applyFreelanceHardFilters(opportunity: OpportunityRaw, config: HardFilterConfig = HARD_FILTER_CONFIG): HardFilterResult {
  if (isStale(opportunity.posted_at, FREELANCE_STALE_DAYS)) return { rejected: true, filter: 'STALE_POSTING' }
  if (!opportunity.remote) return { rejected: true, filter: 'NOT_REMOTE' }
  if (isOffProfileStack(opportunity.title, opportunity.description_raw)) return { rejected: true, filter: 'OFF_PROFILE_STACK' }
  if (isNonEuOnlyLocation(opportunity.location)) return { rejected: true, filter: 'NON_EU_ONLY' }
  if (hasExcludedKeyword(opportunity.title, opportunity.description_raw)) return { rejected: true, filter: 'EXCLUDED_KEYWORD' }
  const titleCode = matchTitleFilter(opportunity.title, config.titleFilter)
  if (titleCode) return { rejected: true, filter: titleCode }
  return { rejected: false, filter: null }
}

/**
 * Employment branch: STALE_POSTING (30d, longer window — see the constant's
 * docstring) → NOT_REMOTE → OFF_PROFILE_STACK → NON_EU_ONLY →
 * EXCLUDED_KEYWORD → NO_WORK_AUTHORIZATION → LANGUAGE_NOT_SPOKEN, exactly the
 * user's decided order (reused filters first, then the two new ones, the
 * "opcional"/weakest-signal one checked last).
 */
export function applyEmploymentHardFilters(opportunity: OpportunityRaw, config: HardFilterConfig = HARD_FILTER_CONFIG): HardFilterResult {
  if (isStale(opportunity.posted_at, EMPLOYMENT_STALE_DAYS)) return { rejected: true, filter: 'STALE_POSTING' }
  if (!opportunity.remote) return { rejected: true, filter: 'NOT_REMOTE' }
  if (isOffProfileStack(opportunity.title, opportunity.description_raw)) return { rejected: true, filter: 'OFF_PROFILE_STACK' }
  if (isNonEuOnlyLocation(opportunity.location)) return { rejected: true, filter: 'NON_EU_ONLY' }
  if (hasExcludedKeyword(opportunity.title, opportunity.description_raw)) return { rejected: true, filter: 'EXCLUDED_KEYWORD' }
  const titleCode = matchTitleFilter(opportunity.title, config.titleFilter)
  if (titleCode) return { rejected: true, filter: titleCode }
  if (requiresWorkAuthorizationElsewhere(opportunity.title, opportunity.description_raw)) {
    return { rejected: true, filter: 'NO_WORK_AUTHORIZATION' }
  }
  if (config.languageFilterEnabled && hasUnspokenLanguageRequirement(opportunity.title, opportunity.description_raw)) {
    return { rejected: true, filter: 'LANGUAGE_NOT_SPOKEN' }
  }
  return { rejected: false, filter: null }
}
