// B10 — Whisper (STT) and TTS record their cost in jarvis_usage. OpenAI is mocked.
const mockTranscribe = jest.fn()
const mockSpeech = jest.fn()
jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    audio: { transcriptions: { create: mockTranscribe }, speech: { create: mockSpeech } },
  })),
  toFile: jest.fn(async () => ({ name: 'audio.webm' })),
}))

const mockLogUsage = jest.fn()
jest.mock('../../src/services/memory', () => ({ logUsage: mockLogUsage }))

const mockEmit = jest.fn()
jest.mock('../../src/socket', () => ({ getIo: () => ({ emit: mockEmit }) }))

import { transcribe } from '../../src/services/whisper'
import { synthesize } from '../../src/services/tts'
import { audioCost, AUDIO_PRICING } from '../../src/services/audioUsage'

const savedTracking = process.env.JARVIS_USAGE_TRACKING

beforeEach(() => {
  jest.clearAllMocks()
  process.env.JARVIS_USAGE_TRACKING = 'on'
  mockLogUsage.mockResolvedValue(undefined)
  mockSpeech.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(4) })
})

afterEach(() => {
  process.env.JARVIS_USAGE_TRACKING = savedTracking
})

describe('price table', () => {
  test('whisper-1 $0.006 per minute, tts-1 $15 per 1M characters', () => {
    expect(audioCost('whisper-1', 60)).toBeCloseTo(0.006)
    expect(audioCost('whisper-1', 30)).toBeCloseTo(0.003)
    expect(audioCost('tts-1', 1_000_000)).toBeCloseTo(15)
    expect(AUDIO_PRICING['whisper-1'].unit).toBe('seconds')
    expect(AUDIO_PRICING['tts-1'].unit).toBe('characters')
  })

  test('unknown model or missing quantity → n/a (null), never a default', () => {
    expect(audioCost('tts-1-hd', 100)).toBeNull()
    expect(audioCost('whisper-1', null)).toBeNull()
  })
})

describe('Whisper (STT)', () => {
  test('logs the seconds the API reports, priced per minute, with the session', async () => {
    mockTranscribe.mockResolvedValue({ text: ' olá ', language: 'portuguese', duration: 12 })

    const result = await transcribe(Buffer.from('x'), { sessionId: 'sess-1' })

    expect(result).toEqual({ text: 'olá', language: 'portuguese' })
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      model: 'whisper-1',
      taskType: 'stt',
      inputTokens: 0,
      outputTokens: 0,
      usageUnit: 'seconds',
      usageQuantity: 12,
      costUsd: expect.closeTo(0.0012, 8),
    }))
    expect(mockEmit).toHaveBeenCalledWith('usage_update', { model: 'whisper-1', tokens: 0, cost_usd: expect.closeTo(0.0012, 8) })
  })

  test('no duration in the response → unit logged, quantity and cost null', async () => {
    mockTranscribe.mockResolvedValue({ text: 'hi', language: 'english' })
    await transcribe(Buffer.from('x'))
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ usageUnit: 'seconds', usageQuantity: null, costUsd: null }))
  })
})

describe('TTS', () => {
  test('logs the input characters, priced per 1M characters', async () => {
    await synthesize('Prontamente.')
    expect(mockSpeech).toHaveBeenCalledWith(expect.objectContaining({ model: 'tts-1', input: 'Prontamente.' }))
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({
      model: 'tts-1',
      taskType: 'tts',
      usageUnit: 'characters',
      usageQuantity: 12,
      costUsd: expect.closeTo(12 * 15 / 1_000_000, 10),
    }))
  })

  test('the security monitor’s alert voice has its own task_type', async () => {
    await synthesize('Alert.', { taskType: 'tts_security_alert' })
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ taskType: 'tts_security_alert', sessionId: null }))
  })
})

describe('bookkeeping never breaks speech', () => {
  test('a failed usage insert is only warned about', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    mockLogUsage.mockRejectedValue(new Error('insert failed'))
    await expect(synthesize('ok')).resolves.toBeInstanceOf(Buffer)
    await new Promise(resolve => setImmediate(resolve))
    expect(warn).toHaveBeenCalledWith('[Usage] Failed to record audio usage:', 'insert failed')
    warn.mockRestore()
  })

  test('JARVIS_USAGE_TRACKING=off records nothing', async () => {
    process.env.JARVIS_USAGE_TRACKING = 'off'
    await synthesize('ok')
    expect(mockLogUsage).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalled()
  })
})
