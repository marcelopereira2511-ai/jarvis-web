import OpenAI from 'openai'

export interface ToolResult {
  text: string
  model: string
  inputTokens: number
  outputTokens: number
  durationMs: number
}

const MINI_SYSTEM = `You are Jarvis, a formal and direct personal AI assistant.
Be concise and precise. No emojis. No filler phrases.
Respond in the language indicated by [LANG].
Short confirmations: "Prontamente.", "Entendido.", "À sua ordem."`

const CODEX_SYSTEM = `You are an expert software engineer.
Write clean, production-ready code. No explanations unless explicitly requested.
Respond in the language indicated by [LANG].`

function getOpenAIClient(): OpenAI {
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('OPENAI_API_KEY not configured')
  return new OpenAI({ apiKey: key })
}

export async function runGpt4oMini(
  userText: string,
  language: string
): Promise<ToolResult> {
  const client = getOpenAIClient()
  const start = Date.now()

  const response = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: MINI_SYSTEM },
      { role: 'user', content: `[LANG: ${language}] ${userText}` },
    ],
  })

  return {
    text: response.choices[0]?.message.content ?? '',
    model: 'openai/gpt-4o-mini',
    inputTokens: response.usage?.prompt_tokens ?? 0,
    outputTokens: response.usage?.completion_tokens ?? 0,
    durationMs: Date.now() - start,
  }
}

export async function runCodex(
  userText: string,
  language: string,
  onChunk?: (chunk: string) => void
): Promise<ToolResult> {
  const client = getOpenAIClient()
  const start = Date.now()

  if (!onChunk) {
    const response = await client.chat.completions.create({
      model: 'o3-mini',
      messages: [
        { role: 'developer', content: CODEX_SYSTEM },
        { role: 'user', content: `[LANG: ${language}] ${userText}` },
      ],
    })
    return {
      text: response.choices[0]?.message.content ?? '',
      model: 'openai/o3-mini',
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
      durationMs: Date.now() - start,
    }
  }

  const stream = await client.chat.completions.create({
    model: 'o3-mini',
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'developer', content: CODEX_SYSTEM },
      { role: 'user', content: `[LANG: ${language}] ${userText}` },
    ],
  })

  let fullText = ''
  let inputTokens = 0
  let outputTokens = 0

  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content ?? ''
    if (delta) {
      fullText += delta
      onChunk(delta)
    }
    if (chunk.usage) {
      inputTokens = chunk.usage.prompt_tokens ?? 0
      outputTokens = chunk.usage.completion_tokens ?? 0
    }
  }

  return {
    text: fullText,
    model: 'openai/o3-mini',
    inputTokens,
    outputTokens,
    durationMs: Date.now() - start,
  }
}
