import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { OpportunityType } from '../opportunityType'
import type { ApplicationPackage } from './employmentDrafter'

// Schema source of truth: Supabase table `marketing_opportunities`, created
// and verified directly by the user (GRANT service_role confirmed —
// SELECT/INSERT/UPDATE/DELETE). Not recreated here — this module only reads
// and writes it. Mirrors sales/tracker.ts's shape and conventions (Agent 2)
// since Agent 3 follows the same file-per-stage structure.
//
// Bloco 2 additions: `opportunity_type` (column already existed, unused
// until now — see 20260925000001), `score_breakdown` (jsonb, added by
// 20260927000001, holds whatever dimensions the matched type's rubric
// produced — 4 keys for freelance, 5 for employment), both written by
// index.ts's persistMatchResult. `employment_hint` on OpportunityRaw is
// NOT a DB column — it's the adapter's raw employment-type signal
// (Remotive's job_type), consumed by classifier.ts before the row is ever
// built and never persisted itself.

const OPPORTUNITIES_TABLE = 'marketing_opportunities'

// 'remotive' added for M3-A2 (its adapter is real and in use). 'upwork' and
// 'malt' are removed here — Upwork was dropped from the project entirely (see
// the pivot in the Spec's history) and Malt was never more than a placeholder
// alongside it; every fixture/test that referenced either was updated to use
// 'remotive'/'linkedin' instead before this line changed. 'remoteok' and
// 'weworkremotely' were also considered and left out — those adapters don't
// exist yet (conditional on M3-A6, which may never happen), and nothing in
// the codebase referenced either value (confirmed by search) — additive-only
// once they're actually built. Confirmed with the user before adding
// 'remotive': the real Supabase `marketing_opportunities.platform` column has
// no CHECK constraint, so this union is the only enforcement and nothing on
// the DB side needs a matching migration.
export type Platform = 'remotive' | 'himalayas' | 'jobicy' | 'linkedin' | 'manual'
export type EmploymentType = 'contract' | 'freelance' | 'full_time' | 'part_time' | 'unknown'
/** Whether a candidate living in Portugal may take the job, as far as the source's own
 *  location/timezone fields tell: 'probable' = region-level ("Europe") without Portugal
 *  confirmed, 'unknown' = the source gave nothing parseable. */
export type EligibleFromPt = 'yes' | 'probable' | 'no' | 'unknown'
export type BudgetType = 'fixed' | 'hourly' | 'unknown'

// 'PENDING' is the DB-only initial state a row is created with, before the
// matcher/scorer ever runs — same split as sales' QualificationStatusColumn
// vs QualificationStatus (qualifyLead never itself produces 'PENDING').
export type MatchOutcome = 'REJECTED' | 'MATCH' | 'REVIEW'
export type MatchStatus = 'PENDING' | MatchOutcome
export type MatchPriority = 'URGENT' | 'HIGH' | 'LOW'
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EDITED'

/** One row of `marketing_opportunities`, snake_case to match the table directly. */
export interface OpportunityRow {
  id: string
  created_at: string
  updated_at: string
  platform: Platform
  platform_job_id: string | null
  original_url: string
  title: string
  description_raw: string | null
  posted_at: string | null
  fetched_at: string
  budget_type: BudgetType | null
  budget_amount: number | null
  budget_currency: string
  rate_min: number | null
  rate_max: number | null
  remote: boolean
  location: string | null
  client_name: string | null
  client_country: string | null
  client_rating: number | null
  client_reviews_count: number | null
  opportunity_type: OpportunityType | null
  match_status: MatchStatus
  match_score: number | null
  match_priority: MatchPriority | null
  hard_filter_triggered: string | null
  score_technical: number | null
  score_commercial: number | null
  score_operational: number | null
  score_strategic: number | null
  /** Generic per-dimension breakdown, jsonb — freelance still ALSO writes the
   *  4 legacy score_* columns above (compatibility, per the migration's own
   *  comment); employment writes ONLY this, those 4 columns stay null for it
   *  since employment's 5 dimensions don't map onto them at all. */
  score_breakdown: Record<string, number> | null
  keyword_bump_matched: string[] | null
  keyword_bump_points: number
  match_summary: string | null
  fit_rationale: string | null
  red_flags: string[] | null
  proposal_draft: string | null
  /** Employment-only counterpart to proposal_draft — freelance opportunities never write this
   *  (stays null), employment ones never write proposal_draft (see index.ts's generateProposal
   *  guard). Set in one shot by index.ts's generateApplicationPackage(), never assembled field
   *  by field like the row's other columns. */
  application_package: ApplicationPackage | null
  rate_suggested: number | null
  approval_status: ApprovalStatus
  approved_at: string | null
  submitted_at: string | null
  submission_status: string
  follow_up_sent: boolean
  follow_up_sent_at: string | null
  won_at: string | null
  revenue_amount: number | null
  notes: string | null
}

