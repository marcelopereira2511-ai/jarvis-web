import { getSonnetClient, parseClaudeJson } from '../sales/shared'
import { pipelineModel } from '../../modelConfig'
import { loadProfileContext, type ProfileContext } from '../profileContext'
import type { OpportunityRaw, MatchOutcome, MatchPriority } from './tracker'
import type { OpportunityType } from '../opportunityType'
import { applyFreelanceHardFilters, applyEmploymentHardFilters, type HardFilterCode } from './hardFilters'
import { classifyOpportunityType } from './classifier'
import {
  MAX_EVIDENCE_WORDS,
  MAX_MISSING_MANDATORY_ITEMS,
  missingMandatoryCapFor,
  parseMissingMandatory,
  readMatcherFlags,
  type MatcherFlags,
  type MissingMandatoryItem,
  type RejectedMissingMandatory,
} from './matcherFlags'
import {
  LOW_THRESHOLD,
  MISSING_MANDATORY_CAP_FLAG,
  REVIEW_BAND_MIN,
  SCORE_IN_REVIEW_BAND_FLAG,
  TYPE_UNCERTAIN_FLAG,
  deriveOutcome,
  isInReviewBand,
  matchPriorityFor,
} from './scoring'

export { matchPriorityFor, MISSING_MANDATORY_CAP_FLAG, SCORE_IN_REVIEW_BAND_FLAG, TYPE_UNCERTAIN_FLAG }
import {
  getRubric,
  buildScoreBreakdownSchema,
  renderRubricPromptSection,
  renderScoreBreakdownJsonShape,
  type Rubric,
} from './rubrics'

export type { HardFilterCode } from './hardFilters'

// Bloco 2 — matcher rewritten as a dispatcher: classify() decides
// opportunity_type first (free, no LLM call — signals are employment_hint /
// text markers / budget shape / platform prior, see classifier.ts), then the
// matching hard-filter branch runs (also free), and only then, if not
// rejected, is Sonnet ever called — with the rubric (rubrics.ts) and prompt
// framing that match the decided type. Freelance's own scoring behavior
// (dimensions, weights, keyword bump, thresholds) is UNCHANGED from the
// pre-Bloco-2 matcher; this file only adds the employment branch alongside
// it and the dispatch logic connecting classify → hard filter → score.

// ─── Keyword bump (freelance-only, deterministic, before Sonnet is called) ─

export interface KeywordBump {
  keywords_matched: string[]
  points_added: number
}

const BUMP_POINTS_PER_KEYWORD = 2
const MAX_BUMP_KEYWORDS_COUNTED = 3

// Exactly the 5 keywords from the original brief — "tax" and "jest" are NOT
// in this list and must never be added to it (confirmed noise from real
// Remotive data). This bump is calibrated specifically for freelance/contract
// signal words and is never applied to employment scoring.
const BUMP_KEYWORD_PATTERNS: { keyword: string; pattern: RegExp }[] = [
  { keyword: 'n8n', pattern: /\bn8n\b/i },
  { keyword: 'ai automation', pattern: /\bai automation\b/i },
  { keyword: 'ai engineer', pattern: /\bai engineer\b/i },
  { keyword: 'eu ai act', pattern: /\beu ai act\b/i },
  { keyword: 'claude', pattern: /\bclaude\b/i },
]

/** Bonus toward Fit Técnico — a pure bonus, never a filter. Only meaningful
 *  for the freelance rubric's technical_fit dimension. */
export function computeKeywordBump(opportunity: Pick<OpportunityRaw, 'title' | 'description_raw'>): KeywordBump {
  const text = `${opportunity.title}\n${opportunity.description_raw}`
  const matched = BUMP_KEYWORD_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ keyword }) => keyword)
  const counted = matched.slice(0, MAX_BUMP_KEYWORDS_COUNTED)
  return { keywords_matched: counted, points_added: counted.length * BUMP_POINTS_PER_KEYWORD }
}

const NO_BUMP: KeywordBump = { keywords_matched: [], points_added: 0 }

// ─── Claude Sonnet scoring ─────────────────────────────────────────────────

