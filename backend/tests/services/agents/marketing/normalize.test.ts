import { normalizeCompanyName, normalizeEmploymentType, resolveEmploymentType, stripHtml } from '../../../../src/services/agents/marketing/normalize'

describe('normalizeEmploymentType', () => {
  test.each([
    ['contract', 'contract'],
    ['Contractor', 'contract'],
    ['freelance', 'freelance'],
    ['full_time', 'full_time'],
    ['Full-Time', 'full_time'],
    ['full time', 'full_time'],
    ['PART_TIME', 'part_time'],
    ['  part-time ', 'part_time'],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeEmploymentType(raw)).toBe(expected)
  })

  test.each([[null], [undefined], [''], ['internship'], ['temp']])('%p -> unknown', raw => {
    expect(normalizeEmploymentType(raw)).toBe('unknown')
  })
})

describe('normalizeCompanyName', () => {
  test('ignores case, accents, punctuation and trailing legal suffixes', () => {
    expect(normalizeCompanyName('Acme BV')).toBe('acme')
    expect(normalizeCompanyName('ACME, Inc.')).toBe('acme')
    expect(normalizeCompanyName('Café Müller GmbH')).toBe('cafe muller')
    expect(normalizeCompanyName('Acme Ltd LLC')).toBe('acme')
  })

  test('does not merge distinct companies', () => {
    expect(normalizeCompanyName('Acme')).not.toBe(normalizeCompanyName('Acme Labs'))
    expect(normalizeCompanyName('Sa Pizza')).toBe('sa pizza')
    expect(normalizeCompanyName('Inc Media')).toBe('inc media')
    expect(normalizeCompanyName('Acme Digital')).not.toBe(normalizeCompanyName('Acme Data'))
  })

  test('a name made only of a suffix keeps it; empty stays empty', () => {
    expect(normalizeCompanyName('BV')).toBe('bv')
    expect(normalizeCompanyName(null)).toBe('')
    expect(normalizeCompanyName('  ')).toBe('')
  })
})

describe('resolveEmploymentType', () => {
  test('text signal agreeing with or filling in the field wins', () => {
    expect(resolveEmploymentType('Contractor', 'Role Type: Contractor (15 hrs a week)')).toBe('unknown')
    expect(resolveEmploymentType(null, 'This is a freelance engagement')).toBe('freelance')
    expect(resolveEmploymentType('Contractor', 'We hire freelancers')).toBe('contract')
  })

  test('a text signal that contradicts the field gives unknown (micro1 case)', () => {
    expect(resolveEmploymentType('Full Time', 'Role Type: Contractor. Location: Remote')).toBe('unknown')
  })

  test('mixed signals in the text give unknown', () => {
    expect(resolveEmploymentType('Full Time', 'Full-time role, contractor option')).toBe('unknown')
  })

  test('no text signal falls back to the field; nothing at all is unknown', () => {
    expect(resolveEmploymentType('Full Time', 'Join our team and grow')).toBe('full_time')
    expect(resolveEmploymentType('Internship', 'Join our team')).toBe('unknown')
    expect(resolveEmploymentType(undefined, '')).toBe('unknown')
  })

  test('only the first 600 characters count', () => {
    expect(resolveEmploymentType('Full Time', `${'x '.repeat(400)} contractor`)).toBe('full_time')
  })
})

describe('stripHtml', () => {
  test('removes tags, decodes entities, keeps paragraph breaks', () => {
    expect(stripHtml('<p>Hello &amp; <strong>welcome</strong></p><p>It&#8217;s &hellip;</p>')).toBe('Hello & welcome\nIt’s …')
    expect(stripHtml(null)).toBe('')
  })
})
