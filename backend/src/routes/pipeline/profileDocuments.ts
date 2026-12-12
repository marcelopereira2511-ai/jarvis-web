import { Router, Request, Response } from 'express'
import { z } from 'zod'
import {
  PROFILE_DOCUMENT_TYPES,
  listDocuments,
  listVersions,
  saveDocument,
} from '../../services/agents/profileDocuments'
import { handleFailure, parseOr400 } from './respond'

// "My Profile" documents. This text feeds prompts that write content sent to third parties.
// Handlers never log the request body: the CV holds personal contact data.

const router = Router()

const typeParamSchema = z.object({ type: z.enum(PROFILE_DOCUMENT_TYPES) })

const saveBodySchema = z.union([
  z.object({ content: z.string(), confirm_shrink: z.boolean().optional() }).strict(),
  z.object({ restore_from: z.string().uuid(), confirm_shrink: z.boolean().optional() }).strict(),
])

router.get('/', async (_req: Request, res: Response) => {
  try {
    res.json({ documents: await listDocuments() })
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/profile-documents')
  }
})

router.get('/:type/versions', async (req: Request, res: Response) => {
  const params = parseOr400(res, typeParamSchema, req.params)
  if (!params) return
  try {
    res.json({ versions: await listVersions(params.type) })
  } catch (err) {
    handleFailure(res, err, 'GET /pipeline/profile-documents/:type/versions')
  }
})

router.put('/:type', async (req: Request, res: Response) => {
  const params = parseOr400(res, typeParamSchema, req.params)
  if (!params) return
  const body = parseOr400(res, saveBodySchema, req.body)
  if (!body) return
  try {
    res.json({ document: await saveDocument(params.type, body) })
  } catch (err) {
    handleFailure(res, err, 'PUT /pipeline/profile-documents/:type')
  }
})

export default router
