import { z } from 'zod'
import { getSonnetClient, parseClaudeJson } from '../sales/shared'
import { pipelineModel } from '../../modelConfig'
import { loadProfileContext } from '../profileContext'
import type { OpportunityRaw } from './tracker'

// Bloco 3 — Employment Drafter: builds the application package for
// inbound_employment opportunities. Deliberately its own file, NOT an
// extension of drafter.ts (freelance's proposal drafter) — a job application
// isn't a single message with a fixed scaffold, it's a package of 3 different
// artifacts (adapted CV summary, full cover letter, typical screening
// answers), submitted manually by Marcelo in the company's own ATS, not sent
// automatically anywhere. A handful of small constants below (SIGN_OFF,
// JARVIS_MENTION_PATTERN, BANNED_CLIENT_NAMES, BANNED_PHRASES) are
// deliberately duplicated from drafter.ts rather than imported from it — same
// reasoning drafter.ts itself gives for duplicating sales/drafter.ts's
// BANNED_CLIENT_NAMES: this file stays independent, per the brief.

export interface TypicalAnswer {
  question: string
  answer: string
}

export interface ApplicationPackage {
  cv_summary: string
  cover_letter: string
  typical_answers: TypicalAnswer[]
}

// 4, not 2: same reasoning as drafter.ts's own MAX_LLM_ATTEMPTS — hitting a minimum-length,
// non-generic bar is a softer, noisier target than a plain schema check, so a couple of extra
// attempts meaningfully improve the odds. Raised alongside adding the length/genericness floor
// below (code review flagged the original 2-attempt/schema-only validation as too thin for a
// document Marcelo submits, unedited, into a real company's ATS).
const MAX_LLM_ATTEMPTS = 4
const EMPLOYMENT_DRAFTER_MAX_OUTPUT_TOKENS = 3000

const SIGN_OFF = 'Marcelo Pereira\nmarcelopereira.space'

// ─── Deterministic answers (never call Claude for what the hard filter already knows) ────
//
// By the time an opportunity reaches MATCH, applyEmploymentHardFilters() has already rejected
// anything NOT_REMOTE, NON_EU_ONLY, or NO_WORK_AUTHORIZATION (hardFilters.ts) — so these 3
// answers are always the same fixed "yes, eligible" shape for every employment application
// that gets this far. Asking Claude to reconfirm what a hard filter already guarantees would
// just be an extra LLM call for a fact that can never come out differently.

const AVAILABILITY_QUESTION = 'What is your availability to start?'
const ELIGIBILITY_QUESTION = 'Are you eligible to work remotely from Portugal/the EU for this role?'
const WORK_AUTHORIZATION_QUESTION = 'Do you require visa or work-permit sponsorship?'
const WHY_ROLE_QUESTION = 'Why are you interested in this role?'

/** Own copy of drafter.ts's formatAvailability — same "no calendar input exists yet, so a real
 *  future date can't be derived automatically" reasoning, duplicated rather than imported
 *  since this file is deliberately independent of drafter.ts (see module docstring). */
function formatAvailability(availableFrom?: Date): string {
  if (!availableFrom || availableFrom.getTime() <= Date.now()) return 'immediately'
  return `from ${availableFrom.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
}

function buildDeterministicAnswers(availableFrom?: Date): TypicalAnswer[] {
  return [
    { question: AVAILABILITY_QUESTION, answer: `I'm available to start ${formatAvailability(availableFrom)}.` },
    {
      question: ELIGIBILITY_QUESTION,
      answer: "Yes — I'm based in Portugal, within the EU, and fully eligible to work this role remotely from here.",
    },
    {
      question: WORK_AUTHORIZATION_QUESTION,
      answer: 'No — as an EU/Portuguese citizen I require no visa or work-permit sponsorship of any kind for this role.',
    },
  ]
}

// ─── Claude Sonnet: cv_summary + cover_letter + why_this_role ─────────────────────────────

const ApplicationFieldsSchema = z.object({
  cv_summary: z.string().min(1),
  cover_letter: z.string().min(1),
  why_this_role: z.string().min(1),
})

type ApplicationFields = z.infer<typeof ApplicationFieldsSchema>

