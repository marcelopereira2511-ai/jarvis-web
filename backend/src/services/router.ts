import { getSonnetClient } from './agents/sales/shared'

const CLASSIFIER_MODEL = 'openai/gpt-4o-mini'

export type Executor =
  | 'gpt_4o_mini'
  | 'gpt_4o_mini_tavily'
  | 'codex'
  | 'manus_api'
  | 'claude_sonnet_self'
  | 'mcp_obsidian'
  | 'mcp_n8n'
  | 'mcp_github'
  | 'mcp_supabase'
  | 'sales_pipeline'
  | 'sales_list'
  | 'sales_approve'
  | 'sales_reject'
  | 'sales_edit'
  | 'pipeline_run_inbound'
  | 'pipeline_cancel'
  | 'pipeline_mark_submitted'
  | 'model_override'

export type TaskType =
  | 'chat_simple'
  | 'search_info'
  | 'code_new'
  | 'code_review'
  | 'reasoning_complex'
  | 'financial_analysis'
  | 'web_automation'
  | 'obsidian_action'
  | 'n8n_action'
  | 'github_action'
  | 'supabase_action'
  | 'sales_pipeline'
  | 'sales_list'
  | 'sales_approve'
  | 'sales_reject'
  | 'sales_edit'
  | 'pipeline_run_inbound'
  | 'pipeline_cancel'
  | 'pipeline_mark_submitted'
  | 'model_override'

export interface RoutingDecision {
  intent: TaskType
  executor: Executor
  requiresReview: boolean
  confidence: 'high' | 'medium' | 'low'
  reasoning: string
}

const CLASSIFIER_PROMPT = `You are the routing classifier for Jarvis, a personal AI assistant.
Your ONLY job: classify the user request and return a JSON routing decision.
Do NOT respond to the request itself. Output ONLY valid JSON.

Required format:
{"intent":"<task_type>","executor":"<executor>","requires_review":<bool>,"confidence":"high|medium|low","reasoning":"<one line>"}

Routing rules:
- chat_simple → gpt_4o_mini (greetings, Q&A, define, translate, summarize, creative writing)
- search_info → gpt_4o_mini_tavily (news, prices, facts that may have changed, "pesquisa", "search")
- code_new → codex (write new code, script, implement feature, build web app, create website, build frontend, write HTML/CSS/React/Vue/Angular/TypeScript; requires_review: true always)
- code_review → claude_sonnet_self (review/debug/explain existing code; requires_review: false)
- reasoning_complex → claude_sonnet_self (analysis, strategy, decisions, compare; requires_review: false)
- financial_analysis → claude_sonnet_self (investments, REITs, portfolio; requires_review: false)
- web_automation → manus_api (ONLY for: live browser automation, publish to social media, fill online web forms, scrape live websites, deep research requiring LIVE BROWSING; requires_review: true — NOT for creating notes, documents, or handoffs)
- obsidian_action → mcp_obsidian (ANY request to read, write, create, save, elaborate, draft, or generate a note/document/handoff/summary/session-log in the Obsidian vault; keywords: "obsidian", "vault", "nota", "note", "handoff", "elabora", "regista", "documenta", "cria nota", "session summary", "save to vault"; requires_review: false)
- n8n_action → mcp_n8n (run workflow; requires_review: false)
- github_action → mcp_github (repo operations; requires_review: false)
- supabase_action → mcp_supabase (database queries; requires_review: false)
- sales_pipeline → sales_pipeline ("corre o pipeline", "prospeção", run the sales pipeline; requires_review: false)
- sales_list → sales_list ("leads de hoje", "mostra leads", show today's leads; requires_review: false)
- sales_approve → sales_approve ("aprova o email de [empresa]", approve a lead's email; requires_review: false)
- sales_reject → sales_reject ("rejeita o lead de [empresa]", reject a lead; requires_review: false)
- sales_edit → sales_edit ("edita o email de [empresa]", "edita: [instrução]", edit a lead's drafted email; requires_review: false)
- pipeline_run_inbound → pipeline_run_inbound ("corre o pipeline inbound para [categorias]", "run the inbound pipeline for [categories]" — categories/keywords must be named in the request, never invent them; requires_review: false)
- pipeline_cancel → pipeline_cancel ("cancela o pipeline", "cancela o pipeline inbound/outbound", "cancel the pipeline", "stop the pipeline"; requires_review: false)
- pipeline_mark_submitted → pipeline_mark_submitted ("marca a candidatura de [empresa] como submetida", "mark [company]'s application as submitted" — the manual ATS-submission confirmation, inbound only, second step after approve; requires_review: false)

Default when uncertain: claude_sonnet_self / reasoning_complex.`

