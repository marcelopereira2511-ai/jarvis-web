import { useEffect, useRef, useState } from 'react'
import { BACKEND_URL } from '../lib/config'

export type UsageModelKind = 'openrouter' | 'openai' | 'audio' | 'executor'

export interface ModelDisplay {
  name: string
  kind: UsageModelKind
}

const MAX_IDS_PER_REQUEST = 50

/** Official display names for jarvis_usage.model values (GET /usage/model-names). Only ids not
 *  yet resolved are requested; the backend caches the OpenRouter catalog for 24h. */
export function useModelNames(token: string | undefined, ids: string[]): Record<string, ModelDisplay> {
  const [names, setNames] = useState<Record<string, ModelDisplay>>({})
  const requested = useRef(new Set<string>())
  const missingKey = ids.filter(id => !requested.current.has(id)).sort().join(',')

  useEffect(() => {
    if (!missingKey) return
    const missing = missingKey.split(',')
    missing.forEach(id => requested.current.add(id))
    for (let i = 0; i < missing.length; i += MAX_IDS_PER_REQUEST) {
      const chunk = missing.slice(i, i + MAX_IDS_PER_REQUEST)
      fetch(`${BACKEND_URL}/usage/model-names?ids=${encodeURIComponent(chunk.join(','))}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      })
        .then(async r => {
          if (!r.ok) throw new Error('names unavailable')
          return (await r.json()).names as Record<string, ModelDisplay>
        })
        .then(resolved => setNames(prev => ({ ...prev, ...resolved })))
        // Leave them unresolved (the raw id is shown) and allow a later retry.
        .catch(() => chunk.forEach(id => requested.current.delete(id)))
    }
  }, [missingKey, token])

  return names
}
