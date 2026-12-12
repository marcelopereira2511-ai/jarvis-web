import { INBOUND_EXPERIMENTAL_KEYWORDS, INBOUND_TARGET_TITLE_KEYWORDS, isTargetRoleCandidate, targetRoleMatch } from '../../../../src/services/agents/marketing/inboundTargets'

describe('isTargetRoleCandidate', () => {
  test.each([
    ['Anything at all', ['Customer Support & Success']],
    ['Whatever', ['Technical Support']],
    ['Technical Customer Success Manager', ['Sales']],
    ['AI Automation Specialist', ['Software Engineering']],
    ['Implementation Specialist (Remote)', []],
    ['Forward Deployed Engineer', ['Software Engineering']],
    ['Workflow Automation Engineer', ['Product & Operations']],
    ['Artificial Intelligence Engineer', []],
    ['Senior GenAI Engineer', []],
    ['Machine Learning Engineer', []],
    ['NLP Data Engineer (Contract)', []],
    ['Low Code Engineer', []],
    ['Dev fullstack', []],
    ['Full-Stack Developer', []],
    ['Full Stack Engineer', []],
    ['Senior Backend Engineer', ['Software Engineering']],
    ['Software Engineer', []],
    ['Platform Engineer', ['DevOps & Infrastructure']],
    ['Software Engineer - Data Infrastructure - Kafka', []],
    ['Machine Learning Engineer', []],
    ['AI Engineer', []],
  ])('%s %j passes', (title, industries) => {
    expect(isTargetRoleCandidate(title, industries)).toBe(true)
  })

  test.each([
    ['Engineer', []], // never the bare word
    ['Account Executive', ['Sales']],
    ['Engineering Manager, EMEA (Platform)', ['Software Engineering']],
    ['Developer Relations Engineer', ['Software Engineering']],
    ['Site Reliability Engineering Manager', ['DevOps & Infrastructure']],
    ['Maintenance Technician', ['Operations']], // "ai" is not a substring match
    ['Retail Associate', []],
  ])('%s %j is cut', (title, industries) => {
    expect(isTargetRoleCandidate(title, industries)).toBe(false)
  })
})

describe('targetRoleMatch (why a posting passed)', () => {
  test('industry wins over a title keyword; otherwise the first matching keyword', () => {
    expect(targetRoleMatch('Customer Success Manager', ['Customer Support & Success'])).toBe('industry:Customer Support & Success')
    expect(targetRoleMatch('Customer Success Manager', ['Sales'])).toBe('keyword:customer success')
    expect(targetRoleMatch('Dev fullstack', [])).toBe('keyword:fullstack')
    expect(targetRoleMatch('Backend Engineer', ['Software Engineering'])).toBe('keyword:backend')
    expect(targetRoleMatch('Account Executive', ['Sales'])).toBeNull()
  })

  test('the full-stack keywords are marked experimental and are part of the keyword list', () => {
    expect([...INBOUND_EXPERIMENTAL_KEYWORDS].sort()).toEqual(['full stack', 'full-stack', 'fullstack'])
    for (const keyword of INBOUND_EXPERIMENTAL_KEYWORDS) expect(INBOUND_TARGET_TITLE_KEYWORDS).toContain(keyword)
  })
})
