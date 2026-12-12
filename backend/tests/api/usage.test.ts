const mockGetToolUsage = jest.fn()
jest.mock('../../src/services/toolUsage', () => ({ getToolUsage: mockGetToolUsage }))
const mockResolveDisplayNames = jest.fn()
jest.mock('../../src/services/modelNames', () => ({ resolveDisplayNames: mockResolveDisplayNames }))

import request from 'supertest'
import express from 'express'
import usageRouter from '../../src/routes/usage'

const app = express()
app.use('/usage', usageRouter)

beforeEach(() => jest.clearAllMocks())

test('GET /usage/tools returns the tools list', async () => {
  mockGetToolUsage.mockResolvedValue([{ id: 'remotive', status: 'ok', used: 1, limit: 4 }])
  const res = await request(app).get('/usage/tools')
  expect(res.status).toBe(200)
  expect(res.body).toEqual({ tools: [{ id: 'remotive', status: 'ok', used: 1, limit: 4 }] })
})

test('an unexpected failure is a 500 with a generic message', async () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  mockGetToolUsage.mockRejectedValue(new Error('boom'))
  const res = await request(app).get('/usage/tools')
  expect(res.status).toBe(500)
  expect(res.body).toEqual({ error: 'Tool usage unavailable' })
  errorSpy.mockRestore()
})

describe('GET /usage/model-names', () => {
  test('resolves a de-duplicated id list', async () => {
    mockResolveDisplayNames.mockResolvedValue({ 'anthropic/claude-sonnet-4-6': { kind: 'openrouter', name: 'Claude Sonnet 4.6' } })
    const res = await request(app).get('/usage/model-names').query({ ids: 'anthropic/claude-sonnet-4-6,anthropic/claude-sonnet-4-6' })
    expect(res.status).toBe(200)
    expect(mockResolveDisplayNames).toHaveBeenCalledWith(['anthropic/claude-sonnet-4-6'])
    expect(res.body.names['anthropic/claude-sonnet-4-6'].name).toBe('Claude Sonnet 4.6')
  })

  test('one malformed id is skipped, the others still resolve (a 400 for the whole list hid every name)', async () => {
    mockResolveDisplayNames.mockResolvedValue({})
    const res = await request(app).get('/usage/model-names').query({ ids: 'anthropic/claude-sonnet-4-6(fallback),mcp_github(error),bad id;x' })
    expect(res.status).toBe(200)
    expect(mockResolveDisplayNames).toHaveBeenCalledWith(['anthropic/claude-sonnet-4-6(fallback)', 'mcp_github(error)'])
  })

  test.each([
    ['no ids', {}],
    ['an id with forbidden characters', { ids: 'x;drop table' }],
    ['too many ids', { ids: Array.from({ length: 51 }, (_, i) => `m${i}`).join(',') }],
  ])('400 for %s', async (_label, query) => {
    const res = await request(app).get('/usage/model-names').query(query)
    expect(res.status).toBe(400)
    expect(mockResolveDisplayNames).not.toHaveBeenCalled()
  })
})
