// Inbound v2, Phase 2 — the generic per-source fetch loop in fetchAndMatch. Source fetchers are
// faked through the registry (sources.ts), so this exercises only index.ts's own sequencing:
// one fetcher per platform, the per-source funnel (second argument of onFunnel), and the
// single-platform call shape staying exactly what it was.

const mockGetSourceFetcher = jest.fn()
jest.mock('../../../../src/services/agents/marketing/sources', () => ({
  getSourceFetcher: mockGetSourceFetcher,
  failureKind: jest.requireActual('../../../../src/services/agents/marketing/sources').failureKind,
}))
jest.mock('../../../../src/services/agents/marketing/adapters/remotive', () => ({ getQuotaStatus: jest.fn().mockResolvedValue({ used: 0, limit: 4, resets_at: null }) }))
jest.mock('../../../../src/socket', () => ({ getIo: () => ({ emit: jest.fn() }) }))

const mockFilterNew = jest.fn()
jest.mock('../../../../src/services/agents/marketing/deduplicator', () => ({ filterNew: mockFilterNew }))
const mockScoreOpportunity = jest.fn()
jest.mock('../../../../src/services/agents/marketing/matcher', () => ({ scoreOpportunity: mockScoreOpportunity }))
jest.mock('../../../../src/services/agents/marketing/drafter', () => ({ generateProposal: jest.fn() }))
jest.mock('../../../../src/services/agents/marketing/employmentDrafter', () => ({ generateApplicationPackage: jest.fn() }))
jest.mock('../../../../src/services/agents/marketing/approver', () => ({ approve: jest.fn(), rowToOpportunityRaw: jest.fn() }))
const mockSaveOpportunities = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: jest.fn(),
  saveOpportunities: mockSaveOpportunities,
  updateStatus: jest.fn().mockResolvedValue(undefined),
}))

import { fetchAndMatch } from '../../../../src/services/agents/marketing/index'
import type { OpportunityRaw, Platform } from '../../../../src/services/agents/marketing/tracker'

function job(platform: Platform, id: string, overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform,
    platform_job_id: id,
    original_url: `https://example.test/${platform}/${id}`,
    title: `Role ${id}`,
    description_raw: 'desc',
    posted_at: new Date('2026-10-01T00:00:00Z'),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: `Company ${id}`, country: null, rating: null, reviews_count: null },
    ...overrides,
  }
}

const stages = (fetched: number) => ({ fetched, after_job_type: fetched, after_category: fetched, after_title: fetched, after_eligibility: fetched })
const scoredResult = {
  status: 'MATCH', score: 70, priority: 'LOW', hard_filter_triggered: null, score_breakdown: null, match_summary: '', fit_rationale: '',
  red_flags: [], keyword_bump: { keywords_matched: [], points_added: 0 }, opportunity_type: 'inbound_freelance',
}

beforeEach(() => {
  mockGetSourceFetcher.mockReset()
  mockFilterNew.mockReset().mockImplementation(async (jobs: OpportunityRaw[]) => jobs)
  mockScoreOpportunity.mockReset().mockResolvedValue(scoredResult)
  mockSaveOpportunities.mockReset().mockImplementation(async (jobs: OpportunityRaw[]) => jobs.map((_, i) => ({ id: `row-${i}` })))
})

