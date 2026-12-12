import { useEffect, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { ModelCatalog } from '../types'

/** GET /models/catalog once per page load — the backend caches each catalog for 24h, so
 *  opening a dropdown never triggers a request. null lists mean "unavailable": AUTO stays.
 *  `enabled` false (the session is still loading, or there is none) sends nothing: a request without
 *  a token would only come back 401. */
export function useModelCatalog(token: string | undefined, enabled = true): { catalog: ModelCatalog | null; error: string | null } {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    fetch(`${BACKEND_URL}/models/catalog`, { headers: token ? { Authorization: `Bearer ${token}` } : undefined })
      .then(async r => {
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Model catalog unavailable')
        return data as ModelCatalog
      })
      .then(data => { setCatalog(data); setError(null) })
      .catch(err => setError(err instanceof Error ? err.message : 'Model catalog unavailable'))
  }, [token, enabled])

  return { catalog, error }
}
