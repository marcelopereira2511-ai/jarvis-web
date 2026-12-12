import { matchTitleFilter, TITLE_FILTER_EXCEPTIONS, TITLE_FILTER_RULES } from '../../../../src/services/agents/marketing/titleFilter'

describe('title filter config', () => {
  test('ships disabled with an empty exception list', () => {
    expect(TITLE_FILTER_RULES.every(rule => rule.enabled === false)).toBe(true)
    expect(TITLE_FILTER_EXCEPTIONS).toEqual([])
    expect(matchTitleFilter('Staff Platform Engineer')).toBeNull()
  })
})

describe('matchTitleFilter (rules measured with includeDisabled)', () => {
  const measure = (title: string, extra = {}) => matchTitleFilter(title, { includeDisabled: true, ...extra })

  test.each([
    ['Staff Platform Engineer', 'SENIORITY_TITLE'],
    ['Principal Forward Deployed Engineer', 'SENIORITY_TITLE'],
    ['Director of Engineering', 'SENIORITY_TITLE'],
    ['Head of Revenue Operations', 'SENIORITY_TITLE'],
    ['VP Customer Success', 'SENIORITY_TITLE'],
    ['Vice President, Sales', 'SENIORITY_TITLE'],
    ['Senior Lead Engineer', 'SENIOR_LEAD'],
    ['Lead Senior Consultant', 'SENIOR_LEAD'],
  ])('%s -> %s', (title, code) => {
    expect(measure(title)).toBe(code)
  })

  test.each([['Solutions Architect'], ['Agentic AI Architect'], ['Lead Software Engineer'], ['Senior Software Engineer'], ['AI Automation Engineer'], ['Misleading Title'], ['Headstart Coordinator']])(
    '%s passes',
    title => {
      expect(measure(title)).toBeNull()
    }
  )

  test('an enabled rule applies without includeDisabled; a disabled one does not', () => {
    const rules = [{ code: 'SENIORITY_TITLE' as const, enabled: true, allOf: [/\bstaff\b/i] }]
    expect(matchTitleFilter('Staff Engineer', { rules })).toBe('SENIORITY_TITLE')
    expect(matchTitleFilter('Staff Engineer', { rules: [{ ...rules[0], enabled: false }] })).toBeNull()
  })

  test('an exception keeps a title that would be cut', () => {
    expect(measure('Staff Solutions Engineer', { exceptions: ['solutions engineer'] })).toBeNull()
    expect(measure('Staff Engineer', { exceptions: ['solutions engineer', ' '] })).toBe('SENIORITY_TITLE')
  })
})
