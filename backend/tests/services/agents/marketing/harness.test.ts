import { parseLabeledJsonl, serializeLabeledItem, type LabeledItem } from '../../../../src/services/agents/marketing/harness/labeled'
import { COMPARE_VARIANTS, MATCHER_COST_USD_PER_CALL, VARIANT_FLAGS, planRun } from '../../../../src/services/agents/marketing/harness/plan'
import { runHarness, type Scorer } from '../../../../src/services/agents/marketing/harness/run'
import { buildReport, renderPlanText, renderReportMarkdown } from '../../../../src/services/agents/marketing/harness/report'
import type { MatchResult } from '../../../../src/services/agents/marketing/matcher'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'himalayas',
    platform_job_id: 'h-1',
    original_url: 'https://himalayas.app/x',
    title: 'AI Automation Specialist',
    description_raw: 'Full-time remote role building AI automations.',
    posted_at: new Date('2026-10-01T10:00:00Z'),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme', country: null, rating: null, reviews_count: null },
    employment_hint: 'full_time',
    ...overrides,
  }
}

function item(id: string, label: 'yes' | 'no', overrides: Partial<OpportunityRaw> = {}): LabeledItem {
  return { id, label, opportunity: opportunity(overrides) }
}

const ITEMS = [
  item('a', 'yes'),
  item('b', 'no', { title: 'Backend Engineer', employment_hint: 'full_time' }),
  item('c', 'yes', { title: 'Platform Engineer', description_raw: 'Legacy infrastructure only.' }), // OFF_PROFILE_STACK, free
  item('d', 'no', { remote: false }), // NOT_REMOTE, free
]

// The hard filters read Date.now() (STALE_POSTING: 14d freelance, 30d employment). The fixtures are
// posted on 2026-10-01, so pin the clock to 3 days later or they go stale as the real date moves on.
const PINNED_NOW = new Date('2026-10-04T12:00:00Z').getTime()

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('labeled.jsonl', () => {
  test('round-trips, reviving posted_at', () => {
    const text = ITEMS.map(serializeLabeledItem).join('\n') + '\n'
    const parsed = parseLabeledJsonl(text)
    expect(parsed).toHaveLength(4)
    expect(parsed[0].opportunity.posted_at).toEqual(new Date('2026-10-01T10:00:00Z'))
    expect(parsed[0].label).toBe('yes')
  })

  test('rejects bad JSON, a bad label, a missing field and duplicate ids, naming the line', () => {
    const good = serializeLabeledItem(ITEMS[0])
    expect(() => parseLabeledJsonl(`${good}\n{nope`)).toThrow('line 2: not valid JSON')
    expect(() => parseLabeledJsonl(good.replace('"label":"yes"', '"label":"maybe"'))).toThrow(/line 1: label/)
    expect(() => parseLabeledJsonl(good.replace('"title":"AI Automation Specialist",', ''))).toThrow(/opportunity\.title/)
    expect(() => parseLabeledJsonl(`${good}\n${good}`)).toThrow('duplicate id "a"')
  })
})

describe('planRun (--dry)', () => {
  test('counts the free hard-filter stops and prices only the model calls, per runnable variant', () => {
    const one = planRun(ITEMS, ['off'])
    expect(one).toMatchObject({ items: 4, hardFiltered: 2, modelCallsPerVariant: 2, modelCalls: 2 })
    expect(one.hardFilteredByCode).toEqual({ OFF_PROFILE_STACK: 1, NOT_REMOTE: 1 })
    expect(one.estimatedCostUsd).toBeCloseTo(2 * MATCHER_COST_USD_PER_CALL, 6)
    expect(one.derived).toEqual([])

    const compare = planRun(ITEMS, COMPARE_VARIANTS)
    expect(compare.variants).toEqual(['off', 'shadow'])
    expect(compare.derived).toEqual(['capped']) // free: derived from shadow, never a model call
    expect(compare.modelCalls).toBe(4)
    expect(compare.estimatedCostUsd).toBeCloseTo(4 * MATCHER_COST_USD_PER_CALL, 6)
  })

  test('renders the numbers a human needs before approving a spend', () => {
    const text = renderPlanText(planRun(ITEMS, COMPARE_VARIANTS))
    expect(text).toContain('items: 4')
    expect(text).toContain('model calls per variant: 2')
    expect(text).toContain('estimated cost: $0.084')
    expect(text).toContain('derived in code, no model call: capped')
  })

  test('planning never mutates the items', () => {
    const before = JSON.stringify(ITEMS.map(serializeLabeledItem))
    planRun(ITEMS, ['off', 'shadow'])
    expect(JSON.stringify(ITEMS.map(serializeLabeledItem))).toBe(before)
  })
})

const SALESFORCE = { requirement: '5y Salesforce', evidence: 'Requires 5y Salesforce' }
const CISSP = { requirement: 'CISSP', evidence: 'must have CISSP' }

function result(score: number | null, status: MatchResult['status'], extra: Partial<MatchResult> = {}): MatchResult {
  return {
    status, score, priority: null, hard_filter_triggered: null, score_breakdown: null, match_summary: '', fit_rationale: null,
    red_flags: [], keyword_bump: { keywords_matched: [], points_added: 0 }, opportunity_type: 'inbound_employment', ...extra,
  }
}

