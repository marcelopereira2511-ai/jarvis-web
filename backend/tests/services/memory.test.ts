import { estimateCost } from '../../src/services/memory'

describe('estimateCost', () => {
  test('calculates Claude Sonnet cost correctly', () => {
    // 1M input @ $3/M + 1M output @ $15/M = $18
    expect(estimateCost('anthropic/claude-sonnet-4-6', 1_000_000, 1_000_000)).toBeCloseTo(18)
  })

  test('calculates GPT-4o-mini cost correctly', () => {
    // 1M input @ $0.15/M + 1M output @ $0.6/M = $0.75
    expect(estimateCost('openai/gpt-4o-mini', 1_000_000, 1_000_000)).toBeCloseTo(0.75)
  })

  test('calculates o3-mini cost correctly', () => {
    // 1M input @ $1.1/M + 1M output @ $4.4/M = $5.5
    expect(estimateCost('openai/o3-mini', 1_000_000, 1_000_000)).toBeCloseTo(5.5)
  })

  test('returns null (price n/a) for an unknown model with tokens — never an invented price', () => {
    expect(estimateCost('unknown-model', 1_000_000, 1_000_000)).toBeNull()
  })

  test('returns 0 for zero tokens', () => {
    expect(estimateCost('anthropic/claude-sonnet-4-6', 0, 0)).toBe(0)
  })

  test('handles input-only tokens', () => {
    // 1000 input tokens @ $3/M = $0.000003
    expect(estimateCost('anthropic/claude-sonnet-4-6', 1000, 0)).toBeCloseTo(0.000003)
  })

  test('an executor call with no tokens costs 0, even without a price entry', () => {
    expect(estimateCost('mcp_github', 0, 0)).toBe(0)
  })

  test('tokens under an executor name (mcp_obsidian) get no invented price', () => {
    expect(estimateCost('mcp_obsidian', 0, 250)).toBeNull()
  })
})
