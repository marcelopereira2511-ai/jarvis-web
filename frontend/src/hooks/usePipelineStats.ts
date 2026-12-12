import { useCallback, useEffect, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import { pipelineRequestBudget } from '../lib/requestBudget'
import type { PipelineStatsSummary } from '../types'

/** GET /pipeline/stats — work queue counts, Remotive quota and the last run. Fetched on mount
 *  and whenever `refreshKey` changes; never polled here (callers pass a socket-driven key). Every
 *  fetch goes through the shared request budget, so the several components that read this on the
 *  same tick collapse into one request. `enabled` false (the session is still loading, or there is none)
 *  sends nothing: a request without a token would only come back 401. */
export function usePipelineStats(token: string | undefined, refreshKey: number, enabled = true) {
  const [stats, setStats] = useState<PipelineStatsSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refetch = useCallback(() => {
    if (!enabled) return
    pipelineRequestBudget
      .request('stats', async () => {
        const r = await fetch(`${BACKEND_URL}/pipeline/stats`, { headers: token ? { Authorization: `Bearer ${token}` } : undefined })
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Failed to load pipeline stats')
        return data as PipelineStatsSummary
      })
      .then(data => { setStats(data); setError(null) })
      .catch(err => setError(err instanceof Error ? err.message : 'Failed to load pipeline stats'))
  }, [token, enabled])

  useEffect(() => { refetch() }, [refetch, refreshKey])

  return { stats, error, refetch }
}
