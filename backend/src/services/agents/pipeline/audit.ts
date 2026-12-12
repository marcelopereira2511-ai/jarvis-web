import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { LeadAction } from './workState'

// Append-only audit trail (opportunity_actions, migration 20260929000001/2): one row per human
// action, on either side (sales_leads / marketing_opportunities). Never updated or deleted —
// history reads (getLeadDetail) just select by (source_table, opportunity_id) and order by
// created_at.

const TABLE = 'opportunity_actions'

const SOURCE_TABLE = { outbound: 'sales_leads', inbound: 'marketing_opportunities' } as const
export type SourceTable = (typeof SOURCE_TABLE)[keyof typeof SOURCE_TABLE]

export interface RecordActionInput {
  kind: 'outbound' | 'inbound'
  opportunityId: string
  action: LeadAction
  dryRun?: boolean
  actorEmail?: string | null
  fromState?: Record<string, unknown> | null
  toState?: Record<string, unknown> | null
  note?: string | null
}

export interface ActionRecord {
  id: string
  created_at: string
  action: LeadAction
  dry_run: boolean
  actor_email: string | null
  from_state: Record<string, unknown> | null
  to_state: Record<string, unknown> | null
  note: string | null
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
 * Inserts one audit row. Never throws into the caller's action flow: audit is a side effect of
 * a human decision, and a logging failure must not undo (or appear to undo) an approve/reject/
 * send that already happened — it's logged to the console instead. dry_run defaults to false so
 * every call site has to opt into marking a dry run explicitly, not the other way round.
 */
export async function recordAction(input: RecordActionInput): Promise<void> {
  const { error } = await getSupabaseClient().from(TABLE).insert({
    source_table: SOURCE_TABLE[input.kind],
    opportunity_id: input.opportunityId,
    action: input.action,
    dry_run: input.dryRun ?? false,
    actor_email: input.actorEmail ?? null,
    from_state: input.fromState ?? null,
    to_state: input.toState ?? null,
    note: input.note ?? null,
  })
  if (error) {
    console.error(
      `[Pipeline] Failed to record audit action "${input.action}" for ${input.kind} "${input.opportunityId}":`,
      error.message
    )
  }
}

/** History for GET /pipeline/leads/:kind/:id, newest first. Never throws — an unreadable audit
 *  trail shouldn't take the whole detail view down; the caller gets an empty list instead. */
export async function listActions(kind: 'outbound' | 'inbound', opportunityId: string): Promise<ActionRecord[]> {
  const { data, error } = await getSupabaseClient()
    .from(TABLE)
    .select('id, created_at, action, dry_run, actor_email, from_state, to_state, note')
    .eq('source_table', SOURCE_TABLE[kind])
    .eq('opportunity_id', opportunityId)
    .order('created_at', { ascending: false })

  if (error) {
    console.error(`[Pipeline] Failed to read audit history for ${kind} "${opportunityId}":`, error.message)
    return []
  }
  return (data ?? []) as ActionRecord[]
}
