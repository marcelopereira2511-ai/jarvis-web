import { z } from 'zod'
import { getSonnetClient, parseClaudeJson } from '../sales/shared'
import { pipelineModel } from '../../modelConfig'
import type { OpportunityRaw } from './tracker'

// M3-A4 — Drafter: platform-specific proposal templates. Remotive's template
// is implemented fully this session; LinkedIn's is a deliberate stub (real
// implementation is M3-A7). Follows Agent 2's drafter.ts pattern: Claude only
// ever fills a handful of discrete text fields, the surrounding template
// structure (greeting, CTA, sign-off, and here also the availability
// sentence) is fixed in code and never generated.
//
// Rate is deliberately NOT part of this module (post-M3-A4 revision): it's
// negotiated directly by Marcelo, off-platform, only once a lead is
// confirmed — never computed here and never mentioned in the generated
// message. An earlier version of this file did compute and insert a
// suggested rate; removed per that revision, not an oversight.

export interface ProposalDraft {
  draft: string
}

// 4, not the 2 used elsewhere (matcher.ts, sales/qualifier.ts, sales/drafter.ts)
// — those retry on a structural/schema failure, which either resolves quickly
// or won't resolve at all; hitting an exact word-count window is a softer,
// noisier target where an extra attempt or two meaningfully improves the odds
// (confirmed empirically: real Sonnet calls against real Remotive jobs landed
// short — ~270-280 words — on more than one attempt before succeeding).
const MAX_LLM_ATTEMPTS = 4
const DRAFTER_MAX_OUTPUT_TOKENS = 2000
const MIN_WORDS = 300
const MAX_WORDS = 400

const CTA_LINE = 'Happy to jump on a quick call this week.'
const SIGN_OFF = 'Marcelo Pereira\nmarcelopereira.space'

// Reused directly from sales/drafter.ts's BANNED_CLIENT_NAMES (same list, same
// reasoning — never name a specific past client in generated copy). 'Match&Flow'
// is added here because it's this session's own named analog project
// (mentioned alongside TZD in the brief for when to use SOCIAL_PROOF_LINE
// below) — the fixed line itself never names either project, so this check is
// defense-in-depth against Claude ad-libbing a name into its own free-form
// fields, not an expected normal occurrence.
const BANNED_CLIENT_NAMES = ['Fixers Group', 'TZD', 'Match&Flow']

const BANNED_PHRASES = ['passionate', 'fast learner', 'quick learner']

// Fixed text, not left to the LLM to paraphrase — same rationale as sales'
// SOCIAL_PROOF_LINE: it can't drift into naming the actual client this way.
// Appended in code (assembleDraft) only when isAnalogousProject() matches,
// never generated or decided by Claude.
const SOCIAL_PROOF_LINE =
  "I'm currently building a staffing and dispatch platform for a Dutch education company — a React + Supabase system that replaces a fully manual teacher scheduling and matching process with automated coordination."

const ANALOGOUS_PROJECT_PATTERN =
  /\b(staffing|dispatch(ing)?|scheduling|shift[- ]planning|matching (engine|platform|system|algorithm)|roster(ing)?|workforce coordination)\b/i

function isAnalogousProject(title: string, description: string): boolean {
  return ANALOGOUS_PROJECT_PATTERN.test(`${title}\n${description}`)
}

// ─── Availability (deterministic — never left to Claude) ─────────────────────

/**
 * No calendar/scheduling input exists anywhere in the system yet, so a real
 * future start date can't be derived automatically — `availableFrom` is an
 * explicit opt-in override for when that's known out-of-band; omitted, this
 * always resolves to "immediately", which is unambiguous by construction and
 * so can never be "as soon as possible" or vague.
 */
