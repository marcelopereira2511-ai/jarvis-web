import {
  FREELANCE_RUBRIC,
  EMPLOYMENT_RUBRIC,
  getRubric,
  buildScoreBreakdownSchema,
  renderRubricPromptSection,
  renderScoreBreakdownJsonShape,
} from '../../../../src/services/agents/marketing/rubrics'

describe('FREELANCE_RUBRIC', () => {
  test('4 dimensions summing to 100, unchanged from the pre-Bloco-2 matcher', () => {
    expect(FREELANCE_RUBRIC.dimensions).toHaveLength(4)
    expect(FREELANCE_RUBRIC.dimensions.map(d => d.key)).toEqual([
      'technical_fit',
      'commercial_fit',
      'operational_fit',
      'strategic_fit',
    ])
    expect(FREELANCE_RUBRIC.dimensions.map(d => d.max)).toEqual([40, 25, 20, 15])
    expect(FREELANCE_RUBRIC.dimensions.reduce((sum, d) => sum + d.max, 0)).toBe(100)
  })
})

describe('EMPLOYMENT_RUBRIC', () => {
  test('5 dimensions with the user\'s exact weights, summing to 100', () => {
    expect(EMPLOYMENT_RUBRIC.dimensions).toHaveLength(5)
    expect(EMPLOYMENT_RUBRIC.dimensions.map(d => d.key)).toEqual([
      'role_fit',
      'skills_fit',
      'seniority_fit',
      'eligibility_language_fit',
      'strategic_fit',
    ])
    expect(EMPLOYMENT_RUBRIC.dimensions.map(d => d.max)).toEqual([30, 25, 15, 15, 15])
    expect(EMPLOYMENT_RUBRIC.dimensions.reduce((sum, d) => sum + d.max, 0)).toBe(100)
  })
})

describe('getRubric', () => {
  test('returns FREELANCE_RUBRIC for inbound_freelance, EMPLOYMENT_RUBRIC for inbound_employment', () => {
    expect(getRubric('inbound_freelance')).toBe(FREELANCE_RUBRIC)
    expect(getRubric('inbound_employment')).toBe(EMPLOYMENT_RUBRIC)
  })
})

describe('buildScoreBreakdownSchema', () => {
  test('accepts a value at each dimension\'s default max', () => {
    const schema = buildScoreBreakdownSchema(FREELANCE_RUBRIC)
    expect(() => schema.parse({ technical_fit: 40, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 })).not.toThrow()
  })

  test('rejects a value over a dimension\'s default max', () => {
    const schema = buildScoreBreakdownSchema(FREELANCE_RUBRIC)
    expect(() => schema.parse({ technical_fit: 41, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 })).toThrow()
  })

  test('maxOverrides lowers one dimension\'s ceiling without touching the others', () => {
    const schema = buildScoreBreakdownSchema(FREELANCE_RUBRIC, { technical_fit: 34 })
    expect(() => schema.parse({ technical_fit: 34, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 })).not.toThrow()
    expect(() => schema.parse({ technical_fit: 35, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 })).toThrow()
  })

  test('works for the 5-dimension employment rubric too', () => {
    const schema = buildScoreBreakdownSchema(EMPLOYMENT_RUBRIC)
    expect(() =>
      schema.parse({ role_fit: 30, skills_fit: 25, seniority_fit: 15, eligibility_language_fit: 15, strategic_fit: 15 })
    ).not.toThrow()
  })
})

describe('renderRubricPromptSection', () => {
  test('lists each dimension with its label and max', () => {
    const text = renderRubricPromptSection(FREELANCE_RUBRIC)
    expect(text).toContain('A. Fit Técnico (max 40)')
    expect(text).toContain('B. Fit Comercial (max 25)')
    expect(text).toContain('C. Fit Operacional (max 20)')
    expect(text).toContain('D. Fit Estratégico (max 15)')
  })

  test('maxOverrides is reflected in the rendered text', () => {
    const text = renderRubricPromptSection(FREELANCE_RUBRIC, { technical_fit: 34 })
    expect(text).toContain('A. Fit Técnico (max 34)')
  })

  test('renders all 5 employment dimensions', () => {
    const text = renderRubricPromptSection(EMPLOYMENT_RUBRIC)
    expect(text).toContain('A. Fit de Role (max 30)')
    expect(text).toContain('B. Fit de Skills (max 25)')
    expect(text).toContain('C. Fit de Senioridade (max 15)')
    expect(text).toContain('D. Elegibilidade e Língua (max 15)')
    expect(text).toContain('E. Fit Estratégico (max 15)')
  })
})

describe('renderScoreBreakdownJsonShape', () => {
  test('one "key": number (0-max) line per dimension, in order', () => {
    const text = renderScoreBreakdownJsonShape(FREELANCE_RUBRIC)
    expect(text).toBe(
      '    "technical_fit": number (0-40),\n    "commercial_fit": number (0-25),\n    "operational_fit": number (0-20),\n    "strategic_fit": number (0-15)'
    )
  })
})
