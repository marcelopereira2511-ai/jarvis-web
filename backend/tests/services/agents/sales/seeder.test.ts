import axios from 'axios'
import { fetchCompaniesBySbi, openKvkAdapter } from '../../../../src/services/agents/sales/seeder'
import { findCompanyWebsite } from '../../../../src/services/tools/tavily'

jest.mock('axios')
jest.mock('../../../../src/services/tools/tavily')
// Real throttling uses actual setTimeout pacing (1 req/s) — fine in production,
// but would add real ~1s delays per test and let state leak across tests via the
// module-level singleton. Tests don't care about pacing, only call order/args.
jest.mock('../../../../src/services/agents/sales/shared', () => {
  const actual = jest.requireActual('../../../../src/services/agents/sales/shared')
  const passthrough = (fn: () => Promise<unknown>) => fn()
  return { ...actual, createThrottle: () => passthrough, throttledTavily: passthrough }
})
const mockedAxios = axios as jest.Mocked<typeof axios>
const mockedFindCompanyWebsite = findCompanyWebsite as jest.MockedFunction<typeof findCompanyWebsite>

function bedrijf(overrides: Record<string, unknown> = {}) {
  return {
    naam: 'Fixers Group',
    kvknummer: '12345678',
    website: 'fixersgroup.nl',
    bezoeklocatie: { plaats: 'Amsterdam' },
    sbi: ['82301'],
    ...overrides,
  }
}

describe('fetchCompaniesBySbi', () => {
  beforeEach(() => {
    mockedAxios.get.mockReset()
    // Default: no fallback needed for bedrijf() fixtures that already have a website.
    mockedFindCompanyWebsite.mockReset().mockResolvedValue(null)
  })

  test('throws when OPENKVK_API_KEY is not configured', async () => {
    const saved = process.env.OPENKVK_API_KEY
    delete process.env.OPENKVK_API_KEY

    await expect(fetchCompaniesBySbi('82301', 'Amsterdam')).rejects.toThrow(
      'OPENKVK_API_KEY not configured'
    )

    process.env.OPENKVK_API_KEY = saved
  })

  test('throws when TAVILY_API_KEY is not configured', async () => {
    const saved = process.env.TAVILY_API_KEY
    delete process.env.TAVILY_API_KEY

    await expect(fetchCompaniesBySbi('82301', 'Amsterdam')).rejects.toThrow(
      'TAVILY_API_KEY not configured'
    )
    expect(mockedAxios.get).not.toHaveBeenCalled()

    process.env.TAVILY_API_KEY = saved
  })

  test('sends the api key header and SBI/city filters', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [] } } })

    await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(mockedAxios.get).toHaveBeenCalledWith(
      expect.stringContaining('api.overheid.io/v3/openkvk'),
      expect.objectContaining({ headers: { 'ovio-api-key': 'test-openkvk-key' } })
    )
    const [calledUrl] = mockedAxios.get.mock.calls[0]
    expect(calledUrl).toContain('filters%5Bsbi%5D=82301')
    expect(calledUrl).toContain('filters%5Bbezoeklocatie.plaats%5D=Amsterdam')
  })

  test('omits the plaats filter entirely when city is empty — "All NL"', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [] } } })

    await fetchCompaniesBySbi('82301', '', 5)

    const [calledUrl] = mockedAxios.get.mock.calls[0]
    expect(calledUrl).toContain('filters%5Bsbi%5D=82301')
    expect(calledUrl).not.toContain('bezoeklocatie.plaats')
  })

  test('maps companies and normalizes bare-domain websites to https', async () => {
    mockedAxios.get.mockResolvedValue({
      data: { _embedded: { bedrijf: [bedrijf()] } },
    })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toEqual([
      {
        name: 'Fixers Group',
        kvk: '12345678',
        website: 'https://fixersgroup.nl',
        location: 'Amsterdam',
        sbiCode: '82301',
      },
    ])
  })

  test('discards a company when website is missing and the Tavily fallback finds nothing', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        _embedded: {
          bedrijf: [bedrijf({ website: undefined, naam: 'No Site Anywhere' }), bedrijf({ naam: 'Has Website' })],
        },
      },
    })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Has Website')
    expect(mockedFindCompanyWebsite).toHaveBeenCalledWith('No Site Anywhere', 'Amsterdam')
  })

  test('falls back to Tavily and keeps the company when OpenKvK has no website but Tavily finds one', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        _embedded: {
          bedrijf: [bedrijf({ website: undefined, naam: 'Found Via Tavily' })],
        },
      },
    })
    mockedFindCompanyWebsite.mockResolvedValue('https://found-via-tavily.nl')

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toHaveLength(1)
    expect(result[0]).toEqual({
      name: 'Found Via Tavily',
      kvk: '12345678',
      website: 'https://found-via-tavily.nl',
      location: 'Amsterdam',
      sbiCode: '82301',
    })
  })

  test('discards a company when the Tavily fallback itself throws, instead of crashing the whole batch', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        _embedded: {
          bedrijf: [bedrijf({ website: undefined, naam: 'Tavily Fails' }), bedrijf({ naam: 'Has Website' })],
        },
      },
    })
    mockedFindCompanyWebsite.mockRejectedValueOnce(new Error('Tavily search failed: 429'))

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Has Website')
  })

  test('discards a company with a blank/whitespace-only name without ever calling Tavily', async () => {
    // Regression test: `?? 'Unknown'` only replaces null/undefined, not an empty
    // string — a malformed OpenKvK record with naam: '' used to slip through
    // unnamed and even trigger a near-empty Tavily query ("  Amsterdam...").
    mockedAxios.get.mockResolvedValue({
      data: {
        _embedded: {
          bedrijf: [bedrijf({ website: undefined, naam: '   ' }), bedrijf({ naam: 'Has Website' })],
        },
      },
    })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Has Website')
    expect(mockedFindCompanyWebsite).not.toHaveBeenCalled()
  })

  test('falls back to "Unknown" for a company whose name is missing but which already has a website', async () => {
    mockedAxios.get.mockResolvedValue({
      data: { _embedded: { bedrijf: [bedrijf({ naam: undefined })] } },
    })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 5)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Unknown')
  })

  test('stops once the requested limit is reached without requesting another page', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        _embedded: {
          bedrijf: [bedrijf({ naam: 'A' }), bedrijf({ naam: 'B' }), bedrijf({ naam: 'C' })],
        },
      },
    })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 2)

    expect(result).toHaveLength(2)
    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
  })

  test('stops pagination when the API returns an empty page', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [] } } })

    const result = await fetchCompaniesBySbi('82301', 'Amsterdam', 20)

    expect(result).toEqual([])
    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
  })
})

