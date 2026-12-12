// OpenKvK leads all arrive with country "NL" (the registry is Dutch), which made the H6
// (non-EU) filter unreachable even for a company whose confirmed website is clearly
// foreign (.in, .co.za, .mx, ...). The country-code TLD of the website is the one cheap,
// reliable signal available before qualification.

// Country-code TLDs that are mostly used as ordinary brand/generic domains ("company.io",
// "app.ai", "founder.me"): they say nothing about where the company operates.
const GENERIC_USE_CCTLDS = new Set([
  'eu', // the EU itself, not a country
  'co', 'io', 'ai', 'me', 'cc', 'tv', 'fm', 'ly', 'to', 'gg', 'ws', 'nu', 'sh', 'ac', 'vc', 'im',
  'tk', 'ml', 'ga', 'cf', 'gq', // free-registration TLDs
])

// ccTLD -> ISO 3166-1 alpha-2 where they differ.
const CCTLD_TO_ISO: Record<string, string> = { uk: 'GB' }

const TWO_LETTERS = /^[a-z]{2}$/

/**
 * Country implied by a website's country-code TLD, as an ISO alpha-2 code ("NL", "IN", "GB"),
 * or null when the domain says nothing reliable: generic TLDs (.com, .org, .jobs, ...),
 * ccTLDs commonly used as generic ones (.io, .ai, ...), IPs, localhost or unparseable input.
 * Only the last label counts, so second-level suffixes work (.co.za -> ZA, .com.mx -> MX).
 * EU countries are returned too, so the caller can tell them from non-EU ones.
 */
export function countryFromWebsite(website: string): string | null {
  const trimmed = website.trim()
  if (!trimmed) return null

  let host: string
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).hostname
  } catch {
    return null
  }

  const labels = host.toLowerCase().replace(/\.$/, '').split('.')
  if (labels.length < 2) return null // localhost, single-label hosts

  const tld = labels[labels.length - 1]
  if (!TWO_LETTERS.test(tld) || GENERIC_USE_CCTLDS.has(tld)) return null

  return CCTLD_TO_ISO[tld] ?? tld.toUpperCase()
}
