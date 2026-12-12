import {
  allowedActions,
  decisionOf,
  flagsOf,
  kindOfSourceType,
  promoteRequiresOpportunityType,
  queueOf,
  reviewReasonOf,
  type InboundState,
  type OutboundState,
  type SourceState,
} from '../../../../src/services/agents/pipeline/workState'

function outbound(overrides: Partial<OutboundState> = {}): SourceState {
  return {
    kind: 'outbound',
    row: {
      id: 'lead-1',
      qualification_status: 'QUALIFIED',
      approval_status: 'PENDING',
      outreach_status: 'NOT_SENT',
      email_draft: 'Hi there',
      outreach_email: 'info@acme.nl',
      last_send_error: null,
      red_flags: [],
      ...overrides,
    },
  }
}

function inbound(overrides: Partial<InboundState> = {}): SourceState {
  return {
    kind: 'inbound',
    row: {
      id: 'opp-1',
      match_status: 'MATCH',
      approval_status: 'PENDING',
      submission_status: 'NOT_SUBMITTED',
      opportunity_type: 'inbound_freelance',
      proposal_draft: 'Proposal text',
      application_package: null,
      red_flags: [],
      match_summary: 'Strong fit.',
      ...overrides,
    },
  }
}

const PACKAGE = { cv_summary: 'x', cover_letter: 'y', typical_answers: [] }

describe('kindOfSourceType / decisionOf', () => {
  test('maps source_type prefixes to kinds', () => {
    expect(kindOfSourceType('outbound_openkvk')).toBe('outbound')
    expect(kindOfSourceType('inbound_remotive')).toBe('inbound')
    expect(kindOfSourceType('something_else')).toBeNull()
  })

  test('QUALIFIED and MATCH are both ACCEPTED; unknown statuses are PENDING', () => {
    expect(decisionOf('QUALIFIED')).toBe('ACCEPTED')
    expect(decisionOf('MATCH')).toBe('ACCEPTED')
    expect(decisionOf('REVIEW')).toBe('REVIEW')
    expect(decisionOf('REJECTED')).toBe('REJECTED')
    expect(decisionOf('PENDING')).toBe('PENDING')
    expect(decisionOf('WHATEVER')).toBe('PENDING')
  })
})

describe('flagsOf', () => {
  test('keeps known flags, collapses NON_EU_OPERATING_COUNTRY:<cc>, drops free-text flags', () => {
    expect(flagsOf(['SITE_NOT_CONFIRMED', 'NON_EU_OPERATING_COUNTRY:US', 'Tiny team', 'SCORE_IN_REVIEW_BAND'], null).sort()).toEqual(
      ['NON_EU_OPERATING_COUNTRY', 'SCORE_IN_REVIEW_BAND', 'SITE_NOT_CONFIRMED']
    )
  })

  test('reads TYPE_UNCERTAIN from the matcher summary text as well as from red_flags', () => {
    expect(flagsOf([], 'Good fit [TYPE_UNCERTAIN: heuristic scoring too close to call]')).toEqual(['TYPE_UNCERTAIN'])
    expect(flagsOf(['TYPE_UNCERTAIN'], null)).toEqual(['TYPE_UNCERTAIN'])
    expect(flagsOf(null, null)).toEqual([])
  })
})

describe('outbound queue + allowed actions', () => {
  test.each([
    ['REVIEW', outbound({ qualification_status: 'REVIEW', email_draft: null }), 'review', ['promote', 'reject']],
    [
      'REVIEW with SITE_NOT_CONFIRMED (promote needs a reprocess)',
      outbound({ qualification_status: 'REVIEW', red_flags: ['SITE_NOT_CONFIRMED'] }),
      'review',
      ['reject'],
    ],
    ['QUALIFIED without draft', outbound({ email_draft: null }), 'draft', ['generate', 'reject']],
    ['QUALIFIED with draft', outbound(), 'approve', ['approve', 'edit', 'reject']],
    ['NEEDS_MANUAL_EMAIL', outbound({ approval_status: 'NEEDS_MANUAL_EMAIL', email_draft: null }), 'manual_email', ['reject']],
    ['APPROVED, not sent', outbound({ approval_status: 'APPROVED' }), 'send', ['send', 'edit', 'reject']],
    ['APPROVED, last send failed', outbound({ approval_status: 'APPROVED', last_send_error: 'invalid_grant' }), 'send_failed', ['send', 'edit', 'reject']],
    ['APPROVED and sent', outbound({ approval_status: 'APPROVED', outreach_status: 'SENT' }), null, []],
    ['REJECTED by the human', outbound({ approval_status: 'REJECTED' }), null, []],
    ['REVIEW dismissed (approval REJECTED) leaves the review queue', outbound({ qualification_status: 'REVIEW', approval_status: 'REJECTED' }), null, []],
    ['REJECTED by the qualifier', outbound({ qualification_status: 'REJECTED' }), null, []],
    ['not yet qualified', outbound({ qualification_status: 'PENDING' }), null, []],
  ])('%s', (_label, state, queue, actions) => {
    expect(queueOf(state)).toBe(queue)
    expect(allowedActions(state)).toEqual(actions)
  })
})

