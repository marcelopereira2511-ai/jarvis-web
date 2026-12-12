import { useCallback, useState } from 'react'
import { BACKEND_URL } from '../lib/config'

/** Shared approve/reject/edit actions for a sales lead — used by both
 *  RightPanel's quick-approval card and the Agent Dashboard's Lead Detail
 *  tab, so the fetch/error/busy-state logic lives in one place instead of
 *  being duplicated across the two surfaces. */
export function useSalesActions(token: string | undefined, onSuccess?: () => void) {
  const [pendingActionId, setPendingActionId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const runAction = useCallback(
    async (leadId: string, path: string, body?: unknown, opts?: { refetchOnError?: boolean }) => {
      setPendingActionId(leadId)
      setError(null)
      try {
        const res = await fetch(`${BACKEND_URL}/sales/leads/${leadId}/${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body ?? {}),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({ error: `Failed to ${path} lead` }))
          throw new Error(data.error ?? `Failed to ${path} lead`)
        }
        onSuccess?.()
      } catch (err) {
        setError(err instanceof Error ? err.message : `Failed to ${path} lead`)
        // Unlike approve/reject/edit (where a failure leaves nothing changed
        // server-side), a failed send DOES change the row — routes/sales.ts
        // calls markSendFailed(), persisting last_send_error — so the lead
        // needs refetching here too, not just on success, or the HUD's error
        // badge/Retry button never appear until some unrelated refetch happens.
        if (opts?.refetchOnError) onSuccess?.()
      } finally {
        setPendingActionId(null)
      }
    },
    [token, onSuccess]
  )

  return {
    pendingActionId,
    error,
    clearError: () => setError(null),
    approve: (leadId: string) => runAction(leadId, 'approve'),
    reject: (leadId: string) => runAction(leadId, 'reject'),
    edit: (leadId: string, instruction: string) => runAction(leadId, 'edit', { instruction }),
    // Direct Gmail send (Emails tab) — text is whatever's in the HUD's
    // textarea at click time. Also used for "Retry" on a failed send: same
    // route, called again with the same (or re-edited) text.
    send: (leadId: string, text: string) => runAction(leadId, 'send', { text }, { refetchOnError: true }),
  }
}
