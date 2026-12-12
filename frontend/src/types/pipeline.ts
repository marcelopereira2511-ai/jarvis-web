// ─── Lead Pipeline (Portão 1+2) — /pipeline/* types ───────────────────────
// Field names/shapes mirror the backend exactly (kept in sync manually — no
// direct import path from frontend to backend):
//   backend/src/services/agents/pipeline/leadsQuery.ts (ViewRow, LeadSummary, LeadDetail)
//   backend/src/services/agents/pipeline/workState.ts (Decision, WorkQueue, LeadAction)
//   backend/src/services/agents/pipeline/runs.ts (RunRow, RunStatus)
//   backend/src/services/agents/marketing/index.ts (FunnelCounts)
//   backend/src/services/agents/profileDocuments.ts (ProfileDocument, ...)

export type LeadKind = 'outbound' | 'inbound'
export type Decision = 'ACCEPTED' | 'REVIEW' | 'REJECTED' | 'PENDING'
export type WorkQueue = 'review' | 'approve' | 'draft' | 'manual_email' | 'send' | 'send_failed' | 'submit'
export type LeadAction = 'approve' | 'reject' | 'edit' | 'promote' | 'generate' | 'mark_submitted' | 'send'
export type OpportunityTypeValue = 'outbound_pitch' | 'inbound_freelance' | 'inbound_employment'

/** One opportunities_view row + computed work state — GET /pipeline/leads's list items. */
export interface LeadSummary {
  id: string
  created_at: string
  updated_at: string
  source_type: string
  opportunity_type: OpportunityTypeValue | null
  /** For inbound this is the job title, never the company (client_name lives only on the
   *  detail's `source`, GET /pipeline/leads/:kind/:id). */
  display_name: string
  category_code: string | null
  match_status: string
  match_score: number | null
  match_priority: string | null
  hard_filter_triggered: string | null
  /** Present as an object with every key null for an unscored/hard-filtered lead — never null
   *  itself. Render whatever keys exist; do not assume a fixed dimension set or max per key. */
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
  ref: { kind: LeadKind; id: string }
  decision: Decision
  flags: string[]
  /** Set only while match_status is REVIEW: why a human has to look. */
  review_reason: string | null
  queue: WorkQueue | null
  /** Decides which action buttons render — never hardcode a matrix of which action applies to
   *  which status; always read this. */
  allowed_actions: LeadAction[]
}

