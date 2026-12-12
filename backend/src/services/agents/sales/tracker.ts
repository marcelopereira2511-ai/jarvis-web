import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { QualificationStatus } from './qualifier'
import { normalizeWebsiteKey } from './shared'

// Schema source of truth: "Jarvis — Agent 2 Sales Pipeline Arquitectura.md"
// (Obsidian). sales_leads and sales_optouts already exist in Supabase — this
// module owns both (per that doc's "Persistência leads + opt-outs" row).

const SALES_LEADS_TABLE = 'sales_leads'
const SALES_OPTOUTS_TABLE = 'sales_optouts'

// 'PENDING' is the DB-only initial state a row is created with, before the
// qualifier ever runs — qualifyLead() itself only ever produces one of
// QualificationStatus's values.
export type QualificationStatusColumn = 'PENDING' | QualificationStatus
// 'NEEDS_MANUAL_EMAIL' is set by the pipeline itself (agents/sales/index.ts),
// never by approver.decideApproval — a QUALIFIED lead whose scrape/enrich
// stages never resolved an email address, so drafting was skipped. Distinct
// from the DB's own 'PENDING' default so it doesn't masquerade as a lead
// that's actually ready for a human's approve/reject/edit decision.
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EDITED' | 'NEEDS_MANUAL_EMAIL'
export type OutreachStatus = 'NOT_SENT' | 'SENT' | 'REPLIED' | 'NO_REPLY' | 'BOUNCED' | 'OPTOUT'

export type StatusColumn = 'qualification_status' | 'approval_status' | 'outreach_status'

/** One row of `sales_leads`, snake_case to match the table directly. */
export interface LeadRow {
  id: string
  created_at: string
  updated_at: string
  source: string
  company_name: string
  company_website: string | null
  company_linkedin: string | null
  company_location: string | null
  company_country: string
  headcount_estimate: string | null
  sector: string | null
  sector_fit_category: string | null
  kvk_number: string | null
  sbi_code: string | null
  qualification_status: QualificationStatusColumn
  qualification_score: number | null
  qualification_priority: string | null
  hard_filter_triggered: string | null
  score_operational: number | null
  score_financial: number | null
  score_access: number | null
  score_sector: number | null
  manual_process_indicators: string[] | null
  tech_stack_detected: string[] | null
  budget_confidence: string | null
  decision_maker_name: string | null
  decision_maker_title: string | null
  decision_maker_linkedin: string | null
  qualification_summary: string | null
  pain_hypothesis: string | null
  suggested_angle: string | null
  red_flags: string[] | null
  outreach_email: string | null
  email_draft: string | null
  /** The drafted email's subject line. Separate column from email_draft (the
   *  body) because sender.updateDraft/drafter.regenerate only ever touch the
   *  body — approve() (agents/sales/index.ts) needs the subject back to
   *  reconstruct the DraftedEmail approver.decideApproval expects.
   *  Requires an `email_subject text` column on sales_leads (Sessão A6) — run
   *  `ALTER TABLE sales_leads ADD COLUMN IF NOT EXISTS email_subject text;`
   *  if this errors with an unknown-column message. */
  email_subject: string | null
  gmail_draft_id: string | null
  approval_status: ApprovalStatus
  approved_at: string | null
  sent_at: string | null
  outreach_status: OutreachStatus
  replied_at: string | null
  follow_up_sent_at: string | null
  notes: string | null
  /** The text actually sent via the HUD's Emails tab (routes/sales.ts's
   *  POST /sales/leads/:id/send) — can differ from email_draft, since the
   *  HUD sends whatever is in the textarea at click time, not necessarily
   *  the original drafter.ts output. email_draft is never overwritten by a
   *  send, so the original stays available for comparison. Null until the
   *  first successful send. Requires an `final_email_text text` column on
   *  sales_leads (see markAsSent) — same additive-migration pattern as
   *  email_subject above: run
   *  `ALTER TABLE sales_leads ADD COLUMN IF NOT EXISTS final_email_text text;`
   *  if this errors with an unknown-column message. */
  final_email_text: string | null
  /** Most recent direct-send failure (routes/sales.ts's POST .../send calling
   *  markSendFailed), verbatim — e.g. "invalid_grant", a network timeout
   *  message — so the HUD can show the Marcelo the real cause instead of a
   *  generic "Send failed". Null if never failed, or cleared by the next
   *  successful send (see markAsSent). Requires an `last_send_error text`
   *  column on sales_leads:
   *  `ALTER TABLE sales_leads ADD COLUMN IF NOT EXISTS last_send_error text;`
   *  if this errors with an unknown-column message. */
  last_send_error: string | null
}