/**
 * Shape the (not-yet-built) platform adapters will produce, before anything
 * is persisted. tracker.ts and deduplicator.ts both accept this — adapters
 * only need to satisfy it, not know anything about the DB row shape.
 * `keyword_bump_matched`/`keyword_bump_points` are optional: unused until
 * M3-A3, but the shape already supports them so adapters/tracker don't need
 * a breaking change when that lands.
 */
export interface OpportunityRaw {
  platform: Platform
  platform_job_id: string | null
  original_url: string
  title: string
  description_raw: string
  posted_at: Date | null
  budget: {
    type: BudgetType
    amount: number | null
    currency: string
    rate_min: number | null
    rate_max: number | null
  }
  remote: boolean
  location: string | null
  client: {
    name: string | null
    country: string | null
    rating: number | null
    reviews_count: number | null
  }
  keyword_bump_matched?: string[]
  keyword_bump_points?: number
  /** Raw employment-type signal from the source, when it has one (Remotive's
   *  job_type: 'contract' | 'freelance' | 'full_time' | 'part_time') —
   *  classifier.ts's decisive signal 1. Not persisted itself; only
   *  `opportunity_type` (the classifier's decision) is. */
  employment_hint?: string | null
  /** Set by classifier.ts before saveOpportunities() — same "decided before
   *  insert, attached to the raw shape" pattern as keyword_bump_matched/points
   *  above, so toRow() picks it up in the same insert rather than a separate
   *  updateStatus() round-trip. */
  opportunity_type?: OpportunityType
  /** Inbound v2 normalized fields — optional so existing adapters and fixtures keep compiling;
   *  the new adapters always set them. None is persisted (no migration): they feed the
   *  in-memory hard filters, dedupe and the per-source funnel. */
  employment_type?: EmploymentType
  eligible_regions?: string[]
  eligible_from_pt?: EligibleFromPt
  required_languages?: string[]
  seniority_hint?: string | null
  /** Why the posting passed the source's target-role pre-filter (`industry:<name>` / `keyword:<phrase>`); in-memory only. */
  prefilter_match?: string
  /** Credit the source's terms require us to show (name + link back to the original posting). */
  source_attribution?: { name: string; url: string | null } | null
}