describe('inbound queue + allowed actions', () => {
  test.each([
    ['REVIEW', inbound({ match_status: 'REVIEW', proposal_draft: null }), 'review', ['promote', 'reject']],
    ['freelance MATCH without proposal', inbound({ proposal_draft: null }), 'draft', ['generate', 'reject']],
    ['freelance MATCH with proposal', inbound(), 'approve', ['approve', 'edit', 'reject']],
    [
      'employment MATCH without package (a proposal_draft does not count)',
      inbound({ opportunity_type: 'inbound_employment', proposal_draft: 'stray', application_package: null }),
      'draft',
      ['generate', 'reject'],
    ],
    [
      'employment MATCH with package — edit is generate(regenerate)',
      inbound({ opportunity_type: 'inbound_employment', proposal_draft: null, application_package: PACKAGE }),
      'approve',
      ['approve', 'generate', 'reject'],
    ],
    ['APPROVED, not submitted', inbound({ approval_status: 'APPROVED' }), 'submit', ['mark_submitted', 'reject']],
    ['APPROVED and submitted', inbound({ approval_status: 'APPROVED', submission_status: 'SUBMITTED' }), null, []],
    ['REJECTED by the human', inbound({ approval_status: 'REJECTED' }), null, []],
    ['REJECTED by the matcher', inbound({ match_status: 'REJECTED' }), null, []],
  ])('%s', (_label, state, queue, actions) => {
    expect(queueOf(state)).toBe(queue)
    expect(allowedActions(state)).toEqual(actions)
  })
})

describe('promoteRequiresOpportunityType', () => {
  test('only inbound opportunities flagged TYPE_UNCERTAIN need an explicit type', () => {
    expect(promoteRequiresOpportunityType(inbound({ match_status: 'REVIEW', match_summary: 'x [TYPE_UNCERTAIN: close call]' }))).toBe(true)
    expect(promoteRequiresOpportunityType(inbound({ match_status: 'REVIEW', red_flags: ['TYPE_UNCERTAIN'] }))).toBe(true)
    expect(promoteRequiresOpportunityType(inbound({ match_status: 'REVIEW' }))).toBe(false)
    expect(promoteRequiresOpportunityType(outbound({ qualification_status: 'REVIEW' }))).toBe(false)
  })
})

describe('reviewReasonOf', () => {
  test('is null for anything that is not in REVIEW', () => {
    expect(reviewReasonOf('QUALIFIED', ['SCORE_IN_REVIEW_BAND'], null)).toBeNull()
    expect(reviewReasonOf('REJECTED', [], null)).toBeNull()
  })

  test('names the cause for each machine-readable flag', () => {
    expect(reviewReasonOf('REVIEW', ['SITE_NOT_CONFIRMED'], null)).toBe('site not confirmed')
    expect(reviewReasonOf('REVIEW', ['NON_EU_OPERATING_COUNTRY:US'], null)).toBe('non-EU operating country (US)')
    expect(reviewReasonOf('REVIEW', ['SCORE_IN_REVIEW_BAND'], null)).toBe('score in review band')
    expect(reviewReasonOf('REVIEW', [], 'Fit [TYPE_UNCERTAIN: too close to call]')).toBe('type uncertain')
  })

  test('joins several causes and falls back to a generic reason', () => {
    expect(reviewReasonOf('REVIEW', ['TYPE_UNCERTAIN', 'SCORE_IN_REVIEW_BAND'], null)).toBe('type uncertain, score in review band')
    expect(reviewReasonOf('REVIEW', ['Tiny team'], null)).toBe('needs human review')
    expect(reviewReasonOf('REVIEW', null, null)).toBe('needs human review')
  })
})