describe('fetchAndMatch — generic per-source loop', () => {
  test('each platform is fetched through its own fetcher and the per-source funnel is the second onFunnel argument', async () => {
    const himalayas = [job('himalayas', 'h1'), job('himalayas', 'h2')]
    const jobicy = [job('jobicy', 'j1')]
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () =>
      platform === 'himalayas' ? { jobs: himalayas, stages: stages(5) } : { jobs: jobicy, stages: stages(1) }
    )
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    const [aggregate, bySource] = onFunnel.mock.calls[0]
    expect(aggregate).toMatchObject({ fetched: 6, new_after_dedup: 3, scored: 3 })
    expect(bySource).toEqual({
      himalayas: { fetched: 5, after_job_type: 5, after_eligibility: 5, after_filters: 5, after_dedup: 2, scored: 2 },
      jobicy: { fetched: 1, after_job_type: 1, after_eligibility: 1, after_filters: 1, after_dedup: 1, scored: 1 },
    })
  })

  test('prefilter_reasons counts the scored postings per reason; the before-eligibility count passes through', async () => {
    const jobs = [
      job('jobicy', 'j1', { prefilter_match: 'keyword:full stack' }),
      job('jobicy', 'j2', { prefilter_match: 'keyword:full stack' }),
      job('jobicy', 'j3', { prefilter_match: 'industry:Customer Support & Success' }),
      job('jobicy', 'j4'),
    ]
    mockGetSourceFetcher.mockImplementation(() => async () => ({
      jobs,
      stages: { ...stages(9), prefilter_reasons_before_eligibility: { 'keyword:full stack': 3, 'industry:Customer Support & Success': 1, 'keyword:ai': 2 } },
    }))
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['jobicy'], keywords: ['n8n'], onFunnel })

    expect(onFunnel.mock.calls[0][1].jobicy).toMatchObject({
      prefilter_reasons: { 'keyword:full stack': 2, 'industry:Customer Support & Success': 1 },
      prefilter_reasons_before_eligibility: { 'keyword:full stack': 3, 'industry:Customer Support & Success': 1, 'keyword:ai': 2 },
    })
  })

  test('a source without a pre-filter carries neither prefilter field', async () => {
    mockGetSourceFetcher.mockImplementation(() => async () => ({ jobs: [job('remotive', 'r1')], stages: stages(1) }))
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

    expect(onFunnel.mock.calls[0][1].remotive).not.toHaveProperty('prefilter_reasons')
    expect(onFunnel.mock.calls[0][1].remotive).not.toHaveProperty('prefilter_reasons_before_eligibility')
  })

  test('a source that throws is marked failed in its funnel entry (error type only) and the others still run and score', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () => {
      if (platform === 'himalayas') throw new TypeError('Cannot read properties of undefined (reading "length") at /secret/path')
      return { jobs: [job('jobicy', 'j1')], stages: stages(1) }
    })
    const onFunnel = jest.fn()

    const summary = await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    const [aggregate, bySource] = onFunnel.mock.calls[0]
    expect(bySource.himalayas).toMatchObject({ fetched: 0, scored: 0, failed: 'TypeError' })
    expect(bySource.jobicy).toMatchObject({ fetched: 1, scored: 1 })
    expect(bySource.jobicy).not.toHaveProperty('failed')
    expect(aggregate).toMatchObject({ fetched: 1, scored: 1 })
    expect(summary.total_fetched).toBe(1)
    const logged = errorSpy.mock.calls.map(call => call.join(' ')).join(' | ')
    expect(logged).toContain('source "himalayas" failed (TypeError)')
    expect(logged).not.toContain('/secret/path')
    errorSpy.mockRestore()
  })

  test('a failure is labelled with the error code or the HTTP status, never the message or body', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const failures: Record<string, unknown> = {
      himalayas: Object.assign(new Error('timeout of 30000ms exceeded for https://x?token=abc'), { code: 'ECONNABORTED' }),
      jobicy: Object.assign(new Error('Request failed'), { response: { status: 503, data: 'SECRET BODY' } }),
    }
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () => {
      throw failures[platform]
    })
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    const bySource = onFunnel.mock.calls[0][1]
    expect(bySource.himalayas.failed).toBe('ECONNABORTED')
    expect(bySource.jobicy.failed).toBe('HTTP_503')
    expect(JSON.stringify(bySource)).not.toMatch(/SECRET|token=abc|timeout of/)
    errorSpy.mockRestore()
  })

  test('every source failing still ends as a completed fetch with nothing scored, not an exception', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetSourceFetcher.mockImplementation(() => async () => {
      throw new RangeError('boom')
    })
    const onFunnel = jest.fn()

    await expect(fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })).resolves.toMatchObject({ total_fetched: 0, total_matched: 0 })
    expect(onFunnel.mock.calls[0][1]).toMatchObject({ himalayas: { failed: 'RangeError' }, jobicy: { failed: 'RangeError' } })
    errorSpy.mockRestore()
  })

  describe('all_sources_failed', () => {
    const failing = (kind: string) => async () => ({ jobs: [], stages: { ...stages(0), failed: kind } })
    const quiet = () => jest.spyOn(console, 'error').mockImplementation(() => {})

    test('every source that was tried failed (one threw, one reported failed): summary.all_sources_failed is true', async () => {
      const errorSpy = quiet()
      mockGetSourceFetcher.mockImplementation((platform: Platform) =>
        platform === 'himalayas' ? async () => { throw new TypeError('boom') } : failing('ECONNABORTED')
      )

      const summary = await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'] })

      expect(summary.all_sources_failed).toBe(true)
      errorSpy.mockRestore()
    })

    test('one source that worked, even with zero results, means the run did not fail', async () => {
      const errorSpy = quiet()
      mockGetSourceFetcher.mockImplementation((platform: Platform) => (platform === 'jobicy' ? async () => ({ jobs: [], stages: stages(0) }) : failing('HTTP_503')))

      const summary = await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'] })

      expect(summary).not.toHaveProperty('all_sources_failed')
      errorSpy.mockRestore()
    })

    test('a source blocked by its quota was not tried: the others all failing still counts', async () => {
      const errorSpy = quiet()
      mockGetSourceFetcher.mockImplementation((platform: Platform) =>
        platform === 'remotive' ? async () => ({ jobs: [], stages: { ...stages(0), quota_blocked: true as const } }) : failing('HTTP_500')
      )

      const summary = await fetchAndMatch({ platforms: ['remotive', 'himalayas'], keywords: ['n8n'] })

      expect(summary.all_sources_failed).toBe(true)
      errorSpy.mockRestore()
    })

    test('only quota-blocked sources (nothing tried) is not a failure', async () => {
      mockGetSourceFetcher.mockImplementation(() => async () => ({ jobs: [], stages: { ...stages(0), quota_blocked: true as const } }))

      const summary = await fetchAndMatch({ platforms: ['remotive', 'himalayas'], keywords: ['n8n'] })

      expect(summary).not.toHaveProperty('all_sources_failed')
    })

    test('a normal run never carries the field', async () => {
      mockGetSourceFetcher.mockImplementation(() => async () => ({ jobs: [job('remotive', 'r1')], stages: stages(1) }))
      expect(await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })).not.toHaveProperty('all_sources_failed')
    })
  })

  test('skipped_malformed from a source shows up in its funnel entry only when present', async () => {
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () =>
      platform === 'himalayas' ? { jobs: [job('himalayas', 'h1')], stages: { ...stages(4), skipped_malformed: 3 } } : { jobs: [job('jobicy', 'j1')], stages: stages(1) }
    )
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    const bySource = onFunnel.mock.calls[0][1]
    expect(bySource.himalayas.skipped_malformed).toBe(3)
    expect(bySource.jobicy).not.toHaveProperty('skipped_malformed')
  })

  test('a source that reports quota_blocked is flagged in its own funnel entry; the other still runs', async () => {
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () =>
      platform === 'jobicy'
        ? { jobs: [], stages: { ...stages(0), quota_blocked: true as const } }
        : { jobs: [job('himalayas', 'h1')], stages: stages(1) }
    )
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    expect(onFunnel.mock.calls[0][1].jobicy).toMatchObject({ fetched: 0, scored: 0, quota_blocked: true })
    expect(onFunnel.mock.calls[0][1].himalayas).toMatchObject({ fetched: 1, scored: 1 })
  })

  test('a single-platform run also passes the per-source funnel as the second onFunnel argument', async () => {
    mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('remotive', 'r1')], stages: stages(1) }))
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

    expect(onFunnel).toHaveBeenCalledTimes(1)
    expect(onFunnel.mock.calls[0][1]).toMatchObject({ remotive: { fetched: 1, scored: 1 } })
  })

  test('a platform with no registered fetcher is skipped without failing the others', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    mockGetSourceFetcher.mockImplementation((platform: Platform) =>
      platform === 'remotive' ? async () => ({ jobs: [job('remotive', 'r1')], stages: stages(1) }) : undefined
    )

    const summary = await fetchAndMatch({ platforms: ['linkedin', 'remotive'], keywords: ['n8n'] })

    expect(summary.total_fetched).toBe(1)
    logSpy.mockRestore()
  })
})