export interface OpportunityStats {
  total: number
  byPlatform: Record<string, number>
  byMatchStatus: Record<string, number>
  byMatchPriority: Record<string, number>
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

function toRow(opportunity: OpportunityRaw) {
  return {
    platform: opportunity.platform,
    platform_job_id: opportunity.platform_job_id,
    original_url: opportunity.original_url,
    title: opportunity.title,
    description_raw: opportunity.description_raw,
    posted_at: opportunity.posted_at ? opportunity.posted_at.toISOString() : null,
    budget_type: opportunity.budget.type,
    budget_amount: opportunity.budget.amount,
    budget_currency: opportunity.budget.currency,
    rate_min: opportunity.budget.rate_min,
    rate_max: opportunity.budget.rate_max,
    remote: opportunity.remote,
    location: opportunity.location,
    client_name: opportunity.client.name,
    client_country: opportunity.client.country,
    client_rating: opportunity.client.rating,
    client_reviews_count: opportunity.client.reviews_count,
    keyword_bump_matched: opportunity.keyword_bump_matched ?? null,
    keyword_bump_points: opportunity.keyword_bump_points ?? 0,
    opportunity_type: opportunity.opportunity_type ?? null,
  }
}

/**
 * Inserts a batch of raw opportunities into `marketing_opportunities`. No
 * dedup here on purpose — that's deduplicator.ts's job (filterNew()), kept
 * as a separate concern so this stays a plain, predictable insert. Returns
 * the rows Postgres created (including generated id/match_status default),
 * which every later stage (scoring, drafting, approval) updates by id.
 */
export async function saveOpportunities(opportunities: OpportunityRaw[]): Promise<OpportunityRow[]> {
  if (opportunities.length === 0) return []

  const { data, error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .insert(opportunities.map(toRow))
    .select()

  if (error) throw new Error(`[Marketing] Failed to save ${opportunities.length} opportunity(ies): ${error.message}`)
  return (data ?? []) as OpportunityRow[]
}

/** A single opportunity by id, or null if it doesn't exist. */
export async function getById(id: string): Promise<OpportunityRow | null> {
  const { data, error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .select('*')
    .eq('id', id)
    .maybeSingle()

  if (error) throw new Error(`[Marketing] Failed to read opportunity "${id}": ${error.message}`)
  return (data as OpportunityRow | null) ?? null
}

/** Opportunities awaiting a human decision: matched by the scorer and not yet
 *  approved/rejected/edited. Mirrors sales/tracker.ts's listPending() shape
 *  (match_status='MATCH' + approval_status='PENDING'), highest score first. */
export async function listPending(): Promise<OpportunityRow[]> {
  const { data, error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .select('*')
    .eq('match_status', 'MATCH')
    .eq('approval_status', 'PENDING')
    .order('match_score', { ascending: false })

  if (error) throw new Error(`[Marketing] Failed to list pending opportunities: ${error.message}`)
  return (data ?? []) as OpportunityRow[]
}

/** Every opportunity in the table, regardless of status, newest first. */
export async function listAll(): Promise<OpportunityRow[]> {
  const { data, error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .select('*')
    .order('created_at', { ascending: false })

  if (error) throw new Error(`[Marketing] Failed to list all opportunities: ${error.message}`)
  return (data ?? []) as OpportunityRow[]
}

/**
 * Updates a single column on an opportunity by id, generically — unlike
 * sales/tracker.ts's updateStatus (fixed to three status enums plus an
 * extraFields bag), this pipeline's stages each fill in different individual
 * columns as they run (scores, proposal_draft, submission_status, ...), so a
 * plain per-field setter fits better than enumerating every combination.
 * `id` and `created_at` are excluded — neither should ever be reassigned
 * through this path. Always bumps `updated_at`.
 */
export async function updateStatus<K extends Exclude<keyof OpportunityRow, 'id' | 'created_at'>>(
  id: string,
  field: K,
  value: OpportunityRow[K]
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .update({ [field]: value, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) {
    throw new Error(`[Marketing] Failed to set ${String(field)}="${String(value)}" for opportunity "${id}": ${error.message}`)
  }
}

function tally(rows: Record<string, string | null>[], key: string): Record<string, number> {
  return rows.reduce<Record<string, number>>((acc, row) => {
    const value = row[key]
    if (value) acc[value] = (acc[value] ?? 0) + 1
    return acc
  }, {})
}

/** Opportunity counts grouped by platform, match_status and match_priority. */
export async function listStats(): Promise<OpportunityStats> {
  const { data, error } = await getSupabaseClient()
    .from(OPPORTUNITIES_TABLE)
    .select('platform, match_status, match_priority')

  if (error) throw new Error(`[Marketing] Failed to compute opportunity stats: ${error.message}`)
  const rows = (data ?? []) as Record<string, string | null>[]

  return {
    total: rows.length,
    byPlatform: tally(rows, 'platform'),
    byMatchStatus: tally(rows, 'match_status'),
    byMatchPriority: tally(rows, 'match_priority'),
  }
}
