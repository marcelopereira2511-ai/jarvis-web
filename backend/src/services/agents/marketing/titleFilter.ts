// Phase 4 title-seniority filter: configuration plus a pure matcher, evaluated inside the hard-filter
// chain (hardFilters.ts, after EXCLUDED_KEYWORD). Every rule ships with enabled: false, so turning one
// on is a configuration change. "architect" is deliberately not a trigger: it would cut Solutions
// Architect / Agentic Architect roles that fit the target roles. matchTitleFilter with
// includeDisabled measures a rule without enabling it.

export type TitleFilterCode = 'SENIORITY_TITLE' | 'SENIOR_LEAD'

export interface TitleFilterRule {
  code: TitleFilterCode
  enabled: boolean
  /** The title matches when EVERY pattern matches (one pattern = a plain regex rule). */
  allOf: RegExp[]
}

export const TITLE_FILTER_RULES: readonly TitleFilterRule[] = [
  {
    code: 'SENIORITY_TITLE',
    enabled: false,
    allOf: [/\b(staff|principal|director|head of|vp|vice president)\b/i],
  },
  // "Lead" alone is too common (team lead of a small team, "Lead Developer" at a startup);
  // it only counts together with "Senior".
  { code: 'SENIOR_LEAD', enabled: false, allOf: [/\blead\b/i, /\bsenior\b/i] },
]

/** Titles that must never be cut, whatever the rules say. Case-insensitive substring match. Empty by default. */
export const TITLE_FILTER_EXCEPTIONS: readonly string[] = []

export interface TitleFilterOptions {
  rules?: readonly TitleFilterRule[]
  exceptions?: readonly string[]
  /** Evaluate disabled rules too (measurement only; the pipeline never sets this). */
  includeDisabled?: boolean
}

/** Code of the first matching rule, or null when no active rule matches or the title is excepted. */
export function matchTitleFilter(title: string, options: TitleFilterOptions = {}): TitleFilterCode | null {
  const { rules = TITLE_FILTER_RULES, exceptions = TITLE_FILTER_EXCEPTIONS, includeDisabled = false } = options
  const lowered = title.toLowerCase()
  if (exceptions.some(exception => exception.trim() !== '' && lowered.includes(exception.toLowerCase()))) return null
  const hit = rules.find(rule => (includeDisabled || rule.enabled) && rule.allOf.every(pattern => pattern.test(title)))
  return hit ? hit.code : null
}
