// fetchAndMatch records the postings it did not score in funnel_by_source[*].skipped: those
// deferred by the scoring cap, the duplicates (cross-source and already seen) and whatever the
// adapters themselves dropped. Fetchers and the DB dedupe are faked, as in index.sources.test.ts.

const mockGetSourceFetcher = jest.fn()
jest.mock('../../../../src/services/agents/marketing/sources', () => ({
  getSourceFetcher: mockGetSourceFetcher,
  failureKind: jest.requireActual('../../../../src/services/agents/marketing/sources').failureKind,
}))
jest.mock('../../../../src/services/agents/marketing/adapters/remotive', () => ({ getQuotaStatus: jest.fn().mockResolvedValue({ used: 0, limit: 4, resets_at: null }) }))
jest.mock('../../../../src/socket', () => ({ getIo: () => ({ emit: jest.fn() }) }))
const mockFilterNew = jest.fn()
jest.mock('../../../../src/services/agents/marketing/deduplicator', () => ({ filterNew: mockFilterNew }))
jest.mock('../../../../src/services/agents/marketing/matcher', () => ({
  scoreOpportunity: jest.fn().mockResolvedValue({
    status: 'MATCH', score: 70, priority: 'LOW', hard_filter_triggered: null, score_breakdown: null, match_summary: '', fit_rationale: '',
    red_flags: [], keyword_bump: { keywords_matched: [], points_added: 0 }, opportunity_type: 'inbound_freelance',
  }),
}))
jest.mock('../../../../src/services/agents/marketing/drafter', () => ({ generateProposal: jest.fn() }))
jest.mock('../../../../src/services/agents/marketing/employmentDrafter', () => ({ generateApplicationPackage: jest.fn() }))
jest.mock('../../../../src/services/agents/marketing/approver', () => ({ approve: jest.fn(), rowToOpportunityRaw: jest.fn() }))
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: jest.fn(),
  saveOpportunities: jest.fn().mockImplementation(async (jobs: unknown[]) => jobs.map((_, i) => ({ id: `row-${i}` }))),
  updateStatus: jest.fn().mockResolvedValue(undefined),
}))

import { fetchAndMatch } from '../../../../src/services/agents/marketing/index'
import { MAX_SCORED_PER_RUN } from '../../../../src/services/agents/marketing/scoringCap'
import type { OpportunityRaw, Platform } from '../../../../src/services/agents/marketing/tracker'

function job(platform: Platform, id: string, overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform, platform_job_id: id, original_url: `https://example.test/${platform}/${id}`, title: `Role ${id}`, description_raw: 'desc',
    posted_at: new Date('2026-10-01T00:00:00Z'), budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true, location: 'Worldwide', client: { name: `Company ${id}`, country: null, rating: null, reviews_count: null }, ...overrides,
  }
}
const stages = (n: number) => ({ fetched: n, after_job_type: n, after_category: n, after_title: n, after_eligibility: n })

interface SourceSkipped { skipped?: Array<{ reason: string; title: string; via?: string }>; skipped_omitted?: number; dedup_dropped?: number }

beforeEach(() => {
  mockGetSourceFetcher.mockReset()
  mockFilterNew.mockReset().mockImplementation(async (jobs: OpportunityRaw[]) => jobs)
})

async function runFunnel(platforms: Platform[]): Promise<Record<string, SourceSkipped>> {
  const onFunnel = jest.fn()
  await fetchAndMatch({ platforms, keywords: ['x'], onFunnel })
  return onFunnel.mock.calls[0][1]
}

test('postings deferred by the scoring cap are listed as capped, with their title and pre-filter reason', async () => {
  const jobs = Array.from({ length: MAX_SCORED_PER_RUN + 2 }, (_, i) => job('himalayas', String(i), { prefilter_match: 'q:ai engineer' }))
  mockGetSourceFetcher.mockReturnValue(async () => ({ jobs, stages: stages(jobs.length) }))
  const funnel = await runFunnel(['himalayas'])
  const capped = funnel.himalayas.skipped?.filter(e => e.reason === 'capped')
  expect(capped).toHaveLength(2)
  expect(capped?.[0]).toMatchObject({ via: 'q:ai engineer' })
})

test('a duplicate already in the database is listed as dedup and counted in dedup_dropped', async () => {
  mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('jobicy', 'a'), job('jobicy', 'b')], stages: stages(2) }))
  mockFilterNew.mockImplementation(async (jobs: OpportunityRaw[]) => jobs.filter(j => j.platform_job_id !== 'b'))
  const funnel = await runFunnel(['jobicy'])
  expect(funnel.jobicy.skipped).toEqual([expect.objectContaining({ reason: 'dedup', title: 'Role b' })])
  expect(funnel.jobicy.dedup_dropped).toBe(1)
})

test('a cross-source duplicate is listed as dedup under the platform of the losing posting', async () => {
  const same = { title: 'Same Role', client: { name: 'Same Co', country: null, rating: null, reviews_count: null } }
  mockGetSourceFetcher.mockImplementation((platform: Platform) => async () => ({
    jobs: [job(platform, '1', { ...same, posted_at: platform === 'himalayas' ? new Date('2026-10-02T00:00:00Z') : null })],
    stages: stages(1),
  }))
  const funnel = await runFunnel(['himalayas', 'jobicy'])
  expect(funnel.jobicy.skipped).toEqual([expect.objectContaining({ reason: 'dedup', title: 'Same Role' })])
  expect(funnel.jobicy.dedup_dropped).toBe(1)
  expect(funnel.himalayas.skipped).toBeUndefined()
})

test('the adapter entries (ineligible, filter) are passed through to the source funnel', async () => {
  const adapterEntry = { title: 'Too far', company: 'Far Co', date: '2026-10-02', reason: 'ineligible' as const, via: 'q:ai engineer' }
  mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('himalayas', 'ok')], stages: stages(2), skipped: [adapterEntry] }))
  const funnel = await runFunnel(['himalayas'])
  expect(funnel.himalayas.skipped).toEqual([adapterEntry])
})

test('a run that skipped nothing has no skipped, skipped_omitted or dedup_dropped keys', async () => {
  mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('jobicy', 'a')], stages: stages(1) }))
  const funnel = await runFunnel(['jobicy'])
  expect(funnel.jobicy).not.toHaveProperty('skipped')
  expect(funnel.jobicy).not.toHaveProperty('skipped_omitted')
  expect(funnel.jobicy).not.toHaveProperty('dedup_dropped')
})

test('over the ceiling the omitted count is reported', async () => {
  const many = Array.from({ length: 160 }, (_, i) => ({ title: `T${i}`, company: null, date: null, reason: 'ineligible' as const }))
  mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('jobicy', 'a')], stages: stages(1), skipped: many }))
  const funnel = await runFunnel(['jobicy'])
  expect(funnel.jobicy.skipped).toHaveLength(150)
  expect(funnel.jobicy.skipped_omitted).toBe(10)
})
