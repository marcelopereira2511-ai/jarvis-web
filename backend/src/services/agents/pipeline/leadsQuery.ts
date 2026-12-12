import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { getById as getOutboundById, type LeadRow } from '../sales/tracker'
import { getById as getInboundById, type OpportunityRow } from '../marketing/tracker'
import { PipelineError } from './errors'
import { listActions, type ActionRecord } from './audit'
import {
  INBOUND_STATE_COLUMNS,
  MATCH_STATUSES_BY_DECISION,
  OUTBOUND_STATE_COLUMNS,
  allowedActions,
  decisionOf,
  flagsOf,
  kindOfSourceType,
  promoteRequiresOpportunityType,
  queueOf,
  reviewReasonOf,
  type Decision,
  type InboundState,
  type LeadAction,
  type LeadKind,
  type OutboundState,
  type SourceState,
  type WorkQueue,
} from './workState'

// Read side of the unified /pipeline API: lists come from opportunities_view (one shape for
// both sides), detail and work state come from the source tables. Writes never go through
// the view — it's a UNION, read-only by nature.

const VIEW = 'opportunities_view'
const OUTBOUND_TABLE = 'sales_leads'
const INBOUND_TABLE = 'marketing_opportunities'

/** One opportunities_view row (see migration 20260927000001 for the column list). */
export interface ViewRow {
  id: string
  created_at: string
  updated_at: string
  source_type: string
  opportunity_type: string | null
  display_name: string
  category_code: string | null
  match_status: string
  match_score: number | null
  match_priority: string | null
  hard_filter_triggered: string | null
  score_breakdown: Record<string, number | null> | null
  match_summary: string | null
  fit_rationale: string | null
  red_flags: string[] | null
  draft_content: string | null
  submission_channel: string | null
  approval_status: string
  approved_at: string | null
  sent_at: string | null
  raw_status: string | null
  normalized_status: string
  replied_at: string | null
  follow_up_sent_at: string | null
  budget_amount: number | null
  original_url: string | null
  notes: string | null
}

export interface LeadSummary extends ViewRow {
  ref: { kind: LeadKind; id: string }
  decision: Decision
  flags: string[]
  /** Set only while match_status is REVIEW: why a human has to look ("site not confirmed", ...). */
  review_reason: string | null
  queue: WorkQueue | null
  allowed_actions: LeadAction[]
}

export interface LeadDetail extends LeadSummary {
  promote_requires_opportunity_type: boolean
  /** The full source-table row (sales_leads or marketing_opportunities). */
  source: LeadRow | OpportunityRow
  /** opportunity_actions history, newest first. */
  history: ActionRecord[]
}

export interface LeadFilters {
  kind?: LeadKind
  source_type?: string
  opportunity_type?: string
  normalized_status?: string
  match_status?: string
  approval_status?: string
  decision?: Decision
  queue?: WorkQueue
  /** Any of these queues (the Application work list). Combines with `queue` as an intersection. */
  queues?: WorkQueue[]
  /** Hide decided opportunities (see UNDECIDED_FILTER). */
  undecided?: boolean
  /** With `undecided`: also keep anything created at/after this instant (a run's started_at). */
  since?: string
  page: number
  page_size: number
  sort: 'match_score' | 'created_at'
  order: 'asc' | 'desc'
}

