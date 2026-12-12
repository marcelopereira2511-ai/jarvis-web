// AI-training gigs (data annotation, model evaluation, "expert" panels) are not the roles this
// pipeline hunts, but they flood the remote feeds under ordinary-looking titles. Dropped by the
// hiring company and by title patterns only — never by description text, which false-positives
// on stack lists and company boilerplate. Applied by every source that has no category/title
// filter of its own (Himalayas, Jobicy).

import { normalizeKeyPart } from './normalize'

/** Normalized names of companies whose listings are AI-training gigs. */
const AI_GIG_COMPANIES = new Set(['micro1', 'mercor', 'appen', 'outlier', 'alignerr', 'dataannotation', 'data annotation', 'your personal ai'])

const AI_GIG_TITLE_PATTERNS: RegExp[] = [
  /\bannotat(or|ion|e)\b/i,
  /\bdata label(l)?(er|ing)\b/i,
  /\b(ai|llm) (trainer|training|rater|evaluator)\b/i,
  /\b(rater|evaluator)\b/i,
  /\brlhf\b/i,
]

export function isAiTrainingGig(title: string, company: string | null | undefined): boolean {
  if (company && AI_GIG_COMPANIES.has(normalizeKeyPart(company))) return true
  return AI_GIG_TITLE_PATTERNS.some(pattern => pattern.test(title))
}
