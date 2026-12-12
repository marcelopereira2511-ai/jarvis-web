// Marketing Pipeline (Agent 3) — orchestrator. M3-A5 wires M3-A1 through
// M3-A4 into one end-to-end run (fetch → dedupe → hard-filter/score → track)
// plus the human-in-the-loop decision surface (generateProposal/approveProposal,
// and approver.ts's reject/regenerate) that a future routes/marketing.ts and
// router.ts voice intents will call into (M3-A9 — no HUD/voice wiring exists
// yet; this session only needs the functions themselves to work correctly
// when called directly, per the brief). Only 'remotive' is wired as a real
// adapter for now, mirroring sales/index.ts's structure.

import { getQuotaStatus, type RemotiveFilters } from './adapters/remotive'
import { getSourceFetcher, type FetchContext, type SourceFetchStages, failureKind } from './sources'
import { emptySourceFunnel, type FunnelBySource } from './funnel'
import { filterNew } from './deduplicator'
import { dedupeAcrossSources } from './crossSourceDedupe'
import { capForScoring } from './scoringCap'
import { limitSkipped, skippedEntry, type SkippedEntry } from './skipped'
import { scoreOpportunity, type MatchResult } from './matcher'
import { generateProposal as draftProposal, type ProposalDraft } from './drafter'
import { generateApplicationPackage as draftApplicationPackage, type ApplicationPackage } from './employmentDrafter'
import * as approver from './approver'
import { rowToOpportunityRaw } from './approver'
import { getById, saveOpportunities, updateStatus, type OpportunityRaw, type Platform } from './tracker'
import { getIo } from '../../../socket'

function safeEmit(event: string, data: unknown): void {
  try { getIo().emit(event, data) } catch { /* socket not ready */ }
}

export * as adapters from './adapters/remotive'
export * as deduplicator from './deduplicator'
export * as matcher from './matcher'
export * as drafter from './drafter'
export * as employmentDrafter from './employmentDrafter'
export * as approver_ from './approver'
export * as tracker from './tracker'

// ─── fetchAndMatch ────────────────────────────────────────────────────────

export interface FetchAndMatchOptions {
  platforms: Platform[]
  /** At least one of keywords/categories is required — validated by the /pipeline/run route,
   *  not here (etapa 1c: categories is the seeding mechanism that route actually uses;
   *  keywords stays fully supported for any other/direct caller, e.g. this file's own tests).
   *  Neither is defaulted: fetchOpportunities()/fetchOpportunitiesFiltered() burn real quota
   *  against Remotive's own soft 4-requests/day limit, so an accidental bare
   *  `{ platforms: ['remotive'] }` call should fail to compile rather than silently fire a
   *  real request with no search term. */
  keywords?: string[]
  /** When given, takes precedence over keywords for platform 'remotive' (fetchOpportunitiesFiltered
   *  instead of fetchOpportunities) — the two never both run for the same platform in one call. */
  categories?: string[]
  filters?: RemotiveFilters
  /** Set by pipeline/runs.ts (etapa 1c); not yet wired into any emitted event — that's a
   *  later commit (WebSocket events), tracked separately so this one stays about signatures
   *  and cancellation only. */
  runId?: string
  /** Checked before each individual Remotive request (inside fetchOpportunities/
   *  fetchOpportunitiesFiltered — see fetchFromPlatform below) and between each opportunity's
   *  scoring (see scoreAll). Omitted (or never true): every request and every scoring runs
   *  exactly as today — this is a true no-op, not a new code path. */
  shouldCancel?: () => boolean
  /** Called at most once per fetchAndMatch call, after every stage below has its final count for
   *  this run — never mid-run. Purely an observability hook: omitted (the common case for a
   *  direct caller), nothing changes. pipeline/runs.ts (etapa 1c commit 3) uses it to persist the
   *  funnel onto the run's own row, separately from this function's return value. The second
   *  argument is the per-source funnel, always passed (a single-source run included). */
  onFunnel?: (funnel: FunnelCounts, bySource?: FunnelBySource) => void
}

/**
 * One run's fetch → score funnel, stage by stage. after_category/after_title equal
 * after_job_type for a keywords-only run (fetchOpportunities does no category/title
 * filtering of its own — see RemotiveFetchStages), so category_mismatch below can only ever
 * be true for a categories run.
 */
