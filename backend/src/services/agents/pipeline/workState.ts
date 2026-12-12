import type { LeadRow } from '../sales/tracker'
import type { OpportunityRow } from '../marketing/tracker'

// Pure rules shared by the lead list, the detail view and /pipeline/stats: which work queue an
// opportunity sits in and which human actions are allowed on it right now. Computed from the
// source tables (sales_leads / marketing_opportunities), not from opportunities_view — the
// view lacks the columns these rules need (application_package, last_send_error, ...).

export type LeadKind = 'outbound' | 'inbound'
export const LEAD_KINDS = ['outbound', 'inbound'] as const

export type Decision = 'ACCEPTED' | 'REVIEW' | 'REJECTED' | 'PENDING'
export const DECISIONS = ['ACCEPTED', 'REVIEW', 'REJECTED', 'PENDING'] as const

// The two sides use different words for "accepted" (QUALIFIED outbound, MATCH inbound).
export const MATCH_STATUSES_BY_DECISION: Record<Decision, string[]> = {
  ACCEPTED: ['QUALIFIED', 'MATCH'],
  REVIEW: ['REVIEW'],
  REJECTED: ['REJECTED'],
  PENDING: ['PENDING'],
}

export const WORK_QUEUES = ['review', 'approve', 'draft', 'manual_email', 'send', 'send_failed', 'submit'] as const
export type WorkQueue = (typeof WORK_QUEUES)[number]

export type LeadAction = 'approve' | 'reject' | 'edit' | 'promote' | 'generate' | 'mark_submitted' | 'send'

export type OutboundState = Pick<
  LeadRow,
  'id' | 'qualification_status' | 'approval_status' | 'outreach_status' | 'email_draft' | 'outreach_email' | 'last_send_error' | 'red_flags'
>
export type InboundState = Pick<
  OpportunityRow,
  | 'id'
  | 'match_status'
  | 'approval_status'
  | 'submission_status'
  | 'opportunity_type'
  | 'proposal_draft'
  | 'application_package'
  | 'red_flags'
  | 'match_summary'
>

export type SourceState = { kind: 'outbound'; row: OutboundState } | { kind: 'inbound'; row: InboundState }

export const OUTBOUND_STATE_COLUMNS =
  'id, qualification_status, approval_status, outreach_status, email_draft, outreach_email, last_send_error, red_flags'
export const INBOUND_STATE_COLUMNS =
  'id, match_status, approval_status, submission_status, opportunity_type, proposal_draft, application_package, red_flags, match_summary'

const SITE_NOT_CONFIRMED = 'SITE_NOT_CONFIRMED'
const TYPE_UNCERTAIN = 'TYPE_UNCERTAIN'

/** opportunities_view's source_type is 'outbound_<source>' or 'inbound_<platform>'. */
export function kindOfSourceType(sourceType: string): LeadKind | null {
  if (sourceType.startsWith('outbound_')) return 'outbound'
  if (sourceType.startsWith('inbound_')) return 'inbound'
  return null
}

export function decisionOf(matchStatus: string): Decision {
  if (matchStatus === 'QUALIFIED' || matchStatus === 'MATCH') return 'ACCEPTED'
  if (matchStatus === 'REVIEW' || matchStatus === 'REJECTED') return matchStatus
  return 'PENDING'
}

/**
 * Machine-readable flags for UI badges, out of red_flags (which also holds Claude's free-text
 * flags). NON_EU_OPERATING_COUNTRY is stored with the country appended ("…:US"). TYPE_UNCERTAIN
 * is also read from match_summary: the matcher records it there, in the classifier's reason.
 */
export function flagsOf(redFlags: string[] | null, matchSummary: string | null): string[] {
  const flags = new Set<string>()
  for (const flag of redFlags ?? []) {
    if (flag === SITE_NOT_CONFIRMED || flag === 'SCORE_IN_REVIEW_BAND' || flag === TYPE_UNCERTAIN) flags.add(flag)
    else if (flag.startsWith('NON_EU_OPERATING_COUNTRY')) flags.add('NON_EU_OPERATING_COUNTRY')
  }
  if (matchSummary?.includes(`${TYPE_UNCERTAIN}:`)) flags.add(TYPE_UNCERTAIN)
  return [...flags]
}

const NON_EU_OPERATING_COUNTRY = 'NON_EU_OPERATING_COUNTRY'

