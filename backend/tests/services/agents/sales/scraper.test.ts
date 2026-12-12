import { scrapeWebsite, extractEmailFromText, findEmailViaTavily } from '../../../../src/services/agents/sales/scraper'
import { searchTavilyResults } from '../../../../src/services/tools/tavily'

const mockScrape = jest.fn()

jest.mock('@mendable/firecrawl-js', () => {
  return jest.fn().mockImplementation(() => ({ scrape: mockScrape }))
})

// Only the Tavily call itself is mocked here — createThrottle/throttledFirecrawl
// stay real (unlike seeder.test.ts/enricher.test.ts's full 'shared' mock),
// since this file's Firecrawl-pacing tests above depend on real setTimeout
// delays. findEmailViaTavily's own throttledTavily pacing (~1s) is accepted
// as real wait time in the tests below, same tradeoff as those.
jest.mock('../../../../src/services/tools/tavily')
const mockedSearchTavilyResults = searchTavilyResults as jest.MockedFunction<typeof searchTavilyResults>

// Every scrapeWebsite() call above pays real pacing/concurrency delay (~1s,
// via the module's shared throttledFirecrawl/concurrencyLimitedFirecrawl —
// see scraper.ts) even with Firecrawl itself mocked. That's normally well
// under Jest's 5000ms default, but running the full suite spins up many
// workers competing for CPU, and real setTimeout delays can occasionally
// slip past 5s under that load (observed: this file passes 31/31 in ~34s
// standalone, but one of its scrapeWebsite tests timed out when run as part
// of the full 288-test suite). Raised per-file rather than mocking the
// timers, to keep exercising the real pacing behavior these tests are for.
jest.setTimeout(15000)

