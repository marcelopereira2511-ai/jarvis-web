import { createClient, SupabaseClient } from '@supabase/supabase-js'
import * as sales from '../sales'
import * as marketing from '../marketing'
import type { FunnelCounts } from '../marketing'
import { checkSourceQuotas, getSourceQuotaStatus, type InboundSource } from '../marketing/sourceQuota'
import { quotaBlockedFunnel, type FunnelBySource } from '../marketing/funnel'
import { PipelineError } from './errors'
import { assertOutboundAllowed } from './outboundFlag'

// Etapa 1c: async run tracking + the lock over sales.runSalesPipeline/marketing.fetchAndMatch.
// This module owns pipeline_runs entirely — sales/index.ts and marketing/index.ts have no idea
// it exists; they only ever see the runId/shouldCancel they're handed (see commits 3-4).

const RUNS_TABLE = 'pipeline_runs'
const UNIQUE_VIOLATION = '23505' // Postgres error code for the partial unique index
// A missing table: Postgres says 42P01; PostgREST (Supabase's API) answers PGRST205 when the
// table isn't in its schema cache — which is what a never-applied migration looks like.
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205'])
export const MIGRATION_MISSING_MESSAGE =
  'pipeline_runs table is missing: apply migrations 20260930000001 and 20260930000002'

function isMissingTable(error: { code?: string } | null): boolean {
  return !!error?.code && MISSING_TABLE_CODES.has(error.code)
}

export type RunMode = 'outbound' | 'inbound'
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface RunRow {
  id: string
  mode: RunMode
  status: RunStatus
  triggered_by: string | null
  started_at: string
  finished_at: string | null
  cancel_requested_at: string | null
  params: Record<string, unknown> | null
  summary: Record<string, unknown> | null
  error: string | null
}

export interface StartRunInput {
  mode: RunMode
  keywords?: string[]
  categories?: string[]
  triggeredBy?: string | null
}

