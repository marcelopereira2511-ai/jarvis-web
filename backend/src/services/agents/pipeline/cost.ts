import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { RunRow, RunMode } from './runs'

// Bloco 3 (Portão 4) — cost per run, read-time only, NO migration and NO new column.
//
// jarvis_usage already records the real cost of every matcher/qualifier/drafter_sales call
// (trackedClient.ts), but has no run_id (confirmed in Bloco 0's manual SQL) — and neither does
// pipeline_runs point at jarvis_usage rows. The only correlation available is time window +
// task_type: each run's own [started_at, finished_at] bracket, matched against the task_types
// its mode's pipeline actually calls Sonnet through. This is an approximate attribution, not an
// exact one — see the grace-period comment below for the one race it cannot close — and is
// computed fresh on every read (GET /pipeline/runs[/:id]) rather than persisted, so it always
// reflects whatever has actually landed in jarvis_usage by read time.

// Which task_type values each mode's pipeline calls Sonnet through, DURING the run itself —
// not the human-triggered draft/generate actions afterward (outbound's own runSalesPipeline
// calls both qualifier and drafter_sales inline for QUALIFIED leads; inbound's fetchAndMatch
// only ever calls matcher — generateProposal/generateApplicationPackage are separate, POST
// /pipeline/leads/:kind/:id/generate-triggered calls, never part of the run loop).
const TASK_TYPES_BY_MODE: Record<RunMode, string[]> = {
  outbound: ['qualifier', 'drafter_sales'],
  inbound: ['matcher'],
}

// trackedClient.ts's fetchRealCost retries for up to 15s (cumulative) after a call returns
// before falling back to the price-table estimate — and jarvis_usage.timestamp is stamped at
// INSERT time (after that wait), not at call time. A run's very last call can therefore still
// be missing from this sum for a few seconds after finished_at. 20s is a safety margin over the
// 15s worst case. This cannot fully close one race: a NEW run of the SAME mode starting within
// that 20s window would have its own early calls double-counted into the previous run's window
// too — narrow (back-to-back same-mode runs within 20s) and worth knowing about, not worth a
// migration to close.
const COST_SETTLE_GRACE_MS = 20_000

export interface RunCostSummary {
  /** Priced calls only. */
  usd: number
  calls: number
  /** Calls recorded without a price (cost_usd null); present only when > 0. */
  unpriced_calls?: number
  /** Present only while the run is still inside the settling window — the figure above may
   *  still be missing its most recent call(s)' real cost. */
  note?: string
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

/**
 * Best-effort cost aggregate for one run, or null when it can't be computed (e.g. jarvis_usage
 * unreachable) — callers must treat null as "unknown", never as "zero cost", and must not let a
 * failure here break the run-status response itself (jarvis_usage is an unrelated table).
 */
export async function computeRunCost(run: RunRow): Promise<RunCostSummary | null> {
  const taskTypes = TASK_TYPES_BY_MODE[run.mode]
  if (!taskTypes || taskTypes.length === 0) return null

  const startedAt = new Date(run.started_at)
  const finishedAt = run.finished_at ? new Date(run.finished_at) : null
  const settling = finishedAt !== null && Date.now() - finishedAt.getTime() < COST_SETTLE_GRACE_MS
  const upperBound = finishedAt ? new Date(finishedAt.getTime() + COST_SETTLE_GRACE_MS) : new Date()

  try {
    const { data, error } = await getSupabaseClient()
      .from('jarvis_usage')
      .select('cost_usd')
      .in('task_type', taskTypes)
      .gte('timestamp', startedAt.toISOString())
      .lte('timestamp', upperBound.toISOString())

    if (error) throw new Error(error.message)

    const rows = (data ?? []) as { cost_usd: number | null }[]
    // usd covers priced calls only; calls without a price are counted, never valued at 0.
    const usd = rows.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0)
    const unpriced = rows.filter(row => row.cost_usd === null).length

    return {
      usd,
      calls: rows.length,
      ...(unpriced > 0 ? { unpriced_calls: unpriced } : {}),
      ...(settling
        ? { note: 'Cost may still be incomplete — real cost for the most recent call(s) can take up to ~15s to be recorded. Refresh shortly for the final figure.' }
        : {}),
    }
  } catch (err) {
    console.warn(`[Pipeline] computeRunCost failed for run "${run.id}":`, err instanceof Error ? err.message : err)
    return null
  }
}
