import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { getToolUsage } from '../services/toolUsage'
import { resolveDisplayNames } from '../services/modelNames'
import { loadTotalStats } from '../services/memory'

const router = Router()

const MAX_MODEL_IDS = 50
// jarvis_usage.model values: model ids, executor names, "a+b" composites and "(fallback)" /
// "(error)" suffixes. An id outside this shape is skipped (never echoed back), not fatal.
const MODEL_ID = /^[A-Za-z0-9._:/+()-]{1,100}$/

const modelNamesQuery = z
  .object({
    ids: z
      .string()
      .transform(raw => [...new Set(raw.split(',').map(s => s.trim()).filter(s => MODEL_ID.test(s)))])
      .pipe(z.array(z.string()).min(1).max(MAX_MODEL_IDS)),
  })
  .strict()

router.get('/tools', async (_req: Request, res: Response) => {
  try {
    res.json({ tools: await getToolUsage() })
  } catch (err) {
    console.error('[Usage] GET /usage/tools failed:', err instanceof Error ? err.message : 'unknown error')
    res.status(500).json({ error: 'Tool usage unavailable' })
  }
})

// The same ALL-TIME figures the socket sends once per connection, on demand (HUD refresh at the end of a run).
router.get('/totals', async (_req: Request, res: Response) => {
  try {
    res.json(await loadTotalStats())
  } catch (err) {
    console.error('[Usage] GET /usage/totals failed:', err instanceof Error ? err.message : 'unknown error')
    res.status(500).json({ error: 'Usage totals unavailable' })
  }
})

router.get('/model-names', async (req: Request, res: Response) => {
  const parsed = modelNamesQuery.safeParse(req.query)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid model id list', code: 'INVALID_INPUT' })
    return
  }
  try {
    res.json({ names: await resolveDisplayNames(parsed.data.ids) })
  } catch (err) {
    console.error('[Usage] GET /usage/model-names failed:', err instanceof Error ? err.message : 'unknown error')
    res.status(500).json({ error: 'Model names unavailable' })
  }
})

export default router
