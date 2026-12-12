import { buildLabeled, descriptionHead, requirementLines, type Candidate, type JobSource } from '../../../../src/services/agents/marketing/harness/build'
import { parseLabeledJsonl, passesPrefilter, serializeLabeledItem, type LabeledItem } from '../../../../src/services/agents/marketing/harness/labeled'
import { planRun } from '../../../../src/services/agents/marketing/harness/plan'
import { runHarness, type Scorer } from '../../../../src/services/agents/marketing/harness/run'
import { buildReport, renderReportMarkdown } from '../../../../src/services/agents/marketing/harness/report'
import type { MatchResult } from '../../../../src/services/agents/marketing/matcher'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(platform: OpportunityRaw['platform'], title: string, company: string, id: string): OpportunityRaw {
  return {
    platform, platform_job_id: id, original_url: `https://example.test/${id}`, title, description_raw: 'Full-time remote role.',
    posted_at: new Date('2026-10-01T10:00:00Z'), budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true, location: 'Worldwide', client: { name: company, country: null, rating: null, reviews_count: null }, employment_hint: 'full_time',
  }
}

const CANDIDATES: Candidate[] = [
  { source: 'jobicy', title: 'Software Engineer', company: 'Dune', url: 'u1' },
  { source: 'jobicy', title: 'Account Executive', company: 'Dandy', url: 'u2' },
  { source: 'himalayas', title: 'Staff Engineer', company: 'G2i', url: 'u3' },
  { source: 'himalayas', title: 'AI & Compliance Specialist', company: 'LUZA Group', url: 'u4' },
]

const JOBS = new Map<string, JobSource>([
  ['u1', { opportunity: opportunity('jobicy', 'Software Engineer', 'Dune', 'j1'), industries: ['Software Engineering'] }],
  ['u2', { opportunity: opportunity('jobicy', 'Account Executive', 'Dandy', 'j2'), industries: ['Sales'] }],
  ['u3', { opportunity: opportunity('himalayas', 'Staff Engineer', 'G2i', 'h3') }],
  ['u4', { opportunity: opportunity('himalayas', 'AI & Compliance Specialist', 'LUZA Group', 'h4') }],
])

describe('passes_prefilter (calculated)', () => {
  const jobicy = (title: string, industries: string[]): LabeledItem => ({ id: 'x', label: 'no', opportunity: opportunity('jobicy', title, 'Co', 'x'), industries })

  test('yes/no for Jobicy from the current pre-filter, n/a for every other source', () => {
    expect(passesPrefilter(jobicy('Platform Engineer', ['DevOps & Infrastructure']))).toBe('yes')
    expect(passesPrefilter(jobicy('Account Executive', ['Sales']))).toBe('no')
    expect(passesPrefilter({ id: 'h', label: 'no', opportunity: opportunity('himalayas', 'Account Executive', 'Co', 'h') })).toBe('n/a')
  })

  test('is written to the file, but always recomputed on read (a stale value is ignored)', () => {
    const item = jobicy('Account Executive', ['Sales'])
    const line = serializeLabeledItem(item)
    expect(JSON.parse(line).passes_prefilter).toBe('no')
    const stale = line.replace('"passes_prefilter":"no"', '"passes_prefilter":"yes"')
    expect(passesPrefilter(parseLabeledJsonl(stale)[0])).toBe('no')
  })
})

