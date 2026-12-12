export interface JarvisReadyEvent {
  message: string
  timestamp: string
}

export interface RoutingDecisionEvent {
  executor: string
  task_type: string
  timestamp: string
}

export interface ToolCallStartEvent {
  tool: string
  description?: string
}

export interface ToolCallCompleteEvent {
  tool: string
  progress: number
}

export interface UsageUpdateEvent {
  model: string
  tokens: number
  /** null = no known price for this model. */
  cost_usd: number | null
  /** Another model call of a request already counted (e.g. Codex before its review). */
  extra?: boolean
}

export type SystemState = 'standby' | 'listening' | 'processing' | 'responding' | 'error'

export interface McpStatusEvent {
  obsidian: boolean
  n8n: boolean
  github: boolean
  supabase: boolean
  manus: boolean
  openai: boolean
}

export interface ModelStats {
  /** Sum over priced calls only. */
  cost: number
  tokens: number
  requests: number
  /** Calls without a known price — not part of `cost`. */
  unpriced: number
  /** Present (always true) when these rows are estimates, not measured costs. */
  estimated?: true
}

/** Cost, tokens and calls of the estimated rows, kept out of the ALL-TIME cost. */
export interface EstimatedTotals {
  cost: number
  tokens: number
  requests: number
}

export interface CodexSession {
  id: string
  task: string
  output: string
  timestamp: string
  model: string
  tokens: number
  status: 'streaming' | 'done' | 'error'
}

export interface CodexSessionStartEvent {
  sessionId: string
  task: string
  timestamp: string
}

export interface CodexChunkEvent {
  sessionId: string
  chunk: string
}

export interface CodexSessionDoneEvent {
  sessionId: string
  full_text: string
  model: string
  tokens: number
}

export type StudioModel = 'sonnet' | 'codex'

export interface StudioMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  model: StudioModel
  timestamp: string
}

export interface StudioSession {
  id: string
  title: string
  messages: StudioMessage[]
  model: StudioModel
  createdAt: string
  updatedAt: string
}

export interface FileAttachment {
  name: string
  mimeType: string
  data: string
  type: 'image' | 'pdf' | 'text'
  previewUrl?: string
}

export interface TotalStatsEvent {
  totalCost: number
  totalTokens: number
  totalRequests: number
  unpricedRequests: number
  estimated?: EstimatedTotals
  byModel: Record<string, ModelStats>
}

// ─── Sales Pipeline (Agent 2) — Sessão A6 ─────────────────────────────────

export interface SalesLead {
  id: string
  created_at: string
  company_name: string
  company_website: string | null
  company_linkedin: string | null
  company_country: string
  qualification_status: string
  qualification_score: number | null
  qualification_priority: string | null
  score_operational: number | null
  score_financial: number | null
  score_access: number | null
  score_sector: number | null
  qualification_summary: string | null
  pain_hypothesis: string | null
  suggested_angle: string | null
  outreach_email: string | null
  email_subject: string | null
  email_draft: string | null
  approval_status: string
  outreach_status: string
  sent_at: string | null
  /** The text actually sent (Emails tab "Send"/"Retry") — can differ from
   *  email_draft, since the HUD sends whatever was in the textarea at click
   *  time. Null until the first successful send. */
  final_email_text: string | null
  /** Most recent direct-send failure, verbatim (e.g. "invalid_grant") — null
   *  if never failed, or cleared by the next successful send. */
  last_send_error: string | null
}

export interface SalesStats {
  total: number
  byQualificationStatus: Record<string, number>
  byApprovalStatus: Record<string, number>
  byOutreachStatus: Record<string, number>
}

export interface SalesConfig {
  sbiCodes: string[]
  city: string
  limitPerRun: number
  cadencePerWeek: number
  updatedAt: string
}

export interface SalesPipelineStartEvent {
  seeds: number
  /** Non-null when this run's seeds came from the hardcoded default because
   *  the saved Tab 4 config couldn't be read (e.g. sales_config table
   *  missing) — surfaced as a visible HUD warning rather than staying a
   *  backend-only console.warn. */
  configWarning: string | null
  timestamp: string
}

export interface SalesLeadProcessedEvent {
  leadId: string
  companyName: string
  status: 'QUALIFIED' | 'REJECTED' | 'REVIEW'
  score: number | null
  priority: string | null
  timestamp: string
}

export interface SalesPipelineCompleteEvent {
  seeded: number
  processed: number
  qualified: number
  review: number
  rejected: number
  errors: number
  configWarning: string | null
  timestamp: string
}

export interface SalesApprovalPendingEvent {
  leadId: string
  companyName: string
  score: number | null
  priority: string | null
  painHypothesis: string | null
  /** True when this lead has no resolved email address — it can't be drafted
   *  or approved until one is added manually (approval_status NEEDS_MANUAL_EMAIL). */
  needsEmail?: boolean
  timestamp: string
}

export interface SalesEmailSentEvent {
  leadId: string
  companyName: string
  gmailDraftId: string | null
  timestamp: string
}

// ─── Lead Pipeline (Portão 1+2) — /pipeline/* types ────────────────────────

export * from './pipeline'

export interface SecurityAlertEvent {
  type: 'suspicious' | 'attack' | 'brute_force' | 'scan' | 'auto_ban'
  ip: string
  details: string
  action_taken: string | null
  requires_confirmation: boolean
  suggested_action: string
  audio_b64?: string
  timestamp: string
}

// ─── GET /usage/tools (cost tracker TOOLS section) ─────────────────────────

export type ToolUsageId = 'firecrawl' | 'tavily' | 'manus' | 'openrouter' | 'remotive' | 'himalayas' | 'jobicy' | 'openai' | 'overheid'

export interface ToolUsage {
  id: ToolUsageId
  label: string
  status: 'ok' | 'unavailable' | 'info'
  reason: 'missing_key' | 'rate_limited' | 'auth_error' | 'unexpected_response' | 'error' | null
  /** Finer cause of a failed call: key rejected (401), no permission (403), network, unknown. */
  detail?: 'key_rejected' | 'no_permission' | 'network' | 'unknown' | null
  http_status?: number | null
  /** The provider's own error code (e.g. unauthenticated). */
  error_code?: string | null
  unit: 'credits' | 'usd' | 'requests' | null
  used: number | null
  limit: number | null
  remaining: number | null
  account_balance: number | null
  period: string | null
  /** Inbound sources only: end of the rolling quota window (ISO); null = quota free. */
  resets_at?: string | null
  /** Inbound sources only: "reset 17:09" / "reset amanhã 17:09" / "livre" (Lisbon time); null elsewhere. */
  reset_label?: string | null
  note: string | null
  fetched_at: string
}

// ─── GET /models/catalog (chat model selector) ─────────────────────────────

export type ModelProvider = 'openai' | 'openrouter'

export interface ModelOption {
  provider: ModelProvider
  model_id: string
  name: string
  /** USD per 1M tokens; null = price n/a. */
  input_per_m: number | null
  output_per_m: number | null
  created: number | null
  /** Input price above $5/M: shown in orange, confirmed once per session. */
  expensive: boolean
  see_all_only: boolean
  promo: string | null
}

export type OtherModelFamily = 'gemini' | 'deepseek' | 'qwen' | 'grok'

export interface ModelCatalog {
  anthropic: ModelOption[] | null
  openai: { featured: ModelOption[]; others: ModelOption[]; price_source: string } | null
  other: Record<OtherModelFamily, ModelOption[]> | null
}

/** What the chat/voice request carries for a selector choice. */
export interface ModelOverride {
  provider: ModelProvider
  model_id: string
}