export interface FunnelCounts {
  fetched: number
  after_job_type: number
  after_category: number
  after_title: number
  new_after_dedup: number
  scored: number
  /** Postings dropped because another source listed the same company+title (exact normalized
   *  match); present only when at least one was. */
  dedup_cross_source?: number
  /** Same meaning as FetchAndMatchSummary.capped — duplicated here so the funnel reads as a
   *  complete, self-contained breakdown on its own. */
  capped?: true
  deferred_count?: number
  /** True only when at least one job passed the job_type filter but NONE of them matched any
   *  of the given categories — a strong signal the category names/casing are wrong, or Remotive
   *  simply had nothing in that category today. Never true for a keywords-only run (see above). */
  category_mismatch?: true
  /** True when at least one platform's fetch this run was blocked by Remotive's persisted daily
   *  request quota (RemotiveFetchStages.quota_blocked) — every stage count above still reflects
   *  whatever DID get through before the block, not a run-wide failure. */
  quota_blocked?: true
}

export interface FetchAndMatchSummary {
  total_fetched: number
  total_matched: number
  urgent: number
  high: number
  low: number
  /** Present (always true) only when shouldCancel() ever returned true during this run;
   *  omitted otherwise — never `cancelled: false` — so a normal, uncancelled run's summary
   *  is byte-for-byte identical to before this field existed. */
  cancelled?: true
  /** Present (always true) only when there were more than MAX_SCORED_PER_RUN new
   *  opportunities after dedup, i.e. some were deferred to a later run instead of scored
   *  now; omitted otherwise, same reasoning as `cancelled`. */
  capped?: true
  /** How many new opportunities were deferred this run — only present alongside `capped`. */
  deferred_count?: number
  /** Present (always true) only when every source the run actually tried failed (a source blocked by its quota
   *  was not tried). The run itself still completes: pipeline_runs.status has no state for this. */
  all_sources_failed?: true
}

/**
 * Fetches one platform through its registered source fetcher (sources.ts). A platform without
 * one is logged and skipped, never thrown, so a caller can pass a forward-looking platform list
 * without the whole run failing on it. `categories`, when given, takes the by-category path.
 */
async function fetchFromPlatform(
  platform: Platform,
  context: FetchContext
): Promise<{ jobs: OpportunityRaw[]; stages: SourceFetchStages; skipped?: SkippedEntry[] }> {
  const fetcher = getSourceFetcher(platform)
  if (!fetcher) {
    console.log(`[Marketing] fetchAndMatch: platform "${platform}" is not supported yet — skipping`)
    return { jobs: [], stages: emptyStages() }
  }
  try {
    return await fetcher(context)
  } catch (err) {
    // One source throwing must not take the run down: it is marked failed in its funnel entry and the
    // others carry on. Whatever quota it already reserved stays spent (the requests may have been sent).
    const kind = failureKind(err)
    console.error(`[Marketing] fetchAndMatch: source "${platform}" failed (${kind}) — the other sources continue`)
    return { jobs: [], stages: { ...emptyStages(), failed: kind } }
  }
}

function emptyStages(): SourceFetchStages {
  return { fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, after_eligibility: 0 }
}

/**
 * Note on step 4 of the brief ("matcher.applyHardFilters() + matcher.scoreOpportunity()
 * se não rejeitada"): scoreOpportunity() already runs applyHardFilters() as
 * its own first step internally (confirmed in matcher.ts, not touched here)
 * and short-circuits before ever calling Sonnet on a hit — calling
 * applyHardFilters() again at this layer would just repeat that same check
 * for no benefit, and matcher.ts doesn't export the hard-filter-rejection
 * MatchResult shape (hardFilterResult()) to reconstruct one manually anyway.
 * A single scoreOpportunity() call per opportunity is exactly equivalent to
 * the brief's two-step description, so that's what's called below.
 */
