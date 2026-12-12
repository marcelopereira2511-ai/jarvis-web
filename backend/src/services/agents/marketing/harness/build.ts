import type { LabeledItem } from './labeled'
import { nearestHeadingKind } from '../evidenceHeading'
import { normalizeKeyPart } from '../normalize'
import type { OpportunityRaw } from '../tracker'

// Builds calibration-data/labeled.jsonl from the review candidates (inbound-review-candidates.json),
// the saved API fixtures and the human's marks. A candidate is identified by title + company.

export interface Candidate {
  source: string
  title: string
  company: string
  url: string
}

export interface Mark {
  title: string
  company: string
}

export interface Marks {
  /** would_apply = yes. */
  yes: Mark[]
  /** Undecided: left out of the file until the human decides. */
  pending: Mark[]
  /** Everything else among the candidates is would_apply = no. */
}

/** What the fixtures know about a posting, by its URL: the matcher-ready raw plus Jobicy's industries. */
export interface JobSource {
  opportunity: OpportunityRaw
  industries?: string[]
}

export interface PendingCandidate {
  candidate: Candidate
  opportunity: OpportunityRaw
}

export interface BuiltLabeled {
  items: LabeledItem[]
  pending: PendingCandidate[]
}

const keyOf = (title: string, company: string): string => `${normalizeKeyPart(title)}|${normalizeKeyPart(company)}`

function indexMarks(marks: Mark[], candidates: Candidate[], what: string): Set<string> {
  const known = new Set(candidates.map(c => keyOf(c.title, c.company)))
  const keys = new Set<string>()
  for (const mark of marks) {
    const key = keyOf(mark.title, mark.company)
    if (!known.has(key)) throw new Error(`${what} mark matches no candidate: "${mark.title}" (${mark.company})`)
    keys.add(key)
  }
  return keys
}

function idOf(opportunity: OpportunityRaw): string {
  return `${opportunity.platform}:${opportunity.platform_job_id ?? opportunity.original_url}`
}

/**
 * yes marks -> label yes, pending marks -> returned separately (not in the file), every other
 * candidate -> label no. A mark that matches no candidate, a candidate with no fixture data, or a
 * posting marked both yes and pending throws, so a typo cannot silently drop or flip a label.
 */
export function buildLabeled(candidates: Candidate[], jobs: Map<string, JobSource>, marks: Marks): BuiltLabeled {
  const yes = indexMarks(marks.yes, candidates, 'yes')
  const pending = indexMarks(marks.pending, candidates, 'pending')
  for (const key of yes) if (pending.has(key)) throw new Error(`marked both yes and pending: ${key}`)

  const items: LabeledItem[] = []
  const undecided: PendingCandidate[] = []
  for (const candidate of candidates) {
    const job = jobs.get(candidate.url)
    if (!job) throw new Error(`no fixture data for "${candidate.title}" (${candidate.company}) at ${candidate.url}`)
    const key = keyOf(candidate.title, candidate.company)
    if (pending.has(key)) {
      undecided.push({ candidate, opportunity: job.opportunity })
      continue
    }
    items.push({ id: idOf(job.opportunity), label: yes.has(key) ? 'yes' : 'no', opportunity: job.opportunity, ...(job.industries ? { industries: job.industries } : {}) })
  }
  return { items, pending: undecided }
}

/** The first ~800 characters of a description, cut at a word boundary. */
export function descriptionHead(description: string, maxChars = 800): string {
  if (description.length <= maxChars) return description
  const cut = description.slice(0, maxChars)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 0))}…`
}

/** Lines that sit under a requirements heading ("Requirements:", "What you'll need"...). */
export function requirementLines(description: string): string[] {
  return description
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.endsWith(':') && nearestHeadingKind(description, line) === 'requirement')
}
