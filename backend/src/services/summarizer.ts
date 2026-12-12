import { chatSonnetModel } from './modelConfig'
import { getSonnetClient } from './agents/sales/shared'
import {
  getConversationBuffer,
  saveSummary,
  saveMemoryFact,
  setMemoryContext,
} from './memory'

export async function triggerAutoSummary(sessionId: string): Promise<void> {
  const buffer = getConversationBuffer()
  if (buffer.length === 0) return

  try {
    const transcript = buffer.map((e, i) =>
      `[${i + 1}] User: ${e.user}\nJarvis: ${e.assistant}`
    ).join('\n\n')

    const client = getSonnetClient('summarizer', { sessionId })

    const response = await client.chat.completions.create({
      model: chatSonnetModel(),
      max_tokens: 400,
      messages: [{
        role: 'user',
        content: `Summarize these Jarvis interactions as concise bullet points (max 5 bullets).
Focus on: decisions made, information learned, tasks completed, preferences revealed.
This summary will be injected as memory context in future sessions.

${transcript}`,
      }],
    })

    const summary = response.choices[0]?.message.content ?? ''
    const dateKey = `session_summary_${new Date().toISOString().slice(0, 10)}`

    await Promise.all([
      saveSummary(sessionId, summary),
      saveMemoryFact(dateKey, summary, 'conversation_context'),
    ])

    setMemoryContext(summary)
    console.log('[Memory] Auto-summary saved after 20 interactions')
  } catch (err) {
    console.error('[Memory] Auto-summary failed:', err instanceof Error ? err.message : err)
  }
}
