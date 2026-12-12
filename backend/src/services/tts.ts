import OpenAI from 'openai'
import { recordAudioUsage } from './audioUsage'

const TTS_MODEL = 'tts-1'

/** taskType 'tts' for replies; the security monitor passes 'tts_security_alert'. */
export async function synthesize(
  text: string,
  options: { taskType?: string; sessionId?: string | null } = {}
): Promise<Buffer> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  const startedAt = Date.now()

  const response = await openai.audio.speech.create({
    model: TTS_MODEL,
    voice: 'onyx',
    input: text,
    response_format: 'mp3',
  })

  const arrayBuffer = await response.arrayBuffer()
  // Billed per input character.
  recordAudioUsage({
    model: TTS_MODEL,
    taskType: options.taskType ?? 'tts',
    unit: 'characters',
    quantity: text.length,
    durationMs: Date.now() - startedAt,
    sessionId: options.sessionId,
  })
  return Buffer.from(arrayBuffer)
}
