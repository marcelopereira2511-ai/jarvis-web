import fs from 'fs'
import path from 'path'

const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args), isAxiosError: (e: unknown) => Boolean((e as { isAxiosError?: boolean })?.isAxiosError) },
}))
const mockReserve = jest.fn()
jest.mock('../../../../../src/services/agents/marketing/sourceQuota', () => ({ reserveSourceRequest: (...args: unknown[]) => mockReserve(...args) }))

import { fetchHimalayasJobs, isWellFormedHimalayasJob } from '../../../../../src/services/agents/marketing/adapters/himalayas'
import { fetchJobicyJobs, isWellFormedJobicyJob } from '../../../../../src/services/agents/marketing/adapters/jobicy'

const FIXTURES = path.join(__dirname, '../../../../fixtures/inbound')
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'))
const himalayasExcl = load('himalayas-search-exclude-worldwide.json')
const jobicy = load('jobicy-europe.json')

const SECRET_BODY = 'SECRET-DESCRIPTION-BODY-must-never-be-logged'

let warnSpy: jest.SpyInstance
beforeEach(() => {
  mockGet.mockReset()
  mockReserve.mockReset().mockResolvedValue(true)
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

const loggedText = (): string => warnSpy.mock.calls.map(call => call.join(' ')).join('\n')

describe('Himalayas: a malformed posting is skipped, counted and warned about, never fatal', () => {
  const good = himalayasExcl.jobs.find((j: { title: string }) => j.title === 'AI / ML Engineer')

  test.each([
    ['null', null],
    ['a string', 'oops'],
    ['no guid', { ...good, guid: undefined }],
    ['no title', { ...good, title: '' }],
    ['description not a string', { ...good, description: 42 }],
    ['locationRestrictions not a list', { ...good, locationRestrictions: 'Portugal' }],
    ['a null location entry', { ...good, locationRestrictions: [null] }],
    ['seniority not a list', { ...good, seniority: null }],
  ])('%s is not well formed', (_name, job) => {
    expect(isWellFormedHimalayasJob(job)).toBe(false)
  })

  test('the good postings survive, the malformed ones are counted once per occurrence, and the source does not fail', async () => {
    const broken = [null, { ...good, guid: 'bad-1', title: 'Broken One', description: SECRET_BODY, locationRestrictions: 'x' }, { title: 'No guid at all', description: SECRET_BODY }]
    mockGet.mockResolvedValue({ data: { jobs: [...broken, good] } })

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(jobs.map(j => j.title)).toEqual(['AI / ML Engineer'])
    expect(stages.skipped_malformed).toBe(12) // 3 broken postings in each of the 4 searches
    expect(stages).not.toHaveProperty('failed')
    expect(stages.fetched).toBe(1 + 12) // the one unique good posting + every skipped one
  })

  test('the warning names the guid and a title only, never the posting body', async () => {
    mockGet.mockResolvedValue({ data: { jobs: [{ ...good, guid: 'bad-1', title: 'Broken One', description: SECRET_BODY, locationRestrictions: 'x' }] } })

    await fetchHimalayasJobs()

    const text = loggedText()
    expect(text).toContain('Himalayas: skipped a malformed posting (guid bad-1, title "Broken One")')
    expect(text).not.toContain(SECRET_BODY)
  })

  test('a clean response carries no skipped_malformed field', async () => {
    mockGet.mockResolvedValue({ data: himalayasExcl })
    const { stages } = await fetchHimalayasJobs()
    expect(stages).not.toHaveProperty('skipped_malformed')
  })

  test('a response without a jobs list counts as a failed request (quota spent), not a crash, and the next search still runs', async () => {
    mockGet.mockResolvedValueOnce({ data: '<html>maintenance</html>' }).mockResolvedValue({ data: himalayasExcl })

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(mockReserve).toHaveBeenCalledTimes(4)
    expect(jobs.length).toBeGreaterThan(0)
    expect(stages).not.toHaveProperty('failed')
  })
})

describe('Jobicy: a malformed posting is skipped, counted and warned about, never fatal', () => {
  const good = jobicy.jobs.find((j: { jobTitle: string }) => j.jobTitle === 'Onboarding Project Manager')

  test.each([
    ['null', null],
    ['no id', { ...good, id: undefined }],
    ['no url', { ...good, url: '' }],
    ['jobGeo not a string', { ...good, jobGeo: ['Europe'] }],
    ['jobType not a list', { ...good, jobType: 'Full-Time' }],
    ['jobDescription missing', { ...good, jobDescription: undefined }],
    ['jobIndustry not a list', { ...good, jobIndustry: 'Sales' }],
  ])('%s is not well formed', (_name, job) => {
    expect(isWellFormedJobicyJob(job)).toBe(false)
  })

  test('a missing jobIndustry is fine (the pre-filter treats it as none)', () => {
    expect(isWellFormedJobicyJob({ ...good, jobIndustry: undefined })).toBe(true)
  })

  test('the good postings survive and the malformed ones are skipped and counted', async () => {
    const broken = [null, { ...good, id: 999, jobTitle: 'Broken Job', jobDescription: SECRET_BODY, jobGeo: 7 }]
    mockGet.mockResolvedValue({ data: { jobs: [...broken, good] } })

    const { jobs, stages } = await fetchJobicyJobs()

    expect(jobs.map(j => j.title)).toEqual(['Onboarding Project Manager'])
    expect(stages).toMatchObject({ fetched: 3, skipped_malformed: 2, after_eligibility: 1 })
  })

  test('the warning names the id and a title only, never the posting body', async () => {
    mockGet.mockResolvedValue({ data: { jobs: [{ ...good, id: 999, jobTitle: 'Broken Job', jobDescription: SECRET_BODY, jobGeo: 7 }] } })

    await fetchJobicyJobs()

    expect(loggedText()).toContain('Jobicy: skipped a malformed posting (id 999, title "Broken Job")')
    expect(loggedText()).not.toContain(SECRET_BODY)
  })

  test('a clean response carries no skipped_malformed field; a response without a jobs list is an empty result', async () => {
    mockGet.mockResolvedValueOnce({ data: jobicy })
    expect((await fetchJobicyJobs()).stages).not.toHaveProperty('skipped_malformed')

    mockGet.mockResolvedValueOnce({ data: { success: false } })
    const empty = await fetchJobicyJobs()
    expect(empty.jobs).toEqual([])
    expect(empty.stages.fetched).toBe(0)
  })
})

describe('failed marker: every request that was sent failed', () => {
  const goodPage = { data: { jobs: [] } }
  const netError = (code: string) => Object.assign(new Error('secret url in message'), { code })

  test('Himalayas: all four searches failing reports failed with the code, never the message', async () => {
    mockGet.mockRejectedValue(netError('ECONNABORTED'))

    const { jobs, stages } = await fetchHimalayasJobs()

    expect(jobs).toEqual([])
    expect(stages.failed).toBe('ECONNABORTED')
    expect(JSON.stringify(stages)).not.toContain('secret url')
  })

  test('Himalayas: one search working (even with no results) means the source did not fail', async () => {
    mockGet.mockRejectedValueOnce(netError('ECONNABORTED')).mockResolvedValue(goodPage)
    expect((await fetchHimalayasJobs()).stages).not.toHaveProperty('failed')
  })

  test('Himalayas: nothing sent (quota blocked) is not a failure', async () => {
    mockReserve.mockResolvedValue(false)
    const { stages } = await fetchHimalayasJobs()
    expect(stages).toMatchObject({ quota_blocked: true })
    expect(stages).not.toHaveProperty('failed')
  })

  test('Jobicy: its one request failing reports failed with the HTTP status', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { status: 502, data: 'SECRET BODY' } }))

    const { stages } = await fetchJobicyJobs()

    expect(stages.failed).toBe('HTTP_502')
    expect(JSON.stringify(stages)).not.toContain('SECRET BODY')
  })

  test('Jobicy: a successful empty response is not a failure', async () => {
    mockGet.mockResolvedValue(goodPage)
    expect((await fetchJobicyJobs()).stages).not.toHaveProperty('failed')
  })
})
