import { useCallback, useEffect, useRef, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { TotalStatsEvent } from '../types'

// Same coalescing as useToolUsage: a burst of end-of-run events becomes one request.
const SIGNAL_DEBOUNCE_MS = 5000

/**
 * GET /usage/totals — the ALL-TIME figures the socket sends once per connection, refreshed at the end of
 * a run (`signal`, debounced) and on demand. Not fetched on mount: the socket's total_stats covers that.
 * `onTotals` replaces the lifetime figures with the server's.
 */
export function useLifetimeTotals(
  token: string | undefined,
  signal: number,
  onTotals: (data: TotalStatsEvent) => void
) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = useCallback(() => {
    if (!token) return
    setLoading(true)
    fetch(`${BACKEND_URL}/usage/totals`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async r => {
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Usage totals unavailable')
        return data as TotalStatsEvent
      })
      .then(data => { onTotals(data); setError(null) })
      .catch(err => setError(err instanceof Error ? err.message : 'Usage totals unavailable'))
      .finally(() => setLoading(false))
  }, [token, onTotals])

  useEffect(() => {
    if (signal === 0) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(refresh, SIGNAL_DEBOUNCE_MS)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [signal, refresh])

  return { refresh, loading, error }
}