describe('buildLabeled', () => {
  const marks = { yes: [{ title: 'Software Engineer', company: 'Dune' }, { title: 'Staff Engineer', company: 'G2i' }], pending: [{ title: 'AI & Compliance Specialist', company: 'LUZA Group' }] }

  test('yes marks are yes, pending ones are left out and returned, everything else is no', () => {
    const { items, pending } = buildLabeled(CANDIDATES, JOBS, marks)
    expect(items.map(i => [i.opportunity.title, i.label])).toEqual([['Software Engineer', 'yes'], ['Account Executive', 'no'], ['Staff Engineer', 'yes']])
    expect(pending.map(p => p.candidate.title)).toEqual(['AI & Compliance Specialist'])
    expect(items[0]).toMatchObject({ id: 'jobicy:j1', industries: ['Software Engineering'] })
    expect(items[2].industries).toBeUndefined()
  })

  test('titles and companies are matched ignoring case, accents and punctuation', () => {
    const { items } = buildLabeled(CANDIDATES, JOBS, { yes: [{ title: 'software engineer', company: 'DUNE' }], pending: [] })
    expect(items.filter(i => i.label === 'yes').map(i => i.opportunity.title)).toEqual(['Software Engineer'])
  })

  test('a mark that matches no candidate, a double mark and a missing fixture all throw', () => {
    expect(() => buildLabeled(CANDIDATES, JOBS, { yes: [{ title: 'Software Enginer', company: 'Dune' }], pending: [] })).toThrow('matches no candidate')
    expect(() => buildLabeled(CANDIDATES, JOBS, { yes: [marks.yes[0]], pending: [marks.yes[0]] })).toThrow('both yes and pending')
    expect(() => buildLabeled(CANDIDATES, new Map(), marks)).toThrow('no fixture data')
  })

  test('the built file round-trips through the harness loader', () => {
    const { items } = buildLabeled(CANDIDATES, JOBS, marks)
    const parsed = parseLabeledJsonl(items.map(serializeLabeledItem).join('\n'))
    expect(parsed.map(p => p.label)).toEqual(['yes', 'no', 'yes'])
    expect(parsed[0].industries).toEqual(['Software Engineering'])
  })
})

describe('pending helpers', () => {
  test('descriptionHead cuts at a word boundary near 800 characters', () => {
    const head = descriptionHead('word '.repeat(400))
    expect(head.length).toBeLessThanOrEqual(801)
    expect(head.endsWith('word…')).toBe(true)
    expect(descriptionHead('short')).toBe('short')
  })

  test('requirementLines lists what sits under a requirements heading only', () => {
    const description = ['About us.', 'Responsibilities:', 'Own the roadmap', 'Who You Are:', '5+ years of Go', 'Strong communication', "What you'll get:", 'Remote work'].join('\n')
    expect(requirementLines(description)).toEqual(['5+ years of Go', 'Strong communication'])
  })
})

function result(score: number, status: MatchResult['status'], extra: Partial<MatchResult> = {}): MatchResult {
  return { status, score, priority: null, hard_filter_triggered: null, score_breakdown: null, match_summary: '', fit_rationale: null, red_flags: [], keyword_bump: { keywords_matched: [], points_added: 0 }, opportunity_type: 'inbound_employment', ...extra }
}

describe('report split by passes_prefilter', () => {
  const items: LabeledItem[] = [
    { id: 'j-yes-pass', label: 'yes', opportunity: opportunity('jobicy', 'Software Engineer', 'Dune', 'a'), industries: ['Software Engineering'] },
    { id: 'j-no-pass', label: 'no', opportunity: opportunity('jobicy', 'Platform Engineer', 'Co', 'b'), industries: ['DevOps & Infrastructure'] },
    { id: 'j-yes-blocked', label: 'yes', opportunity: opportunity('jobicy', 'Account Executive', 'Co', 'c'), industries: ['Sales'] },
    { id: 'j-no-blocked', label: 'no', opportunity: opportunity('jobicy', 'Executive Assistant', 'Co', 'd'), industries: ['Admin & Virtual Assistance'] },
    { id: 'h-yes', label: 'yes', opportunity: opportunity('himalayas', 'AI / ML Engineer', 'Openwave', 'e') },
  ]
  const scorer: Scorer = async opp => (opp.title === 'Executive Assistant' ? result(20, 'REJECTED') : result(75, 'MATCH'))

  test('groups the postings by the calculated field and reports the pre-filter against the labels', async () => {
    const runs = await runHarness(items, ['off'], scorer)
    const report = buildReport(runs, planRun(items, ['off']))

    expect(report.byPrefilter.map(g => [g.passesPrefilter, g.items])).toEqual([['yes', 2], ['no', 2], ['n/a', 1]])
    expect(report.byPrefilter[1].summaries[0]).toMatchObject({ variant: 'off', yes: { total: 1, surfaced: 1 }, no: { total: 1, surfaced: 0 } })
    expect(report.prefilterVsLabel).toEqual({
      yes: { passes: 1, blocked: 1 },
      no: { passes: 1, blocked: 1 },
      blockedYes: [{ id: 'j-yes-blocked', title: 'Account Executive' }],
    })

    const markdown = renderReportMarkdown(report)
    expect(markdown).toContain('yes: 1 pass, 1 blocked; no: 1 pass, 1 blocked')
    expect(markdown).toContain('blocked yes (false negatives): Account Executive')
    expect(markdown).toContain('## passes_prefilter = n/a (1 postings)')
  })

  test('with no Jobicy postings there is no pre-filter noise: only the n/a group', async () => {
    const runs = await runHarness([items[4]], ['off'], scorer)
    const report = buildReport(runs, planRun([items[4]], ['off']))
    expect(report.byPrefilter.map(g => g.passesPrefilter)).toEqual(['n/a'])
    expect(report.prefilterVsLabel.blockedYes).toEqual([])
  })
})

