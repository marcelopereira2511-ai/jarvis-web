import { getById, updateStatus } from '../marketing/tracker'
import { approve as approverApprove, reject as approverReject, regenerate as approverRegenerate } from '../marketing/approver'
import { PipelineError } from './errors'
import { recordAction } from './audit'

export interface ApproveInboundResult {
  approval_status: 'APPROVED'
  idempotent: boolean
}

/** Approves a MATCH opportunity with a drafted package/proposal. Idempotent: an already-
 *  APPROVED opportunity returns 200 without re-running the (no-op-but-not-free-of-side-effects)
 *  approve path. Inbound never touches Gmail — approve here is a pure DB state change. */
export async function approveInbound(id: string, opts: { actorEmail?: string | null } = {}): Promise<ApproveInboundResult> {
  const row = await getById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)
  if (row.approval_status === 'APPROVED') return { approval_status: 'APPROVED', idempotent: true }

  try {
    await approverApprove(id)
  } catch (err) {
    throw new PipelineError(409, 'NOT_ELIGIBLE', err instanceof Error ? err.message : `Opportunity "${id}" is not eligible for approval`)
  }

  await recordAction({
    kind: 'inbound',
    opportunityId: id,
    action: 'approve',
    actorEmail: opts.actorEmail,
    fromState: { approval_status: row.approval_status },
    toState: { approval_status: 'APPROVED' },
  })

  return { approval_status: 'APPROVED', idempotent: false }
}

export async function rejectInbound(id: string, opts: { reason?: string | null; actorEmail?: string | null } = {}): Promise<{ approval_status: 'REJECTED' }> {
  const row = await getById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)

  // approver.reject() already persists the reason into `notes` for this side.
  await approverReject(id, opts.reason ?? '')

  await recordAction({
    kind: 'inbound',
    opportunityId: id,
    action: 'reject',
    actorEmail: opts.actorEmail,
    fromState: { approval_status: row.approval_status },
    toState: { approval_status: 'REJECTED' },
    note: opts.reason ?? null,
  })

  return { approval_status: 'REJECTED' }
}

export interface EditInboundResult {
  approval_status: 'PENDING'
  draft: string
}

/** Freelance-only instruction-based edit (approver.regenerate already refuses employment —
 *  its edit path is generate with regenerate:true instead). DB only, same as approver.ts. */
export async function editInbound(id: string, opts: { instruction: string; actorEmail?: string | null }): Promise<EditInboundResult> {
  const row = await getById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)

  let draft: string
  try {
    draft = await approverRegenerate(id, opts.instruction)
  } catch (err) {
    throw new PipelineError(409, 'ACTION_NOT_ALLOWED', err instanceof Error ? err.message : `Cannot edit opportunity "${id}"`)
  }

  await recordAction({ kind: 'inbound', opportunityId: id, action: 'edit', actorEmail: opts.actorEmail, note: opts.instruction })

  return { approval_status: 'PENDING', draft }
}

export interface MarkSubmittedResult {
  submission_status: 'SUBMITTED'
  submitted_at: string
  idempotent: boolean
}

/** Marks an APPROVED opportunity as manually submitted (ATS/job board) — the only "sending"
 *  step inbound ever has, since neither freelance nor employment applications go out
 *  automatically. Idempotent: repeating this on an already-SUBMITTED opportunity returns 200
 *  with its original submitted_at, without overwriting it. */
export async function markSubmitted(
  id: string,
  opts: { submittedAt?: string; note?: string | null; actorEmail?: string | null } = {}
): Promise<MarkSubmittedResult> {
  const row = await getById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)
  if (row.submission_status === 'SUBMITTED') {
    return { submission_status: 'SUBMITTED', submitted_at: row.submitted_at ?? '', idempotent: true }
  }
  if (row.approval_status !== 'APPROVED') {
    throw new PipelineError(409, 'ACTION_NOT_ALLOWED', `Opportunity "${id}" must be APPROVED before it can be marked submitted`)
  }

  const submittedAt = opts.submittedAt ?? new Date().toISOString()
  await updateStatus(id, 'submission_status', 'SUBMITTED')
  await updateStatus(id, 'submitted_at', submittedAt)

  await recordAction({
    kind: 'inbound',
    opportunityId: id,
    action: 'mark_submitted',
    actorEmail: opts.actorEmail,
    toState: { submission_status: 'SUBMITTED', submitted_at: submittedAt },
    note: opts.note ?? null,
  })

  return { submission_status: 'SUBMITTED', submitted_at: submittedAt, idempotent: false }
}