describe('fetchAndMatch — cross-source dedupe', () => {
  test('a posting listed by two sources is scored once, and counted in dedup_cross_source (aggregate and per source)', async () => {
    const same = { title: 'Automation Engineer', client: { name: 'Acme BV', country: null, rating: null, reviews_count: null } }
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () =>
      platform === 'himalayas'
        ? { jobs: [job('himalayas', 'h1', same)], stages: stages(1) }
        : { jobs: [job('jobicy', 'j1', same), job('jobicy', 'j2')], stages: stages(2) }
    )
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['himalayas', 'jobicy'], keywords: ['n8n'], onFunnel })

    expect(mockFilterNew).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ platform_job_id: 'h1' })]))
    expect(mockFilterNew.mock.calls[0][0]).toHaveLength(2)
    expect(mockScoreOpportunity).toHaveBeenCalledTimes(2)
    const [aggregate, bySource] = onFunnel.mock.calls[0]
    expect(aggregate).toMatchObject({ fetched: 3, new_after_dedup: 2, dedup_cross_source: 1 })
    expect(bySource.jobicy).toMatchObject({ fetched: 2, after_dedup: 1, dedup_cross_source: 1 })
    expect(bySource.himalayas).not.toHaveProperty('dedup_cross_source')
  })

  test('a run with no cross-source duplicate has no dedup_cross_source key', async () => {
    mockGetSourceFetcher.mockReturnValue(async () => ({ jobs: [job('remotive', 'r1')], stages: stages(1) }))
    const onFunnel = jest.fn()

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

    expect(onFunnel.mock.calls[0][0]).not.toHaveProperty('dedup_cross_source')
  })
})

