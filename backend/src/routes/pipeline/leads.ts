import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { getLeadDetail, listLeads } from '../../services/agents/pipeline/leadsQuery'
import { getStats } from '../../services/agents/pipeline/stats'
import { promoteInbound, promoteOutbound } from '../../services/agents/pipeline/promote'
import { approveOutbound, editOutbound, rejectOutbound, sendOutbound } from '../../services/agents/pipeline/outboundActions'
import { approveInbound, editInbound, markSubmitted, rejectInbound } from '../../services/agents/pipeline/inboundActions'
import { generateInbound, generateOutbound } from '../../services/agents/pipeline/generate'
import { PipelineError } from '../../services/agents/pipeline/errors'
import { DECISIONS, LEAD_KINDS, WORK_QUEUES } from '../../services/agents/pipeline/workState'
import { handleFailure, parseOr400 } from './respond'

const router = Router()

const MAX_PAGE_SIZE = 100
const DEFAULT_PAGE_SIZE = 50

const listQuerySchema = z
  .object({
    kind: z.enum(LEAD_KINDS).optional(),
    source_type: z.string().regex(/^(outbound|inbound)_[a-z]+$/).optional(),
    opportunity_type: z.enum(['outbound_pitch', 'inbound_freelance', 'inbound_employment']).optional(),
    normalized_status: z.enum(['PENDING', 'SUBMITTED', 'REPLIED', 'WON', 'CLOSED']).optional(),
    match_status: z.enum(['PENDING', 'QUALIFIED', 'MATCH', 'REVIEW', 'REJECTED']).optional(),
    approval_status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EDITED', 'NEEDS_MANUAL_EMAIL']).optional(),
    decision: z.enum(DECISIONS).optional(),
    queue: z.enum(WORK_QUEUES).optional(),
    queues: z
      .string()
      .transform(raw => raw.split(',').map(s => s.trim()).filter(Boolean))
      .pipe(z.array(z.enum(WORK_QUEUES)).min(1))
      .optional(),
    undecided: z.enum(['true', 'false']).transform(v => v === 'true').optional(),
    since: z.string().refine(value => !Number.isNaN(Date.parse(value)), 'must be an ISO date').optional(),
    page: z.coerce.number().int().min(1).default(1),
    page_size: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    sort: z.enum(['match_score', 'created_at']).default('created_at'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()

const leadRefSchema = z.object({
  kind: z.enum(LEAD_KINDS),
  id: z.string().uuid(),
})

const isoDate = z.string().refine(value => !Number.isNaN(Date.parse(value)), 'must be an ISO date')
const statsQuerySchema = z.object({ since: isoDate.optional(), until: isoDate.optional() }).strict()

const promoteBodySchema = z
  .object({ opportunity_type: z.enum(['inbound_freelance', 'inbound_employment']).optional() })
  .strict()

const rejectBodySchema = z.object({ reason: z.string().optional() }).strict()
const editBodySchema = z.object({ instruction: z.string().min(1) }).strict()
const markSubmittedBodySchema = z.object({ submitted_at: isoDate.optional(), note: z.string().optional() }).strict()
const sendBodySchema = z.object({ text: z.string().min(1), confirm_to: z.string(), dry_run: z.boolean().optional() }).strict()
const generateBodySchema = z.object({ regenerate: z.boolean().optional(), instruction: z.string().optional() }).strict()

function actorEmailOf(res: Response): string | null {
  return (res.locals.userEmail as string | undefined) ?? null
}

router.get('/leads', async (req: Request, res: Response) => {
  const filters = parseOr400(res, listQuerySchema, req.query)
  if (!filters) return
  try {
    res.json(await listLeads(filters))
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/leads')
  }
})

router.get('/leads/:kind/:id', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  try {
    res.json({ lead: await getLeadDetail(ref.kind, ref.id) })
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/leads/:kind/:id')
  }
})

router.post('/leads/:kind/:id/promote', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, promoteBodySchema, req.body)
  if (!body) return
  const actorEmail = actorEmailOf(res)
  try {
    if (ref.kind === 'outbound') {
      res.json(await promoteOutbound(ref.id, { actorEmail }))
    } else {
      res.json(await promoteInbound(ref.id, { opportunityType: body.opportunity_type, actorEmail }))
    }
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/promote')
  }
})

router.post('/leads/:kind/:id/approve', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const actorEmail = actorEmailOf(res)
  try {
    res.json(ref.kind === 'outbound' ? await approveOutbound(ref.id, { actorEmail }) : await approveInbound(ref.id, { actorEmail }))
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/approve')
  }
})

router.post('/leads/:kind/:id/reject', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, rejectBodySchema, req.body)
  if (!body) return
  const actorEmail = actorEmailOf(res)
  try {
    res.json(
      ref.kind === 'outbound'
        ? await rejectOutbound(ref.id, { reason: body.reason, actorEmail })
        : await rejectInbound(ref.id, { reason: body.reason, actorEmail })
    )
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/reject')
  }
})

router.post('/leads/:kind/:id/edit', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, editBodySchema, req.body)
  if (!body) return
  const actorEmail = actorEmailOf(res)
  try {
    res.json(
      ref.kind === 'outbound'
        ? await editOutbound(ref.id, { instruction: body.instruction, actorEmail })
        : await editInbound(ref.id, { instruction: body.instruction, actorEmail })
    )
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/edit')
  }
})

router.post('/leads/:kind/:id/generate', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, generateBodySchema, req.body)
  if (!body) return
  const actorEmail = actorEmailOf(res)
  try {
    res.json(
      ref.kind === 'outbound'
        ? await generateOutbound(ref.id, { actorEmail })
        : await generateInbound(ref.id, { regenerate: body.regenerate, instruction: body.instruction, actorEmail })
    )
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/generate')
  }
})

router.post('/leads/:kind/:id/mark-submitted', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, markSubmittedBodySchema, req.body)
  if (!body) return
  if (ref.kind === 'outbound') {
    handleFailure(res, new PipelineError(409, 'ACTION_NOT_ALLOWED', 'mark-submitted only applies to inbound opportunities'), 'POST /pipeline/leads/:kind/:id/mark-submitted')
    return
  }
  try {
    res.json(await markSubmitted(ref.id, { submittedAt: body.submitted_at, note: body.note, actorEmail: actorEmailOf(res) }))
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/mark-submitted')
  }
})

router.post('/leads/:kind/:id/send', async (req: Request, res: Response) => {
  const ref = parseOr400(res, leadRefSchema, req.params)
  if (!ref) return
  const body = parseOr400(res, sendBodySchema, req.body)
  if (!body) return
  if (ref.kind === 'inbound') {
    handleFailure(res, new PipelineError(409, 'ACTION_NOT_ALLOWED', 'send only applies to outbound opportunities'), 'POST /pipeline/leads/:kind/:id/send')
    return
  }
  try {
    res.json(await sendOutbound(ref.id, { text: body.text, confirmTo: body.confirm_to, dryRun: body.dry_run, actorEmail: actorEmailOf(res) }))
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/leads/:kind/:id/send')
  }
})

router.get('/stats', async (req: Request, res: Response) => {
  const range = parseOr400(res, statsQuerySchema, req.query)
  if (!range) return
  try {
    res.json(await getStats(range))
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/stats')
  }
})

export default router