export interface StartRunResult {
  run_id: string
  mode: RunMode
  status: 'running'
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

// In-memory per-run cancel flags — same Node process handles both the run and any
// POST .../cancel request for it, so a DB round-trip on every loop iteration (sales/marketing's
// shouldCancel?.() checks) isn't needed. cancel_requested_at in the row is for visibility
// (GET /pipeline/runs/:id) and to survive a lookup after the run itself has finished; the flag
// here is what actually stops the loop.
const cancelFlags = new Map<string, boolean>()

function shouldCancelFor(runId: string): () => boolean {
  return () => cancelFlags.get(runId) === true
}

/** One run by id, or null. */
export async function getRun(id: string): Promise<RunRow | null> {
  const { data, error } = await getSupabaseClient().from(RUNS_TABLE).select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(`[Pipeline] Failed to read run "${id}": ${error.message}`)
  return (data as RunRow | null) ?? null
}

/** Every run, newest first — GET /pipeline/runs (no pagination yet; volumes are low). */
export async function listRuns(): Promise<RunRow[]> {
  const { data, error } = await getSupabaseClient().from(RUNS_TABLE).select('*').order('started_at', { ascending: false })
  if (error) throw new Error(`[Pipeline] Failed to list runs: ${error.message}`)
  return (data ?? []) as RunRow[]
}

export type RunSummary = Record<string, unknown> & { cancelled?: true }

/** Funnel entries for the sources skipped before the run started for lack of quota. */
function blockedSourcesFunnel(blocked: InboundSource[]): FunnelBySource {
  return Object.fromEntries(blocked.map(source => [source, quotaBlockedFunnel()]))
}

/**
 * The actual pipeline work. Always updates the row to a terminal status
 * (completed/cancelled/failed) exactly once, and always drops the in-memory cancel flag
 * afterward regardless of outcome. Resolves with the pipeline's own summary on success (read
 * by startRunAndWait — voice/chat's synchronous "X seeded, Y qualified" report); rethrows on
 * failure so startRunAndWait's caller can report that too. startRun (the HTTP-facing,
 * fire-and-forget path) attaches its own .catch() and never awaits this promise.
 */
async function executeRun(runId: string, input: StartRunInput, plan: QuotaPlan): Promise<RunSummary> {
  const shouldCancel = shouldCancelFor(runId)
  // Container, not a `let funnel` reassigned inside the callback below — TypeScript would
  // narrow a bare `let` to its declaration-time type (undefined) outside the closure that
  // actually assigns it. onFunnel only ever fires for the marketing branch (sales has no
  // funnel), so this stays undefined for every outbound run.
  const funnelRef: { current?: FunnelCounts; bySource?: FunnelBySource } = {}
  try {
    const summary = (
      input.mode === 'outbound'
        ? await sales.runSalesPipeline({ runId, shouldCancel })
        : await marketing.fetchAndMatch({
            platforms: plan.sources,
            keywords: input.keywords,
            categories: input.categories,
            runId,
            shouldCancel,
            onFunnel: (f, bySource) => { funnelRef.current = f; funnelRef.bySource = bySource },
          })
    ) as unknown as RunSummary

    // Funnel is merged only into what's persisted to pipeline_runs.summary — never into the
    // function's own return value, which callers (startRunAndWait's voice/chat reporting)
    // keep reading exactly as before this commit.
    const storedSummary = {
      ...summary,
      ...(funnelRef.current ? { funnel: funnelRef.current } : {}),
      ...(funnelRef.bySource || plan.blocked.length > 0
        ? { funnel_by_source: { ...funnelRef.bySource, ...blockedSourcesFunnel(plan.blocked) } }
        : {}),
    }

    const status: RunStatus = summary.cancelled ? 'cancelled' : 'completed'
    const { error } = await getSupabaseClient()
      .from(RUNS_TABLE)
      .update({ status, finished_at: new Date().toISOString(), summary: storedSummary })
      .eq('id', runId)
    if (error) console.error(`[Pipeline] Failed to record completion of run "${runId}":`, error.message)
    return summary
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[Pipeline] Run "${runId}" (${input.mode}) failed:`, message)
    const { error } = await getSupabaseClient()
      .from(RUNS_TABLE)
      .update({ status: 'failed', finished_at: new Date().toISOString(), error: message })
      .eq('id', runId)
    if (error) console.error(`[Pipeline] Failed to record failure of run "${runId}":`, error.message)
    throw err
  } finally {
    cancelFlags.delete(runId)
  }
}

/**
 * Acquires the lock (one 'running' row per mode, enforced by pipeline_runs_one_running_per_mode)
 * via a plain INSERT — the unique index itself does the conflict detection, so a second
 * acquisition for the same mode while one is already running never reaches sales/marketing at
 * all: the INSERT fails, reported as 409 RUN_IN_PROGRESS with the in-progress run's own id
 * attached. Shared by startRun (fire-and-forget) and startRunAndWait (voice/chat) — both go
 * through the exact same lock, so a voice command and a dashboard click can never double-run.
 */
async function acquireLock(input: StartRunInput): Promise<string> {
  const { data, error } = await getSupabaseClient()
    .from(RUNS_TABLE)
    .insert({
      mode: input.mode,
      status: 'running',
      triggered_by: input.triggeredBy ?? null,
      params: { keywords: input.keywords ?? null, categories: input.categories ?? null },
    })
    .select('id')
    .single()

  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      const running = await getSupabaseClient().from(RUNS_TABLE).select('id').eq('mode', input.mode).eq('status', 'running').maybeSingle()
      throw new PipelineError(409, 'RUN_IN_PROGRESS', `A ${input.mode} run is already in progress`, {
        run_id: (running.data as { id: string } | null)?.id ?? null,
      })
    }
    if (isMissingTable(error)) throw new PipelineError(503, 'MIGRATION_MISSING', MIGRATION_MISSING_MESSAGE)
    throw new Error(`[Pipeline] Failed to start ${input.mode} run: ${error.message}`)
  }

  const runId = (data as { id: string }).id
  cancelFlags.set(runId, false)
  return runId
}

/** Inbound sources every inbound run fetches from, in this order (there is no per-run source choice).
 *  Himalayas and Jobicy search with their own fixed roles / geo, so a run's categories or keywords
 *  only drive Remotive. A source with no quota left is skipped for that run (see checkInboundQuota). */
const INBOUND_SOURCES: InboundSource[] = ['remotive', 'himalayas', 'jobicy']

/** Which sources a run will fetch from and which it skipped for lack of quota. */
interface QuotaPlan {
  sources: InboundSource[]
  blocked: InboundSource[]
}

const NO_QUOTA_PLAN: QuotaPlan = { sources: [], blocked: [] }

/** Remotive keeps reading its quota through its own adapter (it owns that row's logic); every
 *  other source uses the shared per-source reader. */
function readSourceQuota(source: InboundSource): ReturnType<typeof getSourceQuotaStatus> {
  return source === 'remotive' ? marketing.adapters.getQuotaStatus() : getSourceQuotaStatus(source)
}

/**
 * Per-source quota gate for an inbound run, evaluated before the lock (so nothing is inserted
 * into pipeline_runs when the run cannot start). A source with no quota left is skipped and
 * reported back as blocked — executeRun records it in funnel_by_source as quota_blocked — while
 * the others still run. Only when EVERY source is blocked is the run refused with 429
 * QUOTA_EXCEEDED, so a "completed" run with 0 jobs and no explanation is never produced.
 * Fail-closed per source: a quota row that cannot be read counts as blocked.
 *
 * Deliberately NOT a cooldown between runs — only each source's own request-count quota.
 */
async function checkInboundQuota(mode: RunMode): Promise<QuotaPlan> {
  if (mode !== 'inbound') return NO_QUOTA_PLAN
  const statuses = await checkSourceQuotas(INBOUND_SOURCES, readSourceQuota)
  const sources = statuses.filter(s => !s.blocked).map(s => s.source)
  if (sources.length > 0) return { sources, blocked: statuses.filter(s => s.blocked).map(s => s.source) }

  const [first] = statuses
  throw new PipelineError(
    429,
    'QUOTA_EXCEEDED',
    statuses.length === 1
      ? 'Remotive daily request quota is exhausted — no inbound run started'
      : 'Every inbound source is over its request quota — no inbound run started',
    {
      quota_used: first.used,
      quota_limit: first.limit,
      resets_at: first.resets_at,
      sources: statuses.map(({ source, used, limit, resets_at }) => ({ source, used, limit, resets_at })),
    }
  )
}

/**
 * Starts a run in the background — the caller gets back a run_id immediately (202-shaped),
 * never waiting for the pipeline itself to finish. Used by POST /pipeline/run.
 */
export async function startRun(input: StartRunInput): Promise<StartRunResult> {
  assertOutboundAllowed(input.mode)
  const plan = await checkInboundQuota(input.mode)
  const runId = await acquireLock(input)

  executeRun(runId, input, plan).catch(err => {
    // executeRun() already catches and records every failure it can attribute to the run
    // itself (and rethrows so startRunAndWait's caller can see it) — this is only a
    // last-resort net for the fire-and-forget path here, which has no caller left to report to.
    console.error(`[Pipeline] Run "${runId}" (${input.mode}) crashed outside its own error handling:`, err instanceof Error ? err.message : err)
  })

  return { run_id: runId, mode: input.mode, status: 'running' }
}

/**
 * Same lock as startRun, but awaits the pipeline to completion and returns its summary —
 * for voice/chat (etapa 1c commit 7), which reports final counts synchronously today and keeps
 * doing so; only the concurrency protection is new; a lock conflict here still throws
 * PipelineError(409, 'RUN_IN_PROGRESS', ...) for the caller to turn into a friendly message.
 * Same quota pre-check as startRun (see checkInboundQuota) — a 429 QUOTA_EXCEEDED here too,
 * before the lock, rather than a synchronous "0 fetched" report.
 */
export async function startRunAndWait(input: StartRunInput): Promise<{ run_id: string; summary: RunSummary }> {
  assertOutboundAllowed(input.mode)
  const plan = await checkInboundQuota(input.mode)
  const runId = await acquireLock(input)
  const summary = await executeRun(runId, input, plan)
  return { run_id: runId, summary }
}

/**
 * Requests cancellation of a running run: sets the in-memory flag sales/marketing's
 * shouldCancel?.() reads (takes effect at the next loop checkpoint — see commits 3-4) and
 * records cancel_requested_at for visibility. Never itself marks the row 'cancelled' —
 * executeRun() does that once the pipeline actually stops and reports back.
 */
export async function requestCancel(id: string): Promise<void> {
  const run = await getRun(id)
  if (!run) throw new PipelineError(404, 'NOT_FOUND', `No run found with id "${id}"`)
  if (run.status !== 'running') {
    throw new PipelineError(409, 'NOT_RUNNING', `Run "${id}" is not running (status is "${run.status}")`)
  }

  cancelFlags.set(id, true)
  const { error } = await getSupabaseClient().from(RUNS_TABLE).update({ cancel_requested_at: new Date().toISOString() }).eq('id', id)
  if (error) throw new Error(`[Pipeline] Failed to record cancel request for run "${id}": ${error.message}`)
}

/**
 * Called once at server startup (index.ts): any row still 'running' from before this process
 * started is, by definition, orphaned — the process that would ever move it to a terminal
 * status is gone. Marking it 'interrupted' frees pipeline_runs_one_running_per_mode's lock for
 * that mode, so a restart after a crash mid-run doesn't leave POST /pipeline/run permanently
 * 409ing. Never throws — a failure here shouldn't block the server from starting.
 */
export async function markInterruptedRunsOnStartup(): Promise<void> {
  try {
    const { error } = await getSupabaseClient()
      .from(RUNS_TABLE)
      .update({ status: 'interrupted', finished_at: new Date().toISOString() })
      .eq('status', 'running')
    if (error && isMissingTable(error)) console.error(`[Pipeline] ${MIGRATION_MISSING_MESSAGE}`)
    else if (error) console.error('[Pipeline] Failed to mark interrupted runs on startup:', error.message)
  } catch (err) {
    console.error('[Pipeline] markInterruptedRunsOnStartup threw unexpectedly:', err instanceof Error ? err.message : err)
  }
}