describe('fetchAndMatch - scoring cap across sources', () => {
  const DAY = 86400000
  const many = (platform: Platform, count: number): OpportunityRaw[] =>
    Array.from({ length: count }, (_, i) =>
      job(platform, `${platform}-${i}`, { posted_at: new Date(Date.parse('2026-10-01T00:00:00Z') - (platform === 'remotive' ? 40 * DAY : 0) - i * 3600000) })
    )

  test('a source skipped for quota takes no slot; the others fill the 20 and are flagged capped', async () => {
    mockGetSourceFetcher.mockImplementation((platform: Platform) => async () =>
      platform === 'jobicy'
        ? { jobs: [], stages: { ...stages(0), quota_blocked: true as const } }
        : { jobs: many(platform, 15), stages: stages(15) }
    )
    const onFunnel = jest.fn()

    const summary = await fetchAndMatch({ platforms: ['himalayas', 'jobicy', 'remotive'], keywords: ['n8n'], onFunnel })

    expect(mockScoreOpportunity).toHaveBeenCalledTimes(20)
    expect(summary).toMatchObject({ capped: true, deferred_count: 10 })
    const [aggregate, bySource] = onFunnel.mock.calls[0]
    expect(aggregate).toMatchObject({ scored: 20, capped: true, deferred_count: 10 })
    expect(bySource.jobicy).toMatchObject({ scored: 0, quota_blocked: true })
    expect(bySource.remotive.scored).toBeGreaterThanOrEqual(5) // guaranteed despite being the oldest
    expect(bySource.himalayas.scored + bySource.remotive.scored).toBe(20)
    // himalayas is freshest, so all 15 are scored and none deferred; only remotive loses postings.
    expect(bySource.himalayas).toMatchObject({ scored: 15 })
    expect(bySource.himalayas).not.toHaveProperty('capped')
    expect(bySource.remotive).toMatchObject({ scored: 5, capped: true })
  })
})