async function scoreAll(
  opportunities: OpportunityRaw[],
  shouldCancel?: () => boolean,
  runId?: string
): Promise<{ opportunity: OpportunityRaw; result: MatchResult }[]> {
  const scored: { opportunity: OpportunityRaw; result: MatchResult }[] = []

  for (const opportunity of opportunities) {
    if (shouldCancel?.()) break
    try {
      const result = await scoreOpportunity(opportunity)
      scored.push({ opportunity, result })
      safeEmit('marketing_opportunity_processed', {
        title: opportunity.title,
        platform: opportunity.platform,
        opportunityType: result.opportunity_type,
        status: result.status,
        score: result.score,
        priority: result.priority,
        timestamp: new Date().toISOString(),
        ...(runId ? { run_id: runId } : {}),
      })
    } catch (err) {
      // A single opportunity's Sonnet call failing (transient API error, ...)
      // shouldn't take the rest of the batch down. It's simply left out of
      // this run entirely (not saved) — since it was never persisted,
      // deduplicator.filterNew() will treat it as new again on the next run,
      // so it isn't permanently lost, just retried later rather than now.
      console.error(
        `[Marketing] Scoring failed for "${opportunity.title}" (${opportunity.platform}/${opportunity.platform_job_id}):`,
        err instanceof Error ? err.message : err
      )
    }
  }

  return scored
}

/** Writes one opportunity's MatchResult onto its already-inserted row.
 *  tracker.updateStatus() is a single-field setter by design (see its own
 *  docstring), so this is necessarily a sequence of individual calls, not one
 *  bulk update — keyword_bump_matched/points and opportunity_type are NOT set
 *  here since they're already included in the row from insert time (attached
 *  to the OpportunityRaw before saveOpportunities() below, so toRow() picks
 *  them up in the same insert as everything else).
 *
 *  score_breakdown (jsonb) is always written, whatever shape the matched
 *  type's rubric produced. The 4 legacy score_* columns are ONLY written for
 *  inbound_freelance (compatibility, per the 20260927000001 migration's own
 *  comment) — employment's 5 dimensions don't map onto those columns at all,
 *  so they're left null for it. */
/** Exported for /pipeline's promote action (etapa 1b): re-scoring with a forced type
 *  (matcher.scoreOpportunityAsType) persists exactly the same fields a normal fetchAndMatch
 *  run would. */
export async function persistMatchResult(id: string, result: MatchResult): Promise<void> {
  await updateStatus(id, 'match_status', result.status)
  await updateStatus(id, 'match_score', result.score)
  await updateStatus(id, 'match_priority', result.priority)
  await updateStatus(id, 'hard_filter_triggered', result.hard_filter_triggered)
  await updateStatus(id, 'score_breakdown', result.score_breakdown)
  if (result.opportunity_type === 'inbound_freelance') {
    await updateStatus(id, 'score_technical', result.score_breakdown?.technical_fit ?? null)
    await updateStatus(id, 'score_commercial', result.score_breakdown?.commercial_fit ?? null)
    await updateStatus(id, 'score_operational', result.score_breakdown?.operational_fit ?? null)
    await updateStatus(id, 'score_strategic', result.score_breakdown?.strategic_fit ?? null)
  }
  await updateStatus(id, 'match_summary', result.match_summary)
  await updateStatus(id, 'fit_rationale', result.fit_rationale)
  await updateStatus(id, 'red_flags', result.red_flags)
}

/** True when at least one source was tried (not blocked by its quota) and every one that was tried failed. */
function allSourcesFailed(stagesByPlatform: Map<Platform, SourceFetchStages>): boolean {
  const tried = [...stagesByPlatform.values()].filter(stages => !stages.quota_blocked)
  return tried.length > 0 && tried.every(stages => stages.failed !== undefined)
}

/** How many scored postings passed the source's pre-filter via each reason; undefined when none carries one. */
function reasonsOf(scored: { opportunity: OpportunityRaw }[]): Record<string, number> | undefined {
  const counts: Record<string, number> = {}
  for (const { opportunity } of scored) {
    if (opportunity.prefilter_match) counts[opportunity.prefilter_match] = (counts[opportunity.prefilter_match] ?? 0) + 1
  }
  return Object.keys(counts).length > 0 ? counts : undefined
}

type SkippedByPlatform = Partial<Record<Platform, SkippedEntry[]>>

/** Postings in `before` that are not in `after` (same objects), as skipped entries of one reason. */
function dropped(before: OpportunityRaw[], after: OpportunityRaw[], reason: 'capped' | 'dedup'): SkippedByPlatform {
  const kept = new Set(after)
  const result: SkippedByPlatform = {}
  for (const opportunity of before) {
    if (kept.has(opportunity)) continue
    result[opportunity.platform] = [...(result[opportunity.platform] ?? []), skippedEntry(opportunity, reason)]
  }
  return result
}

