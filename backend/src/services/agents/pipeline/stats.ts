import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { getQuotaStatus, type RemotiveQuotaStatus } from '../marketing/adapters/remotive'
import { loadAllStates } from './leadsQuery'
import { DECISIONS, WORK_QUEUES, decisionOf, queueOf, type Decision, type LeadKind, type WorkQueue } from './workState'
import type { RunRow } from './runs'
import { outboundEnabled } from './outboundFlag'

const VIEW = 'opportunities_view'
const RUNS_TABLE = 'pipeline_runs'
const NORMALIZED_STATUSES = ['PENDING', 'SUBMITTED', 'REPLIED', 'WON', 'CLOSED'] as const
const UNCLASSIFIED = 'unclassified'

export interface TypeStats {
  total: number
  by_decision: Record<Decision, number>
  by_normalized_status: Record<string, number>
  /** Of this type's REJECTED opportunities: how many never reached scoring at all
   *  (hard_filter_triggered set — a free, pre-scoring rejection) vs. how many were scored and
   *  fell below the match threshold (hard_filter_triggered null). Always sums to
   *  by_decision.REJECTED for the same type. */
  rejected_by_hard_filter: number
  rejected_by_score: number
}

/** Convenience ratio over the two inbound opportunity_types — same totals as
 *  by_type.inbound_freelance.total / by_type.inbound_employment.total, computed once so callers
 *  don't have to. Both null when there is no inbound data at all in range (never divide by 0). */
export interface OpportunityTypeMix {
  freelance_share: number | null
  employment_share: number | null
}

export interface PipelineStats {
  by_type: Record<string, TypeStats>
  inbound_type_mix: OpportunityTypeMix
  work_queue: Record<WorkQueue, number> & { total: number }
  /** Same total as work_queue.total, split by side. */
  work_queue_by_kind: Record<LeadKind, number>
  /** Null when the quota row couldn't be read — stats still answer without it. */
  remotive_quota: RemotiveQuotaStatus | null
  /** Most recent run of any mode (null when there is none or it couldn't be read). */
  last_run: LastRun | null
  /** The newest run, plus the other side's run when both started in the same "both" launch. */
  last_runs: LastRun[]
  /** False while OUTBOUND_ENABLED is off: the HUD shows Outbound as paused and stops counting it. */
  outbound_enabled: boolean
}

export type LastRun = Pick<RunRow, 'id' | 'mode' | 'status' | 'started_at' | 'finished_at' | 'summary' | 'error'>

export interface StatsRange {
  since?: string
  until?: string
}

let supabase: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

function emptyTypeStats(): TypeStats {
  return {
    total: 0,
    by_decision: Object.fromEntries(DECISIONS.map(d => [d, 0])) as Record<Decision, number>,
    by_normalized_status: Object.fromEntries(NORMALIZED_STATUSES.map(s => [s, 0])),
    rejected_by_hard_filter: 0,
    rejected_by_score: 0,
  }
}

async function countByType(range: StatsRange): Promise<Record<string, TypeStats>> {
  let query = getSupabaseClient().from(VIEW).select('opportunity_type, match_status, normalized_status, hard_filter_triggered')
  if (range.since) query = query.gte('created_at', range.since)
  if (range.until) query = query.lte('created_at', range.until)
  const { data, error } = await query
  if (error) throw new Error(`[Pipeline] Failed to read ${VIEW} for stats: ${error.message}`)

  const byType: Record<string, TypeStats> = {
    outbound_pitch: emptyTypeStats(),
    inbound_freelance: emptyTypeStats(),
    inbound_employment: emptyTypeStats(),
  }
  type Row = { opportunity_type: string | null; match_status: string; normalized_status: string; hard_filter_triggered: string | null }
  for (const row of (data ?? []) as Row[]) {
    const stats = (byType[row.opportunity_type ?? UNCLASSIFIED] ??= emptyTypeStats())
    const decision = decisionOf(row.match_status)
    stats.total++
    stats.by_decision[decision]++
    stats.by_normalized_status[row.normalized_status] = (stats.by_normalized_status[row.normalized_status] ?? 0) + 1
    if (decision === 'REJECTED') {
      if (row.hard_filter_triggered) stats.rejected_by_hard_filter++
      else stats.rejected_by_score++
    }
  }
  return byType
}

function typeMix(byType: Record<string, TypeStats>): OpportunityTypeMix {
  const freelance = byType.inbound_freelance?.total ?? 0
  const employment = byType.inbound_employment?.total ?? 0
  const sum = freelance + employment
  if (sum === 0) return { freelance_share: null, employment_share: null }
  return { freelance_share: freelance / sum, employment_share: employment / sum }
}

/** The current work queue — deliberately not date-filtered: it's what's waiting now. */
async function countWorkQueue(): Promise<Pick<PipelineStats, 'work_queue' | 'work_queue_by_kind'>> {
  const counts = Object.fromEntries(WORK_QUEUES.map(q => [q, 0])) as Record<WorkQueue, number>
  const byKind: Record<LeadKind, number> = { inbound: 0, outbound: 0 }
  let total = 0
  for (const state of await loadAllStates()) {
    const queue = queueOf(state)
    if (!queue) continue
    counts[queue]++
    byKind[state.kind]++
    total++
  }
  return { work_queue: { ...counts, total }, work_queue_by_kind: byKind }
}

async function readQuota(): Promise<RemotiveQuotaStatus | null> {
  try {
    return await getQuotaStatus()
  } catch (err) {
    console.error('[Pipeline] Remotive quota unavailable for stats:', err instanceof Error ? err.message : err)
    return null
  }
}

function isLastRun(value: unknown): value is LastRun {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.id === 'string' && typeof row.mode === 'string' && typeof row.status === 'string' && typeof row.started_at === 'string'
}

async function readLastRun(): Promise<LastRun | null> {
  try {
    const { data, error } = await getSupabaseClient()
      .from(RUNS_TABLE)
      .select('id, mode, status, started_at, finished_at, summary, error')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return isLastRun(data) ? data : null
  } catch (err) {
    console.error('[Pipeline] Last run unavailable for stats:', err instanceof Error ? err.message : err)
    return null
  }
}

// A "both" launch inserts its two runs back to back; anything further apart is a separate launch.
const SAME_LAUNCH_WINDOW_MS = 60_000

async function readLastRuns(): Promise<LastRun[]> {
  try {
    const { data, error } = await getSupabaseClient()
      .from(RUNS_TABLE)
      .select('id, mode, status, started_at, finished_at, summary, error')
      .order('started_at', { ascending: false })
      .limit(2)
    if (error) throw new Error(error.message)
    const [newest, other] = (Array.isArray(data) ? data : []).filter(isLastRun)
    if (!newest) return []
    const sameLaunch =
      other && other.mode !== newest.mode &&
      Math.abs(Date.parse(newest.started_at) - Date.parse(other.started_at)) <= SAME_LAUNCH_WINDOW_MS
    return sameLaunch ? [newest, other] : [newest]
  } catch (err) {
    console.error('[Pipeline] Last runs unavailable for stats:', err instanceof Error ? err.message : err)
    return []
  }
}

export async function getStats(range: StatsRange = {}): Promise<PipelineStats> {
  const [byType, workQueue, quota, lastRun, lastRuns] = await Promise.all([
    countByType(range), countWorkQueue(), readQuota(), readLastRun(), readLastRuns(),
  ])
  return {
    by_type: byType, inbound_type_mix: typeMix(byType), ...workQueue, remotive_quota: quota,
    last_run: lastRun, last_runs: lastRuns, outbound_enabled: outboundEnabled(),
  }
}
