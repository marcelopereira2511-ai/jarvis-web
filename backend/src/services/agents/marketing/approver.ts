import { getIo } from '../../../socket'
import { getById, updateStatus, type OpportunityRow, type OpportunityRaw } from './tracker'
import { generateProposal } from './drafter'

// M3-A5 — Approval + basic tracking. Structured after sales/approver.ts:
// a small eligibility gate plus the three human-decision outcomes
// (approve/reject/regenerate — sales calls the third one "edit").

function safeEmit(event: string, data: unknown): void {
  try {
    getIo().emit(event, data)
  } catch {
    /* socket not ready */
  }
}

/**
 * Converts an already-persisted row back into the pre-persist shape
 * drafter.generateProposal() expects — the reverse of tracker.ts's internal
 * toRow(). Lives here (not in tracker.ts, which this session doesn't touch)
 * since it's a plain, public-type-to-public-type adapter that both this
 * module's regenerate() and index.ts's generateProposal() need. A missing
 * description_raw becomes '' (OpportunityRaw's field isn't nullable) and a
 * missing budget_type becomes 'unknown' — both defensive fallbacks for a row
 * that, in practice, was always written by tracker.saveOpportunities() with
 * both already populated.
 */
export function rowToOpportunityRaw(row: OpportunityRow): OpportunityRaw {
  return {
    platform: row.platform,
    platform_job_id: row.platform_job_id,
    original_url: row.original_url,
    title: row.title,
    description_raw: row.description_raw ?? '',
    posted_at: row.posted_at ? new Date(row.posted_at) : null,
    budget: {
      type: row.budget_type ?? 'unknown',
      amount: row.budget_amount,
      currency: row.budget_currency,
      rate_min: row.rate_min,
      rate_max: row.rate_max,
    },
    remote: row.remote,
    location: row.location,
    client: {
      name: row.client_name,
      country: row.client_country,
      rating: row.client_rating,
      reviews_count: row.client_reviews_count,
    },
    keyword_bump_matched: row.keyword_bump_matched ?? undefined,
    keyword_bump_points: row.keyword_bump_points,
    opportunity_type: row.opportunity_type ?? undefined,
  }
}

/**
 * Gate before an opportunity is ever surfaced for (or acted on by) human
 * approval: matched by the scorer, still awaiting a decision, and with the
 * type-appropriate draft actually generated — mirrors sales/approver.ts's
 * isEligibleForApproval (QUALIFIED + resolved email there; MATCH + PENDING +
 * a draft here). Bloco 3: which "draft" means depends on opportunity_type —
 * inbound_employment needs application_package (CV summary + cover letter +
 * typical answers), inbound_freelance needs proposal_draft. Each type only
 * ever writes its own field (see tracker.ts's OpportunityRow docstring), so
 * checking the other type's field would always read null and never pass.
 */
export function isEligibleForApproval(opportunity: OpportunityRow): boolean {
  if (opportunity.match_status !== 'MATCH' || opportunity.approval_status !== 'PENDING') return false
  return opportunity.opportunity_type === 'inbound_employment'
    ? opportunity.application_package !== null
    : opportunity.proposal_draft !== null
}

/**
 * Approves an opportunity's drafted proposal: sets approval_status APPROVED
 * and records approved_at, then emits marketing_proposal_approved for the
 * HUD (the event router.ts/orchestrator.ts will wire a voice intent to in
 * M3-A9 — this session only needs the function itself to work correctly when
 * called directly, per the brief).
 */
export async function approve(id: string): Promise<void> {
  const opportunity = await getById(id)
  if (!opportunity) throw new Error(`Cannot approve: no opportunity found with id "${id}"`)
  if (!isEligibleForApproval(opportunity)) {
    const missing = opportunity.opportunity_type === 'inbound_employment' ? 'an application package' : 'a drafted proposal'
    throw new Error(
      `Opportunity "${opportunity.title}" is not eligible for approval (must be match_status='MATCH', approval_status='PENDING', with ${missing})`
    )
  }

  await updateStatus(id, 'approval_status', 'APPROVED')
  await updateStatus(id, 'approved_at', new Date().toISOString())

  safeEmit('marketing_proposal_approved', {
    opportunity_id: id,
    title: opportunity.title,
    platform: opportunity.platform,
  })
}

/** Rejects an opportunity's drafted proposal, recording the human's reason in `notes`. */
export async function reject(id: string, reason: string): Promise<void> {
  const opportunity = await getById(id)
  if (!opportunity) throw new Error(`Cannot reject: no opportunity found with id "${id}"`)

  await updateStatus(id, 'approval_status', 'REJECTED')
  await updateStatus(id, 'notes', reason)
}

/**
 * Regenerates an opportunity's proposal from a human's edit instruction
 * ("Jarvis, edita: ...") — re-runs drafter.generateProposal() with the
 * instruction as extra Sonnet context (M3-A5 addition to drafter.ts's
 * options bag), persists the new draft, and leaves approval_status at
 * PENDING so it goes through review again rather than being silently
 * considered decided.
 *
 * Freelance-only, deliberately: an inbound_employment opportunity has no
 * proposal_draft to regenerate (it uses application_package instead — see
 * tracker.ts's OpportunityRow docstring) and no employment-side "edit" entry
 * point exists yet. Without this guard, calling regenerate() on an
 * employment opportunity would silently run the freelance drafter's prompt
 * against it and write the result into proposal_draft, a field employment
 * rows are documented to never write (code review finding — this is latent,
 * not reachable from any route/orchestrator yet, but guarded now rather than
 * left for whatever wires an employment edit path later to discover).
 */
export async function regenerate(id: string, instruction: string): Promise<string> {
  const opportunity = await getById(id)
  if (!opportunity) throw new Error(`Cannot regenerate: no opportunity found with id "${id}"`)
  if (opportunity.opportunity_type === 'inbound_employment') {
    throw new Error(
      `Cannot regenerate a freelance-style proposal for opportunity "${id}": it is inbound_employment, which uses an application_package instead of proposal_draft (no employment regenerate entry point exists yet)`
    )
  }

  const { draft } = await generateProposal(rowToOpportunityRaw(opportunity), { instruction })
  await updateStatus(id, 'proposal_draft', draft)
  await updateStatus(id, 'approval_status', 'PENDING')

  return draft
}
