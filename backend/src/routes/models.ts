import { Router, Request, Response } from 'express'
import { getModelCatalog } from '../services/providers/modelOptions'
import { providerKeyStatus } from '../services/providers/registry'

const router = Router()

/** The model selector's lists (cached catalogs). A missing list is null: the UI keeps AUTO. */
router.get('/catalog', async (_req: Request, res: Response) => {
  try {
    res.json({ ...(await getModelCatalog()), keys: providerKeyStatus() })
  } catch (err) {
    console.error('[Models] GET /models/catalog failed:', err instanceof Error ? err.message : 'unknown error')
    res.status(500).json({ error: 'Model catalog unavailable' })
  }
})

export default router
