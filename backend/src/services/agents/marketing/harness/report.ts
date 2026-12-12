import { passesPrefilter, type PassesPrefilter } from './labeled'
import type { ItemRun, VariantOutcome } from './run'
import type { RunPlan, VariantName } from './plan'

const VARIANT_ORDER: VariantName[] = ['off', 'shadow', 'capped']
const SURFACED = new Set(['MATCH', 'REVIEW'])

export interface Disagreement {
  id: string
  title: string
  label: string
  status: string | null
  score: number | null
}

export interface VariantSummary {
  variant: VariantName
  /** Postings the free hard filters stopped before the model: left out of every count below. */
  hardFiltered: number
  /** Statuses of the postings the model scored (hard-filtered ones excluded). */
  byStatus: Record<string, number>
  errors: number
  /** Of the items labelled yes / no: how many ended MATCH or REVIEW (a human would see them). */
  yes: { total: number; surfaced: number; matched: number; meanScore: number | null }
  no: { total: number; surfaced: number; matched: number; meanScore: number | null }
  /** Yes/no agreement: yes surfaced (MATCH or REVIEW) or no REJECTED counts as agreeing. Failed items are left out. */
  agreement: { agree: number; total: number; rate: number | null; disagreements: Disagreement[] }
  withMissingMandatory: number
  capped: number
}

export interface ItemChange {
  id: string
  title: string
  label: string
  baselineScore: number | null
  variantScore: number | null
  baselineStatus: string | null
  variantStatus: string | null
  missingMandatory: string[]
}

/** Score movement per posting between two variants, over the items scored in both. */
export interface ScoreShift {
  items: number
  /** Mean of (variant - baseline), signed. */
  mean: number | null
  meanAbsolute: number | null
  maxAbsolute: number
  maxAbsoluteItem: { id: string; title: string; baseline: number; variant: number } | null
}

export interface Comparison {
  baseline: VariantName
  variant: VariantName
  shift: ScoreShift
  changed: ItemChange[]
  yesLostMatch: ItemChange[]
}

/** The same summaries and comparisons for the postings in one Jobicy pre-filter group. */
export interface PrefilterGroup {
  passesPrefilter: PassesPrefilter
  items: number
  summaries: VariantSummary[]
  comparisons: Comparison[]
}

/** Jobicy postings only: how the pre-filter lines up with the human labels (the aim: no yes is blocked). */
export interface PrefilterVsLabel {
  yes: { passes: number; blocked: number }
  no: { passes: number; blocked: number }
  blockedYes: { id: string; title: string }[]
}

/** A labelled-yes posting that did not end MATCH or REVIEW in a variant, with the matcher's own words. */
export interface MissedYes {
  id: string
  title: string
  company: string | null
  status: string | null
  score: number | null
  hardFilter: string | null
  summary: string | null
  fitRationale: string | null
  redFlags: string[]
}

/** A Jobicy posting that passes the pre-filter but was labelled no: what the matcher made of it. */
export interface PassedButNo {
  id: string
  title: string
  company: string | null
  outcomes: Partial<Record<VariantName, { status: string | null; score: number | null; hardFilter: string | null }>>
}

/** What the model returned for missing_mandatory on one posting (shadow run), accepted and rejected. */
export interface MissingMandatoryReturned {
  id: string
  title: string
  company: string | null
  label: string
  hardFilter: string | null
  accepted: { requirement: string; evidence: string }[]
  rejected: { raw: unknown; reason: string }[]
}

export interface HarnessDetails {
  missedYes: { variant: VariantName; items: MissedYes[] }[]
  passedPrefilterButNo: PassedButNo[]
  missingMandatoryReturned: MissingMandatoryReturned[]
}

