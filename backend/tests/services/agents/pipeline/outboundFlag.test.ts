import { outboundEnabled } from '../../../../src/services/agents/pipeline/outboundFlag'

const ORIGINAL = process.env.OUTBOUND_ENABLED
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.OUTBOUND_ENABLED
  else process.env.OUTBOUND_ENABLED = ORIGINAL
})

describe('outboundEnabled', () => {
  test('is off by default (variable not set)', () => {
    delete process.env.OUTBOUND_ENABLED
    expect(outboundEnabled()).toBe(false)
  })

  test('is on only for the exact string "true"', () => {
    process.env.OUTBOUND_ENABLED = 'true'
    expect(outboundEnabled()).toBe(true)
  })

  test.each(['', 'false', '1', 'TRUE', 'yes'])('stays off for %p', value => {
    process.env.OUTBOUND_ENABLED = value
    expect(outboundEnabled()).toBe(false)
  })
})
