import { useCallback, useEffect, useRef, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { ToolUsage } from '../types'

// Socket-driven refreshes (run finished, chat tool call) are coalesced: a burst of events
// becomes one request. The backend additionally caches each provider for 60 s.
const SIGNAL_DEBOUNCE_MS = 5000

/** GET /usage/tools — on mount, on `signal` changes (debounced) and on manual refresh. */
export function useToolUsage(token: string | undefined, signal: number) {
  const [tools, setTools] = useState<ToolUsage[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    fetch(`${BACKEND_URL}/usage/tools`, { headers: token ? { Authorization: `Bearer ${token}` } : undefined })
      .then(async r => {
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Tool usage unavailable')
        return data.tools as ToolUsage[]
      })
      .then(list => { setTools(list); setError(null) })
      .catch(err => setError(err instanceof Error ? err.message : 'Tool usage unavailable'))
      .finally(() => setLoading(false))
  }, [token])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (signal === 0) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(refresh, SIGNAL_DEBOUNCE_MS)
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, [signal, refresh])

  return { tools, error, loading, refresh }
}
