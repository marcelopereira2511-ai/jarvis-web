import { Router } from 'express'
import leadsRouter from './leads'
import profileDocumentsRouter from './profileDocuments'
import runsRouter from './runs'

// Unified Lead Pipeline API (outbound sales_leads + inbound marketing_opportunities), mounted at
// /pipeline behind ipBlockGuard + jwtGuard + rateLimiter in src/index.ts. /sales/* is untouched.

const router = Router()

router.use('/', leadsRouter)
router.use('/', runsRouter)
router.use('/profile-documents', profileDocumentsRouter)

export default router