function mergeSkipped(...parts: SkippedByPlatform[]): SkippedByPlatform {
  const merged: SkippedByPlatform = {}
  for (const part of parts) {
    for (const [platform, entries] of Object.entries(part) as [Platform, SkippedEntry[]][]) {
      merged[platform] = [...(merged[platform] ?? []), ...entries]
    }
  }
  return merged
}

function dedupDropped(entries: SkippedEntry[] | undefined): number {
  return (entries ?? []).filter(entry => entry.reason === 'dedup').length
}

/** Per-source funnel: the source's own fetch stages, then how many of ITS postings survived
 *  dedupe and were scored. after_filters equals after_eligibility until Phase 3 adds filters. */
function buildFunnelBySource(
  platforms: Platform[],
  stagesByPlatform: Map<Platform, SourceFetchStages>,
  newOpportunities: OpportunityRaw[],
  scored: { opportunity: OpportunityRaw }[],
  droppedByPlatform: Partial<Record<Platform, number>>,
  deferredBySource: Partial<Record<Platform, number>>,
  skippedByPlatform: SkippedByPlatform
): FunnelBySource {
  const limited = limitSkipped(skippedByPlatform)
  return Object.fromEntries(
    platforms.map(platform => {
      const stages = stagesByPlatform.get(platform)
      const scoredHere = scored.filter(({ opportunity }) => opportunity.platform === platform)
      const funnel = {
        ...emptySourceFunnel(),
        ...(stages
          ? { fetched: stages.fetched, after_job_type: stages.after_job_type, after_eligibility: stages.after_eligibility, after_filters: stages.after_eligibility }
          : {}),
        after_dedup: newOpportunities.filter(o => o.platform === platform).length,
        scored: scoredHere.length,
        ...(droppedByPlatform[platform] ? { dedup_cross_source: droppedByPlatform[platform] } : {}),
        ...(deferredBySource[platform] ? { capped: true as const } : {}),
        ...(reasonsOf(scoredHere) ? { prefilter_reasons: reasonsOf(scoredHere) } : {}),
        ...(stages?.prefilter_reasons_before_eligibility ? { prefilter_reasons_before_eligibility: stages.prefilter_reasons_before_eligibility } : {}),
        ...(stages?.failed ? { failed: stages.failed } : {}),
        ...(stages?.skipped_malformed ? { skipped_malformed: stages.skipped_malformed } : {}),
        ...(stages?.quota_blocked ? { quota_blocked: true as const } : {}),
        ...(limited[platform]?.entries.length ? { skipped: limited[platform]!.entries } : {}),
        ...(limited[platform]?.omitted ? { skipped_omitted: limited[platform]!.omitted } : {}),
        ...(dedupDropped(skippedByPlatform[platform]) ? { dedup_dropped: dedupDropped(skippedByPlatform[platform]) } : {}),
      }
      return [platform, funnel]
    })
  )
}

/**
 * Runs the fetch → dedupe → hard-filter/score → track stage end-to-end for
 * one or more platforms (only 'remotive' does anything real today). Every
 * new (non-duplicate) opportunity is saved regardless of outcome — REJECTED
 * ones included, per the standing decision to keep tracking data even with
 * H1 (the rate/budget hard filter) disabled. Never throws on a single
 * opportunity's scoring failure (see scoreAll); does throw on a genuine
 * infrastructure failure (Supabase down for the save/dedupe step) rather
 * than silently reporting a wrong summary.
 */
