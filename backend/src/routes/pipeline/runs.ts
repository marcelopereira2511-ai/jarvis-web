import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { getRun, listRuns, requestCancel, startRun, type RunMode, type RunRow, type StartRunResult } from '../../services/agents/pipeline/runs'
import { computeRunCost } from '../../services/agents/pipeline/cost'
import { PipelineError } from '../../services/agents/pipeline/errors'
import { assertOutboundAllowed } from '../../services/agents/pipeline/outboundFlag'
import { handleFailure, parseOr400, sendError } from './respond'

// POST /pipeline/run, GET /pipeline/runs[/:id], POST /pipeline/runs/:id/cancel.

const router = Router()

const runIdSchema = z.object({ id: z.string().uuid() })

const MAX_SEED_TERMS = 4

// outbound seeds from the persisted config (Agent Dashboard's Tab 4) — keywords/categories
// don't apply and are rejected if given, so a caller never wrongly assumes they steered an
// outbound run with them. inbound/both need exactly one of the two, 1-4 non-empty terms — no
// invented default list; the caller always says what to search.
const startRunBodySchema = z
  .object({
    mode: z.enum(['outbound', 'inbound', 'both']),
    keywords: z.array(z.string().min(1)).min(1).max(MAX_SEED_TERMS).optional(),
    categories: z.array(z.string().min(1)).min(1).max(MAX_SEED_TERMS).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const hasKeywords = body.keywords !== undefined
    const hasCategories = body.categories !== undefined

    if (body.mode === 'outbound') {
      if (hasKeywords || hasCategories) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'keywords/categories do not apply to mode "outbound" (it seeds from the persisted config)',
          path: [hasKeywords ? 'keywords' : 'categories'],
        })
      }
      return
    }

    if (hasKeywords === hasCategories) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: hasKeywords
          ? 'give exactly one of keywords or categories, not both'
          : `mode "${body.mode}" requires exactly one of keywords or categories (1-${MAX_SEED_TERMS} terms)`,
        path: ['categories'],
      })
    }
  })

function actorEmailOf(res: Response): string | null {
  return (res.locals.userEmail as string | undefined) ?? null
}

/** Merges the read-time cost aggregate (cost.ts) into `summary.cost` — never persisted, never
 *  breaks the response when it fails (computeRunCost already returns null on its own errors). */
async function withCost(run: RunRow): Promise<RunRow> {
  const cost = await computeRunCost(run)
  if (!cost) return run
  return { ...run, summary: { ...(run.summary ?? {}), cost } }
}

router.post('/run', async (req: Request, res: Response) => {
  const body = parseOr400(res, startRunBodySchema, req.body)
  if (!body) return

  // Refused as a whole, before any side starts: "both" must not leave an inbound run behind.
  try {
    assertOutboundAllowed(body.mode)
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/run')
    return
  }

  const modes: RunMode[] = body.mode === 'both' ? ['outbound', 'inbound'] : [body.mode]
  const triggeredBy = actorEmailOf(res)

  const started: StartRunResult[] = []
  const failed: { mode: RunMode; code: string; error: string }[] = []
  let firstError: PipelineError | null = null

  for (const mode of modes) {
    try {
      started.push(await startRun({ mode, keywords: body.keywords, categories: body.categories, triggeredBy }))
    } catch (err) {
      if (err instanceof PipelineError) {
        failed.push({ mode, code: err.code, error: err.message })
        firstError ??= err
      } else {
        console.error(`[Pipeline] POST /pipeline/run failed to start ${mode}:`, err instanceof Error ? err.message : err)
        failed.push({ mode, code: 'INTERNAL', error: `Failed to start ${mode} run` })
      }
    }
  }

  if (started.length === 0) {
    // Nothing started at all — report the first failure as the whole response's error.
    if (firstError) sendError(res, firstError.status, firstError.code, firstError.message, firstError.details)
    else sendError(res, 500, 'INTERNAL', `Failed to start ${failed[0]?.mode ?? 'pipeline'} run`)
    return
  }

  res.status(202).json(failed.length > 0 ? { runs: started, errors: failed } : { runs: started })
})

router.get('/runs', async (_req: Request, res: Response) => {
  try {
    const runs = await listRuns()
    res.json({ runs: await Promise.all(runs.map(withCost)) })
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/runs')
  }
})

router.get('/runs/:id', async (req: Request, res: Response) => {
  const params = parseOr400(res, runIdSchema, req.params)
  if (!params) return
  try {
    const run = await getRun(params.id)
    if (!run) {
      sendError(res, 404, 'NOT_FOUND', `No run found with id "${params.id}"`)
      return
    }
    res.json({ run: await withCost(run) })
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/runs/:id')
  }
})

router.post('/runs/:id/cancel', async (req: Request, res: Response) => {
  const params = parseOr400(res, runIdSchema, req.params)
  if (!params) return
  try {
    await requestCancel(params.id)
    res.status(202).json({ status: 'cancelling' })
  } catch (err) {
    handleFailure(res, err, 'POST /pipeline/runs/:id/cancel')
  }
})

export default router