/** Fields known at seed time (Etapa 1) — everything else is filled in as the
 *  lead moves through later stages, via updateStatus's extraFields. */
export interface NewLeadInput {
  source: string
  companyName: string
  companyWebsite?: string | null
  companyLinkedin?: string | null
  companyLocation?: string | null
  companyCountry?: string
  headcountEstimate?: string | null
  sector?: string | null
  sectorFitCategory?: string | null
  kvkNumber?: string | null
  sbiCode?: string | null
}

export interface LeadStats {
  total: number
  byQualificationStatus: Record<string, number>
  byApprovalStatus: Record<string, number>
  byOutreachStatus: Record<string, number>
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

/** Canonical `https://<hostname>` form (protocol/www/path/trailing-slash
 *  stripped) — always stored in company_website so two differently-formatted
 *  mentions of the same site ("https://www.foo.nl/", "foo.nl") always compare
 *  equal, in this batch and against every future one. Still a valid absolute
 *  URL (unlike a bare hostname), so the frontend's `<a href={company_website}>`
 *  keeps working. */
function canonicalWebsite(website: string): string {
  return `https://${normalizeWebsiteKey(website)}`
}

function toRow(lead: NewLeadInput) {
  return {
    source: lead.source,
    company_name: lead.companyName,
    company_website: lead.companyWebsite ? canonicalWebsite(lead.companyWebsite) : null,
    company_linkedin: lead.companyLinkedin ?? null,
    company_location: lead.companyLocation ?? null,
    company_country: lead.companyCountry ?? 'NL',
    headcount_estimate: lead.headcountEstimate ?? null,
    sector: lead.sector ?? null,
    sector_fit_category: lead.sectorFitCategory ?? null,
    kvk_number: lead.kvkNumber ?? null,
    sbi_code: lead.sbiCode ?? null,
  }
}

/**
 * Inserts a batch of newly seeded companies into `sales_leads` (Etapa 1),
 * skipping any lead whose `company_website` already has a row — either
 * already in the DB (an earlier pipeline run, or an earlier SeedQuery within
 * this same run) or repeated within this very batch (fetchCompaniesBySbi
 * returning the same company twice, e.g. matched by more than one SBI code).
 * Two websites are compared by their normalized key (protocol/www/trailing
 * slash stripped — see normalizeWebsiteKey) rather than string equality, so
 * "https://foo.nl", "http://www.foo.nl/" and "foo.nl" are recognized as the
 * same company instead of slipping past the check as distinct rows. A lead
 * with no company_website has nothing to dedupe against and is always
 * inserted. Returns only the rows actually inserted, including the id
 * Postgres generated for each — every later stage (scrape, enrich, qualify,
 * draft, approve) updates one of these rows by that id rather than creating
 * a new one.
 */
/**
 * Leads WITHOUT a company_website used to be inserted unconditionally (never deduplicated).
 * For those only, kvk_number is the dedup key: repeats within the batch and numbers already
 * in sales_leads are dropped. Leads with a website keep the website-only rule above; leads
 * with neither are still always inserted.
 */
async function dropKvkDuplicatesWithoutWebsite(leads: NewLeadInput[]): Promise<NewLeadInput[]> {
  const seenKvk = new Set<string>()
  const batchDeduped = leads.filter(lead => {
    const kvk = lead.companyWebsite ? null : lead.kvkNumber?.trim()
    if (!kvk) return true
    if (seenKvk.has(kvk)) return false
    seenKvk.add(kvk)
    return true
  })
  if (seenKvk.size === 0) return batchDeduped

  const { data, error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .select('kvk_number')
    .in('kvk_number', [...seenKvk])
  if (error) throw new Error(`[Sales] Failed to check for existing leads by kvk_number: ${error.message}`)

  const existingKvk = new Set(
    ((data as { kvk_number: string | null }[] | null) ?? []).map(row => row.kvk_number?.trim()).filter((k): k is string => Boolean(k))
  )
  const kept = batchDeduped.filter(lead => lead.companyWebsite || !lead.kvkNumber?.trim() || !existingKvk.has(lead.kvkNumber.trim()))
  const skipped = leads.length - kept.length
  if (skipped > 0) {
    console.log(`[Sales] Skipped ${skipped} duplicate lead(s) without a website (matched by kvk_number)`)
  }
  return kept
}

export async function saveLeads(leads: NewLeadInput[]): Promise<LeadRow[]> {
  const seenKeys = new Set<string>()
  const deduped = leads.filter(lead => {
    if (!lead.companyWebsite) return true
    const key = normalizeWebsiteKey(lead.companyWebsite)
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    return true
  })

  let existingKeys = new Set<string>()
  if (seenKeys.size > 0) {
    // company_website is stored in canonical `https://<hostname>` form (see
    // toRow/canonicalWebsite), so querying by that same canonical form keeps
    // this an indexed .in() lookup rather than a full-table scan.
    const { data, error } = await getSupabaseClient()
      .from(SALES_LEADS_TABLE)
      .select('company_website')
      .in('company_website', [...seenKeys].map(key => `https://${key}`))

    if (error) throw new Error(`[Sales] Failed to check for existing leads: ${error.message}`)
    existingKeys = new Set(
      (data as { company_website: string | null }[] | null ?? [])
        .map(row => row.company_website)
        .filter((w): w is string => Boolean(w))
        .map(normalizeWebsiteKey)
    )
  }

  const websiteChecked = deduped.filter(
    lead => !lead.companyWebsite || !existingKeys.has(normalizeWebsiteKey(lead.companyWebsite))
  )
  const skipped = leads.length - websiteChecked.length
  if (skipped > 0) {
    console.log(`[Sales] Skipped ${skipped} duplicate lead(s) (matched by company_website already in sales_leads)`)
  }

  const toInsert = await dropKvkDuplicatesWithoutWebsite(websiteChecked)
  if (toInsert.length === 0) return []

  const { data, error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .insert(toInsert.map(toRow))
    .select()

  if (error) throw new Error(`[Sales] Failed to save ${toInsert.length} lead(s): ${error.message}`)
  return (data ?? []) as LeadRow[]
}

/**
 * Updates one status column on a lead, type-checked per column (a
 * qualification_status update can't accidentally be handed an approval_status
 * value, etc.). `extraFields` merges in any other columns that change
 * alongside the status (e.g. `approved_at`, `gmail_draft_id`) in the same
 * write. Always bumps `updated_at`.
 */
export async function updateStatus(
  id: string,
  column: 'qualification_status',
  value: QualificationStatusColumn,
  extraFields?: Partial<LeadRow>
): Promise<void>
export async function updateStatus(
  id: string,
  column: 'approval_status',
  value: ApprovalStatus,
  extraFields?: Partial<LeadRow>
): Promise<void>
export async function updateStatus(
  id: string,
  column: 'outreach_status',
  value: OutreachStatus,
  extraFields?: Partial<LeadRow>
): Promise<void>
export async function updateStatus(
  id: string,
  column: StatusColumn,
  value: string,
  extraFields: Partial<LeadRow> = {}
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .update({ [column]: value, ...extraFields, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) {
    throw new Error(`[Sales] Failed to set ${column}="${value}" for lead "${id}": ${error.message}`)
  }
}

/** Leads surfaced in the HUD's "Awaiting Approval" queue: qualified, and
 *  either drafted and awaiting a human decision (PENDING) or qualified with
 *  no email resolved yet (NEEDS_MANUAL_EMAIL) — the HUD renders the two
 *  differently, but both need the human to see the lead exists. */
export async function listPending(): Promise<LeadRow[]> {
  const { data, error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .select('*')
    .eq('qualification_status', 'QUALIFIED')
    .in('approval_status', ['PENDING', 'NEEDS_MANUAL_EMAIL'])
    .order('qualification_score', { ascending: false })

  if (error) throw new Error(`[Sales] Failed to list pending leads: ${error.message}`)
  return (data ?? []) as LeadRow[]
}

/** Every lead in `sales_leads`, regardless of status — the Agent Dashboard's
 *  Pipeline tab (all leads, client-side filterable) vs listPending()'s
 *  narrower "needs a human decision now" queue. */
export async function listAll(): Promise<LeadRow[]> {
  const { data, error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .select('*')
    .order('created_at', { ascending: false })

  if (error) throw new Error(`[Sales] Failed to list all leads: ${error.message}`)
  return (data ?? []) as LeadRow[]
}

/** A single lead by id, or null if it doesn't exist. */
export async function getById(id: string): Promise<LeadRow | null> {
  const { data, error } = await getSupabaseClient().from(SALES_LEADS_TABLE).select('*').eq('id', id).maybeSingle()

  if (error) throw new Error(`[Sales] Failed to read lead "${id}": ${error.message}`)
  return (data as LeadRow | null) ?? null
}

function tally(rows: Record<string, string>[], key: string): Record<string, number> {
  return rows.reduce<Record<string, number>>((acc, row) => {
    const value = row[key]
    if (value) acc[value] = (acc[value] ?? 0) + 1
    return acc
  }, {})
}

/** Lead counts grouped by each of the three status dimensions. */
export async function listStats(): Promise<LeadStats> {
  const { data, error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .select('qualification_status, approval_status, outreach_status')

  if (error) throw new Error(`[Sales] Failed to compute lead stats: ${error.message}`)
  const rows = (data ?? []) as Record<string, string>[]

  return {
    total: rows.length,
    byQualificationStatus: tally(rows, 'qualification_status'),
    byApprovalStatus: tally(rows, 'approval_status'),
    byOutreachStatus: tally(rows, 'outreach_status'),
  }
}

/**
 * Records a successful direct send (sender.sendEmailDirect via routes/sales.ts's
 * POST /sales/leads/:id/send) — persists the text actually sent separately
 * from the original email_draft (which is left untouched, see LeadRow's
 * final_email_text doc), moves outreach_status to 'SENT' (this is what makes
 * the Overview tab's emails_sent/response_rate stop being permanently 0 —
 * both are already derived from outreach_status there), and clears any
 * previous last_send_error since this attempt succeeded.
 *
 * Also clears gmail_draft_id: a direct send supersedes whatever draft
 * approve() created earlier for this lead (routes/sales.ts separately deletes
 * that draft in Gmail itself, best-effort) — the DB reference is cleared here
 * unconditionally, regardless of whether that Gmail-side delete succeeds, so
 * nothing downstream (e.g. approver.ts's edit path) can ever act on a draft
 * id that's either gone or no longer the real record of what was sent.
 */
export async function markAsSent(id: string, finalText: string): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .update({
      sent_at: new Date().toISOString(),
      final_email_text: finalText,
      outreach_status: 'SENT' as OutreachStatus,
      last_send_error: null,
      gmail_draft_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)

  if (error) throw new Error(`[Sales] Failed to mark lead "${id}" as sent: ${error.message}`)
}

/**
 * Records a failed direct-send attempt. Deliberately does NOT touch
 * approval_status or outreach_status — the lead stays APPROVED/NOT_SENT and
 * visible in the HUD's Emails tab "Pending Review" section (not silently
 * dropped or moved to Sent) so a transient failure (expired token, network
 * blip) can be retried instead of losing the lead's place in the queue.
 */
export async function markSendFailed(id: string, errorMessage: string): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(SALES_LEADS_TABLE)
    .update({ last_send_error: errorMessage, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) throw new Error(`[Sales] Failed to record send failure for lead "${id}": ${error.message}`)
}

/**
 * Checks `sales_optouts` before any draft/send operation, per GDPR compliance
 * requirements. Fails SAFE: if the check itself errors (e.g. the table
 * doesn't exist yet, a network blip), this returns true — treating an
 * unverifiable recipient as opted out — rather than risk emailing someone who
 * genuinely opted out just because the safety check itself broke.
 */
export async function checkOptout(email: string): Promise<boolean> {
  const { data, error } = await getSupabaseClient()
    .from(SALES_OPTOUTS_TABLE)
    .select('email')
    .eq('email', email.toLowerCase())
    .maybeSingle()

  if (error) {
    console.error(
      `[Sales] Opt-out check failed for "${email}" — failing safe (treating as opted out):`,
      error.message
    )
    return true
  }

  return data !== null
}

/** Records an opt-out (e.g. a "STOP"/"unsubscribe" reply). */
export async function addOptout(
  email: string,
  companyName: string | null = null,
  reason = 'STOP_REQUEST'
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from(SALES_OPTOUTS_TABLE)
    .insert({ email: email.toLowerCase(), company_name: companyName, reason })

  if (error) throw new Error(`[Sales] Failed to record opt-out for "${email}": ${error.message}`)
}
