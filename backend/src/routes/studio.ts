import { Router, Request, Response } from 'express'
import OpenAI from 'openai'
import { checkBlockedText } from '../middleware/security'
import { getSonnetClient } from '../services/agents/sales/shared'

const router = Router()
const SONNET_MODEL = 'anthropic/claude-sonnet-4-6'

const SONNET_SYSTEM = `You are an expert software engineer and technical architect operating inside Jarvis Code Studio.
Provide clean, production-ready code and precise technical explanations.
No filler phrases. No emojis. Be direct and thorough.
When writing code: follow best practices, add comments only for non-obvious logic.
Respond in the language of the user's message.`

const CODEX_SYSTEM = `You are an expert software engineer operating inside Jarvis Code Studio.
Write clean, production-ready code. No explanations unless explicitly requested.
Respond in the language of the user's message.`

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

router.post('/chat', async (req: Request, res: Response) => {
  const { message, model, history = [] } = req.body as {
    message: string
    model: 'sonnet' | 'codex'
    history: ChatMessage[]
  }

  if (!message?.trim()) {
    res.status(400).json({ error: 'No message provided' })
    return
  }

  const blocked = checkBlockedText(message)
  if (blocked) {
    res.status(403).json({ error: 'Request blocked by security policy.' })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  const write = (chunk: string) => res.write(`data: ${JSON.stringify({ chunk })}\n\n`)
  const finish = () => { res.write('data: [DONE]\n\n'); res.end() }
  const fail = (msg: string) => { res.write(`data: ${JSON.stringify({ error: msg })}\n\n`); res.end() }

  try {
    if (model === 'sonnet') {
      if (!process.env.OPENROUTER_API_KEY) { fail('OPENROUTER_API_KEY not configured'); return }
      const client = getSonnetClient('studio')
      const stream = await client.chat.completions.create({
        model: SONNET_MODEL,
        stream: true,
        messages: [
          { role: 'system', content: SONNET_SYSTEM },
          ...history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
          { role: 'user', content: message },
        ],
      })
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content ?? ''
        if (text) write(text)
      }
    } else {
      if (!process.env.OPENAI_API_KEY) { fail('OPENAI_API_KEY not configured'); return }
      const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
      const stream = await client.chat.completions.create({
        model: 'o3-mini',
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          { role: 'developer', content: CODEX_SYSTEM },
          ...history.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
          { role: 'user', content: message },
        ],
      })
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content ?? ''
        if (text) write(text)
      }
    }
    finish()
  } catch (err) {
    console.error('[Studio] Error:', err)
    fail('Studio pipeline failed')
  }
})

export default router
