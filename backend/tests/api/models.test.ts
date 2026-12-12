const mockGetModelCatalog = jest.fn()
jest.mock('../../src/services/providers/modelOptions', () => ({ getModelCatalog: mockGetModelCatalog }))

import request from 'supertest'
import express from 'express'
import modelsRouter from '../../src/routes/models'

const app = express()
app.use('/models', modelsRouter)

beforeEach(() => jest.clearAllMocks())

test('GET /models/catalog returns the lists and key presence as booleans only', async () => {
  mockGetModelCatalog.mockResolvedValue({ anthropic: [], openai: null, other: null })
  const res = await request(app).get('/models/catalog')
  expect(res.status).toBe(200)
  expect(res.body).toMatchObject({ anthropic: [], openai: null, other: null })
  for (const value of Object.values(res.body.keys)) expect(typeof value).toBe('boolean')
})

test('a failure is a generic 500', async () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  mockGetModelCatalog.mockRejectedValue(new Error('boom'))
  const res = await request(app).get('/models/catalog')
  expect(res.status).toBe(500)
  expect(res.body).toEqual({ error: 'Model catalog unavailable' })
  errorSpy.mockRestore()
})