export interface HarnessReport {
  generatedAt: string
  plan: RunPlan
  summaries: VariantSummary[]
  comparisons: Comparison[]
  byPrefilter: PrefilterGroup[]
  prefilterVsLabel: PrefilterVsLabel
  details: HarnessDetails
  items: { id: string; label: string; title: string; company: string | null; outcomes: ItemRun['outcomes'] }[]
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function mean(values: number[]): number | null {
  return values.length === 0 ? null : round1(values.reduce((a, b) => a + b, 0) / values.length)
}

function sideSummary(runs: ItemRun[], variant: VariantName, label: 'yes' | 'no') {
  const outcomes = runs.filter(run => run.item.label === label).map(run => run.outcomes[variant])
  return {
    total: outcomes.length,
    surfaced: outcomes.filter(o => o?.status && SURFACED.has(o.status)).length,
    matched: outcomes.filter(o => o?.status === 'MATCH').length,
    meanScore: mean(outcomes.flatMap(o => (o?.score != null ? [o.score] : []))),
  }
}

function agrees(label: string, outcome: VariantOutcome): boolean {
  const surfaced = outcome.status !== null && SURFACED.has(outcome.status)
  return label === 'yes' ? surfaced : !surfaced
}

function agreementSummary(runs: ItemRun[], variant: VariantName): VariantSummary['agreement'] {
  const scored = runs.filter(run => run.outcomes[variant] && run.outcomes[variant]!.status !== null)
  const disagreements: Disagreement[] = scored
    .filter(run => !agrees(run.item.label, run.outcomes[variant]!))
    .map(run => ({ id: run.item.id, title: run.item.opportunity.title, label: run.item.label, status: run.outcomes[variant]!.status, score: run.outcomes[variant]!.score }))
  const agree = scored.length - disagreements.length
  return { agree, total: scored.length, rate: scored.length === 0 ? null : round1((agree / scored.length) * 100), disagreements }
}

export function summarizeVariant(allRuns: ItemRun[], variant: VariantName): VariantSummary {
  // A posting a hard filter stopped says nothing about the matcher (it was never scored), so it stays
  // out of the status counts, the yes/no counts and the agreement; it is only counted in hardFiltered.
  const runs = allRuns.filter(run => !run.outcomes[variant]?.hardFilter)
  const outcomes = runs.map(run => run.outcomes[variant]).filter((o): o is VariantOutcome => Boolean(o))
  const byStatus: Record<string, number> = {}
  for (const outcome of outcomes) if (outcome.status) byStatus[outcome.status] = (byStatus[outcome.status] ?? 0) + 1
  return {
    variant,
    hardFiltered: allRuns.filter(run => run.outcomes[variant]?.hardFilter).length,
    byStatus,
    errors: outcomes.filter(o => o.error !== null).length,
    yes: sideSummary(runs, variant, 'yes'),
    no: sideSummary(runs, variant, 'no'),
    agreement: agreementSummary(runs, variant),
    withMissingMandatory: outcomes.filter(o => o.missingMandatory.length > 0).length,
    capped: outcomes.filter(o => o.scoreBeforeCap !== null).length,
  }
}

function scoreShift(runs: ItemRun[], baseline: VariantName, variant: VariantName): ScoreShift {
  const deltas: { id: string; title: string; baseline: number; variant: number }[] = []
  for (const run of runs) {
    const base = run.outcomes[baseline]?.score
    const other = run.outcomes[variant]?.score
    if (base != null && other != null) deltas.push({ id: run.item.id, title: run.item.opportunity.title, baseline: base, variant: other })
  }
  const diffs = deltas.map(d => d.variant - d.baseline)
  const worst = deltas.reduce<(typeof deltas)[number] | null>((best, d) => (best === null || Math.abs(d.variant - d.baseline) > Math.abs(best.variant - best.baseline) ? d : best), null)
  return {
    items: deltas.length,
    mean: mean(diffs),
    meanAbsolute: mean(diffs.map(Math.abs)),
    maxAbsolute: worst ? Math.abs(worst.variant - worst.baseline) : 0,
    maxAbsoluteItem: worst && Math.abs(worst.variant - worst.baseline) > 0 ? worst : null,
  }
}

/** Same postings, baseline vs another variant: score shift statistics and every item whose score or status differs. */
export function compareVariants(runs: ItemRun[], baseline: VariantName, variant: VariantName): Comparison {
  const changed: ItemChange[] = []
  for (const run of runs) {
    const base = run.outcomes[baseline]
    const other = run.outcomes[variant]
    if (!base || !other || (base.score === other.score && base.status === other.status)) continue
    changed.push({
      id: run.item.id,
      title: run.item.opportunity.title,
      label: run.item.label,
      baselineScore: base.score,
      variantScore: other.score,
      baselineStatus: base.status,
      variantStatus: other.status,
      missingMandatory: other.missingMandatory.map(item => item.requirement),
    })
  }
  return {
    baseline,
    variant,
    shift: scoreShift(runs, baseline, variant),
    changed,
    yesLostMatch: changed.filter(c => c.label === 'yes' && c.baselineStatus === 'MATCH' && c.variantStatus !== 'MATCH'),
  }
}

function analyze(runs: ItemRun[]): { summaries: VariantSummary[]; comparisons: Comparison[] } {
  const present = VARIANT_ORDER.filter(variant => runs.some(run => run.outcomes[variant]))
  const [baseline, ...others] = present
  return {
    summaries: present.map(variant => summarizeVariant(runs, variant)),
    comparisons: [
      ...others.map(variant => compareVariants(runs, baseline, variant)),
      // The cap's own effect: same model answer, no sampling noise between two runs.
      ...(present.includes('shadow') && present.includes('capped') ? [compareVariants(runs, 'shadow', 'capped')] : []),
    ],
  }
}

const PREFILTER_GROUPS: PassesPrefilter[] = ['yes', 'no', 'n/a']

function prefilterVsLabel(runs: ItemRun[]): PrefilterVsLabel {
  const jobicy = runs.filter(run => passesPrefilter(run.item) !== 'n/a')
  const count = (label: string, passes: boolean) => jobicy.filter(run => run.item.label === label && (passesPrefilter(run.item) === 'yes') === passes).length
  return {
    yes: { passes: count('yes', true), blocked: count('yes', false) },
    no: { passes: count('no', true), blocked: count('no', false) },
    blockedYes: jobicy.filter(run => run.item.label === 'yes' && passesPrefilter(run.item) === 'no').map(run => ({ id: run.item.id, title: run.item.opportunity.title })),
  }
}

function missedYes(runs: ItemRun[], variant: VariantName): MissedYes[] {
  return runs
    .filter(run => run.item.label === 'yes' && run.outcomes[variant])
    .filter(run => {
      const status = run.outcomes[variant]!.status
      return status === null || !SURFACED.has(status)
    })
    .map(run => {
      const o = run.outcomes[variant]!
      return {
        id: run.item.id,
        title: run.item.opportunity.title,
        company: run.item.opportunity.client.name,
        status: o.status,
        score: o.score,
        hardFilter: o.hardFilter,
        summary: o.summary ?? o.error,
        fitRationale: o.fitRationale,
        redFlags: o.redFlags,
      }
    })
}

function passedButNo(runs: ItemRun[]): PassedButNo[] {
  return runs
    .filter(run => run.item.label === 'no' && passesPrefilter(run.item) === 'yes')
    .map(run => ({
      id: run.item.id,
      title: run.item.opportunity.title,
      company: run.item.opportunity.client.name,
      outcomes: Object.fromEntries(
        VARIANT_ORDER.filter(v => run.outcomes[v]).map(v => [v, { status: run.outcomes[v]!.status, score: run.outcomes[v]!.score, hardFilter: run.outcomes[v]!.hardFilter }])
      ),
    }))
}

function missingMandatoryReturned(runs: ItemRun[]): MissingMandatoryReturned[] {
  return runs.flatMap(run => {
    const o = run.outcomes.shadow
    if (!o || (o.missingMandatory.length === 0 && o.rejectedMissingMandatoryItems.length === 0)) return []
    return [{
      id: run.item.id,
      title: run.item.opportunity.title,
      company: run.item.opportunity.client.name,
      label: run.item.label,
      hardFilter: o.hardFilter,
      accepted: o.missingMandatory,
      rejected: o.rejectedMissingMandatoryItems,
    }]
  })
}

function buildDetails(runs: ItemRun[]): HarnessDetails {
  const present = VARIANT_ORDER.filter(variant => runs.some(run => run.outcomes[variant]))
  return {
    missedYes: present.map(variant => ({ variant, items: missedYes(runs, variant) })),
    passedPrefilterButNo: passedButNo(runs),
    missingMandatoryReturned: missingMandatoryReturned(runs),
  }
}

export function buildReport(runs: ItemRun[], plan: RunPlan, now: Date = new Date()): HarnessReport {
  return {
    generatedAt: now.toISOString(),
    plan,
    ...analyze(runs),
    byPrefilter: PREFILTER_GROUPS.flatMap(group => {
      const subset = runs.filter(run => passesPrefilter(run.item) === group)
      return subset.length === 0 ? [] : [{ passesPrefilter: group, items: subset.length, ...analyze(subset) }]
    }),
    prefilterVsLabel: prefilterVsLabel(runs),
    details: buildDetails(runs),
    items: runs.map(run => ({ id: run.item.id, label: run.item.label, title: run.item.opportunity.title, company: run.item.opportunity.client.name, outcomes: run.outcomes })),
  }
}

export function renderPlanText(plan: RunPlan): string {
  const codes = Object.entries(plan.hardFilteredByCode).map(([code, n]) => `${code} ${n}`).join(', ') || 'none'
  const derived = plan.derived.length > 0 ? `\nderived in code, no model call: ${plan.derived.join(', ')}` : ''
  return [
    `items: ${plan.items}`,
    `stopped by the free hard filters: ${plan.hardFiltered} (${codes})`,
    `model calls per variant: ${plan.modelCallsPerVariant}  x  variants [${plan.variants.join(', ')}]  =  ${plan.modelCalls}`,
    `estimated cost: $${plan.estimatedCostUsd.toFixed(3)}  (${plan.modelCalls} x $${plan.costPerCallUsd} per call, measured matcher cost)${derived}`,
  ].join('\n')
}

function fmt(value: number | null): string {
  return value === null ? '-' : String(value)
}

function renderAnalysis(lines: string[], level: string, summaries: VariantSummary[], comparisons: Comparison[]): void {
  lines.push('| variant | hard-filtered (excluded) | MATCH | REVIEW | REJECTED | errors | yes surfaced | yes mean | no surfaced | no mean | agreement | missing_mandatory | capped |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const s of summaries) {
    const agreement = s.agreement.rate === null ? '-' : `${s.agreement.agree}/${s.agreement.total} (${s.agreement.rate}%)`
    lines.push(
      `| ${s.variant} | ${s.hardFiltered} | ${s.byStatus.MATCH ?? 0} | ${s.byStatus.REVIEW ?? 0} | ${s.byStatus.REJECTED ?? 0} | ${s.errors} | ${s.yes.surfaced}/${s.yes.total} | ${fmt(s.yes.meanScore)} | ${s.no.surfaced}/${s.no.total} | ${fmt(s.no.meanScore)} | ${agreement} | ${s.withMissingMandatory} | ${s.capped} |`
    )
  }
  for (const c of comparisons) {
    const { shift } = c
    lines.push('', `${level} ${c.baseline} -> ${c.variant}: ${c.changed.length} changed, ${c.yesLostMatch.length} labelled-yes lost MATCH`, '')
    lines.push(`score shift over ${shift.items} postings: mean ${fmt(shift.mean)}, mean absolute ${fmt(shift.meanAbsolute)}, max absolute ${shift.maxAbsolute}${shift.maxAbsoluteItem ? ` (${shift.maxAbsoluteItem.title}: ${shift.maxAbsoluteItem.baseline} -> ${shift.maxAbsoluteItem.variant})` : ''}`, '')
    for (const change of c.changed) {
      lines.push(`- [${change.label}] ${change.title}: ${change.baselineStatus} ${change.baselineScore} -> ${change.variantStatus} ${change.variantScore}${change.missingMandatory.length ? ` (missing: ${change.missingMandatory.join('; ')})` : ''}`)
    }
  }
  for (const s of summaries) {
    if (s.agreement.disagreements.length === 0) continue
    lines.push('', `${level} ${s.variant}: disagreements with the yes/no labels`, '')
    for (const d of s.agreement.disagreements) lines.push(`- [${d.label}] ${d.title}: ${d.status} ${fmt(d.score)}`)
  }
}

export function renderReportMarkdown(report: HarnessReport): string {
  const lines = ['# Matcher harness report', '', `Generated ${report.generatedAt}`, '', '```', renderPlanText(report.plan), '```', '']
  const v = report.prefilterVsLabel
  lines.push('## Jobicy pre-filter vs your labels', '', `yes: ${v.yes.passes} pass, ${v.yes.blocked} blocked; no: ${v.no.passes} pass, ${v.no.blocked} blocked`)
  if (v.blockedYes.length > 0) lines.push(`blocked yes (false negatives): ${v.blockedYes.map(b => b.title).join('; ')}`)
  lines.push('', '## All postings', '')
  renderAnalysis(lines, '###', report.summaries, report.comparisons)
  for (const group of report.byPrefilter) {
    lines.push('', `## passes_prefilter = ${group.passesPrefilter} (${group.items} postings)`, '')
    renderAnalysis(lines, '###', group.summaries, group.comparisons)
  }
  renderDetails(lines, report.details)
  return lines.join('\n') + '\n'
}

function renderDetails(lines: string[], details: HarnessDetails): void {
  lines.push('', '## Labelled yes that did not end MATCH or REVIEW', '')
  for (const { variant, items } of details.missedYes) {
    lines.push(`### ${variant}: ${items.length}`)
    for (const m of items) {
      lines.push(`- ${m.title} (${m.company ?? '-'}): ${m.status ?? 'error'} ${fmt(m.score)}${m.hardFilter ? ` [hard filter ${m.hardFilter}]` : ''}`)
      if (m.summary) lines.push(`  - summary: ${m.summary}`)
      if (m.fitRationale) lines.push(`  - rationale: ${m.fitRationale}`)
      if (m.redFlags.length > 0) lines.push(`  - red flags: ${m.redFlags.join(', ')}`)
    }
  }
  lines.push('', '## Jobicy: passes the pre-filter, labelled no', '')
  for (const p of details.passedPrefilterButNo) {
    const cells = Object.entries(p.outcomes).map(([v, o]) => `${v} ${o?.status ?? 'error'} ${fmt(o?.score ?? null)}${o?.hardFilter ? ` (${o.hardFilter})` : ''}`)
    lines.push(`- ${p.title} (${p.company ?? '-'}): ${cells.join('; ')}`)
  }
  lines.push('', '## missing_mandatory returned by the model (shadow run)', '')
  for (const m of details.missingMandatoryReturned) {
    lines.push(`- [${m.label}] ${m.title} (${m.company ?? '-'})`)
    for (const a of m.accepted) lines.push(`  - accepted: ${a.requirement} | ${a.evidence}`)
    for (const r of m.rejected) lines.push(`  - rejected (${r.reason}): ${JSON.stringify(r.raw)}`)
  }
}
