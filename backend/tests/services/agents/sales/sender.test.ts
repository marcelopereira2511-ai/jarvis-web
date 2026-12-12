const mockDraftsCreate = jest.fn()
const mockDraftsSend = jest.fn()
const mockDraftsGet = jest.fn()
const mockDraftsUpdate = jest.fn()
const mockMessagesSend = jest.fn()
const mockDraftsDelete = jest.fn()
const mockSetCredentials = jest.fn()
const mockOAuth2 = jest.fn().mockImplementation(() => ({ setCredentials: mockSetCredentials }))

jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: mockOAuth2 },
    gmail: jest.fn(() => ({
      users: {
        drafts: {
          create: mockDraftsCreate,
          send: mockDraftsSend,
          get: mockDraftsGet,
          update: mockDraftsUpdate,
          delete: mockDraftsDelete,
        },
        messages: {
          send: mockMessagesSend,
        },
      },
    })),
  },
}))

// sender.ts no longer talks to Supabase directly — opt-out checks delegate to
// tracker.checkOptout (tracker.ts owns sales_optouts persistence). Fail-safe
// behavior on a query error is tracker's responsibility and tested there.
const mockCheckOptout = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  checkOptout: mockCheckOptout,
}))

import { isOptedOut, createDraft, sendDraft, updateDraft, sendEmailDirect, deleteDraft } from '../../../../src/services/agents/sales/sender'

beforeEach(() => {
  mockDraftsCreate.mockReset()
  mockDraftsSend.mockReset()
  mockDraftsGet.mockReset()
  mockDraftsUpdate.mockReset()
  mockMessagesSend.mockReset()
  mockDraftsDelete.mockReset()
  mockCheckOptout.mockReset().mockResolvedValue(false)
})

describe('isOptedOut', () => {
  test('delegates to tracker.checkOptout', async () => {
    mockCheckOptout.mockResolvedValue(true)
    await expect(isOptedOut('stop@example.com')).resolves.toBe(true)
    expect(mockCheckOptout).toHaveBeenCalledWith('stop@example.com')
  })
})

describe('createDraft', () => {
  test('throws and never calls Gmail when the recipient is opted out', async () => {
    mockCheckOptout.mockResolvedValue(true)

    await expect(createDraft('stop@example.com', 'Subject', 'Body')).rejects.toThrow('opt-out')
    expect(mockDraftsCreate).not.toHaveBeenCalled()
  })

  test('throws when GMAIL_REFRESH_TOKEN is not configured', async () => {
    const saved = process.env.GMAIL_REFRESH_TOKEN
    delete process.env.GMAIL_REFRESH_TOKEN

    await expect(createDraft('lead@example.com', 'Subject', 'Body')).rejects.toThrow(
      'GMAIL_REFRESH_TOKEN not configured'
    )

    process.env.GMAIL_REFRESH_TOKEN = saved
  })

  test('creates a draft and returns its id and message id', async () => {
    mockDraftsCreate.mockResolvedValue({ data: { id: 'draft-1', message: { id: 'msg-1' } } })

    const result = await createDraft('lead@example.com', 'Hello', 'World')

    expect(result).toEqual({ draftId: 'draft-1', messageId: 'msg-1' })
    expect(mockDraftsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'me',
        requestBody: { message: { raw: expect.any(String) } },
      })
    )

    const rawArg = mockDraftsCreate.mock.calls[0][0].requestBody.message.raw
    const decoded = Buffer.from(rawArg, 'base64url').toString('utf-8')
    expect(decoded).toContain('To: lead@example.com')
    expect(decoded).toContain('Subject: Hello')
    expect(decoded).toContain('World')
  })

  test('throws when the Gmail API returns no draft id', async () => {
    mockDraftsCreate.mockResolvedValue({ data: {} })
    await expect(createDraft('lead@example.com', 'Subject', 'Body')).rejects.toThrow(
      'Gmail draft creation returned no id'
    )
  })
})

describe('sendDraft', () => {
  test('sends the draft and returns the message id when the recipient is not opted out', async () => {
    mockDraftsGet.mockResolvedValue({
      data: { message: { payload: { headers: [{ name: 'To', value: 'lead@example.com' }] } } },
    })
    mockDraftsSend.mockResolvedValue({ data: { id: 'msg-2' } })

    const messageId = await sendDraft('draft-1')

    expect(messageId).toBe('msg-2')
    expect(mockDraftsSend).toHaveBeenCalledWith({ userId: 'me', requestBody: { id: 'draft-1' } })
  })

  test('throws and never sends when the draft recipient is on the opt-out list', async () => {
    mockDraftsGet.mockResolvedValue({
      data: { message: { payload: { headers: [{ name: 'To', value: 'stop@example.com' }] } } },
    })
    mockCheckOptout.mockResolvedValue(true)

    await expect(sendDraft('draft-1')).rejects.toThrow('opt-out')
    expect(mockDraftsSend).not.toHaveBeenCalled()
  })

  test('throws instead of sending when the recipient cannot be determined at all', async () => {
    mockDraftsGet.mockResolvedValue({ data: { message: { payload: { headers: [] } } } })

    await expect(sendDraft('draft-1')).rejects.toThrow('recipient')
    expect(mockDraftsSend).not.toHaveBeenCalled()
  })
})

