import { useCallback, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { LeadKind, PipelineErrorBody } from '../types'

/** approve/reject/edit/promote/generate/mark-submitted/send for one lead — shared by the
 *  Matching tab's quick actions and the Application tab's full action bar. Every wrapper
 *  resolves with the endpoint's own response body (callers decide what to do with it — e.g.
 *  a dry-run send preview is never persisted, so the caller must render it directly rather
 *  than refetch); a failed call rejects and also leaves its details in `error`. */
export function usePipelineActions(token: string | undefined) {
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<PipelineErrorBody | null>(null)

  const runAction = useCallback(
    async <T,>(kind: LeadKind, id: string, path: string, body?: Record<string, unknown>): Promise<T> => {
      setPendingId(id)
      setError(null)
      try {
        const res = await fetch(`${BACKEND_URL}/pipeline/leads/${kind}/${id}/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(body ?? {}),
        })
        const data = await res.json().catch(() => ({ error: `Failed to ${path}`, code: 'PARSE_ERROR' }))
        if (!res.ok) {
          const err: PipelineErrorBody = { error: data.error ?? `Failed to ${path}`, code: data.code ?? 'UNKNOWN', details: data.details }
          setError(err)
          throw new Error(err.error)
        }
        return data as T
      } finally {
        setPendingId(null)
      }
    },
    [token]
  )

  return {
    pendingId,
    error,
    clearError: () => setError(null),
    approve: <T,>(kind: LeadKind, id: string) => runAction<T>(kind, id, 'approve'),
    reject: <T,>(kind: LeadKind, id: string, reason?: string) => runAction<T>(kind, id, 'reject', { reason }),
    edit: <T,>(kind: LeadKind, id: string, instruction: string) => runAction<T>(kind, id, 'edit', { instruction }),
    promote: <T,>(kind: LeadKind, id: string, opportunityType?: string) =>
      runAction<T>(kind, id, 'promote', opportunityType ? { opportunity_type: opportunityType } : {}),
    generate: <T,>(kind: LeadKind, id: string, opts?: { regenerate?: boolean; instruction?: string }) =>
      runAction<T>(kind, id, 'generate', opts ?? {}),
    markSubmitted: <T,>(kind: LeadKind, id: string, opts?: { submitted_at?: string; note?: string }) =>
      runAction<T>(kind, id, 'mark-submitted', opts ?? {}),
    // Always called with dryRun:true from the UI — OUTREACH_LIVE_SEND stays off, so a real send
    // would 403 LIVE_SEND_DISABLED. dryRun is still a parameter (not hardcoded) so the endpoint's
    // own contract stays visible here rather than assumed.
    send: <T,>(kind: LeadKind, id: string, text: string, confirmTo: string, dryRun: boolean) =>
      runAction<T>(kind, id, 'send', { text, confirm_to: confirmTo, dry_run: dryRun }),
  }
}
