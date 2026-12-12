import { getById as getOutboundById, updateStatus as updateOutboundStatus, type LeadRow } from '../sales/tracker'
import { scrapeHomepage } from '../sales/scraper'
import { draftEmail, type LeadQualification } from '../sales/drafter'
import type { SectorFitCategory, Priority, BudgetConfidence } from '../sales/qualifier'
import { getById as getInboundById } from '../marketing/tracker'
import * as marketingIndex from '../marketing/index'
import type { ApplicationPackage } from '../marketing/employmentDrafter'
import { PipelineError } from './errors'
import { recordAction } from './audit'

// Cost is not attached here: drafter.ts's Sonnet calls go through the shared OpenRouter
// tracked client, which records the real cost into jarvis_usage in the background (a
// generation's true cost is often not known for several seconds after the call returns — see
// trackedClient.ts's fetchRealCost retry schedule) rather than returning it inline. Exact
// per-call cost attribution is deferred to Portão 4, same as per-run cost.
const COST_NOTE = "Cost is recorded asynchronously in jarvis_usage (task_type varies by draft kind) — not available synchronously in this response; see Portão 4."

export interface GenerateOutboundResult {
  draft: { subject: string; body: string }
  cost_usd: null
  cost_note: string
}

/** Rebuilds the minimal LeadQualification buildDrafterPrompt actually reads (company_name,
 *  sector, decision maker, qualification summary/pain/angle, manual process indicators, and
 *  the site excerpt) from the already-persisted LeadRow plus a fresh homepage scrape. Fields
 *  the prompt never reads (scoreBreakdown, hardFilterTriggered, operatingCountry, ...) are
 *  filled from whatever the row already has, or a safe default — draftEmail() only rejects on
 *  a non-QUALIFIED status or a missing emailAddress, neither of which this can produce. */
function buildQualificationFromRow(lead: LeadRow, rawText: string, homepageReachable: boolean): LeadQualification {
  return {
    input: {
      name: lead.company_name,
      sectorFitCategory: (lead.sector_fit_category ?? 'other') as SectorFitCategory,
      country: lead.company_country,
      headcountEstimate: lead.headcount_estimate,
      homepageReachable,
      rawText,
      toolsMentioned: lead.tech_stack_detected ?? [],
      decisionMakerName: lead.decision_maker_name,
      decisionMakerTitle: lead.decision_maker_title,
      emailAddress: lead.outreach_email,
    },
    result: {
      status: 'QUALIFIED',
      score: lead.qualification_score,
      priority: (lead.qualification_priority as Priority | null) ?? null,
      hardFilterTriggered: null,
      scoreBreakdown:
        lead.score_operational != null
          ? {
              operationalFit: lead.score_operational ?? 0,
              financialFit: lead.score_financial ?? 0,
              accessFit: lead.score_access ?? 0,
              sectorFit: lead.score_sector ?? 0,
            }
          : null,
      budgetConfidence: (lead.budget_confidence as BudgetConfidence | null) ?? null,
      manualProcessIndicators: lead.manual_process_indicators ?? [],
      qualificationSummary: lead.qualification_summary ?? '',
      painHypothesis: lead.pain_hypothesis,
      suggestedAngle: lead.suggested_angle,
      redFlags: lead.red_flags ?? [],
      operatingCountry: null,
    },
  }
}

/**
 * Drafts an outbound email for a QUALIFIED, undrafted, PENDING lead: re-scrapes the lead's
 * homepage (a fresh excerpt — the original scrape isn't persisted) and calls the existing
 * sales drafter. Never drafts without a usable excerpt — an unreachable/empty homepage is a
 * 502, same as a Firecrawl or Sonnet failure, and the lead's state is untouched either way.
 */
