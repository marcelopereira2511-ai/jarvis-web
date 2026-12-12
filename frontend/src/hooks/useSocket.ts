import { useCallback, useEffect, useRef, useState } from 'react'
import { io, Socket } from 'socket.io-client'
import type { JarvisReadyEvent, RoutingDecisionEvent, UsageUpdateEvent, McpStatusEvent, TotalStatsEvent, ModelStats, EstimatedTotals, ToolCallStartEvent, ToolCallCompleteEvent, CodexSession, CodexSessionStartEvent, CodexChunkEvent, CodexSessionDoneEvent, SecurityAlertEvent, SalesPipelineStartEvent, SalesLeadProcessedEvent, SalesPipelineCompleteEvent, SalesApprovalPendingEvent, SalesEmailSentEvent, PipelineRunItemEvent } from '../types'

const MAX_FEED_ITEMS_PER_RUN = 10

const CODEX_STORAGE_KEY = 'jarvis_codex_sessions'

function loadStoredSessions(): CodexSession[] {
  try {
    const raw = localStorage.getItem(CODEX_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as CodexSession[]) : []
  } catch {
    return []
  }
}

function storeSessions(sessions: CodexSession[]): void {
  try {
    localStorage.setItem(CODEX_STORAGE_KEY, JSON.stringify(sessions))
  } catch { /* storage quota */ }
}

export interface ActiveToolCall {
  tool: string
  description?: string
  startedAt: string
}

import { BACKEND_URL } from '../lib/config'
import { isEstimatedModel } from '../lib/costTracker'

export interface SessionStats {
  totalCost: number
  totalTokens: number
  requests: number
  unpricedRequests: number
  byModel: Record<string, ModelStats>
}

export interface LifetimeStats {
  /** Measured cost only; estimated rows are in `estimated`. */
  totalCost: number
  totalTokens: number
  totalRequests: number
  unpricedRequests: number
  estimated: EstimatedTotals
  byModel: Record<string, ModelStats>
}

export type { ModelStats }

// byModel is keyed by the raw jarvis_usage.model value; the cost tracker resolves display
// names and separates executors from models (no OTHER bucket).
function addModelStats(
  byModel: Record<string, ModelStats>,
  rawModel: string,
  cost: number | null,
  tokens: number
): Record<string, ModelStats> {
  const key = rawModel || 'unknown'
  const prev = byModel[key] ?? { cost: 0, tokens: 0, requests: 0, unpriced: 0 }
  return {
    ...byModel,
    [key]: {
      cost: prev.cost + (cost ?? 0),
      tokens: prev.tokens + tokens,
      requests: prev.requests + 1,
      unpriced: prev.unpriced + (cost === null ? 1 : 0),
      ...(prev.estimated || isEstimatedModel(key) ? { estimated: true as const } : {}),
    },
  }
}

function normalizeByModel(raw: Record<string, ModelStats>): Record<string, ModelStats> {
  const result: Record<string, ModelStats> = {}
  for (const [model, stats] of Object.entries(raw ?? {})) {
    const key = model || 'unknown'
    const prev = result[key] ?? { cost: 0, tokens: 0, requests: 0, unpriced: 0 }
    result[key] = {
      cost: prev.cost + stats.cost,
      tokens: prev.tokens + stats.tokens,
      requests: prev.requests + stats.requests,
      unpriced: prev.unpriced + (stats.unpriced ?? 0),
      ...(prev.estimated || stats.estimated ? { estimated: true as const } : {}),
    }
  }
  return result
}

function resolveModelLabel(model: string): string {
  if (model.includes('claude') || model.includes('anthropic')) return 'CLAUDE SONNET'
  if (model.includes('gpt-4o-mini') || model === 'openai/gpt-4o-mini') return 'GPT-4o-mini'
  if (model.includes('o3-mini') || model.includes('codex')) return 'CODEX (o3-mini)'
  if (model.includes('manus')) return 'MANUS API'
  if (model === 'classifying') return 'ROUTING...'
  return model.toUpperCase()
}

const EMPTY_SESSION: SessionStats = { totalCost: 0, totalTokens: 0, requests: 0, unpricedRequests: 0, byModel: {} }
const NO_ESTIMATES: EstimatedTotals = { cost: 0, tokens: 0, requests: 0 }
const EMPTY_LIFETIME: LifetimeStats = { totalCost: 0, totalTokens: 0, totalRequests: 0, unpricedRequests: 0, estimated: NO_ESTIMATES, byModel: {} }

