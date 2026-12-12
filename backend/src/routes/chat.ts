import { Router, Request, Response } from 'express'
import { orchestrate, type Attachment } from '../services/orchestrator'
import { PDFParse } from 'pdf-parse'
import {
  logUsage,
  touchSession,
  estimateCost,
  getMemoryContext,
  recordInteraction,
  shouldAutoSummarize,
} from '../services/memory'
import { getIo } from '../socket'
import { getSessionId } from './voice'
import { triggerAutoSummary } from '../services/summarizer'
import { checkBlockedText } from '../middleware/security'
import { parseModelOverride, pickForced } from '../services/providers/overrideRequest'
import { recordAdditionalUsage } from './additionalUsage'

const router = Router()

function emitSafe(event: string, data: unknown): void {
  try { getIo().emit(event, data) } catch { /* socket not ready */ }
}

interface RawAttachment {
  type: string
  name: string
  mimeType: string
  data: string
}

async function normaliseAttachments(raw: RawAttachment[]): Promise<Attachment[]> {
  const result: Attachment[] = []
  for (const att of raw) {
    if (att.mimeType === 'application/pdf') {
      try {
        const buffer = Buffer.from(att.data, 'base64')
        const parser = new PDFParse({ data: buffer })
        const textResult = await parser.getText()
        result.push({ type: 'text', name: att.name, mimeType: att.mimeType, data: textResult.text })
      } catch {
        result.push({ type: 'text', name: att.name, mimeType: att.mimeType, data: `[PDF parse failed: ${att.name}]` })
      }
    } else if (att.mimeType.startsWith('image/')) {
      result.push({ type: 'image', name: att.name, mimeType: att.mimeType, data: att.data })
    } else {
      result.push({ type: 'text', name: att.name, mimeType: att.mimeType, data: att.data })
    }
  }
  return result
}

router.post('/', async (req: Request, res: Response) => {
  const { text, language = 'pt', attachments: rawAttachments, forcedExecutor, forcedModel } = req.body as {
    text?: string
    language?: string
    attachments?: RawAttachment[]
    forcedExecutor?: string
    forcedModel?: { provider?: unknown; model_id?: unknown }
  }
  const modelOverride = forcedModel ? parseModelOverride(forcedModel.provider, forcedModel.model_id) : null

  if (!text?.trim() && (!rawAttachments || rawAttachments.length === 0)) {
    res.status(400).json({ error: 'No text provided' })
    return
  }

  if (!process.env.OPENROUTER_API_KEY && !process.env.ANTHROPIC_API_KEY) {
    res.status(503).json({ error: 'OPENROUTER_API_KEY not configured' })
    return
  }

  try {
    const userText = text?.trim() ?? ''
    const blockedReason = checkBlockedText(userText)
    if (blockedReason) {
      console.warn(`[Security] Blocked chat request (${blockedReason})`)
      res.status(403).json({ error: 'Request blocked by security policy.' })
      return
    }

    const attachments = rawAttachments && rawAttachments.length > 0
      ? await normaliseAttachments(rawAttachments)
      : undefined

    emitSafe('routing_decision', {
      executor: 'classifying',
      task_type: 'chat_classify',
      timestamp: new Date().toISOString(),
    })

    const result = await orchestrate(userText, language, getMemoryContext(), attachments, pickForced(forcedExecutor, modelOverride))

    emitSafe('routing_decision', {
      executor: result.executor,
      task_type: result.routing.intent,
      timestamp: new Date().toISOString(),
      reasoning: result.routing.reasoning,
      confidence: result.routing.confidence,
    })

    const costUsd = result.costUsd !== undefined ? result.costUsd : estimateCost(result.model, result.inputTokens, result.outputTokens)

    const sessionId = getSessionId()
    // Usage is recorded with or without a session (session_id is nullable).
    const usageLogged = logUsage({
      sessionId,
      model: result.model,
      taskType: result.routing.intent,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs: result.durationMs,
      costUsd,
    })
    if (!sessionId) usageLogged.catch(err => console.error('[Jarvis] Usage log error:', err))

    if (sessionId) {
      const count = recordInteraction(userText, result.text)
      console.log(`[Memory] Interaction #${count} recorded`)

      const tasks: Promise<unknown>[] = [usageLogged, touchSession(sessionId)]

      if (shouldAutoSummarize()) {
        tasks.push(triggerAutoSummary(sessionId))
      }

      Promise.all(tasks).catch(err => console.error('[Jarvis] Memory error:', err))
    }

    emitSafe('usage_update', {
      model: result.model,
      tokens: result.inputTokens + result.outputTokens,
      cost_usd: costUsd,
    })
    recordAdditionalUsage(result.additionalUsage, sessionId, result.routing.intent, emitSafe)

    res.json({
      text: userText,
      language,
      response: result.text,
      model: result.model,
      executor: result.executor,
      cost_usd: costUsd,
      duration_ms: result.durationMs,
    })
  } catch (err) {
    console.error('[Jarvis] Chat error:', err)
    res.status(500).json({ error: 'Chat pipeline failed' })
  }
})

export default router
