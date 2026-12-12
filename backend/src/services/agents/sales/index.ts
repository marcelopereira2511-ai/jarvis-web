// Sales Pipeline (Agent 2) — orchestrator. Sessão A6: wires Etapas 1-8 into
// one end-to-end run (seed → scrape → enrich → qualify → draft → track) plus
// the human-in-the-loop decision surface (approve/reject/edit/listPending)
// that routes/sales.ts and router.ts's voice intents call into.

import { fetchCompaniesBySbi } from './seeder'
import { scrapeWebsite, findEmailViaTavily } from './scraper'
import { enrichCompany } from './enricher'
import { isWebsiteConfirmed } from './websiteCheck'
import { countryFromWebsite } from './siteCountry'
import { qualifyLead, type SectorFitCategory, type QualifierInput } from './qualifier'
import { draftEmail, type DraftedEmail } from './drafter'
import { isEligibleForApproval, decideApproval } from './approver'
import * as tracker from './tracker'
import type { LeadRow, ApprovalStatus } from './tracker'
import { getConfig, inferSectorFromSbi } from './config'
import { getIo } from '../../../socket'

export * as seeder from './seeder'
export * as scraper from './scraper'
export * as enricher from './enricher'
export * as sender from './sender'
export * as qualifier from './qualifier'
export * as drafter from './drafter'
export * as tracker_ from './tracker'
export * as approver from './approver'
export * as config from './config'

function safeEmit(event: string, data: unknown): void {
  try { getIo().emit(event, data) } catch { /* socket not ready */ }
}

// ─── Seeding ──────────────────────────────────────────────────────────────

export interface SeedQuery {
  sbiCode: string
  city: string
  /** Every company from this query is tagged with this sector for the qualifier —
   *  one SBI code is assumed to map to one sector fit category per run. */
  sectorFitCategory: SectorFitCategory
  limit?: number
}

