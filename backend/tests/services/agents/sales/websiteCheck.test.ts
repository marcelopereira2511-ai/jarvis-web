import { isWebsiteConfirmed } from '../../../../src/services/agents/sales/websiteCheck'

describe('isWebsiteConfirmed', () => {
  test('confirms when the full company name appears in the page text', () => {
    expect(isWebsiteConfirmed('Liebrand Recruitment', 'Welcome to Liebrand Recruitment, your Dutch-German partner')).toBe(true)
  })

  test('is case- and diacritic-insensitive', () => {
    expect(isWebsiteConfirmed('Müller Coaching', 'MULLER COACHING — individual sessions')).toBe(true)
  })

  test('ignores legal forms and punctuation in the registered name', () => {
    expect(isWebsiteConfirmed('Suc6! Recruitment B.V.', 'Suc6 Recruitment places MBO+ candidates in Limburg')).toBe(true)
    expect(isWebsiteConfirmed('Stichting Hofstad Show', 'The Hofstad Show is a yearly event')).toBe(true)
  })

  test('confirms by the distinctive part when the rest of the name is generic', () => {
    expect(
      isWebsiteConfirmed('Claassen & Company Search and Selection B.V.', 'Claassen is an executive search firm in Amsterdam')
    ).toBe(true)
  })

  test('matches a name written as separate words in the registry but glued (or vice versa) on the site', () => {
    expect(isWebsiteConfirmed('BeForCC B.V.', 'Be For CC develops community concepts')).toBe(true)
    expect(isWebsiteConfirmed('Be For CC', 'BeForCC develops community concepts')).toBe(true)
  })

  test('rejects a page that never mentions the company', () => {
    expect(isWebsiteConfirmed('Hire4u', 'Bengaluru staffing and outsourcing solutions for Indian enterprises')).toBe(false)
  })

  test('requires every distinctive word of a short multi-word name, not just one', () => {
    // "marked" alone appears all over the marked.js docs; "signed" never does.
    expect(isWebsiteConfirmed('Marked & Signed', 'marked.js is a markdown parser. Use marked to parse markdown.')).toBe(false)
  })

  test('does not match inside a longer word', () => {
    expect(isWebsiteConfirmed('Opus', 'Our octopus and opuscule collection')).toBe(false)
  })

  test('falls back to the whole name when every word is generic', () => {
    expect(isWebsiteConfirmed('Recruitment Solutions B.V.', 'Recruitment Solutions helps employers hire')).toBe(true)
    expect(isWebsiteConfirmed('Recruitment Solutions B.V.', 'A totally different firm')).toBe(false)
  })

  test('returns false for an empty company name or empty text', () => {
    expect(isWebsiteConfirmed('', 'anything')).toBe(false)
    expect(isWebsiteConfirmed('Liebrand Recruitment', '')).toBe(false)
  })
})

describe('isWebsiteConfirmed — Dutch business descriptors are not part of the identity', () => {
  test.each([
    ['Stichting Europese Congressen Aegee', 'AEGEE-Europe is a European students association'],
    ['Merkbaar Creatieve Reclamemakers', 'Merkbaar is a creative agency in Utrecht'],
    ['Ontwerpstudio Element', 'Element designs interiors and brands'],
    ['Volta Ontwerpers B.V.', 'Volta creates product design'],
    ['F-Act bedrijfstrainingen', 'F-Act offers improvisation-based workshops'],
    ['CMC Rescue HR B.V.', 'CMC Rescue supports organisations in emergencies'],
    ['Educatium Solution B.V.', 'Educatium helps teams learn'],
  ])('confirms "%s" by its brand word alone', (name, text) => {
    expect(isWebsiteConfirmed(name, text)).toBe(true)
  })

  test('still requires the brand word — descriptors alone confirm nothing', () => {
    expect(isWebsiteConfirmed('Merkbaar Creatieve Reclamemakers', 'A reclamemakers collective and creative studio')).toBe(false)
    expect(isWebsiteConfirmed('Ontwerpstudio Element', 'Our ontwerpstudio designs kitchens')).toBe(false)
  })

  test('does not loosen the rule for brand words that are missing from the page', () => {
    expect(isWebsiteConfirmed('Management Solution Educatium B.V.', 'Management solutions for large enterprises')).toBe(false)
    expect(isWebsiteConfirmed('LYNE Recruitment', 'Lyneer staffing — formerly known by another name')).toBe(false)
    expect(isWebsiteConfirmed('Orange & Blue Freelance B.V.', 'Orange Business Services connects enterprises')).toBe(false)
  })

  test('"RPO" stays part of the identity: a page that only shares the brand word is not confirmed', () => {
    expect(isWebsiteConfirmed('Nimbl RPO B.V.', 'Nimbl running shoes — free returns within 30 days')).toBe(false)
  })
})
