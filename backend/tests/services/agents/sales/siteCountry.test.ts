import { countryFromWebsite } from '../../../../src/services/agents/sales/siteCountry'

describe('countryFromWebsite', () => {
  test.each([
    ['https://www.liebrandrecruitment.nl', 'NL'],
    ['https://hire4u.in', 'IN'],
    ['https://www.clicks.co.za/contact', 'ZA'],
    ['https://gdo.com.mx', 'MX'],
    ['https://skipintro.rs', 'RS'],
    ['https://example.us', 'US'],
  ])('maps the country code of %s to %s', (url, country) => {
    expect(countryFromWebsite(url)).toBe(country)
  })

  test('maps .uk to GB (the ISO code), including second-level domains', () => {
    expect(countryFromWebsite('https://example.co.uk')).toBe('GB')
  })

  test('returns EU countries too, so the caller can tell them from non-EU ones', () => {
    expect(countryFromWebsite('https://pleinpubliek.be')).toBe('BE')
    expect(countryFromWebsite('https://timospecht.de')).toBe('DE')
  })

  test.each([
    'https://example.com',
    'https://example.org',
    'https://example.net',
    'https://example.eu',
    'https://purpose.jobs',
    'https://okrstraining.com',
  ])('returns null for a generic or ambiguous TLD (%s)', url => {
    expect(countryFromWebsite(url)).toBeNull()
  })

  test.each(['https://example.io', 'https://example.ai', 'https://example.co', 'https://example.me', 'https://example.cc', 'https://example.tv'])(
    'returns null for a country-code TLD that is widely used as a generic one (%s)',
    url => {
      expect(countryFromWebsite(url)).toBeNull()
    }
  )

  test('accepts a bare host with no scheme, any case, a port, a path or a trailing dot', () => {
    expect(countryFromWebsite('Example.NL')).toBe('NL')
    expect(countryFromWebsite('www.example.in/about')).toBe('IN')
    expect(countryFromWebsite('https://example.co.za:8443/x')).toBe('ZA')
    expect(countryFromWebsite('https://example.nl./')).toBe('NL')
  })

  test('returns null for empty, unparseable, IP and localhost inputs', () => {
    expect(countryFromWebsite('')).toBeNull()
    expect(countryFromWebsite('   ')).toBeNull()
    expect(countryFromWebsite('not a url at all')).toBeNull()
    expect(countryFromWebsite('http://192.168.1.10')).toBeNull()
    expect(countryFromWebsite('http://localhost:3000')).toBeNull()
  })
})