describe('openKvkAdapter (PlatformAdapter<SeedCompany>)', () => {
  beforeEach(() => {
    mockedAxios.get.mockReset()
    mockedFindCompanyWebsite.mockReset().mockResolvedValue(null)
  })

  test('identifies itself as the openkvk platform', () => {
    expect(openKvkAdapter.platform).toBe('openkvk')
  })

  test('treats each keyword as an SBI code and forwards city and limit', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [] } } })

    await openKvkAdapter.fetchOpportunities(['8230'], { city: 'Utrecht', limit: 5 })

    const [calledUrl] = mockedAxios.get.mock.calls[0]
    expect(calledUrl).toContain('filters%5Bsbi%5D=8230')
    expect(calledUrl).toContain('filters%5Bbezoeklocatie.plaats%5D=Utrecht')
    expect(calledUrl).toContain('size=5')
  })

  test('defaults to "All NL" (no plaats filter) when no filters are given', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [] } } })

    await openKvkAdapter.fetchOpportunities(['8230'])

    const [calledUrl] = mockedAxios.get.mock.calls[0]
    expect(calledUrl).not.toContain('bezoeklocatie.plaats')
  })

  test('concatenates the companies of every SBI code, tagging each with its own code', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({ data: { _embedded: { bedrijf: [bedrijf({ naam: 'Event Co', kvknummer: '1' })] } } })
      .mockResolvedValueOnce({ data: { _embedded: { bedrijf: [bedrijf({ naam: 'Design Co', kvknummer: '2' })] } } })

    const result = await openKvkAdapter.fetchOpportunities(['8230', '7311'], { limit: 10 })

    expect(result.map(c => [c.name, c.sbiCode])).toEqual([
      ['Event Co', '8230'],
      ['Design Co', '7311'],
    ])
  })

  test('returns an empty list without any HTTP call when there are no keywords', async () => {
    await expect(openKvkAdapter.fetchOpportunities([])).resolves.toEqual([])
    expect(mockedAxios.get).not.toHaveBeenCalled()
  })

  test('keeps the Tavily website fallback: a company without a website is resolved via Tavily', async () => {
    mockedAxios.get.mockResolvedValue({ data: { _embedded: { bedrijf: [bedrijf({ website: undefined })] } } })
    mockedFindCompanyWebsite.mockResolvedValue('https://found.example')

    const result = await openKvkAdapter.fetchOpportunities(['8230'], { limit: 5 })

    expect(mockedFindCompanyWebsite).toHaveBeenCalledTimes(1)
    expect(result).toHaveLength(1)
    expect(result[0].website).toContain('found.example')
  })

  test('propagates configuration errors instead of swallowing them', async () => {
    const saved = process.env.OPENKVK_API_KEY
    delete process.env.OPENKVK_API_KEY

    await expect(openKvkAdapter.fetchOpportunities(['8230'])).rejects.toThrow('OPENKVK_API_KEY not configured')

    process.env.OPENKVK_API_KEY = saved
  })
})