export async function generateOutbound(id: string, opts: { actorEmail?: string | null } = {}): Promise<GenerateOutboundResult> {
  const lead = await getOutboundById(id)
  if (!lead) throw new PipelineError(404, 'NOT_FOUND', `No outbound opportunity found with id "${id}"`)
  if (lead.qualification_status !== 'QUALIFIED' || lead.approval_status !== 'PENDING') {
    throw new PipelineError(409, 'NOT_ELIGIBLE', `Lead "${id}" is not eligible to draft (must be QUALIFIED and PENDING)`)
  }
  if (lead.email_draft) throw new PipelineError(409, 'DRAFT_EXISTS', `Lead "${id}" already has a drafted email`)
  if (!lead.company_website) throw new PipelineError(400, 'NO_WEBSITE', `Lead "${id}" has no website to scrape`)

  let scrape: { rawText: string; homepageReachable: boolean }
  try {
    scrape = await scrapeHomepage(lead.company_website)
  } catch (err) {
    throw new PipelineError(502, 'UPSTREAM_FAILED', err instanceof Error ? err.message : 'Firecrawl scrape failed')
  }
  if (!scrape.homepageReachable || !scrape.rawText.trim()) {
    throw new PipelineError(502, 'UPSTREAM_FAILED', `Could not scrape a usable homepage for lead "${id}" — refusing to draft without it`)
  }

  let drafted
  try {
    drafted = await draftEmail(buildQualificationFromRow(lead, scrape.rawText, scrape.homepageReachable))
  } catch (err) {
    throw new PipelineError(502, 'UPSTREAM_FAILED', err instanceof Error ? err.message : 'Drafting failed')
  }

  await updateOutboundStatus(id, 'approval_status', 'PENDING', { email_draft: drafted.body, email_subject: drafted.subject })

  await recordAction({
    kind: 'outbound',
    opportunityId: id,
    action: 'generate',
    actorEmail: opts.actorEmail,
    toState: { has_draft: true },
  })

  return { draft: { subject: drafted.subject, body: drafted.body }, cost_usd: null, cost_note: COST_NOTE }
}

export type GenerateInboundResult =
  | { proposal_draft: string; cost_usd: null; cost_note: string }
  | { application_package: ApplicationPackage; cost_usd: null; cost_note: string; instruction_applied: false }

/**
 * Drafts (or regenerates) an inbound opportunity's package: proposal_draft for freelance,
 * application_package for employment — dispatched by opportunity_type, reusing the existing,
 * already-guarded marketing/index.ts entry points (MATCH-only, right-type-only). regenerate:true
 * is required to overwrite an existing draft (DRAFT_EXISTS otherwise) — this is employment's
 * only "edit" path (decision 7), since employmentDrafter has no instruction-following
 * regenerate today; `instruction`, if given, is accepted for API-shape parity with the
 * freelance edit endpoint but is NOT forwarded anywhere (nothing downstream can use it yet) —
 * flagged in the etapa 1b report as a known gap, not silently pretended to work.
 */
export async function generateInbound(
  id: string,
  opts: { regenerate?: boolean; instruction?: string; actorEmail?: string | null } = {}
): Promise<GenerateInboundResult> {
  const row = await getInboundById(id)
  if (!row) throw new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${id}"`)
  if (row.match_status !== 'MATCH') {
    throw new PipelineError(409, 'NOT_ELIGIBLE', `Opportunity "${id}" is not eligible to draft (match_status is "${row.match_status}", not MATCH)`)
  }

  const isEmployment = row.opportunity_type === 'inbound_employment'
  const hasDraft = isEmployment ? row.application_package !== null : row.proposal_draft !== null
  if (hasDraft && !opts.regenerate) {
    throw new PipelineError(409, 'DRAFT_EXISTS', `Opportunity "${id}" already has a draft — pass regenerate:true to redo it`)
  }

  try {
    if (isEmployment) {
      const pkg = await marketingIndex.generateApplicationPackage(id)
      await recordAction({
        kind: 'inbound',
        opportunityId: id,
        action: 'generate',
        actorEmail: opts.actorEmail,
        note: opts.regenerate ? (opts.instruction ?? 'regenerate') : null,
      })
      return { application_package: pkg, cost_usd: null, cost_note: COST_NOTE, instruction_applied: false }
    }

    const proposal = await marketingIndex.generateProposal(id)
    await recordAction({
      kind: 'inbound',
      opportunityId: id,
      action: 'generate',
      actorEmail: opts.actorEmail,
      note: opts.regenerate ? 'regenerate' : null,
    })
    return { proposal_draft: proposal.draft, cost_usd: null, cost_note: COST_NOTE }
  } catch (err) {
    throw new PipelineError(502, 'UPSTREAM_FAILED', err instanceof Error ? err.message : 'Drafting failed')
  }
}