describe('report details requested for the real run', () => {
  const REQ = { requirement: '5y Salesforce', evidence: 'Requires 5y Salesforce' }
  const BAD = { raw: { requirement: 'AWS', evidence: 'AWS is required' }, reason: 'evidence is not in the description' }
  const items: LabeledItem[] = [
    { id: 'yes-low', label: 'yes', opportunity: opportunity('himalayas', 'Staff Engineer', 'G2i', 'a') },
    { id: 'yes-top', label: 'yes', opportunity: opportunity('himalayas', 'AI / ML Engineer', 'Openwave', 'b') },
    { id: 'no-pass', label: 'no', opportunity: opportunity('jobicy', 'Backend Engineer', 'Pleo', 'c'), industries: ['Software Engineering'] },
  ]
  const scorer: Scorer = async (opp, flags) => {
    const shadow = flags.missingMandatoryPrompt
    if (opp.title === 'Staff Engineer') return { ...result(40, 'REJECTED'), match_summary: 'Score 40 — below threshold.', red_flags: ['SENIORITY'] }
    if (opp.title === 'AI / ML Engineer') return result(shadow ? 80 : 78, 'MATCH', shadow ? { missing_mandatory: [REQ], missing_mandatory_rejected_items: [BAD], missing_mandatory_rejected: 1 } : {})
    return result(shadow ? 66 : 64, 'MATCH')
  }

  test('yes postings that are not MATCH/REVIEW come with the matcher summary and red flags, per variant', async () => {
    const runs = await runHarness(items, ['off', 'shadow'], scorer)
    const { details } = buildReport(runs, planRun(items, ['off', 'shadow']))
    const off = details.missedYes.find(d => d.variant === 'off')!
    expect(off.items).toEqual([expect.objectContaining({ title: 'Staff Engineer', status: 'REJECTED', score: 40, summary: 'Score 40 — below threshold.', redFlags: ['SENIORITY'] })])
    expect(details.missedYes.map(d => d.variant)).toEqual(['off', 'shadow', 'capped'])
  })

  test('Jobicy postings that pass the pre-filter but are labelled no list their score per variant', async () => {
    const runs = await runHarness(items, ['off', 'shadow'], scorer)
    const { details } = buildReport(runs, planRun(items, ['off', 'shadow']))
    expect(details.passedPrefilterButNo).toEqual([
      { id: 'no-pass', title: 'Backend Engineer', company: 'Pleo', outcomes: { off: { status: 'MATCH', score: 64, hardFilter: null }, shadow: { status: 'MATCH', score: 66, hardFilter: null }, capped: { status: 'MATCH', score: 66, hardFilter: null } } },
    ])
  })

  test('missing_mandatory returned lists the accepted items and the rejected ones with their reason', async () => {
    const runs = await runHarness(items, ['off', 'shadow'], scorer)
    const { details } = buildReport(runs, planRun(items, ['off', 'shadow']))
    expect(details.missingMandatoryReturned).toEqual([
      { id: 'yes-top', title: 'AI / ML Engineer', company: 'Openwave', label: 'yes', hardFilter: null, accepted: [REQ], rejected: [BAD] },
    ])
    expect(renderReportMarkdown(buildReport(runs, planRun(items, ['off', 'shadow'])))).toContain('rejected (evidence is not in the description)')
  })

  test('the cap is also compared against the shadow run itself (no sampling noise)', async () => {
    const runs = await runHarness(items, ['off', 'shadow'], scorer)
    const { comparisons } = buildReport(runs, planRun(items, ['off', 'shadow']))
    expect(comparisons.map(c => `${c.baseline}->${c.variant}`)).toEqual(['off->shadow', 'off->capped', 'shadow->capped'])
    const cap = comparisons[2]
    expect(cap.changed.map(c => c.id)).toEqual(['yes-top'])
    expect(cap.shift).toMatchObject({ items: 3, maxAbsolute: 11 })
    expect(cap.yesLostMatch).toEqual([])
  })
})