// Same regression drafter.ts hit against real Sonnet calls: given free-form fields, Claude can
// write in third person about "Jarvis" as though it were the applicant, or name a past client
// by name. Same defense-in-depth backstop, duplicated here rather than imported (see module
// docstring) since it's the same underlying LLM/prompt-framing risk, not something specific to
// the freelance drafter.
const JARVIS_MENTION_PATTERN = /\bjarvis\b/i
const BANNED_CLIENT_NAMES = ['Fixers Group', 'TZD', 'Match&Flow']
const BANNED_PHRASES = ['passionate', 'fast learner', 'quick learner']

// Length floors — the schema's z.string().min(1) alone lets through a degenerate one-word
// field ("x", "Thanks."), which a freelance proposal's word-count check would catch but
// nothing here did until this floor was added (code review finding: unlike a freelance
// pitch, this text goes straight into a real employer's ATS, unedited, so under-length
// output is a correctness bug, not just a quality nit). Values are loose floors, not the
// freelance drafter's tight [min,max] window — the prompt's own "2-4 frases"/"carta
// completa"/"2-3 frases" guidance already shapes length; this just rejects the degenerate case.
const MIN_CV_SUMMARY_WORDS = 20
const MIN_COVER_LETTER_WORDS = 100
const MIN_WHY_ROLE_WORDS = 12

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

// Same banned generic opener as drafter.ts's startsWithBannedOpener, adapted for the cover
// letter's mandatory "Dear Hiring Team," salutation line (per the prompt) — strips that line
// before checking, since drafter.ts's version anchors directly to the string start and this
// field never starts there.
function startsWithBannedOpener(coverLetter: string): boolean {
  const body = coverLetter.replace(/^dear[^\n]*\n+/i, '').trimStart()
  return /^i\s+am\s+writing\s+to\b/i.test(body)
}

function validateApplicationFields(fields: ApplicationFields): string | null {
  const fullText = `${fields.cv_summary}\n${fields.cover_letter}\n${fields.why_this_role}`

  const cvSummaryWords = countWords(fields.cv_summary)
  if (cvSummaryWords < MIN_CV_SUMMARY_WORDS) {
    return `cv_summary is only ${cvSummaryWords} words — too short to be a real, role-specific summary (min ${MIN_CV_SUMMARY_WORDS})`
  }
  const coverLetterWords = countWords(fields.cover_letter)
  if (coverLetterWords < MIN_COVER_LETTER_WORDS) {
    return `cover_letter is only ${coverLetterWords} words — too short to be a real cover letter (min ${MIN_COVER_LETTER_WORDS})`
  }
  const whyRoleWords = countWords(fields.why_this_role)
  if (whyRoleWords < MIN_WHY_ROLE_WORDS) {
    return `why_this_role is only ${whyRoleWords} words — too short/generic (min ${MIN_WHY_ROLE_WORDS})`
  }

  if (startsWithBannedOpener(fields.cover_letter)) {
    return 'cover_letter starts with the banned generic phrase "I am writing to..."'
  }

  if (JARVIS_MENTION_PATTERN.test(fullText)) {
    return 'Application mentions "Jarvis" (the internal system name) instead of writing as Marcelo in first person'
  }

  const namedClient = BANNED_CLIENT_NAMES.find(name => fullText.includes(name))
  if (namedClient) return `Application names a specific past client ("${namedClient}"), which is not allowed`

  const lowerText = fullText.toLowerCase()
  const bannedPhrase = BANNED_PHRASES.find(phrase => lowerText.includes(phrase.toLowerCase()))
  if (bannedPhrase) return `Application contains banned phrase "${bannedPhrase}"`

  return null
}