/**
 * Why a REVIEW item is waiting for a human, in a few words, for the "REVIEW · <reason>" badge.
 * Null for anything not in REVIEW. Derived from the same flags as flagsOf (inbound and outbound
 * share them); an unrecognised cause reads "needs human review" rather than staying blank.
 */
export function reviewReasonOf(matchStatus: string, redFlags: string[] | null, matchSummary: string | null): string | null {
  if (matchStatus !== 'REVIEW') return null
  const flags = redFlags ?? []
  const reasons: string[] = []

  if (flags.includes(SITE_NOT_CONFIRMED)) reasons.push('site not confirmed')
  const nonEu = flags.find(flag => flag.startsWith(NON_EU_OPERATING_COUNTRY))
  if (nonEu) {
    const country = nonEu.split(':')[1]
    reasons.push(country ? `non-EU operating country (${country})` : 'non-EU operating country')
  }
  if (flags.includes(TYPE_UNCERTAIN) || matchSummary?.includes(`${TYPE_UNCERTAIN}:`)) reasons.push('type uncertain')
  if (flags.includes('SCORE_IN_REVIEW_BAND')) reasons.push('score in review band')

  return reasons.length > 0 ? reasons.join(', ') : 'needs human review'
}

function inboundHasDraft(row: InboundState): boolean {
  return row.opportunity_type === 'inbound_employment' ? row.application_package !== null : row.proposal_draft !== null
}

/** The one work queue an opportunity waits in, or null when nothing is expected of the human. */
export function queueOf(state: SourceState): WorkQueue | null {
  if (state.row.approval_status === 'REJECTED') return null

  if (state.kind === 'outbound') {
    const row = state.row
    if (row.qualification_status === 'REVIEW') return 'review'
    if (row.qualification_status !== 'QUALIFIED') return null
    if (row.approval_status === 'NEEDS_MANUAL_EMAIL') return 'manual_email'
    if (row.approval_status === 'PENDING') return row.email_draft ? 'approve' : 'draft'
    if (row.approval_status === 'APPROVED' && row.outreach_status === 'NOT_SENT') {
      return row.last_send_error ? 'send_failed' : 'send'
    }
    return null
  }

  const row = state.row
  if (row.match_status === 'REVIEW') return 'review'
  if (row.match_status === 'MATCH' && row.approval_status === 'PENDING') return inboundHasDraft(row) ? 'approve' : 'draft'
  if (row.approval_status === 'APPROVED' && row.submission_status === 'NOT_SUBMITTED') return 'submit'
  return null
}

/** Actions the human can take right now. Mirrors queueOf; the action endpoints enforce the same rules. */
export function allowedActions(state: SourceState): LeadAction[] {
  if (state.row.approval_status === 'REJECTED') return []

  if (state.kind === 'outbound') {
    const row = state.row
    if (row.qualification_status === 'REVIEW') {
      return (row.red_flags ?? []).includes(SITE_NOT_CONFIRMED) ? ['reject'] : ['promote', 'reject']
    }
    if (row.qualification_status !== 'QUALIFIED') return []
    if (row.approval_status === 'NEEDS_MANUAL_EMAIL') return ['reject']
    if (row.approval_status === 'PENDING') return row.email_draft ? ['approve', 'edit', 'reject'] : ['generate', 'reject']
    if (row.approval_status === 'APPROVED' && row.outreach_status === 'NOT_SENT') return ['send', 'edit', 'reject']
    return []
  }

  const row = state.row
  if (row.match_status === 'REVIEW') return ['promote', 'reject']
  if (row.match_status === 'MATCH' && row.approval_status === 'PENDING') {
    if (!inboundHasDraft(row)) return ['generate', 'reject']
    // Employment has no instruction-based edit: "edit" is generate with regenerate:true.
    return row.opportunity_type === 'inbound_employment' ? ['approve', 'generate', 'reject'] : ['approve', 'edit', 'reject']
  }
  if (row.approval_status === 'APPROVED' && row.submission_status === 'NOT_SUBMITTED') return ['mark_submitted', 'reject']
  return []
}

/** Promote needs an explicit opportunity_type only when the classifier could not decide one. */
export function promoteRequiresOpportunityType(state: SourceState): boolean {
  return state.kind === 'inbound' && flagsOf(state.row.red_flags, state.row.match_summary).includes(TYPE_UNCERTAIN)
}