export interface LeadPage {
  leads: LeadSummary[]
  page: number
  page_size: number
  total: number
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

function sourceTypePattern(kind: LeadKind): string {
  return `${kind}_%`
}

/** Work state of every opportunity on both sides (small, state-only columns) — what the
 *  queue filter and the stats work_queue are computed from. */
export async function loadAllStates(): Promise<SourceState[]> {
  const client = getSupabaseClient()
  const [outbound, inbound] = await Promise.all([
    client.from(OUTBOUND_TABLE).select(OUTBOUND_STATE_COLUMNS),
    client.from(INBOUND_TABLE).select(INBOUND_STATE_COLUMNS),
  ])
  if (outbound.error) throw new Error(`[Pipeline] Failed to read ${OUTBOUND_TABLE} state: ${outbound.error.message}`)
  if (inbound.error) throw new Error(`[Pipeline] Failed to read ${INBOUND_TABLE} state: ${inbound.error.message}`)

  return [
    ...((outbound.data ?? []) as unknown as OutboundState[]).map(row => ({ kind: 'outbound' as const, row })),
    ...((inbound.data ?? []) as unknown as InboundState[]).map(row => ({ kind: 'inbound' as const, row })),
  ]
}

async function loadStatesForRows(rows: ViewRow[]): Promise<Map<string, SourceState>> {
  const ids = { outbound: [] as string[], inbound: [] as string[] }
  for (const row of rows) {
    const kind = kindOfSourceType(row.source_type)
    if (kind) ids[kind].push(row.id)
  }

  const client = getSupabaseClient()
  const [outbound, inbound] = await Promise.all([
    ids.outbound.length > 0 ? client.from(OUTBOUND_TABLE).select(OUTBOUND_STATE_COLUMNS).in('id', ids.outbound) : null,
    ids.inbound.length > 0 ? client.from(INBOUND_TABLE).select(INBOUND_STATE_COLUMNS).in('id', ids.inbound) : null,
  ])
  if (outbound?.error) throw new Error(`[Pipeline] Failed to read ${OUTBOUND_TABLE} state: ${outbound.error.message}`)
  if (inbound?.error) throw new Error(`[Pipeline] Failed to read ${INBOUND_TABLE} state: ${inbound.error.message}`)

  const states = new Map<string, SourceState>()
  for (const row of (outbound?.data ?? []) as unknown as OutboundState[]) states.set(`outbound:${row.id}`, { kind: 'outbound', row })
  for (const row of (inbound?.data ?? []) as unknown as InboundState[]) states.set(`inbound:${row.id}`, { kind: 'inbound', row })
  return states
}

function toSummary(viewRow: ViewRow, kind: LeadKind, state: SourceState | undefined): LeadSummary {
  return {
    ...viewRow,
    ref: { kind, id: viewRow.id },
    decision: decisionOf(viewRow.match_status),
    flags: flagsOf(viewRow.red_flags, viewRow.match_summary),
    review_reason: reviewReasonOf(viewRow.match_status, viewRow.red_flags, viewRow.match_summary),
    queue: state ? queueOf(state) : null,
    allowed_actions: state ? allowedActions(state) : [],
  }
}

/**
 * "Decided" = rejected (by the scorer or by the human), or approved AND already sent/submitted
 * (normalized_status past PENDING). An APPROVED opportunity still waiting to be sent/submitted
 * is NOT decided. Nothing is deleted — decided rows are only hidden from the default lists.
 */
const UNDECIDED_FILTER =
  'and(match_status.neq.REJECTED,approval_status.neq.REJECTED,or(approval_status.neq.APPROVED,normalized_status.eq.PENDING))'

/** PostgREST .or() expression: undecided, or created at/after `since` when given. */
export function undecidedOrFilter(since?: string): string {
  if (!since) return UNDECIDED_FILTER
  // Double-quoted: an ISO timestamp contains '.' and ':', which PostgREST treats as reserved.
  return `created_at.gte."${new Date(since).toISOString()}",${UNDECIDED_FILTER}`
}

function inAnyQueue(state: SourceState, filters: LeadFilters): boolean {
  const queue = queueOf(state)
  if (filters.queue && queue !== filters.queue) return false
  if (filters.queues && (queue === null || !filters.queues.includes(queue))) return false
  return !filters.kind || state.kind === filters.kind
}

/** A page of opportunities from the view, each enriched with its work state. */
export async function listLeads(filters: LeadFilters): Promise<LeadPage> {
  const empty: LeadPage = { leads: [], page: filters.page, page_size: filters.page_size, total: 0 }

  let queueIds: string[] | null = null
  if (filters.queue || filters.queues) {
    const states = await loadAllStates()
    queueIds = states.filter(state => inAnyQueue(state, filters)).map(state => state.row.id)
    if (queueIds.length === 0) return empty
  }

  const from = (filters.page - 1) * filters.page_size
  let query = getSupabaseClient().from(VIEW).select('*', { count: 'exact' })
  if (filters.kind) query = query.like('source_type', sourceTypePattern(filters.kind))
  if (filters.source_type) query = query.eq('source_type', filters.source_type)
  if (filters.opportunity_type) query = query.eq('opportunity_type', filters.opportunity_type)
  if (filters.normalized_status) query = query.eq('normalized_status', filters.normalized_status)
  if (filters.match_status) query = query.eq('match_status', filters.match_status)
  if (filters.approval_status) query = query.eq('approval_status', filters.approval_status)
  if (filters.decision) query = query.in('match_status', MATCH_STATUSES_BY_DECISION[filters.decision])
  if (queueIds) query = query.in('id', queueIds)
  if (filters.undecided) query = query.or(undecidedOrFilter(filters.since))

  const { data, error, count } = await query
    .order(filters.sort, { ascending: filters.order === 'asc', nullsFirst: false })
    .range(from, from + filters.page_size - 1)
  if (error) throw new Error(`[Pipeline] Failed to list ${VIEW}: ${error.message}`)

  const rows = (data ?? []) as ViewRow[]
  const states = await loadStatesForRows(rows)
  const leads = rows.flatMap(row => {
    const kind = kindOfSourceType(row.source_type)
    return kind ? [toSummary(row, kind, states.get(`${kind}:${row.id}`))] : []
  })

  return { leads, page: filters.page, page_size: filters.page_size, total: count ?? 0 }
}

/** One opportunity: the view's normalized fields + the full source row + allowed actions. */
export async function getLeadDetail(kind: LeadKind, id: string): Promise<LeadDetail> {
  const source = kind === 'outbound' ? await getOutboundById(id) : await getInboundById(id)
  if (!source) throw new PipelineError(404, 'NOT_FOUND', `No ${kind} opportunity found with id "${id}"`)

  const { data, error } = await getSupabaseClient()
    .from(VIEW)
    .select('*')
    .eq('id', id)
    .like('source_type', sourceTypePattern(kind))
    .maybeSingle()
  if (error) throw new Error(`[Pipeline] Failed to read ${VIEW} for "${id}": ${error.message}`)
  if (!data) throw new Error(`[Pipeline] ${VIEW} has no row for ${kind} "${id}" although the source row exists`)

  const state: SourceState =
    kind === 'outbound' ? { kind, row: source as LeadRow } : { kind, row: source as OpportunityRow }

  return {
    ...toSummary(data as ViewRow, kind, state),
    promote_requires_opportunity_type: promoteRequiresOpportunityType(state),
    source,
    history: await listActions(kind, id),
  }
}
