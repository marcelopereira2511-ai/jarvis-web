// Cheap local relevance pre-filter for sources that cannot be searched by role (Jobicy: geo feed
// only). Configuration, not logic: derived from the My Profile target_roles (priority order:
// Technical Customer Success, AI Automation Specialist, Implementation Specialist, AI Builder).
// A posting passes when its industry is one of INDUSTRIES, or its title contains one of
// TITLE_KEYWORDS (whole words / phrases, case-insensitive). Everything else never reaches the
// scoring model. Edit the lists below to retune; nothing else needs to change.

/** Source industry labels (Jobicy `jobIndustry`) where the target roles live. */
export const INBOUND_TARGET_INDUSTRIES: readonly string[] = ['Customer Support & Success', 'Technical Support']

/** Title phrases that mark a target role in any industry. */
export const INBOUND_TARGET_TITLE_KEYWORDS: readonly string[] = [
  'customer success',
  'technical support',
  'support engineer',
  'implementation',
  'onboarding',
  'solutions engineer',
  'solutions consultant',
  'solutions architect',
  'forward deployed',
  'automation',
  'ai',
  'llm',
  'agent',
  'agentic',
  'integration',
  'workflow',
  'no-code',
  'low-code',
  'artificial intelligence',
  'genai',
  'generative ai',
  'machine learning',
  'ml',
  'nlp',
  'low code',
  'full stack',
  'fullstack',
  'full-stack',
  // Engineering roles at mid level (medium priority). Never the bare word "engineer".
  'software engineer',
  'platform engineer',
  'data infrastructure',
  'backend',
  'ai engineer',
  'machine learning engineer',
]

/**
 * EXPERIMENTAL: not one of the target roles, kept because a full-stack posting led to an interview.
 * Review after the validation week (per-keyword counts are in the run summary's prefilter_reasons).
 */
export const INBOUND_EXPERIMENTAL_KEYWORDS: readonly string[] = ['full stack', 'fullstack', 'full-stack']

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const KEYWORD_PATTERNS = INBOUND_TARGET_TITLE_KEYWORDS.map(keyword => new RegExp(`(^|[^a-z0-9])${escapeRegExp(keyword)}([^a-z0-9]|$)`, 'i'))

/**
 * Why a posting passes the pre-filter, or null when it does not: `industry:<name>` when its
 * industry is a target one (checked first), else `keyword:<phrase>` for the first title keyword
 * that matches (list order).
 */
export function targetRoleMatch(title: string, industries: readonly string[]): string | null {
  const industry = industries.find(name => INBOUND_TARGET_INDUSTRIES.includes(name))
  if (industry) return `industry:${industry}`
  const index = KEYWORD_PATTERNS.findIndex(pattern => pattern.test(title))
  return index === -1 ? null : `keyword:${INBOUND_TARGET_TITLE_KEYWORDS[index]}`
}

/** True when the posting's industry or title points at one of the target roles. */
export function isTargetRoleCandidate(title: string, industries: readonly string[]): boolean {
  return targetRoleMatch(title, industries) !== null
}
