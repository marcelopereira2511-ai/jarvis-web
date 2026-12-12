import type { Response } from 'express'
import type { ZodError, ZodType, ZodTypeDef } from 'zod'
import { PipelineError } from '../../services/agents/pipeline/errors'

// Every /pipeline error is `{ error, code, details? }`. Unexpected failures are logged by
// message only (never the request body — profile documents carry personal data).

export function sendError(res: Response, status: number, code: string, error: string, details?: Record<string, unknown>): void {
  res.status(status).json(details ? { error, code, details } : { error, code })
}

export function handleFailure(res: Response, err: unknown, context: string): void {
  if (err instanceof PipelineError) {
    sendError(res, err.status, err.code, err.message, err.details)
    return
  }
  console.error(`[Pipeline] ${context} failed:`, err instanceof Error ? err.message : 'unknown error')
  sendError(res, 500, 'INTERNAL', `${context} failed`)
}

function issuesOf(error: ZodError): { path: string; message: string }[] {
  return error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
}

/** Parses input with a zod schema, answering 400 INVALID_INPUT itself on failure (returns null). */
export function parseOr400<T>(res: Response, schema: ZodType<T, ZodTypeDef, unknown>, input: unknown): T | null {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  sendError(res, 400, 'INVALID_INPUT', 'Invalid request', { issues: issuesOf(result.error) })
  return null
}