export interface LeadPage {
  leads: LeadSummary[]
  page: number
  page_size: number
  total: number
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

export interface TypicalAnswer {
  question: string
  answer: string
}

export interface ApplicationPackage {
  cv_summary: string
  cover_letter: string
  typical_answers: TypicalAnswer[]
}

/** Outbound source row (sales_leads) — only the fields the UI reads. */
export interface OutboundSource {
  company_name: string
  company_website: string | null
  company_linkedin: string | null
  company_country: string
  outreach_email: string | null
  email_subject: string | null
  email_draft: string | null
  gmail_draft_id: string | null
  last_send_error: string | null
  final_email_text: string | null
}

/** Inbound source row (marketing_opportunities) — only the fields the UI reads. */
export interface InboundSource {
  platform: string
  title: string
  description_raw: string | null
  client_name: string | null
  client_country: string | null
  budget_type: string | null
  budget_amount: number | null
  budget_currency: string
  rate_min: number | null
  rate_max: number | null
  remote: boolean
  location: string | null
  proposal_draft: string | null
  application_package: ApplicationPackage | null
  submission_status: string
  submitted_at: string | null
}

export interface LeadDetail extends LeadSummary {
  promote_requires_opportunity_type: boolean
  source: OutboundSource | InboundSource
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
  /** Comma-separated WorkQueue list — any of them (Application work list). */
  queues?: string
  /** Hide decided opportunities (rejected, or approved and already sent/submitted). */
  undecided?: boolean
  /** With `undecided`: also keep anything created since this instant (last run's started_at). */
  since?: string
  page: number
  page_size: number
  sort: 'match_score' | 'created_at'
  order: 'asc' | 'desc'
}

// ─── Profile documents ("My Profile" tab) ──────────────────────────────────

export const PROFILE_DOCUMENT_TYPES = ['cv', 'profile_md', 'target_roles', 'pivot_narrative', 'offer_preferences', 'icp'] as const
export type ProfileDocumentType = (typeof PROFILE_DOCUMENT_TYPES)[number]

export interface ProfileDocument {
  content: string
  updated_at: string
  version_id: string
  length: number
}

export interface ProfileDocumentVersion {
  id: string
  updated_at: string
  length: number
}

export interface ProfileSaveResult {
  type: ProfileDocumentType
  version_id: string
  updated_at: string
  length: number
  unchanged: boolean
}

// ─── Runs (POST /pipeline/run, GET /pipeline/runs/:id) ────────────────────

export type RunMode = 'outbound' | 'inbound'
export type LaunchMode = RunMode | 'both'
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

/** Only ever present for an inbound run — mirrors marketing/index.ts's FunnelCounts. Persisted
 *  into pipeline_runs.summary.funnel; never emitted over the socket (GET /pipeline/runs/:id
 *  is the only place to read it). */
export interface FunnelCounts {
  fetched: number
  after_job_type: number
  after_category: number
  after_title: number
  new_after_dedup: number
  scored: number
  capped?: true
  deferred_count?: number
  category_mismatch?: true
  quota_blocked?: true
}

/** One source's slice of an inbound run — mirrors marketing/funnel.ts's SourceFunnel. Persisted into
 *  pipeline_runs.summary.funnel_by_source, keyed by platform ('remotive', 'himalayas', 'jobicy'). */
export interface SourceFunnel {
  fetched: number
  after_job_type: number
  after_eligibility: number
  after_filters: number
  after_dedup: number
  scored: number
  /** Postings that passed the source's target-role pre-filter and eligibility and reached scoring, per
   *  industry/keyword (`industry:<name>` / `keyword:<phrase>`). */
  prefilter_reasons?: Record<string, number>
  /** The same count before the eligibility cut. */
  prefilter_reasons_before_eligibility?: Record<string, number>
  /** Dropped as the same company+title already listed by another source. */
  dedup_cross_source?: number
  quota_blocked?: true
  capped?: true
  /** The source's fetch threw: its error code or type. Its quota stays spent; the other sources still ran. */
  failed?: string
  /** Postings of the source's response skipped as malformed. */
  skipped_malformed?: number
  /** Postings of this source that were not scored (compact; max ~150 over the whole run). */
  skipped?: SkippedEntry[]
  /** Entries left out of `skipped` to respect that ceiling. */
  skipped_omitted?: number
  /** Dropped as duplicates (cross-source or already in the database), counted in full. */
  dedup_dropped?: number
}

export type SkipReason = 'ineligible' | 'capped' | 'dedup' | 'filter'

/** Mirrors backend marketing/skipped.ts. */
export interface SkippedEntry {
  title: string
  company: string | null
  /** YYYY-MM-DD */
  date: string | null
  reason: SkipReason
  /** Pre-filter reason (`industry:<name>` / `keyword:<phrase>`) or search query of origin (`q:<query>`). */
  via?: string
}

/** Read-time only (backend/services/agents/pipeline/cost.ts) — never persisted, recomputed
 *  from jarvis_usage on every GET /pipeline/runs[/:id]. usd/calls can undercount for a few
 *  seconds after finished_at (note is present exactly then — see cost.ts's grace period). */
export interface RunCost {
  usd: number
  calls: number
  /** Calls without a price (not included in usd); present only when > 0. */
  unpriced_calls?: number
  note?: string
}

export interface RunSummary {
  total_fetched?: number
  total_matched?: number
  urgent?: number
  high?: number
  low?: number
  seeded?: number
  processed?: number
  qualified?: number
  /** Absent on runs saved before it existed (they counted REVIEW inside `rejected`). */
  review?: number
  rejected?: number
  errors?: number
  cancelled?: true
  capped?: true
  deferred_count?: number
  funnel?: FunnelCounts
  funnel_by_source?: Record<string, SourceFunnel>
  /** Every source the run tried failed; the run itself still reads `completed`. */
  all_sources_failed?: true
  cost?: RunCost
}

export interface RunRow {
  id: string
  mode: RunMode
  status: RunStatus
  triggered_by: string | null
  started_at: string
  finished_at: string | null
  cancel_requested_at: string | null
  params: Record<string, unknown> | null
  summary: RunSummary | null
  error: string | null
}

/** Every /pipeline error body shape — { error, code, details? }. */
export interface PipelineErrorBody {
  error: string
  code: string
  details?: Record<string, unknown>
}

// ─── Run-scoped WebSocket events (Bloco 2) ─────────────────────────────────
// Emitted by marketing/index.ts and sales/index.ts (safeEmit) — run_id is present whenever the
// run went through pipeline/runs.ts's lock, which today is the only way any run is ever started
// (fetchAndMatch/runSalesPipeline have exactly one real call site each, both in runs.ts), so in
// practice it is always present; still typed optional since the backend's own spread is
// conditional. Distinct event NAME count: inbound has 3 (marketing_pipeline_start/
// _opportunity_processed/_pipeline_complete); outbound has 5, not 6 — sales_email_sent and one
// of the 3 sales_approval_pending call sites (the edit/regenerate decision path) never carry
// run_id at all, since they fire from a human decision on an already-persisted lead, not from
// the run loop itself.

export interface PipelineRunItemEvent {
  run_id?: string
  label: string
  status: string
  score: number | null
  timestamp: string
}


// ─── GET /pipeline/stats (subset the HUD and lists read) ───────────────────

export interface RemotiveQuotaStatus {
  used: number
  limit: number
  /** End of the current rolling 24h window; null when nothing has been used. */
  resets_at: string | null
}

export type PipelineLastRun = Pick<RunRow, 'id' | 'mode' | 'status' | 'started_at' | 'finished_at' | 'summary' | 'error'>

export interface PipelineStatsSummary {
  work_queue: Record<WorkQueue, number> & { total: number }
  work_queue_by_kind: Record<LeadKind, number>
  remotive_quota: RemotiveQuotaStatus | null
  last_run: PipelineLastRun | null
  /** The newest run plus the other side's run when both came from one "both" launch. */
  last_runs?: PipelineLastRun[]
  /** False while the backend's OUTBOUND_ENABLED is off. */
  outbound_enabled?: boolean
}
