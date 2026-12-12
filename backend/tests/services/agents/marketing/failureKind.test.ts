import { failureKind } from '../../../../src/services/agents/marketing/sources'

describe('failureKind', () => {
  test('HTTP status first, then the error code, then the error type', () => {
    expect(failureKind(Object.assign(new Error('x'), { code: 'ECONNABORTED', response: { status: 429 } }))).toBe('HTTP_429')
    expect(failureKind(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))).toBe('ENOTFOUND')
    expect(failureKind(new TypeError('x'))).toBe('TypeError')
    expect(failureKind(new RangeError('x'))).toBe('RangeError')
  })

  test('never returns the message, even for odd inputs', () => {
    expect(failureKind('a thrown string with secrets')).toBe('UnknownError')
    expect(failureKind(null)).toBe('UnknownError')
    expect(failureKind(undefined)).toBe('UnknownError')
    expect(failureKind({ message: 'secret' })).toBe('Error')
    expect(failureKind({ name: '', code: '', message: 'secret' })).toBe('Error')
  })
})
