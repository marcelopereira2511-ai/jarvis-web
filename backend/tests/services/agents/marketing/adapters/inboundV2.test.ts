import fs from 'fs'
import path from 'path'

const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args), isAxiosError: (e: unknown) => Boolean((e as { isAxiosError?: boolean })?.isAxiosError) },
}))
const mockReserve = jest.fn()
jest.mock('../../../../../src/services/agents/marketing/sourceQuota', () => ({ reserveSourceRequest: (...args: unknown[]) => mockReserve(...args) }))

import { fetchHimalayasJobs, himalayasEligibility, HIMALAYAS_QUERIES } from '../../../../../src/services/agents/marketing/adapters/himalayas'
import { fetchJobicyJobs, jobicyEligibility } from '../../../../../src/services/agents/marketing/adapters/jobicy'
import { getSourceFetcher } from '../../../../../src/services/agents/marketing/sources'

const FIXTURES = path.join(__dirname, '../../../../fixtures/inbound')
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'))
const himalayas = load('himalayas-search.json')
const himalayasExcl = load('himalayas-search-exclude-worldwide.json')
const jobicy = load('jobicy-europe.json')

beforeEach(() => {
  mockGet.mockReset()
  mockReserve.mockReset()
  mockReserve.mockResolvedValue(true)
})

describe('himalayasEligibility', () => {
  test('empty restrictions = worldwide = yes; Portugal listed = yes; otherwise no', () => {
    expect(himalayasEligibility([])).toBe('yes')
    expect(himalayasEligibility(['Spain', 'Portugal'])).toBe('yes')
    expect(himalayasEligibility([{ alpha2: 'PT', name: 'Portugal' }])).toBe('yes')
    expect(himalayasEligibility(['Spain', 'France'])).toBe('no')
  })
})

describe('jobicyEligibility', () => {
  test.each([
    ['Anywhere', 'yes'],
    ['Portugal,  Spain', 'yes'],
    ['Europe,  USA', 'probable'],
    ['EMEA', 'probable'],
    ['UK', 'no'],
    ['Poland', 'no'],
    ['', 'unknown'],
  ])('%s -> %s', (geo, expected) => {
    expect(jobicyEligibility(geo)).toBe(expected)
  })
})

describe('fetchHimalayasJobs (against the saved search fixtures)', () => {
  test('one request per target role, page 1, country PT, Entry/Mid seniority, no real network', async () => {
    mockGet.mockResolvedValue({ data: himalayas })

    await fetchHimalayasJobs()

    expect(mockGet).toHaveBeenCalledTimes(HIMALAYAS_QUERIES.length)
    expect(mockReserve).toHaveBeenCalledTimes(HIMALAYAS_QUERIES.length)
    const calls = mockGet.mock.calls.map(([, config]) => config.params)
    expect(calls.map(p => p.q)).toEqual([...HIMALAYAS_QUERIES])
    expect([...HIMALAYAS_QUERIES]).toEqual(['technical customer success', 'ai automation specialist', 'implementation specialist', 'ai engineer'])
    for (const params of calls) expect(params).toMatchObject({ country: 'PT', seniority: 'Entry-level,Mid-level', page: 1 })
  })

  test('drops AI-training gigs (micro1 and annotators) and dedupes the same posting across searches', async () => {
    mockGet.mockResolvedValue({ data: himalayas })

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(stages.fetched).toBe(20) // 3 identical responses collapse by guid
    expect(stages.after_job_type).toBe(16) // the 4 micro1 postings dropped
    expect(jobs.some(j => j.client.name === 'micro1')).toBe(false)
    expect(jobs).toHaveLength(stages.after_eligibility)
  })

  test('annotator title is dropped; stage counts never grow', async () => {
    mockGet.mockResolvedValue({ data: himalayasExcl })

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(jobs.map(j => j.title)).not.toContain('European Portuguese Speaking Annotator')
    expect(stages.fetched).toBeGreaterThanOrEqual(stages.after_job_type)
    expect(stages.after_job_type).toBeGreaterThanOrEqual(stages.after_eligibility)
  })

  test('maps the normalized v2 fields and the attribution', async () => {
    mockGet.mockResolvedValue({ data: himalayasExcl })

    const { jobs } = await fetchHimalayasJobs()
    const job = jobs.find(j => j.title === 'AI / ML Engineer')!

    expect(job).toMatchObject({
      platform: 'himalayas',
      remote: true,
      eligible_from_pt: 'yes',
      employment_type: 'full_time',
      employment_hint: 'full_time',
      source_attribution: { name: 'Himalayas', url: 'https://himalayas.app' },
    })
    expect(job.client.name).toBe('Openwave')
    expect(job.description_raw).not.toMatch(/<[a-z]/i)
    expect(job.posted_at).toBeInstanceOf(Date)
    expect(job.posted_at!.getFullYear()).toBe(2026)
  })

  test('employmentType Full Time contradicted by the text becomes unknown, with no hint', async () => {
    mockGet.mockResolvedValue({ data: { jobs: [himalayas.jobs[0]] } }) // micro1 maintainer, "Contractor (15 hrs a week)"
    mockReserve.mockResolvedValueOnce(true).mockResolvedValue(false)
    const { toOpportunityRaw } = jest.requireActual('../../../../../src/services/agents/marketing/adapters/himalayas')

    const raw = toOpportunityRaw(himalayas.jobs[0])

    expect(himalayas.jobs[0].employmentType).toBe('Full Time')
    expect(raw.employment_type).toBe('unknown')
    expect(raw.employment_hint).toBeNull()
  })

  test('quota exhausted before the first request: no request, quota_blocked', async () => {
    mockReserve.mockResolvedValue(false)

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(mockGet).not.toHaveBeenCalled()
    expect(jobs).toEqual([])
    expect(stages).toMatchObject({ fetched: 0, quota_blocked: true })
  })

  test('quota exhausted mid-run keeps what was already fetched', async () => {
    mockReserve.mockResolvedValueOnce(true).mockResolvedValue(false)
    mockGet.mockResolvedValue({ data: himalayasExcl })

    const { stages } = await fetchHimalayasJobs()

    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(stages).toMatchObject({ fetched: 20, quota_blocked: true })
  })

  test('a failed request is skipped and the next role still runs; 429 stops the run', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGet.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ data: himalayasExcl })
    const first = await fetchHimalayasJobs()
    expect(mockGet).toHaveBeenCalledTimes(HIMALAYAS_QUERIES.length)
    expect(first.stages.fetched).toBe(20)

    mockGet.mockReset()
    mockGet.mockRejectedValue({ isAxiosError: true, response: { status: 429 }, message: 'Too many requests' })
    await fetchHimalayasJobs()
    expect(mockGet).toHaveBeenCalledTimes(1)
    errorSpy.mockRestore()
  })

  test('cancelling before the first request sends nothing', async () => {
    await fetchHimalayasJobs(() => true)
    expect(mockGet).not.toHaveBeenCalled()
    expect(mockReserve).not.toHaveBeenCalled()
  })
})