export interface MatchResult {
  status: MatchOutcome
  score: number | null
  priority: MatchPriority | null
  hard_filter_triggered: HardFilterCode | null
  /** Generic per-dimension breakdown — 4 keys for freelance, 5 for
   *  employment (see rubrics.ts). Null when hard-filtered (never scored). */
  score_breakdown: Record<string, number> | null
  match_summary: string
  fit_rationale: string | null
  red_flags: string[]
  keyword_bump: KeywordBump
  /** Mandatory requirements the candidate clearly does not meet, each with the description's own
   *  words that make it mandatory. Always [] unless MATCHER_MISSING_MANDATORY_PROMPT is on;
   *  informational unless the cap flag is on too. Items without a valid quote are dropped. */
  missing_mandatory?: MissingMandatoryItem[]
  /** How many items the model listed that failed validation (see parseMissingMandatory). */
  missing_mandatory_rejected?: number
  /** The rejected items as the model returned them, with the reason (for the offline harness). */
  missing_mandatory_rejected_items?: RejectedMissingMandatory[]
  /** Set only when the cap lowered the score: the score before the cap. */
  score_before_cap?: number
  /** Decided by classify() before hard filtering ever runs — persisted onto
   *  the row regardless of outcome (hard-filtered, rejected, or matched). */
  opportunity_type: OpportunityType
}

const DESCRIPTION_EXCERPT_CHARS = 4000
const MAX_LLM_ATTEMPTS = 2
const MATCHER_MAX_OUTPUT_TOKENS = 2000



function buildMatcherPrompt(
  opportunity: OpportunityRaw,
  rubric: Rubric,
  maxOverrides: Record<string, number>,
  profile: ProfileContext,
  type: OpportunityType,
  keywordBump: KeywordBump,
  flags: MatcherFlags
): string {
  const jobData = {
    title: opportunity.title,
    description_excerpt: opportunity.description_raw.slice(0, DESCRIPTION_EXCERPT_CHARS),
    budget: opportunity.budget,
    remote: opportunity.remote,
    location: opportunity.location,
    client: opportunity.client,
    posted_at: opportunity.posted_at ? opportunity.posted_at.toISOString() : null,
    platform: opportunity.platform,
  }

  const framing =
    type === 'inbound_employment'
      ? 'Avalia a seguinte VAGA DE EMPREGO REMOTO (candidatura, não proposta freelance) para o candidato descrito abaixo.'
      : 'Avalia a seguinte oportunidade freelance/contrato para o freelancer descrito abaixo.'

  const bumpNote =
    type === 'inbound_freelance' && keywordBump.points_added > 0
      ? ` Um bump de keywords determinístico de +${keywordBump.points_added} pontos (keywords encontradas: ${keywordBump.keywords_matched.join(', ')}) já foi decidido e será somado depois, fora deste prompt — NÃO é da tua responsabilidade decidir se conta ou não. Devolve apenas a tua própria avaliação de stack/complexidade dentro do intervalo indicado.`
      : ''

  // Shadow-mode experiment (matcherFlags.ts): only present when the prompt flag is on, so the
  // default prompt is byte-for-byte what it was before.
  const missingMandatorySection = flags.missingMandatoryPrompt
    ? `

Requisitos obrigatórios: identifica os requisitos que a oportunidade declara como OBRIGATÓRIOS e que o candidato claramente NÃO cumpre segundo o perfil e o CV. Só conta um requisito se a descrição o marcar como obrigatório com palavras como "required", "must have", "must", "mandatory", "essential" ou "X+ years ... required", OU se estiver listado numa secção de requisitos ("Requirements:", "Must have", "What you'll need", "Qualifications", "Required"); NUNCA contam "preferred", "nice to have", "a plus", "bonus", "ideally" ou "desirable", nem itens listados numa secção "Nice to have", "Preferred" ou "Bonus". Para cada requisito devolve "requirement" (frase curta em inglês) e "evidence": a linha ou frase EXATA da descrição que o torna obrigatório (para um item numa lista de requisitos, o próprio item), copiada literalmente, com no máximo ${MAX_EVIDENCE_WORDS} palavras. Se não houver uma frase literal que o marque como obrigatório ou o liste numa secção de requisitos, não incluas o requisito. Máximo ${MAX_MISSING_MANDATORY_ITEMS} requisitos; usa [] se não houver nenhum. Este campo é informativo: não alteres as pontuações da rubrica por causa dele.`
    : ''
  const missingMandatoryShape = flags.missingMandatoryPrompt ? `,\n  "missing_mandatory": [{ "requirement": string, "evidence": string }]` : ''

  return `És o agente de matching de oportunidades do Jarvis (Lead Pipeline — Marketing).
${framing} O perfil, o CV, os roles-alvo e o que ele aceita e cobra vêm dos
documentos de perfil — usa-os para julgar o encaixe.

Perfil do freelancer:
${profile.profile_md}

CV:
${profile.cv}

Roles-alvo:
${profile.target_roles}

O que aceita e como cobra:
${profile.offer_preferences}

Rubrica de scoring (0-${rubric.totalMax} total):
${renderRubricPromptSection(rubric, maxOverrides)}
${bumpNote}${missingMandatorySection}

Dados da oportunidade:
${JSON.stringify(jobData, null, 2)}

Regra de língua: "match_summary" e "fit_rationale" têm de ser escritos em
inglês (English) — nunca em português — independentemente da língua deste
prompt. Os restantes campos seguem o schema normal (números, arrays).

Devolve APENAS um objeto JSON válido com esta estrutura exata — sem texto
adicional, sem markdown fences:
{
  "score_breakdown": {
${renderScoreBreakdownJsonShape(rubric, maxOverrides)}
  },
  "match_summary": string,
  "fit_rationale": string | null,
  "red_flags": string[]${missingMandatoryShape}
}`
}

