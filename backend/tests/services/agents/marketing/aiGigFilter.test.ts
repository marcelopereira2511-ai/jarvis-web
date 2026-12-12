import { isAiTrainingGig } from '../../../../src/services/agents/marketing/aiGigFilter'

describe('isAiTrainingGig', () => {
  test.each([
    ['Toast POS Specialist', 'micro1'],
    ['Senior Software Engineer', 'MICRO1'],
    ['Anything', 'Appen'],
    ['European Portuguese Speaking Annotator', 'Your Personal AI'],
    ['3D & LiDAR Data Annotation Analyst', 'Someone Else'],
    ['AI Trainer - Coding', 'Someone Else'],
    ['Search Quality Rater', 'Someone Else'],
  ])('%s / %s is dropped', (title, company) => {
    expect(isAiTrainingGig(title, company)).toBe(true)
  })

  test.each([
    ['Technical Customer Success Manager', 'Acme'],
    ['AI Automation Specialist', 'Zapier'],
    ['Implementation Specialist', null],
    ['Senior React Full-stack Developer', 'lemon.io'], // description lists "Data Annotation" among stacks: not looked at
    ['Customer Success Specialist', 'Micro Focus'],
  ])('%s / %s is kept', (title, company) => {
    expect(isAiTrainingGig(title, company)).toBe(false)
  })
})