// Zero-latency explicit tool override — called before LLM classifier.
// When the user names a tool directly, skip the classifier entirely.
export function detectExplicitExecutor(text: string): Executor | null {
  if (/\b(usa\s+o\s+obsidian|no\s+obsidian|obsidian[,:]|no\s+vault|save\s+to\s+vault|em\s+obsidian|para\s+o\s+obsidian)\b/i.test(text)) return 'mcp_obsidian'
  if (/\b(usa\s+o\s+manus|manus\s+api|via\s+manus|usa\s+o\s+browser)\b/i.test(text)) return 'manus_api'
  if (/\b(codex[:\s]|usa\s+o\s+codex|usa\s+codex)\b/i.test(text)) return 'codex'
  if (/\b(usa\s+o\s+github|no\s+github|push\s+para|pull\s+request\s+no|github[,:])\b/i.test(text)) return 'mcp_github'
  if (/\b(usa\s+o\s+n8n|workflow\s+n8n|corre\s+o\s+workflow|activa\s+o\s+workflow|n8n[,:])\b/i.test(text)) return 'mcp_n8n'
  if (/\b(usa\s+o\s+supabase|consulta\s+a\s+base|query\s+supabase|supabase[,:])\b/i.test(text)) return 'mcp_supabase'

  // Sales pipeline (Agent 2) — checked in a specific order: "edita" and
  // "aprova"/"rejeita" are checked before the generic pipeline/list phrases
  // so a company-specific decision command never falls through to them.
  if (/\bedita\b|\bedit\s+(?:the\s+)?email\b/i.test(text)) return 'sales_edit'
  if (/\b(aprova(?:\s+o)?\s+email|aprova\s+o\s+lead|approve\s+(?:the\s+)?(?:email|lead))\b/i.test(text)) return 'sales_approve'
  if (/\b(rejeita(?:\s+o)?\s+(?:lead|email)|reject\s+(?:the\s+)?(?:lead|email))\b/i.test(text)) return 'sales_reject'

  // Unified Lead Pipeline (Portão 2/3) — "cancela"/"pipeline inbound" are checked BEFORE the
  // generic outbound "corre o pipeline" rule below, since that pattern is a substring of both
  // ("corre o pipeline inbound..." would otherwise match the generic rule first).
  if (/\b(cancela(?:\s+o)?\s+pipeline|p[aá]ra(?:\s+o)?\s+pipeline|cancel\s+(?:the\s+)?pipeline|stop\s+(?:the\s+)?pipeline)\b/i.test(text)) return 'pipeline_cancel'
  if (/\b(corre\s+o\s+pipeline\s+inbound|run\s+(?:the\s+)?inbound\s+pipeline)\b/i.test(text)) return 'pipeline_run_inbound'
  if (/\bcandidatura\b[\s\S]*\bsubmetid[ao]\b|\bapplication\b[\s\S]*\bsubmitted\b/i.test(text)) return 'pipeline_mark_submitted'

  if (/\b(corre\s+o\s+pipeline|corre\s+o\s+sales\s+pipeline|prospe[cç][aã]o|run\s+the\s+(?:sales\s+)?pipeline|prospecting)\b/i.test(text)) return 'sales_pipeline'
  if (/\b(leads\s+de\s+hoje|mostra(?:\s+os)?\s+leads|lista\s+de\s+leads|today'?s\s+leads|show\s+(?:the\s+)?leads)\b/i.test(text)) return 'sales_list'

  return null
}

export async function classifyIntent(
  userText: string,
  language: string
): Promise<RoutingDecision> {
  const client = getSonnetClient('router')

  try {
    const response = await client.chat.completions.create({
      model: CLASSIFIER_MODEL,
      max_tokens: 150,
      messages: [
        { role: 'system', content: CLASSIFIER_PROMPT },
        { role: 'user', content: `[LANG: ${language}] ${userText}` },
      ],
    })

    const raw = response.choices[0]?.message.content ?? ''
    const match = raw.match(/\{[\s\S]*?\}/)
    if (!match) throw new Error('No JSON in classifier response')

    const parsed = JSON.parse(match[0])
    return {
      intent: (parsed.intent as TaskType) ?? 'reasoning_complex',
      executor: (parsed.executor as Executor) ?? 'claude_sonnet_self',
      requiresReview: parsed.requires_review === true,
      confidence: parsed.confidence ?? 'medium',
      reasoning: parsed.reasoning ?? '',
    }
  } catch (err) {
    console.warn('[Router] Classifier failed — defaulting to claude_sonnet_self:', err instanceof Error ? err.message : err)
    return {
      intent: 'reasoning_complex',
      executor: 'claude_sonnet_self',
      requiresReview: false,
      confidence: 'low',
      reasoning: 'Classifier error — safe fallback',
    }
  }
}
