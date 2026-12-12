import type { ToolResult } from './gpt'

interface N8nWorkflow {
  id: string
  name: string
  active: boolean
}

interface N8nListResponse {
  data: N8nWorkflow[]
}

type N8nOp = 'list' | 'trigger'

function getBase(): string {
  return (process.env.N8N_HOST ?? 'http://localhost:5678').replace(/\/$/, '')
}

function getHeaders(): Record<string, string> {
  const key = process.env.N8N_API_KEY
  if (!key) throw new Error('N8N_API_KEY not configured')
  return { 'X-N8N-API-KEY': key, 'Content-Type': 'application/json' }
}

function detectOp(text: string): N8nOp {
  if (/\b(trigger|run|executa|activa|correr)\b/i.test(text)) return 'trigger'
  return 'list'
}

function extractWorkflowName(text: string): string {
  const quoted = text.match(/["«»'](.*?)["»'"]/u)
  if (quoted) return quoted[1].trim()
  return text
    .replace(/\b(trigger|run|executa|activa|workflow|n8n|correr)\b/gi, '')
    .replace(/^(jarvis[,.]?\s*)?/i, '')
    .trim()
}

export async function runN8n(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const base = getBase()
  const op = detectOp(userText)
  let responseText = ''

  const listRes = await fetch(`${base}/api/v1/workflows?limit=50`, { headers: getHeaders() })
  if (!listRes.ok) throw new Error(`n8n API error: ${listRes.status}`)
  const listData = await listRes.json() as N8nListResponse
  const workflows = listData.data ?? []

  if (op === 'list') {
    if (workflows.length === 0) {
      responseText = 'No workflows found in n8n.'
    } else {
      const lines = workflows.map(w => `${w.active ? '●' : '○'} [${w.id}] ${w.name}`)
      responseText = `${workflows.length} workflow(s):\n${lines.join('\n')}`
    }
  } else {
    const name = extractWorkflowName(userText)
    const match = workflows.find(w => w.name.toLowerCase().includes(name.toLowerCase()))
    if (!match) {
      const names = workflows.map(w => w.name).join('\n')
      responseText = `Workflow matching "${name}" not found.\nAvailable:\n${names}`
    } else {
      responseText = `Workflow "${match.name}" (ID: ${match.id}) — active: ${match.active}.\nTo trigger, send a POST to ${base}/webhook/<webhook-path>.`
    }
  }

  return {
    text: responseText,
    model: 'mcp_n8n',
    // No model call happens here: 0 tokens (text length / 4 used to be logged as if it were).
    inputTokens: 0,
    outputTokens: 0,
    durationMs: Date.now() - start,
  }
}
