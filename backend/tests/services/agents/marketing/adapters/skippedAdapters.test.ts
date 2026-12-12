// What the Jobicy and Himalayas adapters report as skipped, and the search query of origin that the
// Himalayas postings carry. The HTTP layer is mocked; the postings are minimal, hand-made ones.
const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args), isAxiosError: () => false },
}))
jest.mock('../../../../../src/services/agents/marketing/sourceQuota', () => ({ reserveSourceRequest: jest.fn().mockResolvedValue(true) }))

import { fetchHimalayasJobs, HIMALAYAS_QUERIES } from '../../../../../src/services/agents/marketing/adapters/himalayas'
import { fetchJobicyJobs } from '../../../../../src/services/agents/marketing/adapters/jobicy'

const jobicyJob = (id: number, title: string, geo: string) => ({
  id, url: `https://jobicy.test/${id}`, jobTitle: title, companyName: `Co${id}`, jobType: ['Full-Time'], jobIndustry: [],
  jobGeo: geo, jobDescription: '<p>body</p>', pubDate: '2026-10-04 10:00:00',
})

const himalayasJob = (guid: string, title: string, restrictions: unknown[]) => ({
  guid, title, companyName: `Co-${guid}`, employmentType: 'Full Time', minSalary: null, maxSalary: null, seniority: ['Mid-level'],
  locationRestrictions: restrictions, description: '<p>body</p>', pubDate: 1759500000, applicationLink: `https://himalayas.test/${guid}`,
})

beforeEach(() => mockGet.mockReset())

describe('fetchJobicyJobs: skipped', () => {
  test('lists the on-target postings cut by eligibility, with title, company, date and the pre-filter reason', async () => {
    mockGet.mockResolvedValue({ data: { jobs: [
      jobicyJob(1, 'Customer Success Manager', 'Anywhere'),
      jobicyJob(2, 'Customer Success Lead', 'UK'),
      jobicyJob(3, 'Barista', 'UK'),
    ] } })
    const { jobs, skipped } = await fetchJobicyJobs()
    expect(jobs).toHaveLength(1)
    expect(skipped).toEqual([{ title: 'Customer Success Lead', company: 'Co2', date: '2026-10-04', reason: 'ineligible', via: 'keyword:customer success' }])
  })

  test('has no skipped key when nothing was dropped', async () => {
    mockGet.mockResolvedValue({ data: { jobs: [jobicyJob(1, 'Customer Success Manager', 'Anywhere')] } })
    expect(await fetchJobicyJobs()).not.toHaveProperty('skipped')
  })
})

describe('fetchHimalayasJobs: query of origin and skipped', () => {
  function respondByQuery(byQuery: Record<string, unknown[]>): void {
    mockGet.mockImplementation((_url: string, config: { params: { q: string } }) =>
      Promise.resolve({ data: { jobs: byQuery[config.params.q] ?? [] } })
    )
  }

  test('a posting returned by several searches carries the highest-priority one as q:<query>', async () => {
    const shared = himalayasJob('g1', 'Implementation Engineer', [])
    respondByQuery({
      [HIMALAYAS_QUERIES[3]]: [shared],
      [HIMALAYAS_QUERIES[1]]: [shared],
      [HIMALAYAS_QUERIES[0]]: [himalayasJob('g2', 'Technical CSM', [])],
    })
    const { jobs } = await fetchHimalayasJobs()
    expect(jobs.find(j => j.platform_job_id === 'g1')?.prefilter_match).toBe(`q:${HIMALAYAS_QUERIES[1]}`)
    expect(jobs.find(j => j.platform_job_id === 'g2')?.prefilter_match).toBe(`q:${HIMALAYAS_QUERIES[0]}`)
  })

  test('lists the postings not open to Portugal, with the query of origin; no description in the entry', async () => {
    respondByQuery({ [HIMALAYAS_QUERIES[2]]: [himalayasJob('g3', 'Implementation Specialist', ['Spain']), himalayasJob('g4', 'Other', ['Portugal'])] })
    const { jobs, skipped } = await fetchHimalayasJobs()
    expect(jobs.map(j => j.platform_job_id)).toEqual(['g4'])
    expect(skipped).toEqual([{ title: 'Implementation Specialist', company: 'Co-g3', date: '2025-10-03', reason: 'ineligible', via: `q:${HIMALAYAS_QUERIES[2]}` }])
    expect(JSON.stringify(skipped)).not.toContain('body')
  })
})
