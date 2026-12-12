import OpenAI, { toFile } from 'openai'
import { recordAudioUsage } from './audioUsage'

const WHISPER_MODEL = 'whisper-1'

export async function transcribe(
  buffer: Buffer,
  options: { sessionId?: string | null } = {}
): Promise<{ text: string; language: string }> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  const file = await toFile(buffer, 'audio.webm', { type: 'audio/webm' })
  const startedAt = Date.now()

  const response = await openai.audio.transcriptions.create({
    file,
    model: WHISPER_MODEL,
    response_format: 'verbose_json'
  })

  // verbose_json reports the audio length in seconds; billed per minute of audio.
  const seconds = typeof response.duration === 'number' && Number.isFinite(response.duration) ? response.duration : null
  recordAudioUsage({
    model: WHISPER_MODEL,
    taskType: 'stt',
    unit: 'seconds',
    quantity: seconds,
    durationMs: Date.now() - startedAt,
    sessionId: options.sessionId,
  })

  return {
    text: response.text.trim(),
    language: response.language ?? 'unknown'
  }
}