describe('updateDraft', () => {
  test('replaces the body while keeping the original recipient and subject', async () => {
    mockDraftsGet.mockResolvedValue({
      data: {
        message: {
          payload: {
            headers: [
              { name: 'To', value: 'lead@example.com' },
              { name: 'Subject', value: 'Original subject' },
            ],
          },
        },
      },
    })

    await updateDraft('draft-1', 'New body text')

    expect(mockDraftsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'me', id: 'draft-1', requestBody: { message: { raw: expect.any(String) } } })
    )

    const rawArg = mockDraftsUpdate.mock.calls[0][0].requestBody.message.raw
    const decoded = Buffer.from(rawArg, 'base64url').toString('utf-8')
    expect(decoded).toContain('To: lead@example.com')
    expect(decoded).toContain('Subject: Original subject')
    expect(decoded).toContain('New body text')
  })

  test('throws and never updates when the recipient is on the opt-out list', async () => {
    mockDraftsGet.mockResolvedValue({
      data: { message: { payload: { headers: [{ name: 'To', value: 'stop@example.com' }] } } },
    })
    mockCheckOptout.mockResolvedValue(true)

    await expect(updateDraft('draft-1', 'New body')).rejects.toThrow('opt-out')
    expect(mockDraftsUpdate).not.toHaveBeenCalled()
  })

  test('throws instead of updating when the recipient cannot be determined', async () => {
    mockDraftsGet.mockResolvedValue({ data: { message: { payload: { headers: [] } } } })

    await expect(updateDraft('draft-1', 'New body')).rejects.toThrow('recipient')
    expect(mockDraftsUpdate).not.toHaveBeenCalled()
  })
})

describe('sendEmailDirect', () => {
  test('sends via messages.send (no draft involved) and returns the message id', async () => {
    mockMessagesSend.mockResolvedValue({ data: { id: 'msg-direct-1' } })

    const messageId = await sendEmailDirect('lead@example.com', 'Hello', 'World')

    expect(messageId).toBe('msg-direct-1')
    expect(mockDraftsCreate).not.toHaveBeenCalled()
    expect(mockMessagesSend).toHaveBeenCalledWith({
      userId: 'me',
      requestBody: { raw: expect.any(String) },
    })

    const rawArg = mockMessagesSend.mock.calls[0][0].requestBody.raw
    const decoded = Buffer.from(rawArg, 'base64url').toString('utf-8')
    expect(decoded).toContain('To: lead@example.com')
    expect(decoded).toContain('Subject: Hello')
    expect(decoded).toContain('World')
  })

  test('throws and never calls Gmail when the recipient is opted out', async () => {
    mockCheckOptout.mockResolvedValue(true)

    await expect(sendEmailDirect('stop@example.com', 'Subject', 'Body')).rejects.toThrow('opt-out')
    expect(mockMessagesSend).not.toHaveBeenCalled()
  })

  test('throws when the Gmail API returns no message id', async () => {
    mockMessagesSend.mockResolvedValue({ data: {} })
    await expect(sendEmailDirect('lead@example.com', 'Subject', 'Body')).rejects.toThrow(
      'Gmail send returned no message id'
    )
  })

  test('propagates the real Gmail API error message on failure (not a generic one)', async () => {
    mockMessagesSend.mockRejectedValue(new Error('invalid_grant'))
    await expect(sendEmailDirect('lead@example.com', 'Subject', 'Body')).rejects.toThrow('invalid_grant')
  })
})

describe('deleteDraft', () => {
  test('calls drafts.delete with the given draft id', async () => {
    mockDraftsDelete.mockResolvedValue({})
    await deleteDraft('draft-stale-1')
    expect(mockDraftsDelete).toHaveBeenCalledWith({ userId: 'me', id: 'draft-stale-1' })
  })

  test('propagates the real error on failure (no internal swallowing)', async () => {
    mockDraftsDelete.mockRejectedValue(new Error('Requested entity was not found.'))
    await expect(deleteDraft('draft-gone')).rejects.toThrow('Requested entity was not found.')
  })
})