function formatAvailability(availableFrom?: Date): string {
  if (!availableFrom || availableFrom.getTime() <= Date.now()) return 'immediately'
  return `from ${availableFrom.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
}

// ─── Claude Sonnet: Remotive template ─────────────────────────────────────────

const DraftFieldsSchema = z.object({
  opening: z.string().min(1),
  evidence: z.string().min(1),
  value_proposition: z.string().min(1),
})

type DraftFields = z.infer<typeof DraftFieldsSchema>

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/**
 * Assembles the final message from Claude's 3 filled-in fields plus the fixed
 * scaffold (greeting, social proof when applicable, availability sentence,
 * CTA, sign-off). This is the one place the template's structure is defined —
 * the prompt below only ever asks Claude for the 3 DraftFields. No rate is
 * mentioned anywhere in this scaffold — see the module-level note on why.
 * [FIRST_NAME] is always "there": none of OpportunityRaw's current sources
 * (Remotive included) carry a contact-person name, only a company name —
 * using the company name in its place would read as an addressing error
 * ("Hi Acme Corp,"), not a personalization.
 */
function assembleDraft(fields: DraftFields, opportunity: OpportunityRaw, availableFrom?: Date): string {
  const evidenceBlock = isAnalogousProject(opportunity.title, opportunity.description_raw)
    ? `${fields.evidence}\n\n${SOCIAL_PROOF_LINE}`
    : fields.evidence

  return [
    'Hi there,',
    '',
    fields.opening,
    '',
    evidenceBlock,
    '',
    fields.value_proposition,
    '',
    `I'm available to start ${formatAvailability(availableFrom)}.`,
    '',
    CTA_LINE,
    '',
    SIGN_OFF,
  ].join('\n')
}

/** Word budget for Claude's own 3 fields — the total 300-400 word target minus
 *  whatever the fixed scaffold (greeting/social proof/availability sentence/
 *  CTA/sign-off) already costs, computed against this specific opportunity so
 *  the guidance in the prompt matches what actually gets assembled (social
 *  proof included or not, etc).
 *
 *  The communicated range is deliberately biased toward the upper half of the
 *  true remaining budget: a plain "aim for X-Y words" instruction reliably
 *  undershoots in practice (confirmed against real Sonnet calls on real
 *  Remotive jobs — consistently landing ~270-280 words against a true target
 *  in the 236-336 range). This is guidance only; the real, authoritative check
 *  is validateDraft()'s full 300-400 total against the actual assembled draft. */
function ownFieldsWordBudget(opportunity: OpportunityRaw, availableFrom?: Date): { min: number; max: number } {
  const skeleton = assembleDraft({ opening: '', evidence: '', value_proposition: '' }, opportunity, availableFrom)
  const fixedWords = countWords(skeleton)
  const trueMin = Math.max(0, MIN_WORDS - fixedWords)
  const trueMax = Math.max(0, MAX_WORDS - fixedWords)
  return { min: Math.round(trueMin + (trueMax - trueMin) * 0.5), max: trueMax }
}

/**
 * M3-A5 addition (approver.ts's regenerate path): when a human requests a
 * change to an already-generated draft ("Jarvis, edita: ..."), that
 * instruction is surfaced here as extra guidance on top of the normal
 * template rules — it can shape wording/tone/emphasis within the 5-part
 * structure, but never overrides the structure itself, the word count, or
 * any of the mechanical backstops below (JARVIS_MENTION_PATTERN,
 * RATE_MENTION_PATTERN, BANNED_PHRASES, BANNED_CLIENT_NAMES all still apply
 * regardless of what the instruction asks for — e.g. an instruction asking
 * to add a rate is honored on every other point except the rate itself,
 * which the backstop still strips out by rejecting/retrying).
 */
function buildInstructionBlock(instruction?: string): string {
  if (!instruction) return ''
  return `\nO utilizador pediu o seguinte ajuste ao rascunho anterior: "${instruction}". Aplica
este ajuste mantendo a estrutura obrigatória de 5 partes e o tom do template —
o ajuste molda o CONTEÚDO dos teus 3 campos, nunca a estrutura, o limite de
palavras, nem nenhuma das regras acima (nomeadamente: nunca menciones rate/
preço/budget, mesmo que o ajuste peça isso explicitamente — essa parte do
pedido é ignorada).\n`
}

