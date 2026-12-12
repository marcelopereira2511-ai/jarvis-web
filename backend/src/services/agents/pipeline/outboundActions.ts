import { getById, updateStatus, markAsSent } from '../sales/tracker'
import { createDraft, sendEmailDirect, deleteDraft } from '../sales/sender'
import { regenerate as regenerateDraft } from '../sales/drafter'
import { PipelineError } from './errors'
import { recordAction } from './audit'
import { liveSendEnabled, resolveRecipient } from './outreachGuard'

function isQualifiedWithDraft(lead: { qualification_status: string; approval_status: string; email_draft: string | null }): boolean {
  return lead.qualification_status === 'QUALIFIED' && lead.approval_status === 'PENDING' && Boolean(lead.email_draft)
}

export interface ApproveOutboundResult {
  approval_status: 'APPROVED'
  /** False when OUTREACH_LIVE_SEND is off — the lead is marked APPROVED, but no real Gmail
   *  draft was created (unlike /sales/leads/:id/approve, which always creates one). */
  gmail_draft_created: boolean
  idempotent: boolean
}

/**
 * Approves a QUALIFIED, drafted, PENDING lead. Idempotent: an already-APPROVED lead returns
 * 200 without creating a second Gmail draft. The real Gmail draft is only created when
 * OUTREACH_LIVE_SEND is exactly "true" — otherwise the lead moves to APPROVED in the DB (so the
 * human-review step itself is testable) but no Gmail call happens at all.
 */
export async function approveOutbound(id: string, opts: { actorEmail?: string | null } = {}): Promise<ApproveOutboundResult> {
  const lead = await getById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)
  if (lead.approval_status === 'APPROVED') return { approval_status: 'APPROVED', gmail_draft_created: false, idempotent: true }
  if (!isQualifiedWithDraft(lead)) {
    throw new PipelineError(409, 'NOT_ELIGIBLE', `Lead "${id}" is not eligible for approval (must be QUALIFIED, PENDING, with a drafted email)`)
  }

  const live = liveSendEnabled()
  let gmailDraftId: string | null = null
  if (live) {
    try {
      const to = resolveRecipient(lead.outreach_email!)
      const created = await createDraft(to, lead.email_subject ?? '', lead.email_draft!)
      gmailDraftId = created.draftId
    } catch (err) {
      throw new PipelineError(502, 'UPSTREAM_FAILED', err instanceof Error ? err.message : 'Failed to create Gmail draft')
    }
  }

  await updateStatus(id, 'approval_status', 'APPROVED', {
    approved_at: new Date().toISOString(),
    ...(gmailDraftId ? { gmail_draft_id: gmailDraftId } : {}),
  })

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'approve',
    actorEmail: opts.actorEmail,
    fromState: { approval_status: lead.approval_status },
    toState: { approval_status: 'APPROVED', gmail_draft_created: live },
    note: live ? null : 'OUTREACH_LIVE_SEND is not enabled — no Gmail draft was created',
  })

  return { approval_status: 'APPROVED', gmail_draft_created: live, idempotent: false }
}

export async function rejectOutbound(id: string, opts: { reason?: string | null; actorEmail?: string | null } = {}): Promise<{ approval_status: 'REJECTED' }> {
  const lead = await getById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)

  await updateStatus(id, 'approval_status', 'REJECTED', { notes: opts.reason ?? null })

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'reject',
    actorEmail: opts.actorEmail,
    fromState: { approval_status: lead.approval_status },
    toState: { approval_status: 'REJECTED' },
    note: opts.reason ?? null,
  })

  return { approval_status: 'REJECTED' }
}

export interface EditOutboundResult {
  approval_status: 'PENDING'
  draft: string
}

/**
 * Regenerates a PENDING lead's drafted body from a human instruction — DB only, no Gmail call.
 * The Gmail draft (once one exists, after approve) is untouched here; it only ever gets
 * created on approve.
 */
export async function editOutbound(id: string, opts: { instruction: string; actorEmail?: string | null }): Promise<EditOutboundResult> {
  const lead = await getById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)
  if (!isQualifiedWithDraft(lead)) {
    throw new PipelineError(409, 'ACTION_NOT_ALLOWED', `Lead "${id}" has no drafted email in PENDING to edit`)
  }

  const regenerated = await regenerateDraft(id, opts.instruction)
  await updateStatus(id, 'approval_status', 'PENDING', { email_draft: regenerated.body })

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'edit',
    actorEmail: opts.actorEmail,
    note: opts.instruction,
  })

  return { approval_status: 'PENDING', draft: regenerated.body }
}

export type SendOutboundResult =
  | { sent: true; idempotent: boolean }
  | { dry_run: true; would_send: { to: string; subject: string | null; text: string } }

/**
 * Sends an APPROVED lead's email for real (or previews it in dry-run). Never re-sends an
 * already-SENT lead. confirm_to must match the lead's own outreach_email exactly, whether or
 * not this ends up a dry run — the confirmation is about the caller having the right lead in
 * front of them, independent of whether Gmail is actually called. A non-dry-run send still
 * requires OUTREACH_LIVE_SEND to be exactly "true", same as approve.
 */
export async function sendOutbound(
  id: string,
  opts: { text: string; confirmTo: string; dryRun?: boolean; actorEmail?: string | null }
): Promise<SendOutboundResult> {
  const lead = await getById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)
  if (lead.outreach_status === 'SENT') return { sent: true, idempotent: true }
  if (lead.approval_status !== 'APPROVED') {
    throw new PipelineError(409, 'NOT_ELIGIBLE', `Lead "${id}" is not eligible to send (must be APPROVED)`)
  }
  if (!lead.outreach_email) throw new PipelineError(400, 'NO_EMAIL', `Lead "${id}" has no resolved email address`)
  if (opts.confirmTo !== lead.outreach_email) {
    throw new PipelineError(409, 'CONFIRMATION_MISMATCH', 'confirm_to does not match this lead\'s outreach_email')
  }

  if (opts.dryRun) {
    await recordAction({
      kind: 'outbound',
      opportunityId: id,
      action: 'send',
      dryRun: true,
      actorEmail: opts.actorEmail,
      toState: { would_send_to: lead.outreach_email },
    })
    return { dry_run: true, would_send: { to: lead.outreach_email, subject: lead.email_subject, text: opts.text } }
  }

  if (!liveSendEnabled()) {
    throw new PipelineError(403, 'LIVE_SEND_DISABLED', 'OUTREACH_LIVE_SEND is not enabled — real sends are disabled')
  }

  const to = resolveRecipient(lead.outreach_email)
  try {
    await sendEmailDirect(to, lead.email_subject ?? '', opts.text)
  } catch (err) {
    throw new PipelineError(502, 'UPSTREAM_FAILED', err instanceof Error ? err.message : 'Failed to send email')
  }

  await markAsSent(id, opts.text)
  if (lead.gmail_draft_id) {
    try {
      await deleteDraft(lead.gmail_draft_id)
    } catch (err) {
      console.error(`[Pipeline] Failed to delete stale Gmail draft for lead "${id}" after send:`, err instanceof Error ? err.message : err)
    }
  }

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'send',
    actorEmail: opts.actorEmail,
    toState: { outreach_status: 'SENT' },
  })

  return { sent: true, idempotent: false }
}
