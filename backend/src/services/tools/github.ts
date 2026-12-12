import type { ToolResult } from './gpt'

const GITHUB_API = 'https://api.github.com'
// Default owner — matches GITHUB_TOKEN_JARVIS account
const DEFAULT_OWNER = 'Jarvis-stark26'

type GitHubOp = 'list_repos' | 'list_commits' | 'get_file' | 'create_issue' | 'list_issues'

function getToken(): string {
  const token = process.env.GITHUB_TOKEN_JARVIS ?? process.env.GITHUB_TOKEN_BETAGENT
  if (!token) throw new Error('GITHUB_TOKEN_JARVIS not configured')
  return token
}

function getHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getToken()}`,
    'Content-Type': 'application/json',
    Accept: 'application/vnd.github.v3+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

function detectOp(text: string): GitHubOp {
  const lower = text.toLowerCase()
  if (/\b(cria\s+issue|create\s+issue|nova\s+issue|abrir?\s+issue)\b/.test(lower)) return 'create_issue'
  if (/\b(commits?|histórico|history|changelog)\b/.test(lower)) return 'list_commits'
  if (/\b(ficheiro|file|conteúdo|content|ler\s+ficheiro|read\s+file)\b/.test(lower)) return 'get_file'
  if (/\b(issues?|problemas?|bugs?)\b/.test(lower)) return 'list_issues'
  return 'list_repos'
}

function extractRepo(text: string): string {
  const match = text.match(/\b(jarvis[-\w]*|betagent[-\w]*|[\w-]{3,30})\b/i)
  return match?.[1]?.toLowerCase() ?? 'jarvis-web'
}

function extractIssueParts(text: string): { title: string; body: string } {
  const cleaned = text
    .replace(/\b(cria\s+issue|create\s+issue|nova\s+issue)\b/gi, '')
    .replace(/^(jarvis[,.]?\s*)?/i, '')
    .trim()
  const split = cleaned.split(/\s*[:，]\s*/)
  return {
    title: split[0]?.trim().slice(0, 80) || cleaned.slice(0, 80),
    body: split.slice(1).join(': ').trim() || cleaned,
  }
}

interface GhRepo { name: string; full_name: string; private: boolean }
interface GhCommit { sha: string; commit: { message: string } }
interface GhIssue { number: number; title: string }
interface GhContent { name: string; content: string; encoding: string }
interface GhCreatedIssue { number: number; html_url: string }

export async function runGithub(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const op = detectOp(userText)
  let responseText = ''

  if (op === 'list_repos') {
    const res = await fetch(`${GITHUB_API}/user/repos?sort=updated&per_page=10`, { headers: getHeaders() })
    if (!res.ok) throw new Error(`GitHub API error: ${res.status}`)
    const repos = await res.json() as GhRepo[]
    responseText = `${repos.length} repo(s):\n${repos.map(r => `${r.private ? '🔒' : '📂'} ${r.full_name}`).join('\n')}`
  } else if (op === 'list_commits') {
    const repo = extractRepo(userText)
    const res = await fetch(`${GITHUB_API}/repos/${DEFAULT_OWNER}/${repo}/commits?per_page=10`, { headers: getHeaders() })
    if (!res.ok) throw new Error(`GitHub commits error: ${res.status} for ${repo}`)
    const commits = await res.json() as GhCommit[]
    responseText = `Last ${commits.length} commits in ${repo}:\n${commits.map(c => `• ${c.sha.slice(0, 7)} — ${c.commit.message.split('\n')[0]}`).join('\n')}`
  } else if (op === 'list_issues') {
    const repo = extractRepo(userText)
    const res = await fetch(`${GITHUB_API}/repos/${DEFAULT_OWNER}/${repo}/issues?state=open&per_page=10`, { headers: getHeaders() })
    if (!res.ok) throw new Error(`GitHub issues error: ${res.status}`)
    const issues = await res.json() as GhIssue[]
    responseText = issues.length > 0
      ? `${issues.length} open issue(s) in ${repo}:\n${issues.map(i => `#${i.number}: ${i.title}`).join('\n')}`
      : `No open issues in ${repo}.`
  } else if (op === 'create_issue') {
    const repo = extractRepo(userText)
    const { title, body } = extractIssueParts(userText)
    const res = await fetch(`${GITHUB_API}/repos/${DEFAULT_OWNER}/${repo}/issues`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ title, body }),
    })
    if (!res.ok) throw new Error(`GitHub create issue error: ${res.status}`)
    const issue = await res.json() as GhCreatedIssue
    responseText = `Issue #${issue.number} created in ${repo}: ${issue.html_url}`
  } else if (op === 'get_file') {
    const repo = extractRepo(userText)
    const fileMatch = userText.match(/\b(\S+\.\w{1,6})\b/)
    const filePath = fileMatch?.[1] ?? 'README.md'
    const res = await fetch(`${GITHUB_API}/repos/${DEFAULT_OWNER}/${repo}/contents/${filePath}`, { headers: getHeaders() })
    if (!res.ok) throw new Error(`File not found: ${filePath} in ${repo}`)
    const data = await res.json() as GhContent
    const decoded = Buffer.from(data.content, 'base64').toString('utf-8')
    responseText = `**${filePath}** in ${repo}:\n\n${decoded.slice(0, 2000)}`
  }

  return {
    text: responseText,
    model: 'mcp_github',
    // No model call happens here: 0 tokens (text length / 4 used to be logged as if it were).
    inputTokens: 0,
    outputTokens: 0,
    durationMs: Date.now() - start,
  }
}
