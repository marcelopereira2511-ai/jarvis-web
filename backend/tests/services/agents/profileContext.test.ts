const mockSelect = jest.fn()
const mockFrom = jest.fn(() => ({ select: mockSelect }))
jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: mockFrom })),
}))

import {
  loadProfileContext,
  refreshProfileContext,
  resetProfileContextCache,
} from '../../../src/services/agents/profileContext'

const FIVE_DOCUMENTS = [
  { document_type: 'cv', content: 'CV text' },
  { document_type: 'profile_md', content: 'Profile text' },
  { document_type: 'target_roles', content: 'Roles text' },
  { document_type: 'pivot_narrative', content: 'Pivot text' },
  { document_type: 'offer_preferences', content: 'Offer text' },
]

beforeEach(() => {
  resetProfileContextCache()
  mockSelect.mockReset().mockResolvedValue({ data: FIVE_DOCUMENTS, error: null })
  mockFrom.mockClear()
})

describe('loadProfileContext', () => {
  test('reads the five documents from profile_documents into one context keyed by type', async () => {
    const context = await loadProfileContext()

    expect(mockFrom).toHaveBeenCalledWith('profile_documents')
    expect(context).toEqual({
      cv: 'CV text',
      profile_md: 'Profile text',
      target_roles: 'Roles text',
      pivot_narrative: 'Pivot text',
      offer_preferences: 'Offer text',
      icp: null,
    })
  })

  test('queries once and serves every later call from memory', async () => {
    await loadProfileContext()
    await loadProfileContext()
    await loadProfileContext()

    expect(mockSelect).toHaveBeenCalledTimes(1)
  })

  test('concurrent first calls share a single query', async () => {
    await Promise.all([loadProfileContext(), loadProfileContext(), loadProfileContext()])

    expect(mockSelect).toHaveBeenCalledTimes(1)
  })

  test('picks up the optional icp document when it exists', async () => {
    mockSelect.mockResolvedValue({ data: [...FIVE_DOCUMENTS, { document_type: 'icp', content: 'ICP text' }], error: null })

    expect((await loadProfileContext()).icp).toBe('ICP text')
  })

  test('ignores document types it does not know', async () => {
    mockSelect.mockResolvedValue({ data: [...FIVE_DOCUMENTS, { document_type: 'random_note', content: 'x' }], error: null })

    const context = await loadProfileContext()

    expect(Object.keys(context).sort()).toEqual(['cv', 'icp', 'offer_preferences', 'pivot_narrative', 'profile_md', 'target_roles'])
  })

  test('when a type has several rows, the most recently updated one wins', async () => {
    mockSelect.mockResolvedValue({
      data: [
        ...FIVE_DOCUMENTS,
        { document_type: 'profile_md', content: 'Older profile', updated_at: '2026-01-01T00:00:00Z' },
        { document_type: 'profile_md', content: 'Newest profile', updated_at: '2026-09-01T00:00:00Z' },
      ],
      error: null,
    })

    expect((await loadProfileContext()).profile_md).toBe('Newest profile')
  })

  test('fails loudly, naming what is missing, when a required document is absent or blank', async () => {
    mockSelect.mockResolvedValue({
      data: FIVE_DOCUMENTS.filter(d => d.document_type !== 'cv').map(d => (d.document_type === 'offer_preferences' ? { ...d, content: '   ' } : d)),
      error: null,
    })

    await expect(loadProfileContext()).rejects.toThrow(/missing.*cv.*offer_preferences/s)
  })

  test('fails on a database error and does not cache the failure', async () => {
    mockSelect.mockResolvedValueOnce({ data: null, error: { message: 'relation "profile_documents" does not exist' } })

    await expect(loadProfileContext()).rejects.toThrow('profile_documents')

    // Next call retries (and succeeds) instead of replaying the cached error.
    await expect(loadProfileContext()).resolves.toMatchObject({ cv: 'CV text' })
    expect(mockSelect).toHaveBeenCalledTimes(2)
  })

  test('refreshProfileContext re-reads the table and replaces the cached context', async () => {
    await loadProfileContext()
    mockSelect.mockResolvedValue({
      data: FIVE_DOCUMENTS.map(d => (d.document_type === 'profile_md' ? { ...d, content: 'Edited profile' } : d)),
      error: null,
    })

    const refreshed = await refreshProfileContext()

    expect(refreshed.profile_md).toBe('Edited profile')
    expect((await loadProfileContext()).profile_md).toBe('Edited profile')
    expect(mockSelect).toHaveBeenCalledTimes(2)
  })
})