function buildRemotiveDrafterPrompt(
  opportunity: OpportunityRaw,
  wordBudget: { min: number; max: number },
  instruction?: string
): string {
  const jobData = {
    title: opportunity.title,
    description_excerpt: opportunity.description_raw.slice(0, 4000),
    budget: opportunity.budget,
    client: opportunity.client,
    location: opportunity.location,
    original_url: opportunity.original_url,
  }

  return `Estás a escrever, em nome de Marcelo Pereira (freelancer full-stack
AI automation — n8n, Supabase, React/TypeScript, integrações LLM/AI agent),
3 campos de uma proposta para a oportunidade abaixo (fonte: Remotive). A
estrutura da mensagem é fixa (saudação, CTA e assinatura já estão definidos
fora deste prompt) — a tua única tarefa é preencher os 3 campos pedidos.

IMPORTANTE: escreve sempre na primeira pessoa, como o próprio Marcelo ("I've
built...", "I can have..."). "Jarvis" é apenas o nome do sistema interno que
gera este texto — NUNCA o menciones nos campos, nem te refiras a ele como se
fosse a entidade que faz o trabalho ou que tem experiência. É sempre "eu,
Marcelo" a apresentar-me para este projecto, nunca uma ferramenta/agente/IA.

Regras por campo:
- opening (1-2 frases): abertura ESPECÍFICA a este projecto — tem de
  referenciar um requisito concreto do post (uma tecnologia, um objetivo, uma
  restrição mencionada). NUNCA comeces com "I am writing to..." ou qualquer
  abertura genérica que serviria para qualquer job.
- evidence (1-2 frases): liga a skill mais relevante do freelancer à
  necessidade concreta do cliente. Não menciones nomes de clientes anteriores
  — nenhuma prova social vai aqui, essa parte é adicionada depois, fora deste
  prompt.
- value_proposition (1-3 frases): o que entregas + timeline realista, no
  estilo "I can have [DELIVERABLE] ready within [X] weeks, with [OUTCOME]".

NUNCA menciones rate, preço, budget ou qualquer valor monetário em nenhum dos
3 campos — nem um número aproximado, nem "competitive rate", nem nada
equivalente. O rate é negociado à parte, directamente pelo Marcelo, só depois
de haver um lead confirmado; não faz parte desta mensagem de todo.

Nunca uses: "passionate", "fast learner", "quick learner", ou qualquer
buzzword genérico de candidatura.

É OBRIGATÓRIO que as tuas 3 secções combinadas somem pelo menos ${wordBudget.min}
palavras (até ${wordBudget.max}) — não menos. Textos curtos e genéricos são o
erro mais comum aqui; conta as palavras antes de responderes. Se estiveres
perto do limite inferior, acrescenta mais detalhe CONCRETO (nunca padding
vago) — em value_proposition, decompõe o plano em passos/marcos concretos e
menciona tecnologias específicas; em evidence, acrescenta um segundo exemplo
concreto de experiência relevante. (O resto da mensagem — saudação, CTA,
assinatura — já está fixo fora do que escreves.)

A disponibilidade já foi decidida fora deste prompt — não a menciones nos
teus 3 campos, já aparece numa frase fixa depois do value_proposition.
${buildInstructionBlock(instruction)}
Dados da oportunidade:
${JSON.stringify(jobData, null, 2)}

Regra de língua: todos os campos têm de ser escritos em inglês (English).

Devolve APENAS um objeto JSON válido com esta estrutura exata — sem texto
adicional, sem markdown fences:
{
  "opening": string,
  "evidence": string,
  "value_proposition": string
}`
}

// Caught by testing this drafter against real Sonnet calls (not something the
// brief anticipated): given free-form fields and a prompt that opens with
// "és o agente do Jarvis", Claude repeatedly wrote in third person about
// "Jarvis" as though it were the freelancer being pitched ("Jarvis has
// developed...") — nonsensical in a letter signed "Marcelo Pereira". The
// prompt now explicitly says "Jarvis" is only the internal system name and to
// always write as Marcelo in first person; this check is the mechanical
// backstop in case that framing doesn't fully take on some future model/prompt
// variant, same defense-in-depth role as the banned-client-name check below.
const JARVIS_MENTION_PATTERN = /\bjarvis\b/i

// Mechanical backstop for the "never mention rate" prompt rule above — catches
// a currency symbol/code next to a number (€4,000, $50, USD 4000, 4000 EUR),
// a bare "/hour" or "/hr" rate marker, "budget", or an explicit "my rate"/
// "hourly rate" phrase. Deliberately does NOT ban the bare word "rate" alone —
// a freelance proposal can legitimately say "delivery rate" or "success rate"
// with no monetary meaning at all, and banning it would just cause needless
// retries on those. Checked against the whole assembled draft, same as the
// Jarvis check, since either is a real defect wherever it appears, not just
// in Claude's raw fields.
const RATE_MENTION_PATTERN =
  /[€$£]\s?\d|\b\d[\d,.]*\s?(EUR|USD|GBP)\b|\/\s?(hour|hr)\b|\bbudget\b|\b(my|hourly|your)\s+rate\b/i

function startsWithBannedOpener(text: string): boolean {
  return /^\s*i\s+am\s+writing\s+to\b/i.test(text)
}

