import { createSupabaseFake, type FakeResult, type RecordedQuery } from '../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockResetProfileContextCache = jest.fn()
jest.mock('../../../src/services/agents/profileContext', () => ({
  REQUIRED_PROFILE_DOCUMENT_TYPES: ['cv', 'profile_md', 'target_roles', 'pivot_narrative', 'offer_preferences'],
  resetProfileContextCache: mockResetProfileContextCache,
}))

import { listDocuments, listVersions, saveDocument } from '../../../src/services/agents/profileDocuments'

interface Row {
  id: string
  document_type: string
  content: string | null
  updated_at: string
}

// Stands in for the CV's personal data (phone, email): it must never reach a log line.
const PERSONAL_MARKER = 'CV-PRIVATE-MARKER-19a7'

let rows: Row[]
let insertError: { message: string; code: string } | null
let fake: ReturnType<typeof createSupabaseFake>
let nextId: number

function resolve(query: RecordedQuery): FakeResult {
  const insert = query.calls.find(call => call.method === 'insert')
  if (insert) {
    if (insertError) return { data: null, error: insertError }
    const payload = insert.args[0] as Omit<Row, 'id'>
    const row: Row = { id: `v${nextId++}`, ...payload }
    rows.push(row)
    return { data: { id: row.id, updated_at: row.updated_at }, error: null }
  }
  const typeFilter = query.calls.find(call => call.method === 'eq')?.args[1]
  const selected = rows
    .filter(row => !typeFilter || row.document_type === typeFilter)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return { data: selected, error: null }
}

function inserts() {
  return fake.queries.filter(q => fake.has(q, 'insert'))
}

beforeEach(() => {
  jest.clearAllMocks()
  nextId = 1
  insertError = null
  rows = [
    { id: 'cv-old', document_type: 'cv', content: `Old CV ${PERSONAL_MARKER}`, updated_at: '2026-09-01T00:00:00Z' },
    { id: 'cv-new', document_type: 'cv', content: `Current CV ${PERSONAL_MARKER} ${'x'.repeat(200)}`, updated_at: '2026-09-20T00:00:00Z' },
    { id: 'cv-blank', document_type: 'cv', content: '   ', updated_at: '2026-09-25T00:00:00Z' },
    { id: 'roles-1', document_type: 'target_roles', content: 'AI Automation Specialist', updated_at: '2026-09-10T00:00:00Z' },
  ]
  fake = createSupabaseFake(resolve)
  mockFrom.mockImplementation(fake.from)
})

describe('listDocuments', () => {
  test('returns the newest non-blank version of each of the six types, null when never written', async () => {
    const docs = await listDocuments()

    expect(Object.keys(docs).sort()).toEqual(['cv', 'icp', 'offer_preferences', 'pivot_narrative', 'profile_md', 'target_roles'])
    expect(docs.cv).toMatchObject({ version_id: 'cv-new', updated_at: '2026-09-20T00:00:00Z' })
    expect(docs.target_roles?.content).toBe('AI Automation Specialist')
    expect(docs.icp).toBeNull()
  })
})

describe('listVersions', () => {
  test('lists every version newest first, metadata only — never content', async () => {
    const versions = await listVersions('cv')

    expect(versions.map(v => v.id)).toEqual(['cv-blank', 'cv-new', 'cv-old'])
    expect(versions[1].length).toBe(rows[1].content!.length)
    expect(JSON.stringify(versions)).not.toContain(PERSONAL_MARKER)
  })
})

describe('saveDocument', () => {
  test('inserts a new version (never updates or deletes) and drops the profile cache', async () => {
    const content = `New CV ${'y'.repeat(300)}`
    const result = await saveDocument('cv', { content })

    expect(inserts()).toHaveLength(1)
    expect(fake.argsOf(inserts()[0], 'insert')[0][0]).toMatchObject({ document_type: 'cv', content })
    expect(fake.queries.some(q => fake.has(q, 'update') || fake.has(q, 'delete'))).toBe(false)
    expect(mockResetProfileContextCache).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ type: 'cv', length: content.length, unchanged: false })
    // The previous versions are all still there.
    expect(rows.filter(r => r.document_type === 'cv')).toHaveLength(4)
  })

  test('rejects empty or whitespace-only content with 400 EMPTY_CONTENT', async () => {
    await expect(saveDocument('profile_md', { content: '  \n ' })).rejects.toMatchObject({ status: 400, code: 'EMPTY_CONTENT' })
    expect(inserts()).toHaveLength(0)
  })

  test('cv accepts up to 15 000 characters and answers 413 TOO_LARGE above', async () => {
    rows = []
    await expect(saveDocument('cv', { content: 'a'.repeat(15_000) })).resolves.toMatchObject({ length: 15_000 })
    await expect(saveDocument('cv', { content: 'a'.repeat(15_001) })).rejects.toMatchObject({
      status: 413,
      code: 'TOO_LARGE',
      details: { length: 15_001, max_length: 15_000 },
    })
  })

  test.each(['profile_md', 'target_roles', 'pivot_narrative', 'offer_preferences', 'icp'] as const)(
    '%s accepts up to 8 000 characters and answers 413 above',
    async type => {
      rows = []
      await expect(saveDocument(type, { content: 'b'.repeat(8_000) })).resolves.toMatchObject({ length: 8_000 })
      await expect(saveDocument(type, { content: 'b'.repeat(8_001) })).rejects.toMatchObject({ status: 413, code: 'TOO_LARGE' })
    }
  )

  test('shrinking below half of the current version needs confirm_shrink (409 otherwise)', async () => {
    await expect(saveDocument('cv', { content: 'Short CV' })).rejects.toMatchObject({
      status: 409,
      code: 'SHRINK_CONFIRMATION_REQUIRED',
    })
    expect(inserts()).toHaveLength(0)

    await expect(saveDocument('cv', { content: 'Short CV', confirm_shrink: true })).resolves.toMatchObject({ unchanged: false })
    expect(inserts()).toHaveLength(1)
  })

  test('saving the current content again is a no-op: no new version, cache kept', async () => {
    const result = await saveDocument('target_roles', { content: 'AI Automation Specialist' })

    expect(result).toMatchObject({ version_id: 'roles-1', unchanged: true })
    expect(inserts()).toHaveLength(0)
    expect(mockResetProfileContextCache).not.toHaveBeenCalled()
  })

  test('restore_from saves an earlier version as the newest one', async () => {
    const result = await saveDocument('cv', { restore_from: 'cv-old', confirm_shrink: true })

    expect(fake.argsOf(inserts()[0], 'insert')[0][0]).toMatchObject({ document_type: 'cv', content: rows[0].content })
    expect(result.unchanged).toBe(false)
  })

  test('restore_from an unknown version is 404 NOT_FOUND', async () => {
    await expect(saveDocument('cv', { restore_from: 'nope' })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('a storage failure reports only type and error code — never the content — and keeps the cache', async () => {
    insertError = { message: `value "${PERSONAL_MARKER}" rejected`, code: '42501' }
    const logs = ['log', 'warn', 'error', 'info'].map(level => jest.spyOn(console, level as 'log').mockImplementation(() => {}))

    const err = await saveDocument('cv', { content: `Updated CV ${PERSONAL_MARKER} ${'z'.repeat(300)}` }).catch(e => e)

    expect(err.message).toContain('code=42501')
    expect(err.message).not.toContain(PERSONAL_MARKER)
    for (const spy of logs) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(PERSONAL_MARKER)
      spy.mockRestore()
    }
    expect(mockResetProfileContextCache).not.toHaveBeenCalled()
  })
})