// Last-resort fallback seed — used only when runSalesPipeline() is called
// with no explicit seeds AND the persisted config (Agent Dashboard's Tab 4)
// can't be read at all (table missing, Supabase down). SBI 8230
// ("organisatie van congressen en beurzen") is the one already exercised in
// this pipeline's live calibration (see CLAUDE.md Sessão 20).
const DEFAULT_SEEDS: SeedQuery[] = [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events', limit: 10 }]

interface LoadedSeeds {
  seeds: SeedQuery[]
  /** Non-null when the persisted config couldn't be read at all (table
   *  missing, Supabase down) and DEFAULT_SEEDS was used instead — surfaced
   *  through the pipeline's HUD events and PipelineRunResult so this doesn't
   *  stay a silent backend-only console.warn (a saved "All NL"/custom SBI
   *  config silently never applying was invisible to the user otherwise). */
  configWarning: string | null
}

/** Builds seed queries from the persisted pipeline config (Agent Dashboard's
 *  Tab 4) — this is what a no-argument runSalesPipeline() call (voice "corre
 *  o pipeline", or the dashboard's "Run Pipeline" button) actually seeds
 *  from. Falls back to DEFAULT_SEEDS if the config can't be read at all
 *  (e.g. the sales_config table doesn't exist yet) so the pipeline still
 *  works before anyone has touched Tab 4. */
async function loadSeedsFromConfig(): Promise<LoadedSeeds> {
  try {
    const cfg = await getConfig()
    if (cfg.sbiCodes.length === 0) return { seeds: DEFAULT_SEEDS, configWarning: null }
    return {
      seeds: cfg.sbiCodes.map(sbiCode => ({
        sbiCode,
        city: cfg.city,
        sectorFitCategory: inferSectorFromSbi(sbiCode),
        limit: cfg.limitPerRun,
      })),
      configWarning: null,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn('[Sales] Failed to load pipeline config — falling back to DEFAULT_SEEDS:', message)
    return {
      seeds: DEFAULT_SEEDS,
      configWarning: `Configuração não encontrada (${message}) — a usar seed por omissão (SBI 8230, Amsterdam).`,
    }
  }
}

export interface RunPipelineOptions {
  seeds?: SeedQuery[]
  /** Set by pipeline/runs.ts (etapa 1c); not yet wired into any emitted event — that's a
   *  later commit (WebSocket events), tracked separately so this one stays about signatures
   *  and cancellation only. */
  runId?: string
  /** Checked before each seed and between each lead within a seed's batch. Omitted (or never
   *  true): every seed and every lead runs exactly as today — this is a true no-op, not a new
   *  code path. A lead already being processed (scrape/enrich/qualify/draft) always finishes
   *  and is always persisted; cancellation only stops starting the next one. */
  shouldCancel?: () => boolean
}

export type PipelineLeadOutcome = 'QUALIFIED' | 'REJECTED' | 'REVIEW' | 'ERROR'

export interface PipelineLeadSummary {
  leadId: string
  companyName: string
  outcome: PipelineLeadOutcome
  score: number | null
  priority: string | null
  painHypothesis?: string | null
  /** Set when drafting failed for an otherwise-QUALIFIED lead, or when the
   *  lead itself errored out (outcome ERROR) — never set on a clean REJECTED. */
  error?: string
}

export interface PipelineRunResult {
  seeded: number
  processed: number
  qualified: number
  /** Leads parked for human review — NOT counted in `rejected`. */
  review: number
  rejected: number
  errors: number
  leads: PipelineLeadSummary[]
  /** Set when this run's seeds came from DEFAULT_SEEDS because the
   *  persisted config couldn't be read — see loadSeedsFromConfig(). Null on
   *  a normal run (config read fine, or explicit `options.seeds` given). */
  configWarning: string | null
  /** Present (always true) only when shouldCancel() ever returned true during this run;
   *  omitted otherwise — never `cancelled: false` — so a normal, uncancelled run's result is
   *  byte-for-byte identical to before this field existed. */
  cancelled?: true
}

const SITE_NOT_CONFIRMED_FLAG = 'SITE_NOT_CONFIRMED'

/** Parks a lead whose resolved website is not the company's own: REVIEW, not
 *  scored, no enrichment/drafting spend — a human (or a better lookup) has to
 *  supply the right site first. */
async function markSiteUnconfirmed(row: LeadRow, runId?: string): Promise<PipelineLeadSummary> {
  await tracker.updateStatus(row.id, 'qualification_status', 'REVIEW', {
    qualification_score: null,
    qualification_priority: null,
    hard_filter_triggered: null,
    qualification_summary: `Site not confirmed: ${row.company_website} never mentions "${row.company_name}" — probably a different company. Not scored.`,
    red_flags: [SITE_NOT_CONFIRMED_FLAG],
  })
  safeEmit('sales_lead_processed', {
    leadId: row.id,
    companyName: row.company_name,
    status: 'REVIEW',
    score: null,
    priority: null,
    timestamp: new Date().toISOString(),
    ...(runId ? { run_id: runId } : {}),
  })
  return { leadId: row.id, companyName: row.company_name, outcome: 'REVIEW', score: null, priority: null }
}

/**
 * Runs the full pipeline for one already-seeded lead: scrape → confirm site → enrich →
 * qualify → persist scoring → (if QUALIFIED) draft an outreach email and
 * persist it as PENDING approval. Never throws — a failure at any stage
 * downgrades this one lead to outcome 'ERROR' so it can't take the rest of
 * the batch down with it.
 */
async function processLead(row: LeadRow, sectorFitCategory: SectorFitCategory, runId?: string): Promise<PipelineLeadSummary> {
  try {
    const scraped = row.company_website
      ? await scrapeWebsite(row.company_website)
      : { rawText: '', toolsMentioned: [] as string[], contactPageText: null, homepageReachable: false, emailAddress: null }

    // An empty scrape (unreachable site) is left to the qualifier's H4 filter;
    // only a page that loaded but never mentions the company is a wrong-entity
    // site (Tavily's website lookup picked an unrelated domain).
    if (scraped.rawText.trim() && !isWebsiteConfirmed(row.company_name, scraped.rawText)) {
      return await markSiteUnconfirmed(row, runId)
    }

    // OpenKvK leads all arrive as "NL", which made H6 (non-EU) unreachable. The country-code
    // TLD of the website refines that — but only for a CONFIRMED site (a page that loaded and
    // mentions the company): an unconfirmed site never gets here, and an empty scrape proves
    // nothing about the domain. Ambiguous TLDs (.com, .eu, .jobs, ...) keep the registry country.
    const siteConfirmed = scraped.rawText.trim().length > 0
    const country =
      (siteConfirmed && row.company_website ? countryFromWebsite(row.company_website) : null) ?? row.company_country

    const enrichment = await enrichCompany(row.company_name, row.company_location ?? '')

    // Fallback for sites that only offer a contact *form* (no plain-text
    // email for the scraper to find) — a Tavily search often surfaces a
    // publicly listed address (directories, press mentions, ...) that the
    // site itself never exposed in scrapeable text.
    const emailAddress =
      scraped.emailAddress ?? (await findEmailViaTavily(row.company_name, row.company_country, row.company_website))

    const input: QualifierInput = {
      name: row.company_name,
      sectorFitCategory,
      country,
      headcountEstimate: enrichment.headcountEstimate ?? row.headcount_estimate,
      homepageReachable: scraped.homepageReachable,
      rawText: scraped.rawText,
      toolsMentioned: Array.from(new Set([...scraped.toolsMentioned, ...enrichment.toolsMentioned])),
      decisionMakerName: enrichment.decisionMakerName,
      decisionMakerTitle: enrichment.decisionMakerTitle,
      emailAddress,
    }

    const result = await qualifyLead(input, tracker.checkOptout)

    await tracker.updateStatus(row.id, 'qualification_status', result.status, {
      company_country: country,
      qualification_score: result.score,
      qualification_priority: result.priority,
      hard_filter_triggered: result.hardFilterTriggered,
      score_operational: result.scoreBreakdown?.operationalFit ?? null,
      score_financial: result.scoreBreakdown?.financialFit ?? null,
      score_access: result.scoreBreakdown?.accessFit ?? null,
      score_sector: result.scoreBreakdown?.sectorFit ?? null,
      manual_process_indicators: result.manualProcessIndicators,
      tech_stack_detected: input.toolsMentioned,
      budget_confidence: result.budgetConfidence,
      decision_maker_name: input.decisionMakerName,
      decision_maker_title: input.decisionMakerTitle,
      decision_maker_linkedin: enrichment.decisionMakerLinkedin,
      company_linkedin: enrichment.companyLinkedinUrl,
      qualification_summary: result.qualificationSummary,
      pain_hypothesis: result.painHypothesis,
      suggested_angle: result.suggestedAngle,
      red_flags: result.redFlags,
      outreach_email: input.emailAddress,
    })

    safeEmit('sales_lead_processed', {
      leadId: row.id,
      companyName: row.company_name,
      status: result.status,
      score: result.score,
      priority: result.priority,
      timestamp: new Date().toISOString(),
      ...(runId ? { run_id: runId } : {}),
    })

    if (result.status !== 'QUALIFIED') {
      return { leadId: row.id, companyName: row.company_name, outcome: result.status, score: result.score, priority: result.priority }
    }

    if (!input.emailAddress) {
      // Qualified but nothing to send to — mark it distinctly rather than
      // leaving approval_status at the DB's PENDING default, which would
      // silently pass it off as "drafted, awaiting a decision" (it isn't:
      // draftEmail() below never runs). isEligibleForApproval still keeps it
      // out of approve()'s reach until a human resolves an email address.
      await tracker.updateStatus(row.id, 'approval_status', 'NEEDS_MANUAL_EMAIL')
      safeEmit('sales_approval_pending', {
        leadId: row.id,
        companyName: row.company_name,
        score: result.score,
        priority: result.priority,
        painHypothesis: result.painHypothesis,
        needsEmail: true,
        timestamp: new Date().toISOString(),
        ...(runId ? { run_id: runId } : {}),
      })
      return {
        leadId: row.id,
        companyName: row.company_name,
        outcome: 'QUALIFIED',
        score: result.score,
        priority: result.priority,
        painHypothesis: result.painHypothesis,
        error: 'No email address resolved — needs manual email before drafting',
      }
    }

    let draftError: string | undefined
    try {
      const draft = await draftEmail({ input, result })
      await tracker.updateStatus(row.id, 'approval_status', 'PENDING', {
        email_draft: draft.body,
        email_subject: draft.subject,
      })
      safeEmit('sales_approval_pending', {
        leadId: row.id,
        companyName: row.company_name,
        score: result.score,
        priority: result.priority,
        painHypothesis: result.painHypothesis,
        timestamp: new Date().toISOString(),
        ...(runId ? { run_id: runId } : {}),
      })
    } catch (err) {
      draftError = err instanceof Error ? err.message : String(err)
      console.error(`[Sales] Drafting failed for "${row.company_name}":`, draftError)
    }

    return {
      leadId: row.id,
      companyName: row.company_name,
      outcome: 'QUALIFIED',
      score: result.score,
      priority: result.priority,
      painHypothesis: result.painHypothesis,
      error: draftError,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[Sales] Pipeline error processing "${row.company_name}":`, message)
    return { leadId: row.id, companyName: row.company_name, outcome: 'ERROR', score: null, priority: null, error: message }
  }
}

/**
 * Runs the full sales pipeline end-to-end: seeds companies (per query, via
 * OpenKvK/Tavily), then scrapes/enriches/qualifies/drafts each one in turn.
 * Emits HUD events throughout (sales_pipeline_start/sales_lead_processed/
 * sales_approval_pending/sales_pipeline_complete). A failure seeding one
 * query is logged and skipped rather than aborting the whole run; a failure
 * processing one lead is captured on that lead's summary (outcome 'ERROR')
 * rather than thrown — this function itself does not throw.
 */
export async function runSalesPipeline(options: RunPipelineOptions = {}): Promise<PipelineRunResult> {
  const explicitSeeds = options.seeds && options.seeds.length > 0 ? options.seeds : null
  const loaded = explicitSeeds ? { seeds: explicitSeeds, configWarning: null } : await loadSeedsFromConfig()
  const seeds = loaded.seeds
  safeEmit('sales_pipeline_start', {
    seeds: seeds.length,
    configWarning: loaded.configWarning,
    timestamp: new Date().toISOString(),
    ...(options.runId ? { run_id: options.runId } : {}),
  })

  const leads: PipelineLeadSummary[] = []
  let seeded = 0

  seedLoop: for (const seed of seeds) {
    if (options.shouldCancel?.()) break

    let companies
    try {
      companies = await fetchCompaniesBySbi(seed.sbiCode, seed.city, seed.limit ?? 20)
    } catch (err) {
      console.error(
        `[Sales] Seeding failed for SBI ${seed.sbiCode}/${seed.city}:`,
        err instanceof Error ? err.message : err
      )
      continue
    }
    if (companies.length === 0) continue

    const rows = await tracker.saveLeads(
      companies.map(c => ({
        source: 'openkvk',
        companyName: c.name,
        companyWebsite: c.website,
        companyLocation: c.location,
        companyCountry: 'NL',
        kvkNumber: c.kvk,
        sbiCode: c.sbiCode,
        sectorFitCategory: seed.sectorFitCategory,
      }))
    )
    seeded += rows.length

    for (const row of rows) {
      if (options.shouldCancel?.()) break seedLoop
      leads.push(await processLead(row, seed.sectorFitCategory, options.runId))
    }
  }

  const result: PipelineRunResult = {
    seeded,
    processed: leads.length,
    qualified: leads.filter(l => l.outcome === 'QUALIFIED').length,
    review: leads.filter(l => l.outcome === 'REVIEW').length,
    rejected: leads.filter(l => l.outcome === 'REJECTED').length,
    errors: leads.filter(l => l.outcome === 'ERROR').length,
    leads,
    configWarning: loaded.configWarning,
    ...(options.shouldCancel?.() ? { cancelled: true as const } : {}),
  }

  safeEmit('sales_pipeline_complete', {
    seeded: result.seeded,
    processed: result.processed,
    qualified: result.qualified,
    review: result.review,
    rejected: result.rejected,
    errors: result.errors,
    configWarning: result.configWarning,
    timestamp: new Date().toISOString(),
    ...(options.runId ? { run_id: options.runId } : {}),
  })

  return result
}

// ─── Human decision surface (approve / reject / edit / listPending) ───────

export const listPending = tracker.listPending

/**
 * Resolves which pending lead a voice command refers to. With a company name,
 * matches case-insensitively by substring among leads awaiting approval; with
 * none (e.g. a bare "Jarvis, edita: [instrução]"), only succeeds when there's
 * exactly one lead pending — this pipeline runs in small batches, so that's
 * the common case, but it refuses to guess when it isn't.
 */
export async function findPendingByCompany(companyName: string | null): Promise<LeadRow> {
  const pending = await tracker.listPending()

  if (!companyName) {
    if (pending.length === 1) return pending[0]
    if (pending.length === 0) throw new Error('No leads are awaiting approval.')
    throw new Error(
      `${pending.length} leads are awaiting approval — name the company (e.g. "de ${pending[0].company_name}").`
    )
  }

  const needle = companyName.trim().toLowerCase()
  const matches = pending.filter(l => l.company_name.toLowerCase().includes(needle))

  if (matches.length === 0) throw new Error(`No pending lead matches "${companyName}".`)
  if (matches.length > 1) throw new Error(`"${companyName}" matches ${matches.length} pending leads — be more specific.`)
  return matches[0]
}

/**
 * Approves a lead's drafted email: reconstructs the DraftedEmail from the
 * persisted row (subject/body/address — see tracker.LeadRow.email_subject)
 * and hands it to approver.decideApproval, which creates the real Gmail
 * draft. Named event 'sales_email_sent' per the HUD event contract even
 * though this only ever creates a draft, never sends — approver.ts's approve
 * path (already built/tested — Sessão A5) has no send step.
 *
 * Idempotent by lead: an already-APPROVED lead short-circuits to a no-op
 * (returns 'APPROVED' without touching Gmail or the row) instead of running
 * through decideApproval again. Without this, calling approve() twice for
 * the same lead — a double-click before the HUD re-renders, the same lead
 * visible in both RightPanel's queue and the Agent Dashboard at once, a
 * retried request — creates a second Gmail draft and overwrites
 * gmail_draft_id with it, silently orphaning the first draft in Gmail with
 * no record left anywhere to find or clean it up (confirmed live: exactly
 * this happened to a real lead, ~4s apart, both requests genuine — not a
 * network race, just nothing here or in the HUD ever checked whether the
 * lead was already approved).
 */
export async function approve(leadId: string): Promise<ApprovalStatus> {
  const lead = await tracker.getById(leadId)
  if (!lead) throw new Error(`Cannot approve: no lead found with id "${leadId}"`)
  if (lead.approval_status === 'APPROVED') return 'APPROVED'
  if (!isEligibleForApproval(lead)) {
    throw new Error(`Lead "${lead.company_name}" is not eligible for approval (must be QUALIFIED with a resolved email)`)
  }
  if (!lead.email_draft || !lead.email_subject) {
    throw new Error(`Cannot approve "${lead.company_name}": no drafted email on record`)
  }

  const draft: DraftedEmail = { subject: lead.email_subject, body: lead.email_draft, email_address: lead.outreach_email! }
  const status = await decideApproval(leadId, { type: 'approve', draft })

  const refreshed = await tracker.getById(leadId)
  safeEmit('sales_email_sent', {
    leadId,
    companyName: lead.company_name,
    gmailDraftId: refreshed?.gmail_draft_id ?? null,
    timestamp: new Date().toISOString(),
  })

  return status
}

export async function reject(leadId: string, reason?: string): Promise<ApprovalStatus> {
  return decideApproval(leadId, { type: 'reject', reason })
}

export async function edit(leadId: string, instruction: string): Promise<ApprovalStatus> {
  const status = await decideApproval(leadId, { type: 'edit', instruction })
  const lead = await tracker.getById(leadId)
  safeEmit('sales_approval_pending', {
    leadId,
    companyName: lead?.company_name ?? leadId,
    score: lead?.qualification_score ?? null,
    priority: lead?.qualification_priority ?? null,
    painHypothesis: lead?.pain_hypothesis ?? null,
    timestamp: new Date().toISOString(),
  })
  return status
}
