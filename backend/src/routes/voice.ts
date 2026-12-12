import { Router, Request, Response } from 'express'
import { parseModelOverride } from '../services/providers/overrideRequest'
import { recordAdditionalUsage } from './additionalUsage'
import { transcribe } from '../services/whisper'
import { orchestrate } from '../services/orchestrator'
import { synthesize } from '../services/tts'
import {
  logUsage,
  touchSession,
  estimateCost,
  getMemoryContext,
  recordInteraction,
  shouldAutoSummarize,
} from '../services/memory'
import { getIo } from '../socket'
import { triggerAutoSummary } from '../services/summarizer'
import { checkBlockedText } from '../middleware/security'

const router = Router()

let currentSessionId: string | null = null

export function setSessionId(id: string): void {
  currentSessionId = id
}

export function getSessionId(): string | null {
  return currentSessionId
}

function emitSafe(event: string, data: unknown): void {
  try { getIo().emit(event, data) } catch { /* socket not ready */ }
}

router.post('/', async (req: Request, res: Response) => {
  const buffer = req.body as Buffer

  if (!buffer || buffer.length === 0) {
    res.status(400).json({ error: 'No audio received' })
    return
  }

  if (!process.env.OPENAI_API_KEY) {
    res.status(503).json({ error: 'OPENAI_API_KEY not configured' })
    return
  }

  if (!process.env.OPENROUTER_API_KEY && !process.env.ANTHROPIC_API_KEY) {
    res.status(503).json({ error: 'OPENROUTER_API_KEY not configured' })
    return
  }

  try {
    // Step 1: Transcribe audio
    const { text: rawText, language } = await transcribe(buffer, { sessionId: currentSessionId })
    const wakeWord = rawText.toLowerCase().includes('jarvis')
    const command = rawText.replace(/^jarvis[,.]?\s*/i, '').trim()

    console.log(`[${language.toUpperCase()}] ${rawText}`)

    if (!wakeWord || !command) {
      res.json({ wake_word: wakeWord, text: command, raw_text: rawText, language, response: null, audio_b64: null })
      return
    }

    const blockedReason = checkBlockedText(command)
    if (blockedReason) {
      console.warn(`[Security] Blocked request (${blockedReason}): "${command.slice(0, 60)}"`)
      res.status(403).json({ error: 'Request blocked by security policy.' })
      return
    }

    // Step 2: Signal that classification is in progress
    emitSafe('routing_decision', {
      executor: 'classifying',
      task_type: 'voice_classify',
      timestamp: new Date().toISOString(),
    })

    // Step 3: Orchestrate — router classifies + calls right tool
    // The HUD's model selector applies to voice too (?provider=&model=); validated server-side.
    const modelOverride = parseModelOverride(req.query.provider, req.query.model)
    const result = modelOverride
      ? await orchestrate(command, language, getMemoryContext(), undefined, modelOverride)
      : await orchestrate(command, language, getMemoryContext())

    // Step 4: Emit real routing decision to HUD
    emitSafe('routing_decision', {
      executor: result.executor,
      task_type: result.routing.intent,
      timestamp: new Date().toISOString(),
      reasoning: result.routing.reasoning,
      confidence: result.routing.confidence,
    })

    const costUsd = result.costUsd !== undefined ? result.costUsd : estimateCost(result.model, result.inputTokens, result.outputTokens)
    console.log(`[Jarvis] ${result.executor} | ${result.durationMs}ms | ${result.inputTokens}in ${result.outputTokens}out | ${costUsd === null ? 'cost n/a' : `$${costUsd.toFixed(6)}`}`)

    // Step 5: TTS — graceful degradation if it fails
    let audioB64: string | null = null
    try {
      const audioBuffer = await synthesize(result.text, { sessionId: currentSessionId })
      audioB64 = audioBuffer.toString('base64')
    } catch (ttsErr) {
      console.error('[Jarvis] TTS error:', ttsErr)
    }

    // Step 6: Log usage (with or without a session) + memory (fire-and-forget)
    const usageLogged = logUsage({
      sessionId: currentSessionId,
      model: result.model,
      taskType: result.routing.intent,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      durationMs: result.durationMs,
      costUsd,
    })
    if (!currentSessionId) usageLogged.catch(err => console.error('[Jarvis] Usage log error:', err))

    if (currentSessionId) {
      const sid = currentSessionId
      const count = recordInteraction(command, result.text)
      console.log(`[Memory] Interaction #${count} recorded`)

      const tasks: Promise<unknown>[] = [usageLogged, touchSession(sid)]

      if (shouldAutoSummarize()) {
        tasks.push(triggerAutoSummary(sid))
      }

      Promise.all(tasks).catch(err => console.error('[Jarvis] Memory error:', err))
    }

    // Step 7: Emit usage update
    emitSafe('usage_update', {
      model: result.model,
      tokens: result.inputTokens + result.outputTokens,
      cost_usd: costUsd,
    })
    recordAdditionalUsage(result.additionalUsage, currentSessionId, result.routing.intent, emitSafe)

    res.json({
      wake_word: wakeWord,
      text: command,
      raw_text: rawText,
      language,
      response: result.text,
      model: result.model,
      executor: result.executor,
      cost_usd: costUsd,
      duration_ms: result.durationMs,
      audio_b64: audioB64,
      audio_mime: 'audio/mpeg',
    })
  } catch (err) {
    console.error('[Jarvis] Voice pipeline error:', err)

    if (currentSessionId) {
      logUsage({
        sessionId: currentSessionId,
        model: 'unknown',
        taskType: 'voice_orchestrate',
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
        costUsd: 0,
        errorType: err instanceof Error ? err.constructor.name : 'UnknownError',
        errorMessage: err instanceof Error ? err.message : 'Unknown error',
      }).catch(() => { /* best effort */ })
    }

    res.status(500).json({ error: 'Voice pipeline failed' })
  }
})

export default router
