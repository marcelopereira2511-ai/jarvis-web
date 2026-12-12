import { Router, Request, Response } from 'express'
import { getRecentSessions } from '../services/memory'

const router = Router()

router.get('/', async (_req: Request, res: Response) => {
  const sessions = await getRecentSessions(20)
  res.json({ sessions })
})

export default router