function buildEmploymentDrafterPrompt(
  opportunity: OpportunityRaw,
  profile: { cv: string; profile_md: string; target_roles: string; pivot_narrative: string }
): string {
  const jobData = {
    title: opportunity.title,
    description_excerpt: opportunity.description_raw.slice(0, 4000),
    location: opportunity.location,
    original_url: opportunity.original_url,
  }

  return `Estás a preparar, em nome de Marcelo Pereira, uma candidatura para a vaga de
emprego remoto abaixo. A tua tarefa é gerar 3 campos: um resumo de CV adaptado a esta vaga
específica, uma carta de apresentação completa, e a resposta à pergunta de triagem
"${WHY_ROLE_QUESTION}".

IMPORTANTE: escreve sempre na primeira pessoa, como o próprio Marcelo ("I've built...", "I can
bring..."). "Jarvis" é apenas o nome do sistema interno que gera este texto — NUNCA o menciones,
nem te refiras a ele como se fosse a entidade candidata. É sempre "eu, Marcelo" a candidatar-me,
nunca uma ferramenta/agente/IA.

Regras por campo:
- cv_summary (2-4 frases): um resumo do perfil de Marcelo reformulado para esta vaga
  específica — destaca as skills/experiências do CV mais relevantes para o role e a
  senioridade pedidos, não um resumo genérico que serviria para qualquer vaga.
- cover_letter (carta completa, saudação a "Hiring Team," incluída, sem assinatura — a
  assinatura é adicionada depois, fora deste prompt): liga a experiência e a narrativa de
  pivot de Marcelo (hospitality → builder técnico) às responsabilidades concretas da vaga.
  Não menciones nomes de clientes anteriores.
- why_this_role (2-3 frases): porque é que esta vaga/empresa em concreto interessa a
  Marcelo, usando a narrativa de pivot como base — não uma resposta genérica.

Nunca uses: "passionate", "fast learner", "quick learner", ou qualquer buzzword genérico de
candidatura.

Perfil do candidato:
${profile.profile_md}

CV:
${profile.cv}

Roles-alvo:
${profile.target_roles}

Narrativa de pivot:
${profile.pivot_narrative}

Dados da vaga:
${JSON.stringify(jobData, null, 2)}

Regra de língua: todos os campos têm de ser escritos em inglês (English).

Devolve APENAS um objeto JSON válido com esta estrutura exata — sem texto adicional, sem
markdown fences:
{
  "cv_summary": string,
  "cover_letter": string,
  "why_this_role": string
}`
}

async function callEmploymentDrafterLLM(opportunity: OpportunityRaw): Promise<ApplicationFields> {
  const client = getSonnetClient('employment_drafter')
  // Read once and cached (profileContext), not a query per opportunity; throws when a
  // required profile document is missing rather than drafting without the profile.
  const profile = await loadProfileContext()
  const prompt = buildEmploymentDrafterPrompt(opportunity, profile)

  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_LLM_ATTEMPTS; attempt++) {
    const response = await client.chat.completions.create({
      model: pipelineModel('employment_drafter'),
      max_tokens: EMPLOYMENT_DRAFTER_MAX_OUTPUT_TOKENS,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = response.choices[0]?.message.content ?? ''

    try {
      const fields = ApplicationFieldsSchema.parse(parseClaudeJson(text))
      const violation = validateApplicationFields(fields)
      if (violation) throw new Error(violation)
      return fields
    } catch (err) {
      lastError = err
      console.warn(
        `[Marketing] Employment drafter LLM output invalid (attempt ${attempt}/${MAX_LLM_ATTEMPTS}):`,
        err instanceof Error ? err.message : err
      )
    }
  }

  throw new Error(
    `Employment drafter LLM returned invalid output after ${MAX_LLM_ATTEMPTS} attempts: ${
      lastError instanceof Error ? lastError.message : lastError
    }`
  )
}

// ─── Public entry point ───────────────────────────────────────────────────

/**
 * Generates the full application package for a matched inbound_employment opportunity:
 * an adapted CV summary and cover letter (both Claude, grounded in cv+profile_md+
 * target_roles+pivot_narrative and the job's title/description_raw), plus 4 typical
 * screening answers — 3 deterministic (availability, PT/EU eligibility, work
 * authorization; never re-asked of Claude since applyEmploymentHardFilters() already
 * guarantees them for anything that reached MATCH) and 1 Claude-generated ("why this
 * role", using pivot_narrative + the job description).
 */
export async function generateApplicationPackage(
  opportunity: OpportunityRaw,
  options: { availableFrom?: Date } = {}
): Promise<ApplicationPackage> {
  const fields = await callEmploymentDrafterLLM(opportunity)

  return {
    cv_summary: fields.cv_summary,
    cover_letter: `${fields.cover_letter}\n\n${SIGN_OFF}`,
    typical_answers: [...buildDeterministicAnswers(options.availableFrom), { question: WHY_ROLE_QUESTION, answer: fields.why_this_role }],
  }
}