interface ClaudeMatchOutput {
  score_breakdown: Record<string, number>
  match_summary: string
  fit_rationale: string | null
  red_flags: string[]
  missing_mandatory: MissingMandatoryItem[]
  missing_mandatory_rejected: number
  missing_mandatory_rejected_items: RejectedMissingMandatory[]
}

/** The missing-mandatory fields of the answer; empty (and the raw field ignored) unless the prompt flag is on. */
function missingMandatoryFrom(
  raw: unknown,
  opportunity: OpportunityRaw,
  flags: MatcherFlags
): { missing_mandatory: MissingMandatoryItem[]; missing_mandatory_rejected: number; missing_mandatory_rejected_items: RejectedMissingMandatory[] } {
  if (!flags.missingMandatoryPrompt) return { missing_mandatory: [], missing_mandatory_rejected: 0, missing_mandatory_rejected_items: [] }
  // Validated against the same excerpt the model was shown.
  const parsed = parseMissingMandatory(raw, opportunity.description_raw.slice(0, DESCRIPTION_EXCERPT_CHARS))
  return { missing_mandatory: parsed.items, missing_mandatory_rejected: parsed.rejected, missing_mandatory_rejected_items: parsed.rejectedItems }
}

async function callMatcherLLM(
  opportunity: OpportunityRaw,
  rubric: Rubric,
  maxOverrides: Record<string, number>,
  type: OpportunityType,
  keywordBump: KeywordBump,
  flags: MatcherFlags
): Promise<ClaudeMatchOutput> {
  const client = getSonnetClient('matcher')
  // Read once and cached (profileContext), not a query per opportunity; throws when a
  // required profile document is missing rather than matching without the profile.
  const profile = await loadProfileContext()
  const prompt = buildMatcherPrompt(opportunity, rubric, maxOverrides, profile, type, keywordBump, flags)

  const baseSchema = buildScoreBreakdownSchema(rubric, maxOverrides)

  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_LLM_ATTEMPTS; attempt++) {
    const response = await client.chat.completions.create({
      model: pipelineModel('matcher'),
      // Without a cap OpenRouter reserves the model's whole output budget (~64k tokens,
      // about $1) per request and rejects it when the balance is below that.
      max_tokens: MATCHER_MAX_OUTPUT_TOKENS,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = response.choices[0]?.message.content ?? ''

    try {
      const parsed = parseClaudeJson(text) as {
        score_breakdown: unknown
        match_summary: unknown
        fit_rationale: unknown
        red_flags: unknown
        missing_mandatory?: unknown
      }
      const score_breakdown = baseSchema.parse(parsed.score_breakdown)
      if (typeof parsed.match_summary !== 'string' || parsed.match_summary.length === 0) {
        throw new Error('match_summary missing or empty')
      }
      if (!Array.isArray(parsed.red_flags)) throw new Error('red_flags missing or not an array')
      return {
        score_breakdown,
        match_summary: parsed.match_summary,
        fit_rationale: typeof parsed.fit_rationale === 'string' ? parsed.fit_rationale : null,
        red_flags: parsed.red_flags as string[],
        ...missingMandatoryFrom(parsed.missing_mandatory, opportunity, flags),
      }
    } catch (err) {
      lastError = err
      console.warn(
        `[Marketing] Matcher LLM output invalid (attempt ${attempt}/${MAX_LLM_ATTEMPTS}):`,
        err instanceof Error ? err.message : err
      )
    }
  }

  throw new Error(
    `Matcher LLM returned invalid output after ${MAX_LLM_ATTEMPTS} attempts: ${
      lastError instanceof Error ? lastError.message : lastError
    }`
  )
}

// ─── Public entry point ───────────────────────────────────────────────────

function hardFilterResult(code: HardFilterCode, type: OpportunityType): MatchResult {
  return {
    status: 'REJECTED',
    score: null,
    priority: null,
    hard_filter_triggered: code,
    score_breakdown: null,
    match_summary: `Hard filter ${code} triggered — rejected before scoring (Sonnet not called).`,
    fit_rationale: null,
    red_flags: [],
    keyword_bump: NO_BUMP, // never computed — hard filters short-circuit before scoring
    opportunity_type: type,
  }
}

/** uncertain: whether the type itself is a guess (classifier's heuristic cascade) rather than
 *  decisive (employment_hint, or a human's explicit choice on promote). reviewNote: extra text
 *  folded into a REVIEW match_summary — the classifier's reason, or null for a forced re-score
 *  (a human already decided the type; there's nothing about it left to explain). */
interface ScoringContext {
  uncertain: boolean
  reviewNote: string | null
}

function buildMatchSummary(claudeSummary: string, status: MatchOutcome, score: number, ctx: ScoringContext, capNote: string | null): string {
  if (status === 'REJECTED') return `Score ${score} — below match threshold (${LOW_THRESHOLD}), archived.`
  if (status !== 'REVIEW') return claudeSummary
  const notes = [
    ...(isInReviewBand(score) ? [`score ${score} in review band (${REVIEW_BAND_MIN}-${LOW_THRESHOLD - 1})`] : []),
    ...(capNote ? [capNote] : []),
    ...(ctx.reviewNote ? [ctx.reviewNote] : []),
  ]
  return `${claudeSummary} [${notes.join('; ')}]`
}

function buildRedFlags(claudeFlags: string[], score: number, ctx: ScoringContext, capped: boolean): string[] {
  return [
    ...claudeFlags,
    ...(capped ? [MISSING_MANDATORY_CAP_FLAG] : []),
    ...(isInReviewBand(score) ? [SCORE_IN_REVIEW_BAND_FLAG] : []),
    ...(ctx.uncertain ? [TYPE_UNCERTAIN_FLAG] : []),
  ]
}

/**
 * Shared scoring path once a type has been decided (by classify(), or by a human forcing one
 * on promote): the matching hard-filter branch (free, no LLM call on a trigger), then — for
 * freelance only — the deterministic keyword bump, then Claude Sonnet for the rest of the
 * rubric. Below the match threshold, inside the review band, or uncertain, Claude's own
 * match_summary/fit_rationale are either discarded (REJECTED) or annotated (REVIEW) rather
 * than presented as a normal confident match.
 */
async function scoreAsType(opportunity: OpportunityRaw, type: OpportunityType, ctx: ScoringContext, flags: MatcherFlags): Promise<MatchResult> {
  const hardFilter = type === 'inbound_employment' ? applyEmploymentHardFilters(opportunity) : applyFreelanceHardFilters(opportunity)
  if (hardFilter.rejected && hardFilter.filter) return hardFilterResult(hardFilter.filter, type)

  const rubric = getRubric(type)
  const keywordBump = type === 'inbound_freelance' ? computeKeywordBump(opportunity) : NO_BUMP
  const maxOverrides: Record<string, number> =
    type === 'inbound_freelance' ? { technical_fit: rubric.dimensions[0].max - keywordBump.points_added } : {}

  const claudeOutput = await callMatcherLLM(opportunity, rubric, maxOverrides, type, keywordBump, flags)

  // The bump is added here, deterministically, regardless of what Claude
  // returned — it was never Claude's decision to make. min() is a safety net
  // only; the schema's max already constrains technical_fit so this can't
  // exceed the dimension's true cap under normal operation.
  const scoreBreakdown: Record<string, number> = { ...claudeOutput.score_breakdown }
  if (type === 'inbound_freelance') {
    scoreBreakdown.technical_fit = Math.min(rubric.dimensions[0].max, scoreBreakdown.technical_fit + keywordBump.points_added)
  }

  const rawScore = Object.values(scoreBreakdown).reduce((sum, value) => sum + value, 0)
  const missingMandatory = claudeOutput.missing_mandatory
  // Cap (flags, default off): 1 missing requirement -> at most 69, 2+ -> at most 49. The breakdown
  // stays as the model gave it; only the total is lowered.
  const cap = missingMandatoryCapFor(flags, missingMandatory.length)
  const capped = cap !== null && rawScore > cap
  const score = capped ? cap : rawScore
  const capNote = capped ? `score capped from ${rawScore} to ${cap}: missing mandatory requirement(s): ${missingMandatory.map(item => item.requirement).join('; ')}` : null
  const { status, priority } = deriveOutcome(score, ctx.uncertain)

  return {
    status,
    score,
    priority,
    hard_filter_triggered: null,
    score_breakdown: scoreBreakdown,
    match_summary: buildMatchSummary(claudeOutput.match_summary, status, score, ctx, capNote),
    fit_rationale: status === 'REJECTED' ? null : claudeOutput.fit_rationale,
    red_flags: buildRedFlags(claudeOutput.red_flags, score, ctx, capped),
    keyword_bump: keywordBump,
    missing_mandatory: missingMandatory,
    missing_mandatory_rejected: claudeOutput.missing_mandatory_rejected,
    missing_mandatory_rejected_items: claudeOutput.missing_mandatory_rejected_items,
    ...(capped ? { score_before_cap: rawScore } : {}),
    opportunity_type: type,
  }
}

/** Scores a single opportunity: classify() first (free, decides opportunity_type), then the
 *  shared scoring path above. */
export async function scoreOpportunity(opportunity: OpportunityRaw, flags: MatcherFlags = readMatcherFlags()): Promise<MatchResult> {
  const classification = classifyOpportunityType(opportunity)
  return scoreAsType(
    opportunity,
    classification.type,
    {
      uncertain: classification.uncertain,
      reviewNote: classification.uncertain ? classification.reason : null,
    },
    flags
  )
}

/**
 * Re-scores with an explicit, human-chosen type — /pipeline's promote action, when a human
 * overrides a TYPE_UNCERTAIN opportunity's stored type instead of accepting it as-is. Never
 * TYPE_UNCERTAIN itself (a human just decided it, there's no heuristic guess left to flag);
 * a REVIEW outcome here can only come from landing in the 40-49 band.
 */
export async function scoreOpportunityAsType(
  opportunity: OpportunityRaw,
  type: OpportunityType,
  flags: MatcherFlags = readMatcherFlags()
): Promise<MatchResult> {
  return scoreAsType(opportunity, type, { uncertain: false, reviewNote: null }, flags)
}
