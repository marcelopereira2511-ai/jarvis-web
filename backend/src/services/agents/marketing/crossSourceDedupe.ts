import type { OpportunityRaw, Platform } from './tracker'
import { normalizeKeyPart } from './normalize'

// In-memory dedupe of the same posting listed by DIFFERENT sources within one run. Exact equality
// of the normalized (company, title) pair — never similarity — and only across different
// platforms: duplicates inside one platform are the existing (platform, platform_job_id) and
// cosine checks' job (deduplicator.ts). No column or migration involved: the key is built from
// the fetched batch's own `client.name` and `title`.

/** Tie-break order when two sources list the same posting and nothing else separates them. */
const PLATFORM_PRIORITY: Platform[] = ['himalayas', 'jobicy', 'remotive', 'linkedin', 'manual']

/** null when either side is empty — a posting with no company never matches anything. */
export function companyTitleKey(opportunity: OpportunityRaw): string | null {
  const company = normalizeKeyPart(opportunity.client.name ?? '')
  const title = normalizeKeyPart(opportunity.title)
  return company && title ? `${company}|${title}` : null
}

function priorityOf(platform: Platform): number {
  const index = PLATFORM_PRIORITY.indexOf(platform)
  return index === -1 ? PLATFORM_PRIORITY.length : index
}

/**
 * Fixed tie-break, independent of input order: (1) a known posted_at beats an unknown one,
 * (2) the longer description (more to score on), (3) PLATFORM_PRIORITY. Negative = `a` wins.
 */
function compareCandidates(a: OpportunityRaw, b: OpportunityRaw): number {
  const aDated = a.posted_at !== null
  const bDated = b.posted_at !== null
  if (aDated !== bDated) return aDated ? -1 : 1
  if (a.description_raw.length !== b.description_raw.length) return b.description_raw.length - a.description_raw.length
  return priorityOf(a.platform) - priorityOf(b.platform)
}

export interface CrossSourceDedupeResult {
  kept: OpportunityRaw[]
  /** Dropped duplicates per platform (the platform of the LOSING posting). */
  droppedByPlatform: Partial<Record<Platform, number>>
}

/** Keeps one posting per (company, title) across platforms; the survivors keep input order. */
export function dedupeAcrossSources(opportunities: OpportunityRaw[]): CrossSourceDedupeResult {
  const winnerByKey = new Map<string, OpportunityRaw>()
  const platformsByKey = new Map<string, Set<Platform>>()

  for (const opportunity of opportunities) {
    const key = companyTitleKey(opportunity)
    if (!key) continue
    platformsByKey.set(key, (platformsByKey.get(key) ?? new Set<Platform>()).add(opportunity.platform))
    const current = winnerByKey.get(key)
    if (!current || compareCandidates(opportunity, current) < 0) winnerByKey.set(key, opportunity)
  }

  const kept: OpportunityRaw[] = []
  const droppedByPlatform: Partial<Record<Platform, number>> = {}
  for (const opportunity of opportunities) {
    const key = companyTitleKey(opportunity)
    // Same-platform repeats are not this module's concern: only a key listed by 2+ platforms
    // is a cross-source duplicate, and then only the winner survives.
    const crossSource = key !== null && (platformsByKey.get(key)?.size ?? 0) > 1
    if (!crossSource || winnerByKey.get(key!) === opportunity) {
      kept.push(opportunity)
      continue
    }
    droppedByPlatform[opportunity.platform] = (droppedByPlatform[opportunity.platform] ?? 0) + 1
  }

  return { kept, droppedByPlatform }
}