export async function fetchAndMatch(options: FetchAndMatchOptions): Promise<FetchAndMatchSummary> {
  const { platforms, keywords, categories, filters = {}, shouldCancel, runId, onFunnel } = options

  safeEmit('marketing_pipeline_start', {
    platforms,
    seedTerms: (categories ?? keywords ?? []).length,
    seedMode: categories ? 'categories' : 'keywords',
    timestamp: new Date().toISOString(),
    ...(runId ? { run_id: runId } : {}),
  })

  // One report per platform iterated below, kept per platform so the aggregate and the
  // per-source funnel are both derived from the same numbers.
  const stagesByPlatform = new Map<Platform, SourceFetchStages>()
  const adapterSkipped: SkippedByPlatform = {}
  let fetched: OpportunityRaw[] = []
  for (const platform of platforms) {
    const result = await fetchFromPlatform(platform, { keywords, categories, filters, shouldCancel })
    stagesByPlatform.set(platform, result.stages)
    if (result.skipped) adapterSkipped[platform] = result.skipped
    fetched = fetched.concat(result.jobs)
  }

  const fetchStages = [...stagesByPlatform.values()].reduce(
    (acc, s) => ({
      fetched: acc.fetched + s.fetched,
      after_job_type: acc.after_job_type + s.after_job_type,
      after_category: acc.after_category + s.after_category,
      after_title: acc.after_title + s.after_title,
      quotaBlocked: acc.quotaBlocked || s.quota_blocked === true,
    }),
    { fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, quotaBlocked: false }
  )

  // Same posting listed by two sources: exact normalized company+title, in memory, before the
  // DB/cosine check below (which stays as it was).
  const { kept: crossSourceUnique, droppedByPlatform } = dedupeAcrossSources(fetched)
  const crossSourceDropped = fetched.length - crossSourceUnique.length

  const newOpportunities = await filterNew(crossSourceUnique)
  const { toScore, deferredCount, deferredBySource } = capForScoring(newOpportunities)
  const skippedByPlatform = mergeSkipped(
    dropped(newOpportunities, toScore, 'capped'),
    adapterSkipped,
    dropped(fetched, crossSourceUnique, 'dedup'),
    dropped(crossSourceUnique, newOpportunities, 'dedup')
  )
  const scored = await scoreAll(toScore, shouldCancel, runId)

  // keyword_bump and opportunity_type fields are attached to the raw shape
  // here (before insert) so tracker.saveOpportunities()'s toRow() picks them
  // up in the same insert — avoids extra updateStatus round-trips per
  // opportunity for fields that are already known before the row even exists.
  const toSave: OpportunityRaw[] = scored.map(({ opportunity, result }) => ({
    ...opportunity,
    keyword_bump_matched: result.keyword_bump.keywords_matched,
    keyword_bump_points: result.keyword_bump.points_added,
    opportunity_type: result.opportunity_type,
  }))

  const rows = await saveOpportunities(toSave)

  // Correlates by array index: saveOpportunities() inserts `toSave` as one
  // multi-row INSERT...RETURNING, which returns rows in the same order they
  // were given — the same ordering assumption this codebase's bulk-insert
  // call sites already rely on elsewhere.
  for (let i = 0; i < rows.length; i++) {
    await persistMatchResult(rows[i].id, scored[i].result)
  }

  const matches = scored.filter(({ result }) => result.status === 'MATCH')
  const reviews = scored.filter(({ result }) => result.status === 'REVIEW').length
  const rejected = scored.filter(({ result }) => result.status === 'REJECTED').length

  const summary: FetchAndMatchSummary = {
    total_fetched: fetched.length,
    total_matched: matches.length,
    urgent: matches.filter(({ result }) => result.priority === 'URGENT').length,
    high: matches.filter(({ result }) => result.priority === 'HIGH').length,
    low: matches.filter(({ result }) => result.priority === 'LOW').length,
    ...(shouldCancel?.() ? { cancelled: true as const } : {}),
    ...(deferredCount > 0 ? { capped: true as const, deferred_count: deferredCount } : {}),
    ...(allSourcesFailed(stagesByPlatform) ? { all_sources_failed: true as const } : {}),
  }

  const funnel: FunnelCounts = {
    fetched: fetchStages.fetched,
    after_job_type: fetchStages.after_job_type,
    after_category: fetchStages.after_category,
    after_title: fetchStages.after_title,
    new_after_dedup: newOpportunities.length,
    scored: scored.length,
    ...(crossSourceDropped > 0 ? { dedup_cross_source: crossSourceDropped } : {}),
    ...(deferredCount > 0 ? { capped: true as const, deferred_count: deferredCount } : {}),
    ...(fetchStages.after_job_type > 0 && fetchStages.after_category === 0 ? { category_mismatch: true as const } : {}),
    ...(fetchStages.quotaBlocked ? { quota_blocked: true as const } : {}),
  }
  onFunnel?.(funnel, buildFunnelBySource(platforms, stagesByPlatform, newOpportunities, scored, droppedByPlatform, deferredBySource, skippedByPlatform))

  // Quota is read-only here (getQuotaStatus never writes) — a failure to read it shouldn't
  // fail the whole run's own result; the event just goes out without that one field.
  let quotaRemaining: number | undefined
  try {
    const quota = await getQuotaStatus()
    quotaRemaining = quota.limit - quota.used
  } catch (err) {
    console.error('[Marketing] Failed to read Remotive quota for marketing_pipeline_complete:', err instanceof Error ? err.message : err)
  }

  safeEmit('marketing_pipeline_complete', {
    total_fetched: summary.total_fetched,
    total_matched: summary.total_matched,
    urgent: summary.urgent,
    high: summary.high,
    low: summary.low,
    review: reviews,
    rejected,
    timestamp: new Date().toISOString(),
    ...(runId ? { run_id: runId } : {}),
    ...(summary.cancelled ? { cancelled: true as const } : {}),
    ...(summary.capped ? { capped: true as const, deferred_count: summary.deferred_count } : {}),
    ...(quotaRemaining !== undefined ? { quota_remaining: quotaRemaining } : {}),
    funnel,
  })

  return summary
}