describe('scrapeWebsite', () => {
  beforeEach(() => mockScrape.mockReset())

  test('throws when FIRECRAWL_API_KEY is not configured', async () => {
    const saved = process.env.FIRECRAWL_API_KEY
    delete process.env.FIRECRAWL_API_KEY

    await expect(scrapeWebsite('example.nl')).rejects.toThrow('FIRECRAWL_API_KEY not configured')

    process.env.FIRECRAWL_API_KEY = saved
  })

  test('scrapes homepage, /about and /contact and combines the text', async () => {
    mockScrape.mockImplementation((url: string) => {
      if (url === 'https://example.nl') return Promise.resolve({ markdown: 'Homepage text' })
      if (url === 'https://example.nl/about') return Promise.resolve({ markdown: 'About us text' })
      if (url === 'https://example.nl/contact') {
        return Promise.resolve({ markdown: 'Contact us at info@example.nl' })
      }
      return Promise.resolve({ markdown: null })
    })

    const result = await scrapeWebsite('example.nl')

    expect(result.rawText).toContain('Homepage text')
    expect(result.rawText).toContain('About us text')
    expect(result.contactPageText).toBe('Contact us at info@example.nl')
    expect(result.homepageReachable).toBe(true)
    expect(mockScrape).toHaveBeenCalledTimes(3)
  })

  test('detects tools mentioned across the scraped pages', async () => {
    mockScrape.mockResolvedValue({ markdown: 'We coordinate everything via WhatsApp and Excel.' })

    const result = await scrapeWebsite('example.nl')

    expect(result.toolsMentioned).toEqual(expect.arrayContaining(['whatsapp', 'excel']))
  })

  test('does not false-positive on tool names embedded in unrelated words or verbs', async () => {
    mockScrape.mockResolvedValue({
      markdown: 'Our clients are never disappointed — we always strive to excel in service.',
    })

    const result = await scrapeWebsite('example.nl')

    expect(result.toolsMentioned).not.toContain('sap')
    expect(result.toolsMentioned).not.toContain('excel')
  })

  test('treats a failed page scrape (timeout) as missing content instead of throwing', async () => {
    mockScrape
      .mockResolvedValueOnce({ markdown: 'Homepage text' })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))

    const result = await scrapeWebsite('example.nl')

    expect(result.rawText).toContain('Homepage text')
    expect(result.contactPageText).toBeNull()
    expect(result.homepageReachable).toBe(true)
  })

  test('flags homepageReachable false when the homepage itself fails to scrape', async () => {
    mockScrape.mockRejectedValue(new Error('site unreachable'))

    const result = await scrapeWebsite('example.nl')

    expect(result.homepageReachable).toBe(false)
    expect(result.rawText).toBe('')
  })

  test('prepends https:// when given a bare domain', async () => {
    mockScrape.mockResolvedValue({ markdown: 'text' })

    await scrapeWebsite('example.nl')

    expect(mockScrape).toHaveBeenCalledWith('https://example.nl', expect.any(Object))
  })

  test('extracts emailAddress from the contact page', async () => {
    mockScrape.mockImplementation((url: string) => {
      if (url === 'https://example.nl/contact') return Promise.resolve({ markdown: 'Reach us at jane@example.nl' })
      return Promise.resolve({ markdown: 'Homepage text' })
    })

    const result = await scrapeWebsite('example.nl')
    expect(result.emailAddress).toBe('jane@example.nl')
  })

  test('falls back to home/about text for emailAddress when the contact page has none', async () => {
    mockScrape.mockImplementation((url: string) => {
      if (url === 'https://example.nl') return Promise.resolve({ markdown: 'Email us: jane@example.nl' })
      return Promise.resolve({ markdown: null })
    })

    const result = await scrapeWebsite('example.nl')
    expect(result.emailAddress).toBe('jane@example.nl')
  })

  test('emailAddress is null when no address appears anywhere', async () => {
    mockScrape.mockResolvedValue({ markdown: 'No contact details here.' })

    const result = await scrapeWebsite('example.nl')
    expect(result.emailAddress).toBeNull()
  })

  test('discards an email whose domain does not match the scraped website', async () => {
    // e.g. a press mention on the page ("As reported by info@parool.nl...")
    // rather than the company's own address.
    mockScrape.mockImplementation((url: string) => {
      if (url === 'https://clubclassic.nl/contact') return Promise.resolve({ markdown: 'As reported by info@parool.nl' })
      return Promise.resolve({ markdown: 'Homepage text' })
    })

    const result = await scrapeWebsite('clubclassic.nl')
    expect(result.emailAddress).toBeNull()
  })

  // Sessão A6 fix: the 3 concurrent scrapes per company were entirely
  // unthrottled — 9 seeded companies × 3 calls blew through Firecrawl's
  // concurrency/rate limit in one live run (every scrape failed). Confirms
  // the fix's pacing the same way shared.test.ts confirms createThrottle
  // itself: successive call starts land at least ~rateLimitMs apart.
  test('paces the 3 page scrapes (home/about/contact) at least ~500ms apart', async () => {
    const timestamps: number[] = []
    mockScrape.mockImplementation(() => {
      timestamps.push(Date.now())
      return Promise.resolve({ markdown: 'text' })
    })

    await scrapeWebsite('example.nl')

    // Tolerance follows shared.test.ts's createThrottle test (same ~15-20%
    // margin below the nominal rate limit) — under full-suite CPU contention
    // setTimeout can fire a few ms earlier than its nominal delay.
    expect(timestamps).toHaveLength(3)
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(400)
    expect(timestamps[2] - timestamps[1]).toBeGreaterThanOrEqual(400)
  }, 10000)

  // Sessão A6 follow-up: the throttle alone (previous test) cut Firecrawl
  // failures from 20/27 to 11/27 in a real re-run but didn't eliminate the
  // "exhausting your concurrent browsers limit" errors — real scrapes
  // routinely outlast the 500ms pacing interval, so several ended up in
  // flight together anyway. This confirms the concurrency limiter closes
  // that gap: with a slow mock scrape, at most 1 is ever active at once.
  test('never has more than one Firecrawl scrape in flight at once', async () => {
    let active = 0
    let maxObserved = 0
    mockScrape.mockImplementation(() => {
      active++
      maxObserved = Math.max(maxObserved, active)
      return new Promise(resolve => setTimeout(resolve, 50)).then(() => {
        active--
        return { markdown: 'text' }
      })
    })

    await scrapeWebsite('example.nl')

    expect(maxObserved).toBe(1)
  }, 10000)
})

