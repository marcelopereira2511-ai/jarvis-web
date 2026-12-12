import { getById as getOutboundById, updateStatus as updateOutboundStatus } from '../sales/tracker'
import { priorityFor } from '../sales/qualifier'
import { getById as getInboundById, updateStatus as updateInboundStatus } from '../marketing/tracker'
import { rowToOpportunityRaw } from '../marketing/approver'
import { persistMatchResult, matcher } from '../marketing/index'
import type { OpportunityType } from '../opportunityType'
import { PipelineError } from './errors'
import { recordAction } from './audit'
import { promoteRequiresOpportunityType, type SourceState } from './workState'

const SITE_NOT_CONFIRMED = 'SITE_NOT_CONFIRMED'

export interface PromoteOutboundResult {
  qualification_status: 'QUALIFIED'
  qualification_priority: 'HIGH' | 'MEDIUM'
  approval_status: 'PENDING' | 'NEEDS_MANUAL_EMAIL'
  /** True when the score is below the normal QUALIFIED floor (50) — only ever happens for a
   *  NON_EU_OPERATING_COUNTRY REVIEW, which is promotable regardless of score (decision: a
   *  human already decided this is a real lead worth a look). */
  low_score_warning: boolean
}

/**
 * Promotes an outbound REVIEW lead to QUALIFIED. SCORE_IN_REVIEW_BAND and
 * NON_EU_OPERATING_COUNTRY are promotable as-is (no re-scoring — the score already on the row
 * stands); SITE_NOT_CONFIRMED has no score/enrichment to promote at all and needs a reprocess
 * first (out of this portão). No draft exists yet at this point either way — that's generate's job.
 */
export async function promoteOutbound(id: string, opts: { actorEmail?: string | null } = {}): Promise<PromoteOutboundResult> {
  const lead = await getOutboundById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)
  if (lead.qualification_status !== 'REVIEW') {
    throw new PipelineError(409, 'NOT_IN_REVIEW', `Lead "${id}" is not in REVIEW (qualification_status is "${lead.qualification_status}")`)
  }
  if ((lead.red_flags ?? []).includes(SITE_NOT_CONFIRMED)) {
    throw new PipelineError(
      409,
      'REQUIRES_REPROCESS',
      `Lead "${id}" has an unconfirmed website (no score, no enrichment) — reprocess with a corrected site before promoting`
    )
  }

  const score = lead.qualification_score ?? 0
  const priority = priorityFor(score)
  const approvalStatus = lead.outreach_email ? 'PENDING' : 'NEEDS_MANUAL_EMAIL'

  await updateOutboundStatus(id, 'qualification_status', 'QUALIFIED', {
    qualification_priority: priority,
    approval_status: approvalStatus,
  })

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'promote',
    actorEmail: opts.actorEmail,
    fromState: { qualification_status: 'REVIEW', red_flags: lead.red_flags },
    toState: { qualification_status: 'QUALIFIED', qualification_priority: priority, approval_status: approvalStatus },
  })

  return { qualification_status: 'QUALIFIED', qualification_priority: priority, approval_status: approvalStatus, low_score_warning: score < 50 }
}

export type PromoteInboundResult =
  | { rescored: false; match_status: 'MATCH'; match_priority: 'URGENT' | 'HIGH' | 'LOW' }
  | { rescored: true; outcome: 'REJECTED' }
  | { rescored: true; outcome: 'MATCH'; match_priority: 'URGENT' | 'HIGH' | 'LOW' }
  | { rescored: true; outcome: 'REVIEW' }

/**
 * Promotes an inbound REVIEW opportunity (today, only ever TYPE_UNCERTAIN). Same stored type:
 * no re-score — the human is just confirming the classifier's guess, so the score/breakdown
 * already on the row (computed under that type) stand, MATCH with priority from the existing
 * score. Different type: a full Sonnet re-score against the new type's rubric, since the old
 * score was computed under the wrong rubric entirely. A REJECTED result on re-score is still a
 * 200 (the promote itself succeeded — the answer was "no"), not an error.
 */
export async function promoteInbound(
  id: string,
  opts: { opportunityType?: OpportunityType; actorEmail?: string | null } = {}
): Promise<PromoteInboundResult> {
  const row = await getInboundById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)
  if (row.match_status !== 'REVIEW') {
    throw new PipelineError(409, 'NOT_IN_REVIEW', `Opportunity "${id}" is not in REVIEW (match_status is "${row.match_status}")`)
  }

  const state: SourceState = { kind: 'inbound', row }
  if (promoteRequiresOpportunityType(state) && !opts.opportunityType) {
    throw new PipelineError(400, 'OPPORTUNITY_TYPE_REQUIRED', `Opportunity "${id}" is TYPE_UNCERTAIN — pass opportunity_type to promote it`)
  }

  const storedType = row.opportunity_type
  const chosenType = opts.opportunityType ?? storedType
  if (!chosenType) {
    throw new PipelineError(400, 'OPPORTUNITY_TYPE_REQUIRED', `Opportunity "${id}" has no stored opportunity_type — pass one to promote it`)
  }

  if (chosenType === storedType) {
    const priority = matcher.matchPriorityFor(row.match_score ?? 0)
    await updateInboundStatus(id, 'match_status', 'MATCH')
    await updateInboundStatus(id, 'match_priority', priority)
    await recordAction({
      kind: 'inbound',
      opportunityId: id,
      action: 'promote',
      actorEmail: opts.actorEmail,
      fromState: { match_status: 'REVIEW', opportunity_type: storedType },
      toState: { match_status: 'MATCH', match_priority: priority },
    })
    return { rescored: false, match_status: 'MATCH', match_priority: priority }
  }

  const raw = rowToOpportunityRaw(row)
  const result = await matcher.scoreOpportunityAsType(raw, chosenType)
  await updateInboundStatus(id, 'opportunity_type', chosenType)
  await persistMatchResult(id, result)

  await recordAction({
    kind: 'inbound',
    opportunityId: id,
    action: 'promote',
    actorEmail: opts.actorEmail,
    fromState: { match_status: 'REVIEW', opportunity_type: storedType },
    toState: { match_status: result.status, opportunity_type: chosenType, match_score: result.score },
    note: `Re-scored: ${storedType} -> ${chosenType}`,
  })

  if (result.status === 'REJECTED') return { rescored: true, outcome: 'REJECTED' }
  if (result.status === 'REVIEW') return { rescored: true, outcome: 'REVIEW' }
  // deriveOutcome always sets a non-null priority when status is 'MATCH'.
  return { rescored: true, outcome: 'MATCH', match_priority: result.priority ?? 'LOW' }
}
