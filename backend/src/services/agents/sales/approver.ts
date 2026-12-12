import type { DraftedEmail } from './drafter'
import { regenerate } from './drafter'
import { createDraft, updateDraft } from './sender'
import { getById, updateStatus, type ApprovalStatus, type LeadRow } from './tracker'

/**
 * The three outcomes of a human reviewing a drafted lead (HUD voice or Gmail):
 * approve (creates the real Gmail draft), reject (archived, nothing sent),
 * or edit (regenerate the body from an instruction, stay PENDING for another
 * look). `approve` carries the draft itself because `sales_leads` has no
 * dedicated subject column (Arquitectura.md) — the row alone can't supply
 * what createDraft needs, so the caller must still have it in hand.
 */
export type ApprovalDecision =
  | { type: 'approve'; draft: DraftedEmail }
  | { type: 'reject'; reason?: string }
  | { type: 'edit'; instruction: string }

/**
 * Gate before a lead is ever surfaced for human approval: only a QUALIFIED
 * lead with a resolved outreach email is eligible — a REJECTED/REVIEW lead or
 * one with no email has no business reaching a human reviewer.
 */
export function isEligibleForApproval(lead: LeadRow): boolean {
  return lead.qualification_status === 'QUALIFIED' && Boolean(lead.outreach_email)
}

/**
 * Records a human's decision on a drafted lead:
 * - approve: creates the Gmail draft (sender.createDraft) so it lands in the
 *   real Gmail Drafts folder for a final manual review before anyone actually
 *   sends it, then sets approval_status APPROVED.
 * - reject: sets approval_status REJECTED and never touches Gmail at all.
 * - edit: regenerates the body (drafter.regenerate) from the human's
 *   instruction, pushes it into the *existing* Gmail draft (sender.updateDraft
 *   — no second, orphaned draft), and sets approval_status back to PENDING so
 *   it goes through review again.
 */
export async function decideApproval(leadId: string, decision: ApprovalDecision): Promise<ApprovalStatus> {
  if (decision.type === 'reject') {
    await updateStatus(leadId, 'approval_status', 'REJECTED')
    return 'REJECTED'
  }

  if (decision.type === 'edit') {
    const lead = await getById(leadId)
    if (!lead) throw new Error(`Cannot edit draft: no lead found with id "${leadId}"`)
    if (!lead.gmail_draft_id) {
      throw new Error(`Cannot edit draft for "${lead.company_name}": no existing Gmail draft on record — approve it first`)
    }

    const regenerated = await regenerate(leadId, decision.instruction)
    await updateDraft(lead.gmail_draft_id, regenerated.body)
    await updateStatus(leadId, 'approval_status', 'PENDING', { email_draft: regenerated.body })
    return 'PENDING'
  }

  // approve
  const created = await createDraft(decision.draft.email_address, decision.draft.subject, decision.draft.body)
  await updateStatus(leadId, 'approval_status', 'APPROVED', {
    approved_at: new Date().toISOString(),
    gmail_draft_id: created.draftId,
    email_draft: decision.draft.body,
  })
  return 'APPROVED'
}