describe('findEmailViaTavily', () => {
  beforeEach(() => mockedSearchTavilyResults.mockReset())

  test('searches "[company] email contact [country]" and extracts an email from the results', async () => {
    mockedSearchTavilyResults.mockResolvedValue([
      { url: 'https://example.com/contact', title: 'Contact Acme BV', content: 'Reach us at info@acmebv.nl for inquiries.' },
    ])

    const email = await findEmailViaTavily('Acme BV', 'NL')

    expect(email).toBe('info@acmebv.nl')
    expect(mockedSearchTavilyResults).toHaveBeenCalledWith('Acme BV email contact NL', 5)
  }, 10000)

  test('defaults country to NL when not specified', async () => {
    mockedSearchTavilyResults.mockResolvedValue([])
    await findEmailViaTavily('Acme BV')
    expect(mockedSearchTavilyResults).toHaveBeenCalledWith('Acme BV email contact NL', 5)
  }, 10000)

  test('returns null when no email appears in any result', async () => {
    mockedSearchTavilyResults.mockResolvedValue([{ url: 'x', title: 'x', content: 'No contact info here.' }])
    await expect(findEmailViaTavily('Acme BV')).resolves.toBeNull()
  }, 10000)

  test('returns null rather than throwing when the Tavily search itself fails', async () => {
    mockedSearchTavilyResults.mockRejectedValue(new Error('Tavily down'))
    await expect(findEmailViaTavily('Acme BV')).resolves.toBeNull()
  }, 10000)

  // Regression: findEmailViaTavily used to call extractEmailFromText with no
  // expectedWebsite at all, unlike scrapeWebsite's contact-page path — any
  // third-party address in a search result snippet (a directory listing, a
  // press mention on someone else's domain) was attached to the lead as-is.
  describe('domain filter (expectedWebsite)', () => {
    test('discards a third-party email found only via the general Tavily search', async () => {
      mockedSearchTavilyResults.mockResolvedValue([
        { url: 'https://directory.example/acme-bv', title: 'Acme BV — listing', content: 'Press contact: info@parool.nl' },
      ])

      await expect(findEmailViaTavily('Acme BV', 'NL', 'acmebv.nl')).resolves.toBeNull()
    }, 10000)

    test('keeps an email matching the company\'s own domain', async () => {
      mockedSearchTavilyResults.mockResolvedValue([
        { url: 'https://acmebv.nl/contact', title: 'Acme BV', content: 'Reach us at info@acmebv.nl for inquiries.' },
      ])

      await expect(findEmailViaTavily('Acme BV', 'NL', 'acmebv.nl')).resolves.toBe('info@acmebv.nl')
    }, 10000)

    test('with no expectedWebsite given, behaves exactly as before (no filtering)', async () => {
      mockedSearchTavilyResults.mockResolvedValue([{ url: 'x', title: 'x', content: 'Contact info@parool.nl' }])
      await expect(findEmailViaTavily('Acme BV')).resolves.toBe('info@parool.nl')
    }, 10000)
  })
})

describe('extractEmailFromText', () => {
  test('returns the email when there is exactly one', () => {
    expect(extractEmailFromText('Contact us at jane@example.nl for details')).toBe('jane@example.nl')
  })

  test('returns null when there is no email', () => {
    expect(extractEmailFromText('No contact details on this page.')).toBeNull()
  })

  test('prefers a specific address over a generic one', () => {
    const text = 'General: info@example.nl — or reach the founder directly: jane@example.nl'
    expect(extractEmailFromText(text)).toBe('jane@example.nl')
  })

  test('falls back to a generic address when it is the only one available', () => {
    expect(extractEmailFromText('Questions? info@example.nl')).toBe('info@example.nl')
  })

  test('treats noreply@ and support@ as generic too', () => {
    expect(extractEmailFromText('Automated message from noreply@example.nl')).toBe('noreply@example.nl')
    expect(extractEmailFromText('Get help at support@example.nl or jane@example.nl')).toBe('jane@example.nl')
  })

  describe('domain filter (expectedWebsite)', () => {
    test('accepts an email matching the company\'s own domain', () => {
      const text = 'Contact us at info@clubclassic.nl'
      expect(extractEmailFromText(text, 'clubclassic.nl')).toBe('info@clubclassic.nl')
    })

    test('discards an email on an unrelated domain (e.g. a press mention)', () => {
      const text = 'As reported by info@parool.nl, the event was a success.'
      expect(extractEmailFromText(text, 'clubclassic.nl')).toBeNull()
    })

    test('discards the unrelated address even when a matching one is also present, keeping only the match', () => {
      const text = 'Press: info@parool.nl. Direct: jane@clubclassic.nl.'
      expect(extractEmailFromText(text, 'clubclassic.nl')).toBe('jane@clubclassic.nl')
    })

    test('matches regardless of protocol/www on either side', () => {
      expect(extractEmailFromText('info@clubclassic.nl', 'https://www.clubclassic.nl')).toBe('info@clubclassic.nl')
      expect(extractEmailFromText('info@www.clubclassic.nl', 'clubclassic.nl')).toBe('info@www.clubclassic.nl')
    })

    test('still prefers a specific address over a generic one among domain-matching candidates', () => {
      const text = 'General: info@clubclassic.nl — Founder: jane@clubclassic.nl — Press: press@parool.nl'
      expect(extractEmailFromText(text, 'clubclassic.nl')).toBe('jane@clubclassic.nl')
    })

    test('with no expectedWebsite given, behaves exactly as before (no filtering)', () => {
      expect(extractEmailFromText('Contact info@parool.nl')).toBe('info@parool.nl')
    })
  })
})
