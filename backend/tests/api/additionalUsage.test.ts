const mockLogUsage = jest.fn()
jest.mock('../../src/services/memory', () => ({
  logUsage: (...args: unknown[]) => mockLogUsage(...args),
  estimateCost: jest.requireActual('../../src/services/memory').estimateCost,
}))

import { recordAdditionalUsage } from '../../src/routes/additionalUsage'

beforeEach(() => {
  jest.clearAllMocks()
  mockLogUsage.mockResolvedValue(undefined)
})

test('each extra model call becomes its own priced row and a HUD event marked extra', () => {
  const emit = jest.fn()
  recordAdditionalUsage([{ model: 'openai/o3-mini', inputTokens: 1_000_000, outputTokens: 0, durationMs: 9 }], 'sess-1', 'code_new', emit)

  expect(mockLogUsage).toHaveBeenCalledWith({
    sessionId: 'sess-1', model: 'openai/o3-mini', taskType: 'code_new',
    inputTokens: 1_000_000, outputTokens: 0, durationMs: 9, costUsd: expect.closeTo(1.1, 6),
  })
  expect(emit).toHaveBeenCalledWith('usage_update', { model: 'openai/o3-mini', tokens: 1_000_000, cost_usd: expect.closeTo(1.1, 6), extra: true })
})

test('nothing extra → nothing logged', () => {
  const emit = jest.fn()
  recordAdditionalUsage(undefined, null, 'chat_simple', emit)
  expect(mockLogUsage).not.toHaveBeenCalled()
  expect(emit).not.toHaveBeenCalled()
})
