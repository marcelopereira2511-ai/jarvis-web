import { searchTavily, findCompanyWebsite } from '../../../src/services/tools/tavily'

const mockFetch = jest.fn()
global.fetch = mockFetch

beforeEach(() => mockFetch.mockReset())

describe('searchTavily', () => {
  test('throws when TAVILY_API_KEY is not set', async () => {
    const saved = process.env.TAVILY_API_KEY
    delete process.env.TAVILY_API_KEY
    await expect(searchTavily('test query')).rejects.toThrow('TAVILY_API_KEY not configured')
    process.env.TAVILY_API_KEY = saved
  })

  test('returns answer field when present', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ answer: 'The answer is 42', results: [] }),
    })

    const result = await searchTavily('ultimate question')
    expect(result).toBe('The answer is 42')
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.tavily.com/search',
      expect.objectContaining({ method: 'POST' })
    )
  })

  test('falls back to results when no answer field', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          { title: 'Article 1', content: 'Content of article 1', url: 'https://example.com/1' },
          { title: 'Article 2', content: 'Content of article 2', url: 'https://example.com/2' },
        ],
      }),
    })

    const result = await searchTavily('some query')
    expect(result).toContain('Article 1')
    expect(result).toContain('Content of article 1')
  })

  test('throws on HTTP error', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 429,
      text: () => Promise.resolve('Rate limited'),
    })

    await expect(searchTavily('test')).rejects.toThrow('Tavily search failed: 429')
  })

  test('returns the answer even when results is missing/malformed', async () => {
    // Regression test: fetchTavily must not require a results array when the
    // caller never needs one — an `answer`-only response is still valid here.
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ answer: 'The answer is 42' }),
    })

    const result = await searchTavily('ultimate question')
    expect(result).toBe('The answer is 42')
  })
})

describe('findCompanyWebsite', () => {
  test('throws when TAVILY_API_KEY is not set', async () => {
    const saved = process.env.TAVILY_API_KEY
    delete process.env.TAVILY_API_KEY
    await expect(findCompanyWebsite('Acme BV', 'Amsterdam')).rejects.toThrow(
      'TAVILY_API_KEY not configured'
    )
    process.env.TAVILY_API_KEY = saved
  })

  test('returns the first result that is not a social/directory/job-board domain', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          { title: 'Acme BV | LinkedIn', content: '...', url: 'https://www.linkedin.com/company/acme-bv' },
          { title: 'Acme BV', content: 'Official site', url: 'https://www.acme-bv.nl' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBe('https://www.acme-bv.nl')
  })

  test('returns null when every result is a social/directory/job-board domain', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          { title: 'Acme on Facebook', content: '...', url: 'https://www.facebook.com/acmebv' },
          { title: 'Acme jobs', content: '...', url: 'https://www.indeed.com/cmp/acme-bv' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBeNull()
  })

  test('returns null when there are no results at all', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({ results: [] }) })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBeNull()
  })

  test('skips a directory-page result even on a domain outside the fixed denylist', async () => {
    // Regression test for a real bug found in live calibration testing: Fixers Group's
    // own domain was unreachable, and the Tavily fallback then accepted an
    // eventplanner.ie directory listing about the company as if it were the
    // company's own site.
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          {
            title: 'Fixers Group BV | Eventplanner.ie',
            content: '...',
            url: 'https://www.eventplanner.ie/directory/7679_fixers-group-bv.html',
          },
          { title: 'Fixers Group', content: 'Official site', url: 'https://www.fixersgroup.nl' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Fixers Group', 'Amsterdam')
    expect(result).toBe('https://www.fixersgroup.nl')
  })

  test('rejects known aggregator domains regardless of TLD', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          { title: 'Acme on Trustpilot', content: '...', url: 'https://nl.trustpilot.com/review/acme-bv.nl' },
          { title: 'Acme on Houzz', content: '...', url: 'https://www.houzz.com/pro/acme-bv' },
          { title: 'Acme BV', content: 'Official site', url: 'https://www.acme-bv.nl' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBe('https://www.acme-bv.nl')
  })

  test('rejects a /listing/, /profile/ or /company/ path segment on any domain', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          { title: 'Acme BV listing', content: '...', url: 'https://www.somesite.nl/listing/acme-bv' },
          { title: 'Acme BV profile', content: '...', url: 'https://www.othersite.nl/profile/acme-bv' },
          { title: 'Acme BV', content: 'Official site', url: 'https://www.acme-bv.nl' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBe('https://www.acme-bv.nl')
  })

  test('rejects a domain that shares no significant word with the company name', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        results: [
          // Passes the aggregator/path checks but is an unrelated domain — the
          // name-match check is the only thing that can catch this.
          { title: 'Some unrelated blog post', content: '...', url: 'https://www.totallyunrelated.nl/page' },
          { title: 'Acme BV', content: 'Official site', url: 'https://www.acme-bv.nl' },
        ],
      }),
    })

    const result = await findCompanyWebsite('Acme BV', 'Amsterdam')
    expect(result).toBe('https://www.acme-bv.nl')
  })

  test('throws on HTTP error', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('Server error'),
    })

    await expect(findCompanyWebsite('Acme BV', 'Amsterdam')).rejects.toThrow(
      'Tavily search failed: 500'
    )
  })
})
