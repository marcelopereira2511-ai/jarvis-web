/**
 * Shared discriminator for `marketing_opportunities` rows, per "Jarvis — Lead
 * Pipeline (Agent 2+3 Unificado).md" decision #14: `source_type` says *where*
 * an opportunity came from (platform), `opportunity_type` decides *which
 * scorer and which drafter run* on it. Lives at the `agents/` level (not
 * `agents/marketing/`) because classifier.ts, hardFilters.ts, rubrics.ts,
 * matcher.ts and tracker.ts all need the same type — same rationale as
 * platformAdapter.ts and profileContext.ts sitting here.
 *
 * Only the two `marketing_opportunities` values live here. `outbound_pitch`
 * (sales_leads' side) is a literal the opportunities_view SQL itself injects
 * — sales_leads has no opportunity_type column and nothing in code ever
 * assigns that value, so it doesn't belong in this union.
 */
export type OpportunityType = 'inbound_freelance' | 'inbound_employment'

export const OPPORTUNITY_TYPES: readonly OpportunityType[] = ['inbound_freelance', 'inbound_employment']
