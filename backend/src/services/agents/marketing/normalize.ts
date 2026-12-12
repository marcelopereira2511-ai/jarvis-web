import type { EmploymentType } from './tracker'

const EMPLOYMENT_TYPE_ALIASES: Record<string, EmploymentType> = {
  contract: 'contract',
  contractor: 'contract',
  freelance: 'freelance',
  full_time: 'full_time',
  fulltime: 'full_time',
  'full-time': 'full_time',
  'full time': 'full_time',
  part_time: 'part_time',
  parttime: 'part_time',
  'part-time': 'part_time',
  'part time': 'part_time',
}

/** Maps a source's raw job-type label (any casing, hyphen/underscore/space variants) to the
 *  normalized EmploymentType; anything unrecognised, empty or missing is 'unknown'. */
export function normalizeEmploymentType(raw: string | null | undefined): EmploymentType {
  if (!raw) return 'unknown'
  return EMPLOYMENT_TYPE_ALIASES[raw.trim().toLowerCase()] ?? 'unknown'
}

const LEGAL_SUFFIXES = new Set(['inc', 'ltd', 'llc', 'gmbh', 'bv', 'sa'])

/** Lowercase, accents folded, punctuation dropped, whitespace collapsed. */
export function normalizeKeyPart(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Company identity for dedupe: normalized, with TRAILING legal-form tokens (inc, ltd, llc, gmbh,
 * bv, sa) dropped so "Acme BV" and "Acme" are one company. Only trailing tokens are dropped and
 * never the last remaining one, so a company whose whole name is a suffix keeps it. '' = unknown.
 */
export function normalizeCompanyName(name: string | null | undefined): string {
  const tokens = normalizeKeyPart(name ?? '').split(' ').filter(Boolean)
  while (tokens.length > 1 && LEGAL_SUFFIXES.has(tokens[tokens.length - 1])) tokens.pop()
  return tokens.join(' ')
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’', lsquo: '‘' }

/** Sanitized-HTML description to plain text: tags become spaces, common entities are decoded. */
export function stripHtml(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<\/(p|div|li|h[1-6]|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

const TEXT_SIGNAL_WINDOW = 600
const TEXT_SIGNALS: Array<{ type: EmploymentType; pattern: RegExp }> = [
  { type: 'contract', pattern: /\bcontractor\b|\bcontract\b(?!\s*to\s*hire)/i },
  { type: 'freelance', pattern: /\bfreelance(r)?\b/i },
  { type: 'part_time', pattern: /\bpart[-\s]?time\b|\b\d+\s*(hrs?|hours)\s*(a|per|\/)\s*week\b/i },
  { type: 'full_time', pattern: /\bfull[-\s]?time\b/i },
]
const CONTRACT_FAMILY: EmploymentType[] = ['contract', 'freelance']

/**
 * Employment type from the description's first ~600 characters, then from the source's own field.
 * The field alone is not trusted (Himalayas lists "Full Time" for "Contractor, 15 hrs a week"
 * postings): a text signal that contradicts a known field value, or text that signals several
 * different types, resolves to 'unknown' (the caller then limits the posting to REVIEW).
 * Contract and freelance count as one family, so they never contradict each other.
 */
export function resolveEmploymentType(field: string | null | undefined, description: string): EmploymentType {
  const fromField = normalizeEmploymentType(field)
  const head = description.slice(0, TEXT_SIGNAL_WINDOW)
  const signalled = TEXT_SIGNALS.filter(({ pattern }) => pattern.test(head)).map(({ type }) => type)
  if (signalled.length === 0) return fromField

  const inFamily = signalled.every(type => CONTRACT_FAMILY.includes(type))
  if (signalled.length > 1 && !inFamily) return 'unknown'
  const fromText = signalled[0]
  if (fromField === 'unknown') return fromText
  const agree = fromField === fromText || (CONTRACT_FAMILY.includes(fromField) && CONTRACT_FAMILY.includes(fromText))
  return agree ? fromField : 'unknown'
}