describe('postings stopped by the hard filters stay out of the counts and the agreement', () => {
  const items: LabeledItem[] = [
    { id: 'm-yes', label: 'yes', opportunity: opportunity('himalayas', 'AI / ML Engineer', 'Openwave', 'a') },
    { id: 'm-no', label: 'no', opportunity: opportunity('himalayas', 'Account Manager', 'Co', 'b') },
    { id: 'f-no-1', label: 'no', opportunity: opportunity('himalayas', 'German speaking Manager', 'Nezasa', 'c') },
    { id: 'f-no-2', label: 'no', opportunity: opportunity('himalayas', 'Old posting', 'lemon.io', 'd') },
  ]
  const filtered: Record<string, MatchResult['hard_filter_triggered']> = { 'German speaking Manager': 'LANGUAGE_NOT_SPOKEN', 'Old posting': 'STALE_POSTING' }
  const scorer: Scorer = async opp => {
    const code = filtered[opp.title]
    if (code) return { ...result(0, 'REJECTED'), score: null, hard_filter_triggered: code }
    return opp.title === 'AI / ML Engineer' ? result(60, 'MATCH') : result(20, 'REJECTED')
  }

  test('they are counted once in hardFiltered and excluded from statuses, yes/no counts and agreement', async () => {
    const runs = await runHarness(items, ['off', 'shadow'], scorer)
    const report = buildReport(runs, planRun(items, ['off', 'shadow']))

    for (const summary of report.summaries) {
      expect(summary.hardFiltered).toBe(2)
      expect(summary.byStatus).toEqual({ MATCH: 1, REJECTED: 1 })
      expect(summary.no).toMatchObject({ total: 1, surfaced: 0 })
      expect(summary.agreement).toMatchObject({ agree: 2, total: 2, rate: 100, disagreements: [] })
    }
  })

  test('the markdown table shows the excluded count and the grouped tables follow the same rule', async () => {
    const runs = await runHarness(items, ['off'], scorer)
    const report = buildReport(runs, planRun(items, ['off']))
    expect(renderReportMarkdown(report)).toContain('| variant | hard-filtered (excluded) |')
    expect(report.byPrefilter[0].summaries[0]).toMatchObject({ hardFiltered: 2, agreement: { total: 2 } })
  })

  test('a labelled-yes posting that a hard filter stopped is still listed among the misses, with its filter', async () => {
    const stopped: LabeledItem[] = [{ id: 'y-f', label: 'yes', opportunity: opportunity('himalayas', 'Old posting', 'lemon.io', 'e') }]
    const runs = await runHarness(stopped, ['off'], scorer)
    const { details, summaries } = buildReport(runs, planRun(stopped, ['off']))
    expect(details.missedYes[0].items[0]).toMatchObject({ title: 'Old posting', hardFilter: 'STALE_POSTING' })
    expect(summaries[0].agreement.total).toBe(0)
  })
})
