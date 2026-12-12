// Switches for the matcher's "missing mandatory requirements" experiment (Phase 5, shadow mode).
// Both default OFF so production prompts and scores stay exactly as they were:
//   MATCHER_MISSING_MANDATORY_PROMPT=true  adds a section to the prompt asking for the posting's
//       mandatory requirements the candidate clearly does not meet (each with the description's own
//       words that make it mandatory) and a `missing_mandatory` field to the answer. The score
//       itself is untouched (shadow mode).
//   MATCHER_MISSING_MANDATORY_CAP=true     additionally caps the total score by tier (see
//       missingMandatoryCapFor). Needs the prompt flag (without it there is no list), so it has no
//       effect on its own.

import { nearestHeadingKind } from './evidenceHeading'

export interface MatcherFlags {
  missingMandatoryPrompt: boolean
  missingMandatoryCap: boolean
}

export const NO_MATCHER_FLAGS: MatcherFlags = { missingMandatoryPrompt: false, missingMandatoryCap: false }

export function readMatcherFlags(env: NodeJS.ProcessEnv = process.env): MatcherFlags {
  return {
    missingMandatoryPrompt: env.MATCHER_MISSING_MANDATORY_PROMPT === 'true',
    missingMandatoryCap: env.MATCHER_MISSING_MANDATORY_CAP === 'true',
  }
}

// ─── The cap, by tiers ───────────────────────────────────────────────────

/** One missing mandatory requirement: total at most 69 (a LOW match at best, never HIGH/URGENT). */
export const MISSING_MANDATORY_CAP_ONE = 69
/** Two or more: total at most 49, the top of the review band (REVIEW at best, never an automatic MATCH). */
export const MISSING_MANDATORY_CAP_MANY = 49

/**
 * The ceiling the missing-mandatory list puts on the total score, or null when there is none:
 * both flags must be on, and an empty list never caps. 1 item -> 69, 2 or more -> 49.
 */
export function missingMandatoryCapFor(flags: MatcherFlags, missingCount: number): number | null {
  if (!flags.missingMandatoryPrompt || !flags.missingMandatoryCap || missingCount === 0) return null
  return missingCount === 1 ? MISSING_MANDATORY_CAP_ONE : MISSING_MANDATORY_CAP_MANY
}

// ─── What counts as a valid item ─────────────────────────────────────────

export interface MissingMandatoryItem {
  /** Short statement of the requirement the candidate does not meet. */
  requirement: string
  /** The description's own words that make it mandatory, verbatim, at most MAX_EVIDENCE_WORDS words. */
  evidence: string
}

export const MAX_MISSING_MANDATORY_ITEMS = 10
export const MAX_REQUIREMENT_LENGTH = 120
export const MAX_EVIDENCE_WORDS = 15

/** Wording that makes a requirement mandatory inside the quote itself: required / must (have) / mandatory / essential. */
const MANDATORY_MARKER = /\b(required|requires|must|mandatory|essential)\b/i
/** Wording that makes it optional never counts, even next to a mandatory word. */
const OPTIONAL_MARKER = /\b(preferred|nice[- ]to[- ]have|bonus|desirable|ideally)\b|\b(?:a|big|huge)\s+plus\b/i

function normalizeForQuote(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/**
 * Why an item is not accepted, or null when it is. The quote must be verbatim, at most 15 words, and
 * either say it is mandatory itself or sit under a requirements heading ("Requirements:", "What you'll
 * need"...). Optional wording in the quote, or an optional heading above it ("Nice to have:"), rejects it.
 */
function rejectionReason(requirement: unknown, evidence: unknown, description: string): string | null {
  if (typeof requirement !== 'string' || requirement.trim() === '') return 'no requirement'
  if (typeof evidence !== 'string' || evidence.trim() === '') return 'no evidence'
  if (wordCount(evidence) > MAX_EVIDENCE_WORDS) return 'evidence longer than 15 words'
  if (!normalizeForQuote(description).includes(normalizeForQuote(evidence))) return 'evidence is not in the description'
  if (OPTIONAL_MARKER.test(evidence)) return 'evidence marks it optional'
  const heading = nearestHeadingKind(description, evidence)
  if (heading === 'optional') return 'evidence sits under an optional heading'
  if (!MANDATORY_MARKER.test(evidence) && heading !== 'requirement') return 'evidence has no mandatory wording or requirements heading'
  return null
}

/** An item the model returned that failed validation, as returned, with the reason. */
export interface RejectedMissingMandatory {
  raw: unknown
  reason: string
}

export interface ParsedMissingMandatory {
  items: MissingMandatoryItem[]
  /** How many items the model returned that failed validation (not quoted, optional, too long...). */
  rejected: number
  rejectedItems: RejectedMissingMandatory[]
}

/**
 * Keeps only the model's items that carry a verbatim quote (checked against `description`, the same
 * excerpt the model saw) of at most 15 words with mandatory and no optional wording. Anything that
 * is not an array, or an item that is not { requirement, evidence }, is dropped and counted.
 */
export function parseMissingMandatory(value: unknown, description: string): ParsedMissingMandatory {
  if (!Array.isArray(value)) return { items: [], rejected: 0, rejectedItems: [] }
  const items: MissingMandatoryItem[] = []
  const seen = new Set<string>()
  const rejectedItems: RejectedMissingMandatory[] = []
  for (const raw of value) {
    const candidate = (typeof raw === 'object' && raw !== null ? raw : {}) as { requirement?: unknown; evidence?: unknown }
    const key = typeof candidate.requirement === 'string' ? candidate.requirement.trim().toLowerCase() : ''
    const reason = rejectionReason(candidate.requirement, candidate.evidence, description) ?? (seen.has(key) ? 'duplicate requirement' : null)
    if (reason !== null) {
      rejectedItems.push({ raw, reason })
      continue
    }
    seen.add(key)
    items.push({ requirement: (candidate.requirement as string).trim().slice(0, MAX_REQUIREMENT_LENGTH), evidence: (candidate.evidence as string).trim() })
  }
  return { items: items.slice(0, MAX_MISSING_MANDATORY_ITEMS), rejected: rejectedItems.length, rejectedItems }
}
