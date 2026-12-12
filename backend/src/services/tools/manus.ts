import type { ToolResult } from './gpt'

const MANUS_BASE_URL = 'https://api.manus.ai/v2'
const POLL_INTERVAL_MS = 5000
const MAX_POLL_ATTEMPTS = 60 // 5 minutes

interface ManusCreateResponse {
  ok: boolean
  task_id: string
  task_title?: string
  task_url?: string
  error?: { code: string; message: string }
}

interface ManusEvent {
  type: 'status_update' | 'assistant_message' | 'tool_use' | string
  status_update?: { agent_status: 'running' | 'stopped' | 'waiting' | 'error' }
  message?: { content: string }
  error_message?: string
}

interface ManusMessagesResponse {
  ok: boolean
  messages?: ManusEvent[]
  error?: { code: string; message: string }
}

function getHeaders(apiKey: string): Record<string, string> {
  return {
    'x-manus-api-key': apiKey,
    'Content-Type': 'application/json',
  }
}

export async function runManus(instruction: string): Promise<ToolResult> {
  const apiKey = process.env.MANUS_API_KEY
  if (!apiKey) throw new Error('MANUS_API_KEY not configured')

  const start = Date.now()

  // Step 1: Create task
  const createRes = await fetch(`${MANUS_BASE_URL}/task.create`, {
    method: 'POST',
    headers: getHeaders(apiKey),
    body: JSON.stringify({
      message: { content: instruction },
      agent_profile: 'manus-1.6',
    }),
  })

  if (!createRes.ok) {
    const body = await createRes.text().catch(() => '')
    throw new Error(`Manus task creation failed: ${createRes.status} — ${body}`)
  }

  const created = await createRes.json() as ManusCreateResponse
  if (!created.ok || !created.task_id) {
    throw new Error(`Manus create error: ${created.error?.message ?? 'No task_id returned'}`)
  }

  console.log(`[Manus] Task created: ${created.task_id}`)

  // Step 2: Poll task.listMessages until agent_status = stopped | error
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))

    const pollRes = await fetch(
      `${MANUS_BASE_URL}/task.listMessages?task_id=${created.task_id}&order=desc&limit=20`,
      { headers: getHeaders(apiKey) }
    )

    if (!pollRes.ok) {
      console.warn(`[Manus] Poll failed (attempt ${attempt + 1}): ${pollRes.status}`)
      continue
    }

    const data = await pollRes.json() as ManusMessagesResponse
    if (!data.ok || !data.messages) continue

    const statusEvent = data.messages.find(m => m.type === 'status_update')
    const agentStatus = statusEvent?.status_update?.agent_status

    console.log(`[Manus] agent_status=${agentStatus ?? 'unknown'} (attempt ${attempt + 1}/${MAX_POLL_ATTEMPTS})`)

    if (agentStatus === 'stopped') {
      // Collect assistant messages (response is desc order, reverse to chronological)
      const textParts = data.messages
        .filter(m => m.type === 'assistant_message' && m.message?.content)
        .map(m => m.message!.content)
        .reverse()
        .join('\n\n')

      return {
        text: textParts || 'Task completed.',
        model: 'manus_api',
        inputTokens: 0,
        outputTokens: 0,
        durationMs: Date.now() - start,
      }
    }

    if (agentStatus === 'error') {
      const errMsg = data.messages.find(m => m.error_message)?.error_message ?? 'Unknown error'
      throw new Error(`Manus task failed: ${errMsg}`)
    }

    // agent_status === 'waiting' needs confirmation — treat as running for now
  }

  throw new Error('Manus task timed out after 5 minutes')
}