describe('runHarness + report: the same postings with the flag off and on', () => {
  // Fake model. Flag off: "a" scores 78. Shadow: the model also lists what is missing and, being a
  // second sample, scores "a" 80. "b" is a weak posting at 30 either way.
  const scorer: Scorer = async (opp, flags) => {
    if (opp.title === 'Backend Engineer') return result(30, 'REJECTED')
    if (!flags.missingMandatoryPrompt) return result(78, 'MATCH')
    return result(80, 'MATCH', { missing_mandatory: [SALESFORCE, CISSP] })
  }
  const modelItems = ITEMS.slice(0, 2)

  test('only off and shadow call the scorer, once each per item, with their own flags; capped never does', async () => {
    const seen: string[] = []
    const runs = await runHarness(modelItems, ['off', 'shadow'], async (opp, flags) => {
      seen.push(`${opp.title}:${flags.missingMandatoryPrompt}/${flags.missingMandatoryCap}`)
      return result(50, 'MATCH')
    })
    expect(seen).toEqual(['AI Automation Specialist:false/false', 'AI Automation Specialist:true/false', 'Backend Engineer:false/false', 'Backend Engineer:true/false'])
    expect(Object.keys(runs[0].outcomes)).toEqual(['off', 'shadow', 'capped'])
    expect(VARIANT_FLAGS.shadow).toEqual({ missingMandatoryPrompt: true, missingMandatoryCap: false })
  })

  test('a run without shadow derives nothing', async () => {
    const runs = await runHarness(modelItems, ['off'], scorer)
    expect(Object.keys(runs[0].outcomes)).toEqual(['off'])
  })

  test('a failing call is recorded as an error and the run continues', async () => {
    const runs = await runHarness(modelItems, ['off'], async opp => {
      if (opp.title === 'Backend Engineer') throw new Error('upstream 500')
      return result(60, 'MATCH')
    })
    expect(runs[0].outcomes.off?.status).toBe('MATCH')
    expect(runs[1].outcomes.off).toMatchObject({ status: null, error: 'upstream 500' })
  })

  test('the capped variant is derived from the shadow answer: two missing requirements cap 80 at 49 and REVIEW', async () => {
    const runs = await runHarness(modelItems, ['off', 'shadow'], scorer)
    expect(runs[0].outcomes.capped).toMatchObject({ score: 49, scoreBeforeCap: 80, status: 'REVIEW' })
    expect(runs[0].outcomes.capped?.redFlags).toEqual(expect.arrayContaining(['MISSING_MANDATORY_CAP', 'SCORE_IN_REVIEW_BAND']))
    expect(runs[1].outcomes.capped).toEqual(runs[1].outcomes.shadow) // nothing missing, nothing to cap
  })

  test('the report: statuses, score shift (mean and max) off vs shadow, and the cap effect', async () => {
    const runs = await runHarness(modelItems, ['off', 'shadow'], scorer)
    const report = buildReport(runs, planRun(modelItems, ['off', 'shadow']), new Date('2026-10-04T12:00:00Z'))

    expect(report.summaries.map(s => s.variant)).toEqual(['off', 'shadow', 'capped'])
    const [off, shadow, capped] = report.summaries
    expect(off.byStatus).toEqual({ MATCH: 1, REJECTED: 1 })
    expect(shadow.withMissingMandatory).toBe(1)
    expect(capped).toMatchObject({ capped: 1, byStatus: { REVIEW: 1, REJECTED: 1 } })

    const [offShadow, offCapped] = report.comparisons
    expect(offShadow.shift).toMatchObject({ items: 2, mean: 1, meanAbsolute: 1, maxAbsolute: 2 })
    expect(offShadow.shift.maxAbsoluteItem).toEqual({ id: 'a', title: 'AI Automation Specialist', baseline: 78, variant: 80 })
    expect(offShadow.changed.map(c => c.id)).toEqual(['a'])
    expect(offCapped.shift).toMatchObject({ items: 2, mean: -14.5, maxAbsolute: 29 })
    expect(offCapped.yesLostMatch.map(c => c.id)).toEqual(['a'])

    const markdown = renderReportMarkdown(report)
    expect(markdown).toContain('off -> shadow: 1 changed')
    expect(markdown).toContain('mean 1, mean absolute 1, max absolute 2')
    expect(markdown).toContain('off -> capped: 1 changed, 1 labelled-yes lost MATCH')
  })

  test('with labels: yes/no agreement per variant and the list of disagreements', async () => {
    const runs = await runHarness(modelItems, ['off', 'shadow'], scorer) // a: yes, b: no
    const [off, , capped] = buildReport(runs, planRun(modelItems, ['off', 'shadow'])).summaries

    expect(off.agreement).toMatchObject({ agree: 2, total: 2, rate: 100, disagreements: [] })
    expect(capped.agreement.rate).toBe(100) // REVIEW still counts as surfaced for a yes

    const flipped = modelItems.map(it => ({ ...it, label: it.label === 'yes' ? ('no' as const) : ('yes' as const) }))
    const bad = await runHarness(flipped, ['off'], scorer)
    const summary = buildReport(bad, planRun(flipped, ['off'])).summaries[0]
    expect(summary.agreement).toMatchObject({ agree: 0, total: 2, rate: 0 })
    expect(summary.agreement.disagreements.map(d => d.id)).toEqual(['a', 'b'])
  })
})
