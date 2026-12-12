import { useCallback, useEffect, useRef, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import { isSuperseded, pipelineRequestBudget } from '../lib/requestBudget'
import type { LeadFilters, LeadPage, LeadKind, LeadDetail } from '../types'

const DEFAULT_FILTERS: LeadFilters = { page: 1, page_size: 20, sort: 'created_at', order: 'desc' }
const EMPTY_PAGE: LeadPage = { leads: [], page: 1, page_size: 20, total: 0 }

function toQuery(filters: LeadFilters): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return params.toString()
}

let nextGroupId = 0

/** One id per hook instance: a newer request of the same instance supersedes its queued older one. */
function useRequestGroup(): string {
  const group = useRef<string>('')
  if (!group.current) group.current = `leads-hook-${nextGroupId++}`
  return group.current
}

function authHeader(token: string | undefined): HeadersInit | undefined {
  return token ? { Authorization: `Bearer ${token}` } : undefined
}

/** GET /pipeline/leads — filtered, paginated list for the Matching tab. Owns its own filters
 *  state so filter changes (except an explicit page change) reset to page 1. */
export function usePipelineLeads(token: string | undefined, initialFilters: Partial<LeadFilters> = {}) {
  const [filters, setFilters] = useState<LeadFilters>(() => ({ ...DEFAULT_FILTERS, ...initialFilters }))
  const [pageData, setPageData] = useState<LeadPage>(EMPTY_PAGE)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const group = useRequestGroup()

  const refetch = useCallback(() => {
    setLoading(true)
    setError(null)
    const url = `${BACKEND_URL}/pipeline/leads?${toQuery(filters)}`
    pipelineRequestBudget
      .request(url, async () => {
        const r = await fetch(url, { headers: authHeader(token) })
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Failed to load leads')
        return data as LeadPage
      }, group)
      .then(page => { setPageData(page); setLoading(false) })
      .catch(err => {
        if (isSuperseded(err)) return // a newer request of this hook is pending and owns `loading`
        setError(err instanceof Error ? err.message : 'Failed to load leads')
        setLoading(false)
      })
  }, [token, filters, group])

  useEffect(() => { refetch() }, [refetch])

  const updateFilters = useCallback((patch: Partial<LeadFilters>) => {
    setFilters(prev => ({ ...prev, ...patch, page: patch.page ?? 1 }))
  }, [])

  const setPage = useCallback((page: number) => {
    setFilters(prev => ({ ...prev, page }))
  }, [])

  return { filters, updateFilters, setPage, ...pageData, loading, error, refetch }
}

/** GET /pipeline/leads/:kind/:id — full detail for the Application tab's selected lead. */
export function useLeadDetail(token: string | undefined, ref: { kind: LeadKind; id: string } | null) {
  const [detail, setDetail] = useState<LeadDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const group = useRequestGroup()

  const refetch = useCallback(() => {
    if (!ref) {
      setDetail(null)
      return
    }
    setLoading(true)
    setError(null)
    const url = `${BACKEND_URL}/pipeline/leads/${ref.kind}/${ref.id}`
    pipelineRequestBudget
      .request(url, async () => {
        const r = await fetch(url, { headers: authHeader(token) })
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Failed to load lead')
        return data.lead as LeadDetail
      }, group)
      .then(lead => { setDetail(lead); setLoading(false) })
      .catch(err => {
        if (isSuperseded(err)) return
        setError(err instanceof Error ? err.message : 'Failed to load lead')
        setLoading(false)
      })
    // ref is destructured on purpose — a new object with the same kind/id must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, ref?.kind, ref?.id, group])

  useEffect(() => { refetch() }, [refetch])

  return { detail, loading, error, refetch }
}