/** Validates the fully assembled draft against every mechanical rule from the
 *  brief — word count, banned phrases, banned client names, banned opener,
 *  no rate/price mention — returning a reason string on failure or null when
 *  it passes. Checked against the real assembled text, not just Claude's raw
 *  JSON fields, since e.g. the word count only makes sense against the whole
 *  message. */
function validateDraft(fullText: string, fields: DraftFields): string | null {
  const wordCount = countWords(fullText)
  if (wordCount < MIN_WORDS || wordCount > MAX_WORDS) {
    return `Draft is ${wordCount} words, outside the required ${MIN_WORDS}-${MAX_WORDS} range`
  }

  if (startsWithBannedOpener(fields.opening)) {
    return 'Opening starts with the banned generic phrase "I am writing to..."'
  }

  if (JARVIS_MENTION_PATTERN.test(fullText)) {
    return 'Draft mentions "Jarvis" (the internal system name) instead of writing as Marcelo in first person'
  }

  if (RATE_MENTION_PATTERN.test(fullText)) {
    return 'Draft mentions a rate/price/budget figure — rate is negotiated separately and must never appear in this message'
  }

  const lowerText = fullText.toLowerCase()
  const bannedPhrase = BANNED_PHRASES.find(phrase => lowerText.includes(phrase.toLowerCase()))
  if (bannedPhrase) return `Draft contains banned phrase "${bannedPhrase}"`

  const namedClient = BANNED_CLIENT_NAMES.find(name => fullText.includes(name))
  if (namedClient) return `Draft names a specific past client ("${namedClient}"), which is not allowed`

  return null
}

async function callRemotiveDrafterLLM(opportunity: OpportunityRaw, availableFrom?: Date, instruction?: string): Promise<string> {
  const client = getSonnetClient('drafter_marketing')
  const wordBudget = ownFieldsWordBudget(opportunity, availableFrom)
  const prompt = buildRemotiveDrafterPrompt(opportunity, wordBudget, instruction)

  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_LLM_ATTEMPTS; attempt++) {
    const response = await client.chat.completions.create({
      model: pipelineModel('drafter_marketing'),
      // Without a cap OpenRouter reserves the model's whole output budget (~64k tokens, about
      // $1) per request and rejects it when the balance is below that. The JSON answer is small.
      max_tokens: DRAFTER_MAX_OUTPUT_TOKENS,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = response.choices[0]?.message.content ?? ''

    try {
      const fields = DraftFieldsSchema.parse(parseClaudeJson(text))
      const fullText = assembleDraft(fields, opportunity, availableFrom)
      const violation = validateDraft(fullText, fields)
      if (violation) throw new Error(violation)
      return fullText
    } catch (err) {
      lastError = err
      console.warn(
        `[Marketing] Drafter LLM output invalid (attempt ${attempt}/${MAX_LLM_ATTEMPTS}):`,
        err instanceof Error ? err.message : err
      )
    }
  }

  throw new Error(
    `Drafter LLM returned invalid output after ${MAX_LLM_ATTEMPTS} attempts: ${
      lastError instanceof Error ? lastError.message : lastError
    }`
  )
}

// ─── Public entry point ───────────────────────────────────────────────────────

const LINKEDIN_PLACEHOLDER = '[LinkedIn template pendente — M3-A7]'

/**
 * Generates a proposal draft for a scored opportunity. Remotive (and anything
 * else that isn't specifically 'linkedin' — 'manual'-sourced entries included,
 * since there's no distinct template requirement for those yet) uses the full
 * template implemented this session; 'linkedin' returns a clear placeholder
 * instead of attempting real generation — expected behavior per the brief
 * (M3-A7's job), not a failure. No rate is computed or returned by either
 * path — see the module-level note.
 *
 * `options.instruction` (added for M3-A5's approver.regenerate path) carries
 * a human's requested edit to an already-generated draft — see
 * buildInstructionBlock's docstring for exactly how much latitude it has
 * (content/tone within the template, never the structure, word count, or any
 * mechanical backstop below it).
 */
export async function generateProposal(
  opportunity: OpportunityRaw,
  options: { availableFrom?: Date; instruction?: string } = {}
): Promise<ProposalDraft> {
  if (opportunity.platform === 'linkedin') {
    return { draft: LINKEDIN_PLACEHOLDER }
  }

  const draft = await callRemotiveDrafterLLM(opportunity, options.availableFrom, options.instruction)
  return { draft }
}
