import { searchTavilyResults } from '../../../../src/services/tools/tavily'
import { enrichCompany } from '../../../../src/services/agents/sales/enricher'

jest.mock('../../../../src/services/tools/tavily')
// See seeder.test.ts for why: real setTimeout pacing has no place in unit tests.
jest.mock('../../../../src/services/agents/sales/shared', () => {
  const actual = jest.requireActual('../../../../src/services/agents/sales/shared')
  const passthrough = (fn: () => Promise<unknown>) => fn()
  return { ...actual, createThrottle: () => passthrough, throttledTavily: passthrough }
})
const mockedSearchTavilyResults = searchTavilyResults as jest.MockedFunction<typeof searchTavilyResults>

describe('enrichCompany', () => {
  beforeEach(() => mockedSearchTavilyResults.mockReset())

  test('extracts headcount and tools from the company LinkedIn search, and decision maker from the person search', async () => {
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/company')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/company/fixers-group',
            title: 'Fixers Group | LinkedIn',
            content: 'Fixers Group is an events staffing agency. 11-50 employees. We use Monday.com and WhatsApp daily.',
          },
        ])
      }
      if (query.includes('site:linkedin.com/in')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/in/janedoe',
            title: 'Jane Doe - Founder - Fixers Group | LinkedIn',
            content: 'Jane Doe is the founder of Fixers Group.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group', 'Amsterdam')

    expect(result.headcountEstimate).toBe('11-50')
    expect(result.toolsMentioned).toEqual(expect.arrayContaining(['monday.com', 'whatsapp']))
    expect(result.companyLinkedinUrl).toBe('https://www.linkedin.com/company/fixers-group')
    expect(result.decisionMakerName).toBe('Jane Doe')
    expect(result.decisionMakerTitle).toBe('Founder')
    expect(result.decisionMakerLinkedin).toBe('https://www.linkedin.com/in/janedoe')
  })

  test('fills every field with null/empty instead of throwing when Tavily finds nothing', async () => {
    mockedSearchTavilyResults.mockResolvedValue([])

    const result = await enrichCompany('Totally Unknown BV', 'Rotterdam')

    expect(result).toEqual({
      headcountEstimate: null,
      decisionMakerName: null,
      decisionMakerTitle: null,
      decisionMakerLinkedin: null,
      companyLinkedinUrl: null,
      toolsMentioned: [],
    })
  })

  test('fills every field with null/empty instead of throwing when Tavily itself errors', async () => {
    mockedSearchTavilyResults.mockRejectedValue(new Error('Tavily search failed: 429'))

    const result = await enrichCompany('Rate Limited BV', 'Utrecht')

    expect(result.headcountEstimate).toBeNull()
    expect(result.decisionMakerName).toBeNull()
  })

  test('ignores a person result whose title does not follow the "Name - Title - Company" pattern, but keeps the URL', async () => {
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/in')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/in/someone',
            title: 'Someone | LinkedIn',
            content: 'Someone works at Acme BV in Amsterdam.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Acme BV', 'Amsterdam')

    expect(result.decisionMakerName).toBeNull()
    expect(result.decisionMakerTitle).toBeNull()
    expect(result.decisionMakerLinkedin).toBe('https://www.linkedin.com/in/someone')
  })

  test('discards a person result whose profile never mentions the target company', async () => {
    // Regression test for a real false-positive found in live testing: a generic
    // "CEO OR founder ... site:linkedin.com/in" search can surface a completely
    // unrelated person (different company, different country) whose title just
    // happens to contain a recognized role keyword. mentionsCompany() guards
    // against attaching that unrelated person's name/title to this lead.
    // Note: it can't catch a genuine namesake company with the identical name
    // (that's what including `city` in the query is for) — only a mismatch where
    // the candidate's own text never references the target company at all.
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/in')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/in/wrong-person',
            title: 'J Madden - Founder, CEO at Club Greenwood & JAG Management Group',
            content: 'Real estate development, Denver, Colorado.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group', 'Amsterdam')

    expect(result.decisionMakerLinkedin).toBeNull()
    expect(result.decisionMakerName).toBeNull()
  })

  test('accepts a locale-subdomain LinkedIn URL (e.g. nl.linkedin.com)', async () => {
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/company')) {
        return Promise.resolve([
          {
            url: 'https://nl.linkedin.com/company/fixers-group',
            title: 'Fixers Group | LinkedIn',
            content: 'Fixers Group homepage.',
          },
        ])
      }
      if (query.includes('site:linkedin.com/in')) {
        return Promise.resolve([
          {
            url: 'https://au.linkedin.com/in/janedoe',
            title: 'Jane Doe - Founder - Fixers Group | LinkedIn',
            content: 'Jane Doe, Fixers Group.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group', 'Amsterdam')

    expect(result.companyLinkedinUrl).toBe('https://nl.linkedin.com/company/fixers-group')
    expect(result.decisionMakerLinkedin).toBe('https://au.linkedin.com/in/janedoe')
    expect(result.decisionMakerName).toBe('Jane Doe')
  })

  test('cleans a "Name - Title at Company | LinkedIn" style title down to just the title', async () => {
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/in')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/in/janedoe',
            title: 'Jane Doe - Founder at Fixers Group | LinkedIn',
            content: 'Jane Doe, Fixers Group.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group', 'Amsterdam')

    expect(result.decisionMakerName).toBe('Jane Doe')
    expect(result.decisionMakerTitle).toBe('Founder')
  })

  test('keeps the company-page data when only the person search fails (partial failure)', async () => {
    // Regression test: a single Promise.all around both searches used to reject
    // (and discard) the successful company-page data whenever the other search
    // failed — e.g. a transient 429 on just the decision-maker search. Each
    // search must now fail independently.
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/company')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/company/fixers-group',
            title: 'Fixers Group | LinkedIn',
            content: 'Fixers Group. 11-50 employees.',
          },
        ])
      }
      if (query.includes('site:linkedin.com/in')) {
        return Promise.reject(new Error('Tavily search failed: 429'))
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group', 'Amsterdam')

    expect(result.headcountEstimate).toBe('11-50')
    expect(result.companyLinkedinUrl).toBe('https://www.linkedin.com/company/fixers-group')
    expect(result.decisionMakerName).toBeNull()
  })

  test('matches a company despite a KvK legal-entity suffix the LinkedIn page omits', async () => {
    // Regression test: OpenKvK's official name often carries "B.V."/"N.V."/"V.O.F."
    // that a LinkedIn page or trade listing typically drops — mentionsCompany
    // must not reject an otherwise-correct match over that suffix alone.
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/company')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/company/fixers-group',
            title: 'Fixers Group | LinkedIn',
            content: 'Fixers Group homepage, no legal suffix here.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('Fixers Group B.V.', 'Amsterdam')

    expect(result.companyLinkedinUrl).toBe('https://www.linkedin.com/company/fixers-group')
  })

  test('handles a 10,001+ employees style headcount', async () => {
    mockedSearchTavilyResults.mockImplementation(query => {
      if (query.includes('site:linkedin.com/company')) {
        return Promise.resolve([
          {
            url: 'https://www.linkedin.com/company/megacorp',
            title: 'MegaCorp',
            content: 'MegaCorp has 10,001+ employees.',
          },
        ])
      }
      return Promise.resolve([])
    })

    const result = await enrichCompany('MegaCorp', 'Rotterdam')

    expect(result.headcountEstimate).toBe('10,001+')
  })
})