/** The server's ALL-TIME figures (socket total_stats or GET /usage/totals) as lifetime stats. */
function lifetimeFromTotals(data: TotalStatsEvent): LifetimeStats {
  return {
    totalCost: data.totalCost,
    totalTokens: data.totalTokens,
    totalRequests: data.totalRequests,
    unpricedRequests: data.unpricedRequests ?? 0,
    estimated: data.estimated ?? NO_ESTIMATES,
    byModel: normalizeByModel(data.byModel ?? {}),
  }
}

export function useSocket() {
  const socketRef = useRef<Socket | null>(null)
  const [connected, setConnected] = useState(false)
  const [lastMessage, setLastMessage] = useState<string | null>(null)
  const [routingDecisions, setRoutingDecisions] = useState<RoutingDecisionEvent[]>([])
  const [sessionStats, setSessionStats] = useState<SessionStats>(EMPTY_SESSION)
  const [lifetimeStats, setLifetimeStats] = useState<LifetimeStats>(EMPTY_LIFETIME)
  const [currentModel, setCurrentModel] = useState('CLAUDE SONNET')
  const [mcpStatus, setMcpStatus] = useState<McpStatusEvent>({ obsidian: false, n8n: false, github: false, supabase: false, manus: false, openai: false })
  const [activeToolCalls, setActiveToolCalls] = useState<ActiveToolCall[]>([])
  const [codexSessions, setCodexSessions] = useState<CodexSession[]>(loadStoredSessions)
  const [codexWorkspaceOpen, setCodexWorkspaceOpen] = useState(false)
  const [securityAlerts, setSecurityAlerts] = useState<SecurityAlertEvent[]>([])
  const [salesPipelineStatus, setSalesPipelineStatus] = useState<'idle' | 'running' | 'done'>('idle')
  const [salesPipelineResult, setSalesPipelineResult] = useState<SalesPipelineCompleteEvent | null>(null)
  const [salesConfigWarning, setSalesConfigWarning] = useState<string | null>(null)
  const [salesRecentLeads, setSalesRecentLeads] = useState<SalesLeadProcessedEvent[]>([])
  // Bumped on every event that can change the PENDING leads list (a new draft
  // ready for review, or one just leaving it via approve) — RightPanel's own
  // GET /sales/leads poll is keyed on this to know when to refetch.
  const [salesLeadsRefreshTick, setSalesLeadsRefreshTick] = useState(0)
  // Bloco 2 — the Agent Dashboard's Runs panel: a per-run_id live feed of items as they're
  // processed (marketing_opportunity_processed / sales_lead_processed). Purely supplementary —
  // run status/funnel come from GET /pipeline/runs/:id polling (usePipelineRun.ts), which is
  // authoritative; this only adds the "watch it happen" feel. Keyed by run_id, so it never
  // touches salesRecentLeads (the OLD, non-run-scoped feed RightPanel's card still reads).
  const [pipelineRunFeed, setPipelineRunFeed] = useState<Record<string, PipelineRunItemEvent[]>>({})
  // Bumped when a pipeline run starts/finishes or a lead's approval state changes — the HUD's
  // Lead Pipeline orb refetches GET /pipeline/stats on it (event-driven, never polled).
  const [pipelineStatsTick, setPipelineStatsTick] = useState(0)
  // Bumped when a pipeline run finishes or the chat finishes a tool call — the cost tracker's
  // TOOLS section refreshes on it (debounced there; the backend caches each provider 60 s).
  const [toolUsageTick, setToolUsageTick] = useState(0)
  const applyLifetimeTotals = useCallback((data: TotalStatsEvent) => setLifetimeStats(lifetimeFromTotals(data)), [])

  useEffect(() => {
    const socket = io(BACKEND_URL)
    socketRef.current = socket

    socket.on('connect', () => setConnected(true))
    socket.on('disconnect', () => setConnected(false))

    socket.on('jarvis_ready', (data: JarvisReadyEvent) => {
      setLastMessage(data.message)
    })

    socket.on('routing_decision', (data: RoutingDecisionEvent) => {
      setRoutingDecisions(prev => [data, ...prev].slice(0, 30))
      if (data.executor && data.executor !== 'classifying') {
        setCurrentModel(resolveModelLabel(data.executor))
      }
    })

    socket.on('mcp_status', (data: McpStatusEvent) => {
      setMcpStatus(data)
    })

    socket.on('total_stats', (data: TotalStatsEvent) => setLifetimeStats(lifetimeFromTotals(data)))

    socket.on('tool_call_start', (data: ToolCallStartEvent) => {
      const call: ActiveToolCall = { tool: data.tool, description: data.description, startedAt: new Date().toISOString() }
      setActiveToolCalls(prev => [call, ...prev.filter(c => c.tool !== data.tool)])
    })

    socket.on('tool_call_complete', (data: ToolCallCompleteEvent) => {
      setActiveToolCalls(prev => prev.filter(c => c.tool !== data.tool))
    })

    socket.on('codex_session_start', (data: CodexSessionStartEvent) => {
      const newSession: CodexSession = {
        id: data.sessionId,
        task: data.task,
        output: '',
        timestamp: data.timestamp,
        model: 'openai/o3-mini',
        tokens: 0,
        status: 'streaming',
      }
      setCodexSessions(prev => {
        const updated = [newSession, ...prev].slice(0, 50)
        storeSessions(updated)
        return updated
      })
      setCodexWorkspaceOpen(true)
    })

    socket.on('codex_chunk', (data: CodexChunkEvent) => {
      setCodexSessions(prev => {
        const updated = prev.map(s =>
          s.id === data.sessionId ? { ...s, output: s.output + data.chunk } : s
        )
        storeSessions(updated)
        return updated
      })
    })

    socket.on('codex_session_done', (data: CodexSessionDoneEvent) => {
      setCodexSessions(prev => {
        const updated = prev.map(s =>
          s.id === data.sessionId ? { ...s, output: data.full_text, model: data.model, tokens: data.tokens, status: 'done' as const } : s
        )
        storeSessions(updated)
        return updated
      })
    })

    socket.on('usage_update', (data: UsageUpdateEvent) => {
      const priced = data.cost_usd ?? 0
      const unpriced = data.cost_usd === null ? 1 : 0
      // STT/TTS rows are part of a voice request, not requests of their own.
      const request = data.extra || /^(whisper-|tts-)/.test(data.model) ? 0 : 1
      setSessionStats(prev => ({
        totalCost: prev.totalCost + priced,
        totalTokens: prev.totalTokens + data.tokens,
        requests: prev.requests + request,
        unpricedRequests: prev.unpricedRequests + unpriced,
        byModel: addModelStats(prev.byModel, data.model, data.cost_usd, data.tokens),
      }))
      const estimatedCall = isEstimatedModel(data.model)
      setLifetimeStats(prev => ({
        // An estimated call never enters the measured total; it is tallied apart.
        totalCost: prev.totalCost + (estimatedCall ? 0 : priced),
        totalTokens: prev.totalTokens + data.tokens,
        totalRequests: prev.totalRequests + request,
        unpricedRequests: prev.unpricedRequests + unpriced,
        estimated: estimatedCall
          ? { cost: prev.estimated.cost + priced, tokens: prev.estimated.tokens + data.tokens, requests: prev.estimated.requests + 1 }
          : prev.estimated,
        byModel: addModelStats(prev.byModel, data.model, data.cost_usd, data.tokens),
      }))
      setCurrentModel(resolveModelLabel(data.model))
    })

    socket.on('sales_pipeline_start', (data: SalesPipelineStartEvent) => {
      setSalesPipelineStatus('running')
      setSalesPipelineResult(null)
      setSalesRecentLeads([])
      setSalesConfigWarning(data.configWarning)
    })

    socket.on('sales_lead_processed', (data: SalesLeadProcessedEvent) => {
      setSalesRecentLeads(prev => [data, ...prev].slice(0, 10))
    })

    // Bloco 2 — run-scoped live feed for the new Agent Dashboard's Runs panel. A second,
    // independent handler for the same event (socket.io supports multiple listeners per event)
    // — the one above is untouched, still feeding salesRecentLeads exactly as before.
    function pushFeedItem(runId: string | undefined, item: PipelineRunItemEvent): void {
      if (!runId) return
      setPipelineRunFeed(prev => ({ ...prev, [runId]: [item, ...(prev[runId] ?? [])].slice(0, MAX_FEED_ITEMS_PER_RUN) }))
    }

    socket.on('sales_lead_processed', (data: SalesLeadProcessedEvent & { run_id?: string }) => {
      pushFeedItem(data.run_id, { run_id: data.run_id, label: data.companyName, status: data.status, score: data.score, timestamp: data.timestamp })
    })

    socket.on('marketing_opportunity_processed', (data: { title: string; status: string; score: number | null; timestamp: string; run_id?: string }) => {
      pushFeedItem(data.run_id, { run_id: data.run_id, label: data.title, status: data.status, score: data.score, timestamp: data.timestamp })
    })

    socket.on('sales_pipeline_complete', (data: SalesPipelineCompleteEvent) => {
      setSalesPipelineStatus('done')
      setSalesPipelineResult(data)
      setSalesConfigWarning(data.configWarning)
      // A lead can finish QUALIFIED with an approval_status the frontend
      // needs to see (e.g. NEEDS_MANUAL_EMAIL) without ever emitting
      // sales_approval_pending on its own — refetch here too, not just on
      // that event, so RightPanel's queue can't go stale after a run.
      setSalesLeadsRefreshTick(tick => tick + 1)
    })

    socket.on('sales_approval_pending', (_data: SalesApprovalPendingEvent) => {
      setSalesLeadsRefreshTick(tick => tick + 1)
    })

    socket.on('sales_email_sent', (_data: SalesEmailSentEvent) => {
      setSalesLeadsRefreshTick(tick => tick + 1)
    })

    // *_complete fires just before runs.ts marks the pipeline_runs row finished, so a second
    // refetch shortly after catches the final status.
    const RUN_FINISH_SETTLE_MS = 2000
    const bumpStats = () => setPipelineStatsTick(t => t + 1)
    const bumpStatsAfterFinish = () => {
      bumpStats()
      setTimeout(bumpStats, RUN_FINISH_SETTLE_MS)
    }
    socket.on('sales_pipeline_start', bumpStats)
    socket.on('marketing_pipeline_start', bumpStats)
    const bumpToolUsage = () => setToolUsageTick(t => t + 1)
    socket.on('sales_pipeline_complete', bumpStatsAfterFinish)
    socket.on('marketing_pipeline_complete', bumpStatsAfterFinish)
    socket.on('sales_pipeline_complete', bumpToolUsage)
    socket.on('marketing_pipeline_complete', bumpToolUsage)
    socket.on('tool_call_complete', bumpToolUsage)
    socket.on('sales_approval_pending', bumpStats)
    socket.on('sales_email_sent', bumpStats)

    socket.on('security_alert', (data: SecurityAlertEvent) => {
      setSecurityAlerts(prev => [data, ...prev].slice(0, 20))
      if (data.audio_b64) {
        try {
          const bytes = Uint8Array.from(atob(data.audio_b64), c => c.charCodeAt(0))
          const blob = new Blob([bytes], { type: 'audio/mpeg' })
          const url = URL.createObjectURL(blob)
          const audio = new Audio(url)
          audio.onended = () => URL.revokeObjectURL(url)
          audio.play().catch(() => URL.revokeObjectURL(url))
        } catch { /* audio playback failure is non-critical */ }
      }
    })

    return () => { socket.disconnect() }
  }, [])

  function blockIp(ip: string, hours: number | null, reason: string) {
    socketRef.current?.emit('block_ip', { ip, hours, reason })
  }

  function unblockIp(ip: string) {
    socketRef.current?.emit('unblock_ip', { ip })
  }

  return { socket: socketRef.current, connected, lastMessage, routingDecisions, sessionStats, lifetimeStats, currentModel, mcpStatus, activeToolCalls, codexSessions, codexWorkspaceOpen, setCodexWorkspaceOpen, securityAlerts, blockIp, unblockIp, salesPipelineStatus, salesPipelineResult, salesRecentLeads, salesLeadsRefreshTick, salesConfigWarning, pipelineRunFeed, pipelineStatsTick, toolUsageTick, applyLifetimeTotals }
}
