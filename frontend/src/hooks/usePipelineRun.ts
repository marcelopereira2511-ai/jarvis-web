import { useCallback, useEffect, useRef, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { LaunchMode, RunMode, RunRow, PipelineErrorBody } from '../types'

// Security monitor counts every request, localhost included (no exemption — see CLAUDE.md).
// >30 req/min triggers a "suspicious" alert (calls OpenAI TTS); this dashboard must never be
// the cause. One tracked run polled every 5s is 12 req/min; two (mode: 'both') is 24 — still
// comfortably under 30, but never lower this without re-checking that math.
const POLL_INTERVAL_MS = 5000

function authHeaders(token: string | undefined): HeadersInit {
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

/** POST /pipeline/run + GET /pipeline/runs/:id polling + POST .../cancel — the Runs panel's
 *  live state. `mode: 'both'` starts an outbound and an inbound run together (two run_ids,
 *  polled independently); either can fail to start without the other being affected. */
export function usePipelineRun(token: string | undefined, onRunFinished?: () => void) {
  const [runs, setRuns] = useState<Record<string, RunRow>>({})
  const [launching, setLaunching] = useState(false)
  const [launchError, setLaunchError] = useState<PipelineErrorBody | null>(null)
  const pollersRef = useRef<Record<string, ReturnType<typeof setInterval>>>({})
  const onRunFinishedRef = useRef(onRunFinished)
  onRunFinishedRef.current = onRunFinished

  const stopPolling = useCallback((runId: string) => {
    const timer = pollersRef.current[runId]
    if (timer) {
      clearInterval(timer)
      delete pollersRef.current[runId]
    }
  }, [])

  const pollOnce = useCallback(
    async (runId: string) => {
      try {
        const res = await fetch(`${BACKEND_URL}/pipeline/runs/${runId}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        })
        if (!res.ok) return
        const data = await res.json()
        const run = data.run as RunRow
        setRuns(prev => ({ ...prev, [runId]: run }))
        if (run.status !== 'running') {
          stopPolling(runId)
          onRunFinishedRef.current?.()
        }
      } catch {
        // transient network error — the next tick retries
      }
    },
    [token, stopPolling]
  )

  const startPolling = useCallback(
    (runId: string) => {
      if (pollersRef.current[runId]) return
      pollOnce(runId)
      pollersRef.current[runId] = setInterval(() => pollOnce(runId), POLL_INTERVAL_MS)
    },
    [pollOnce]
  )

  useEffect(() => {
    const pollers = pollersRef.current
    return () => { Object.values(pollers).forEach(clearInterval) }
  }, [])

  const launch = useCallback(
    async (mode: LaunchMode, opts?: { keywords?: string[]; categories?: string[] }) => {
      setLaunching(true)
      setLaunchError(null)
      try {
        const res = await fetch(`${BACKEND_URL}/pipeline/run`, {
          method: 'POST',
          headers: authHeaders(token),
          body: JSON.stringify({ mode, ...opts }),
        })
        const data = await res.json()
        if (!res.ok) {
          setLaunchError({ error: data.error ?? 'Failed to start run', code: data.code ?? 'UNKNOWN', details: data.details })
          return
        }
        const started = (data.runs ?? []) as { run_id: string; mode: RunMode; status: 'running' }[]
        const now = new Date().toISOString()
        setRuns(prev => {
          const next = { ...prev }
          for (const r of started) {
            next[r.run_id] = {
              id: r.run_id, mode: r.mode, status: 'running', triggered_by: null,
              started_at: now, finished_at: null, cancel_requested_at: null, params: null, summary: null, error: null,
            }
          }
          return next
        })
        for (const r of started) startPolling(r.run_id)
        // mode:'both' can partially fail (e.g. inbound 429 QUOTA_EXCEEDED while outbound starts
        // fine) — surface that partial failure too, not just a total one.
        if (data.errors?.length) {
          const first = data.errors[0] as { mode: RunMode; code: string; error: string }
          setLaunchError({ error: `${first.mode}: ${first.error}`, code: first.code })
        }
      } catch (err) {
        setLaunchError({ error: err instanceof Error ? err.message : 'Failed to start run', code: 'NETWORK' })
      } finally {
        setLaunching(false)
      }
    },
    [token, startPolling]
  )

  const cancel = useCallback(
    async (runId: string) => {
      try {
        await fetch(`${BACKEND_URL}/pipeline/runs/${runId}/cancel`, { method: 'POST', headers: authHeaders(token) })
        pollOnce(runId)
      } catch {
        // next scheduled poll tick reconciles
      }
    },
    [token, pollOnce]
  )

  return { runs, launch, launching, launchError, clearLaunchError: () => setLaunchError(null), cancel }
}