// ─── generateProposal / approveProposal ──────────────────────────────────

/**
 * Drafts a proposal for an already-matched opportunity: refuses (throws) for
 * anything not currently match_status='MATCH' — a REJECTED/REVIEW/PENDING
 * opportunity has no business getting a proposal drafted for it. Persists
 * the draft onto the row (proposal_draft) before returning it.
 *
 * Bloco 2 guard: inbound_employment opportunities are refused too, even when
 * MATCH — per the Lead Pipeline doc (decision #16), an employment
 * application isn't a single drafted message at all (it's CV adaptado +
 * carta + respostas típicas + a link to submit manually in the company's own
 * ATS), which drafter.ts's current generateProposal() doesn't build. That
 * package is future work (Fase 3's Application tab) — this session only adds
 * the guard so employment opportunities never silently get a freelance-style
 * proposal draft written for them in the meantime.
 */
export async function generateProposal(opportunityId: string): Promise<ProposalDraft> {
  const row = await getById(opportunityId)
  if (!row) throw new Error(`Cannot generate proposal: no opportunity found with id "${opportunityId}"`)
  if (row.match_status !== 'MATCH') {
    throw new Error(
      `Cannot generate proposal for opportunity "${opportunityId}": match_status is "${row.match_status}", not 'MATCH'`
    )
  }
  if (row.opportunity_type === 'inbound_employment') {
    throw new Error(
      `Cannot generate an automatic proposal for opportunity "${opportunityId}": it is inbound_employment, which needs a manual application package (CV + cover letter + ATS submission), not yet built`
    )
  }

  const proposal = await draftProposal(rowToOpportunityRaw(row))
  await updateStatus(opportunityId, 'proposal_draft', proposal.draft)
  return proposal
}

/** Thin passthrough to approver.approve() — see approver.ts for the
 *  eligibility gate, persistence, and HUD emit this actually performs. */
export const approveProposal = approver.approve

// ─── generateApplicationPackage (Bloco 3, employment-only) ──────────────

/**
 * Drafts the application package (CV summary + cover letter + typical answers) for an
 * already-matched inbound_employment opportunity: refuses (throws) for anything not
 * currently match_status='MATCH', same as generateProposal, and additionally refuses
 * anything that ISN'T inbound_employment — the two entry points are mutually exclusive by
 * design (generateProposal's own guard above refuses inbound_employment; this one refuses
 * everything else), so a freelance opportunity can never get an application package written
 * for it, nor an employment one get a freelance-style proposal. Persists the package onto
 * the row (application_package) before returning it.
 */
export async function generateApplicationPackage(opportunityId: string): Promise<ApplicationPackage> {
  const row = await getById(opportunityId)
  if (!row) throw new Error(`Cannot generate application package: no opportunity found with id "${opportunityId}"`)
  if (row.match_status !== 'MATCH') {
    throw new Error(
      `Cannot generate application package for opportunity "${opportunityId}": match_status is "${row.match_status}", not 'MATCH'`
    )
  }
  if (row.opportunity_type !== 'inbound_employment') {
    throw new Error(
      `Cannot generate an application package for opportunity "${opportunityId}": it is not inbound_employment — application packages are employment-only, freelance opportunities use generateProposal instead`
    )
  }

  const applicationPackage = await draftApplicationPackage(rowToOpportunityRaw(row))
  await updateStatus(opportunityId, 'application_package', applicationPackage)
  return applicationPackage
}