describe('fetchJobicyJobs (against the saved Europe fixture)', () => {
  test('a single request with geo=europe and count=100', async () => {
    mockGet.mockResolvedValue({ data: jobicy })

    await fetchJobicyJobs()

    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(mockGet.mock.calls[0][1].params).toEqual({ geo: 'europe', count: 100 })
  })

  test('drops AI gigs, off-target roles and postings that rule Portugal out', async () => {
    mockGet.mockResolvedValue({ data: jobicy })

    const { jobs, stages } = await fetchJobicyJobs()

    expect(stages).toMatchObject({ fetched: 50, after_job_type: 49, after_category: expect.any(Number), after_eligibility: 10 })
    expect(stages.after_category).toBeGreaterThanOrEqual(stages.after_eligibility)
    expect(jobs.map(j => j.title).sort()).toEqual([
      'Onboarding Project Manager',
      'Payments Solutions Architect (US or EMEA)',
      'Platform Engineer',
      'Senior Backend Engineer - Payments',
      'Senior Full Stack Engineer',
      'Senior ML Operations (MLOps) Engineer',
      'Software Engineer',
      'Software Engineer - Data Infrastructure - Kafka',
      'Software Engineer - Data Infrastructure - OpenSearch/ElasticSearch',
      'Solutions Architect for Automotive',
    ])
    expect(new Set(jobs.map(j => j.eligible_from_pt))).toEqual(new Set(['yes', 'probable']))
  })

  test('records why each posting passed the pre-filter, per posting and as counts', async () => {
    mockGet.mockResolvedValue({ data: jobicy })

    const { jobs, stages } = await fetchJobicyJobs()

    expect(Object.fromEntries(jobs.map(j => [j.title, j.prefilter_match]))).toMatchObject({
      'Senior Full Stack Engineer': 'keyword:full stack',
      'Senior ML Operations (MLOps) Engineer': 'keyword:ml',
      'Onboarding Project Manager': 'keyword:onboarding',
    })
    // counts cover every posting that passed the pre-filter (before the eligibility cut)
    const total = Object.values(stages.prefilter_reasons_before_eligibility ?? {}).reduce((a, b) => a + b, 0)
    expect(total).toBe(stages.after_category)
    expect(stages.prefilter_reasons_before_eligibility?.['keyword:full stack']).toBe(3) // incl. two Full Stack postings later cut as not open to Portugal
  })

  test('maps credit and link back to the original posting', async () => {
    mockGet.mockResolvedValue({ data: jobicy })

    const { jobs } = await fetchJobicyJobs()
    const job = jobs.find(j => j.title === 'Onboarding Project Manager')!

    expect(job.platform).toBe('jobicy')
    expect(job.source_attribution).toEqual({ name: 'Jobicy', url: job.original_url })
    expect(job.original_url).toMatch(/^https:\/\/jobicy\.com\/jobs\//)
    expect(job.eligible_from_pt).toBe('probable')
    expect(job.description_raw).not.toMatch(/<[a-z]/i)
  })

  test('quota blocked: no request; request error: empty result, no throw', async () => {
    mockReserve.mockResolvedValueOnce(false)
    expect((await fetchJobicyJobs()).stages.quota_blocked).toBe(true)
    expect(mockGet).not.toHaveBeenCalled()

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGet.mockRejectedValue(new Error('network'))
    expect((await fetchJobicyJobs()).jobs).toEqual([])
    errorSpy.mockRestore()
  })
})

describe('source registry', () => {
  test('himalayas and jobicy have fetchers', () => {
    expect(getSourceFetcher('himalayas')).toBeDefined()
    expect(getSourceFetcher('jobicy')).toBeDefined()
  })
})
