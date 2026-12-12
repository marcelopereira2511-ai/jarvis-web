import { chatSonnetModel } from '../modelConfig'
import { readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getSonnetClient } from '../agents/sales/shared'
import type { ToolResult } from './gpt'

type ObsidianOp = 'read' | 'write' | 'list' | 'search'

function getVaultPath(): string {
  const p = process.env.OBSIDIAN_VAULT_PATH
  if (!p) throw new Error('OBSIDIAN_VAULT_PATH not configured')
  return p
}

export function detectOp(text: string): ObsidianOp {
  const lower = text.toLowerCase()
  if (/\b(escreve|elabora|cria|adiciona|regista|documenta|prepara|redigir|faz\s+uma?\s+nota|handoff|save|write|create\s+note|save\s+note|session\s+summ)\b/.test(lower)) return 'write'
  if (/\b(lista|list|todas\s+as\s+notas|show\s+notes)\b/.test(lower)) return 'list'
  if (/\b(pesquisa|search|encontra|find|procura)\b/.test(lower)) return 'search'
  return 'read'
}

function extractNoteName(text: string): string {
  // Quoted title takes priority
  const quoted = text.match(/["«»'](.*?)["»'"]/u)
  if (quoted) return quoted[1].trim()

  const lower = text.toLowerCase()
  const today = new Date().toISOString().slice(0, 10)

  // Well-known document types → clean name
  if (/\bhandoff\b/.test(lower)) return `Jarvis Handoff ${today}`
  if (/\bcapacidades\b/.test(lower)) return `Jarvis Capacidades ${today}`
  if (/\bsession\s*summ|resumo\s*de\s*sess/.test(lower)) return `Session Summary ${today}`
  if (/\bapresentaç/.test(lower)) return `Jarvis Apresentacao ${today}`

  // Generic: strip verbs/prepositions, take first meaningful words
  const cleaned = text
    .replace(/\b(jarvis[,.]?|elabora|cria|escreve|regista|documenta|prepara|adiciona|no\s+obsidian|no\s+vault|com|uma?|todos\s+os|tudo\s+o\s+que|e\s+todos|de\s+todos|para|read|write|open|note|search|find|create|save)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 5)
    .join(' ')

  return cleaned.slice(0, 60) || `jarvis-note-${today}`
}

const JARVIS_CAPABILITIES_CONTEXT = `
## Jarvis — Capacidades Completas

**Identidade:** Jarvis é o assistente pessoal de IA do Marcelo Alexandre de Oliveira e Pereira.
Personalidade: formal, directo, altamente capaz — estilo Iron Man.

**Modelos de IA:**
- Claude Sonnet 4.6 (via OpenRouter) — orquestrador, raciocínio complexo, análise, documentação
- GPT-4o-mini — chat simples, resumos, pesquisa, escrita criativa
- OpenAI o3-mini (Codex) — escrita e geração de código com revisão automática pelo Sonnet
- Whisper — transcrição de voz com detecção automática de língua (PT/EN)
- OpenAI TTS — síntese de voz para respostas em áudio

**Ferramentas MCP:**
- mcp_obsidian: ler, escrever, pesquisar e criar notas/documentos no vault Obsidian local
- mcp_n8n: correr e gerir workflows de automação no n8n
- mcp_github: operações de repositório GitHub (commits, branches, pull requests, ficheiros)
- mcp_supabase: consultas e operações na base de dados Supabase
- Tavily: pesquisa web em tempo real com resultados actualizados
- Manus API: automação de browser real, publicação em redes sociais, preenchimento de formulários

**Interface HUD:**
- Interface visual estilo Iron Man com painéis em tempo real
- Painel esquerdo: estatísticas de sessão, custos, estado dos MCP tools
- Painel central: transcrição de voz, Arc Reactor animado, input de texto
- Painel direito: decisões de routing, tool calls activos, alertas de segurança
- WebSocket para actualizações em tempo real
- Suporte de ficheiros: imagens, PDFs, documentos de texto

**Segurança:**
- Autenticação Google OAuth via Supabase
- Rate limiting: 30 req/min; auto-ban >100 req/min
- Detecção de brute force e port scanning
- Prompt injection guard (regex)
- Acções permanentemente bloqueadas: .env/tokens, rm -rf, push para main, DROP TABLE

**Linguagem:** detecção automática PT/EN via Whisper; responde sempre na língua detectada.
`

async function generateNoteContent(userRequest: string, language: string): Promise<string> {
  const isCapabilitiesDoc = /\b(capacidades|handoff|apresenta[çc]|capabilities|sobre\s+ti|o\s+que\s+podes|tudo\s+o\s+que)\b/i.test(userRequest)
  const systemContent = isCapabilitiesDoc
    ? `You are Jarvis, a personal AI assistant. Use the capabilities context below to generate the requested document.\n${JARVIS_CAPABILITIES_CONTEXT}\nGenerate the requested note/document in Obsidian markdown format. Language: ${language}. Output only the note content — no preamble, no meta-commentary.`
    : `You are Jarvis, a personal AI assistant. Generate the requested note/document content in Obsidian markdown format. Language: ${language}. Output only the note content — no preamble, no meta-commentary.`

  // Tracked here (task_type 'obsidian', real cost from OpenRouter); runObsidian's ToolResult
  // therefore reports 0 tokens so the chat/voice route's own row doesn't count them twice.
  const client = getSonnetClient('obsidian')
  const response = await client.chat.completions.create({
    model: chatSonnetModel(),
    max_tokens: 6000,
    messages: [
      { role: 'system', content: systemContent },
      { role: 'user', content: userRequest },
    ],
  })
  return response.choices[0]?.message.content ?? ''
}

function allMarkdownFiles(vaultPath: string): string[] {
  try {
    return (readdirSync(vaultPath, { recursive: true }) as string[]).filter(f => f.endsWith('.md'))
  } catch {
    return []
  }
}

export async function runObsidian(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const vaultPath = getVaultPath()
  const op = detectOp(userText)
  let responseText = ''

  switch (op) {
    case 'list': {
      const files = allMarkdownFiles(vaultPath).slice(0, 30)
      responseText = files.length > 0
        ? `${files.length} note(s) found:\n${files.join('\n')}`
        : 'Vault is empty or inaccessible.'
      break
    }

    case 'read': {
      const name = extractNoteName(userText)
      const files = allMarkdownFiles(vaultPath)
      const match = files.find(f => f.toLowerCase().includes(name.toLowerCase()))
      if (!match) {
        responseText = `Note matching "${name}" not found in vault.`
      } else {
        const content = readFileSync(join(vaultPath, match), 'utf-8')
        responseText = `**${match}**\n\n${content.slice(0, 3000)}`
      }
      break
    }

    case 'write': {
      const name = extractNoteName(userText)
      const safeName = name.replace(/[<>:"/\\|?*]/g, '-') || `jarvis-note-${Date.now()}`
      const content = await generateNoteContent(userText, language)
      writeFileSync(join(vaultPath, `${safeName}.md`), content, 'utf-8')
      responseText = `Note "${safeName}" saved to Obsidian vault.\n\n${content}`
      break
    }

    case 'search': {
      const query = userText
        .replace(/\b(pesquisa|search|encontra|find|procura)\b/gi, '')
        .replace(/^(jarvis[,.]?\s*)?/i, '')
        .trim()
      const files = allMarkdownFiles(vaultPath)
      const matches: string[] = []
      for (const file of files.slice(0, 100)) {
        try {
          const content = readFileSync(join(vaultPath, file), 'utf-8')
          if (content.toLowerCase().includes(query.toLowerCase())) matches.push(file)
        } catch { /* skip unreadable */ }
      }
      responseText = matches.length > 0
        ? `Found "${query}" in ${matches.length} note(s):\n${matches.join('\n')}`
        : `No notes found matching "${query}".`
      break
    }
  }

  return {
    text: responseText,
    model: 'mcp_obsidian',
    // Reads/searches never call a model; writes are recorded by the tracked client above.
    inputTokens: 0,
    outputTokens: 0,
    durationMs: Date.now() - start,
  }
}
