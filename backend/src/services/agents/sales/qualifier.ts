import { z } from 'zod'
import { getSonnetClient, parseClaudeJson } from './shared'
import { pipelineModel } from '../../modelConfig'
import { loadProfileContext, type ProfileContext } from '../profileContext'

export type SectorFitCategory =
  | 'events'
  | 'staffing'
  | 'creative_agency'
  | 'education'
  | 'ops_consulting'
  | 'other'

export type HardFilterCode = 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7' | 'H8' | 'H9' | 'H10' | 'H11'
// REVIEW (Jarvis — Agent 2 Sales Pipeline Spec.md): a lead that needs a human
// decision. Produced by qualifyLead() for scores in the 50-60 band, and by
// index.ts when the resolved website doesn't mention the company.
export type QualificationStatus = 'REJECTED' | 'QUALIFIED' | 'REVIEW'
export type Priority = 'HIGH' | 'MEDIUM'
export type BudgetConfidence = 'HIGH' | 'MEDIUM' | 'LOW'

export interface ScoreBreakdown {
  operationalFit: number
  financialFit: number
  accessFit: number
  sectorFit: number
}

export interface QualifierInput {
  name: string
  sectorFitCategory: SectorFitCategory
  country: string
  /** Raw bucket text from the enricher (e.g. "5-10", "201-500", "10,001+"), or null. */
  headcountEstimate: string | null
  homepageReachable: boolean
  rawText: string
  toolsMentioned: string[]
  decisionMakerName: string | null
  decisionMakerTitle: string | null
  /** If known (e.g. parsed from the scraped contact page), used for the H8 opt-out check. */
  emailAddress?: string | null
}

export interface QualificationResult {
  status: QualificationStatus
  score: number | null
  priority: Priority | null
  hardFilterTriggered: HardFilterCode | null
  scoreBreakdown: ScoreBreakdown | null
  budgetConfidence: BudgetConfidence | null
  manualProcessIndicators: string[]
  qualificationSummary: string
  painHypothesis: string | null
  suggestedAngle: string | null
  redFlags: string[]
  /** ISO alpha-2 country where the model judges the company actually operates — an
   *  inference (unlike the ccTLD-derived country H6 uses), null when unknown/hard-filtered. */
  operatingCountry: string | null
}

const MAX_LLM_ATTEMPTS = 2
const QUALIFIER_MAX_OUTPUT_TOKENS = 2000

const SCORE_MAX = { operational_fit: 35, financial_fit: 25, access_fit: 25, sector_fit: 15 } as const
// Scores are noisy near the old single cut-off: the same company moved 41 -> 56 and
// 54 -> 64 between runs (different scrape depth / headcount enrichment; Sonnet's own
// run-to-run spread on a fixed input is only ~2 points). So instead of a binary
// decision at 55, 50-60 (both ends inclusive) goes to a human as REVIEW.
const REVIEW_BAND_MIN = 50
const REVIEW_BAND_MAX = 60
const HIGH_PRIORITY_THRESHOLD = 75

/** Priority a QUALIFIED lead gets at this score — also what a human promotion (REVIEW ->
 *  QUALIFIED, /pipeline's promote action) assigns, so the two paths never disagree. */
export function priorityFor(score: number): Priority {
  return score >= HIGH_PRIORITY_THRESHOLD ? 'HIGH' : 'MEDIUM'
}
const REVIEW_BAND_FLAG = 'SCORE_IN_REVIEW_BAND'
const NON_EU_OPERATING_COUNTRY_FLAG = 'NON_EU_OPERATING_COUNTRY'

// ─── Hard filters (H1-H8) — zero-cost, run before ever calling Claude ────────

const ENTERPRISE_TOOLS = ['salesforce', 'sap', 'servicenow', 'workday']

// Not exhaustive — EU-27 plus common non-EU-but-treated-as-EU-market codes seen
// in this pipeline's data (UK is post-Brexit but frequently still lumped in by
// data sources; kept out deliberately per H6's literal "EU" wording).
const EU_COUNTRIES = new Set([
  'NL', 'BE', 'DE', 'FR', 'LU', 'IT', 'ES', 'PT', 'IE', 'AT', 'DK', 'SE', 'FI',
  'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'HR', 'SI', 'EE', 'LV', 'LT', 'GR', 'CY', 'MT',
])

// Anything that is not NL or one of the EU codes above (including GB, CH, NO, US, IN...).
function isOutsideEu(countryCode: string): boolean {
  return countryCode !== 'NL' && !EU_COUNTRIES.has(countryCode)
}

// The model is asked for an ISO alpha-2 code; anything else ("United States", "", 3 letters)
// is treated as "unknown" rather than failing the whole qualification.
function normalizeCountryCode(raw: string | null | undefined): string | null {
  const code = raw?.trim().toUpperCase()
  return code && /^[A-Z]{2}$/.test(code) ? code : null
}

const EXCLUDED_SECTOR_PATTERNS: RegExp[] = [
  /\bretail\b/i, // retail físico
  /\b(manufactur\w*|industrial|heavy industry)\b/i, // indústria pesada
  /\b(hospital|clinic|healthcare|ziekenhuis|zorginstelling)\b/i, // saúde regulada
  /\b(government|ministry|gemeente|overheid|municipality)\b/i, // governo
]

// A single sector word anywhere in a whole scraped site is weak evidence: a recruiter
// lists the sectors it fills roles for ("Light Industrial"), a training firm mentions a
// "government grant", a testimonial names a client that "manufactures" something. So a
// sector pattern only counts when it is repeated (SECTOR_MIN_MENTIONS) or shows up in
// the opening of the text (first SECTOR_EARLY_TEXT_FRACTION), where a company describes
// itself. Staffing companies skip these patterns entirely (see checkHardFilters).
const SECTOR_MIN_MENTIONS = 3
const SECTOR_EARLY_TEXT_FRACTION = 0.2

function sectorPatternHit(pattern: RegExp, text: string): boolean {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const matches = [...text.matchAll(new RegExp(pattern.source, flags))]
  if (matches.length === 0) return false
  if (matches.length >= SECTOR_MIN_MENTIONS) return true
  return (matches[0].index ?? Infinity) <= text.length * SECTOR_EARLY_TEXT_FRACTION
}

// H3 also covers political parties, political NGOs, and advocacy-focused
// stichtings — checked against the company NAME as well as rawText (unlike
// the sector patterns above, name-only), since a party's own name is
// typically the clearest signal ("Partij voor de Dieren", "Forum voor
// Democratie") and may not repeat in scraped site text.
//
// "partij" alone is ordinary Dutch ("een derde partij" = a third party, "welke partij" =
// which party) and flagged cookie banners and supplier pages, so it only counts as the
// two words "politieke partij". Registered party names usually don't contain that
// phrase, so a NAME starting "Partij voor/van ..." is matched separately.
const POLITICAL_PATTERN = /\b(democratie|politiek|advocacy|politieke\s+partij)\b/i
const PARTY_NAME_PATTERN = /^\s*partij\s+(voor|van)\b/i

const SOFTWARE_CORE_BUSINESS_PATTERN =
  /\b(our (software|platform|saas product)|we (build|develop) (a |an )?(software|saas|app|platform)|software as a service)\b/i

// H9/H10 — cultural/artistic/touristic orgs with no clear B2B commercial
// operation to automate: typically grant- or subsidy-funded bodies (a
// "Stichting" producing concerts/exhibitions, a tourism board), not
// prospects for paid AI automation work — no budget, no client-facing
// process to systematize. A company matching this sector language but ALSO
// describing a clear B2B/commercial operation (e.g. a stichting running a
// paid conference business for corporate clients) is deliberately not
// rejected here — the pattern alone isn't enough, it must also lack any
// B2B_OPERATIONAL_SIGNAL below.
const STICHTING_NAME_PATTERN = /\bstichting\b/i
const CULTURAL_ARTISTIC_PATTERN =
  /\b(muse(um|a)|theater|theatre|orkest|koor|kunst\w*|cultuur\w*|culturele?|festival|artistiek|artistic|folklore|dansgroep|dance company|muziek\w*|music(al)?|concert\w*)\b/i
const TOURISTIC_PATTERN = /\b(toeris(me|tisch\w*)|tourism|tourist\w*|vvv|sightseeing|erfgoed|heritage)\b/i
const B2B_OPERATIONAL_SIGNAL_PATTERN =
  /\b(b2b|zakelijk\w*|corporate client|enterprise client|opdrachtgevers|consultancy|consulting|business services|saas|platform)\b/i

// H11 — a past calendar year in the company name (e.g. "World Congress
// 2013") signals a one-off event that has already happened, not an ongoing
// operating business — dead lead, nothing to sell automation into. Matches
// any 4-digit year strictly before the current one; a name carrying the
// current or a future year is left alone (could be an upcoming/ongoing
// event, e.g. next year's edition). Deliberately NOT keyed off the word
// "congress" itself — SBI 8230 (this pipeline's own core ICP sector) is
// literally "organisatie van congressen en beurzen", so a blanket reject on
// that word would gut half the intended audience; the year is what actually
// signals "already happened".
function hasPastYearInName(name: string): boolean {
  const currentYear = new Date().getFullYear()
  const years = name.match(/\b(19|20)\d{2}\b/g) ?? []
  return years.some(year => Number(year) < currentYear)
}

function parseHeadcountBounds(bucket: string | null): { lower: number | null; upper: number | null } {
  if (!bucket) return { lower: null, upper: null }

  const plus = bucket.match(/^([\d,]+)\+$/)
  if (plus) return { lower: Number(plus[1].replace(/,/g, '')), upper: null }

  const range = bucket.match(/^([\d,]+)\s*-\s*([\d,]+)$/)
  if (range) {
    return { lower: Number(range[1].replace(/,/g, '')), upper: Number(range[2].replace(/,/g, '')) }
  }

  return { lower: null, upper: null }
}

/**
 * Zero-cost hard filters (H1-H8), run before ever calling Claude — a triggered
 * filter means immediate REJECTED with no LLM call, no cost. `isOptedOut` is
 * injected (rather than importing sender.ts directly) to keep this module
 * decoupled and independently testable; the real orchestrator wires in
 * sender.isOptedOut.
 */
export async function checkHardFilters(
  input: QualifierInput,
  isOptedOut: (email: string) => Promise<boolean>
): Promise<HardFilterCode | null> {
  if (input.emailAddress && (await isOptedOut(input.emailAddress))) return 'H8'

  const { upper } = parseHeadcountBounds(input.headcountEstimate)
  if (upper !== null && upper > 200) return 'H1'
  // Uses the bucket's upper bound, not its lower one: a wide bucket like "2-10"
  // shouldn't hard-reject just because its floor dips below 3 — the company
  // could plausibly be anywhere in that range. Only reject when the entire
  // range is tiny (e.g. "1-2"), which is what H5 actually means to catch.
  if (upper !== null && upper < 3) return 'H5'

  if (input.toolsMentioned.some(tool => ENTERPRISE_TOOLS.includes(tool))) return 'H2'

  // Staffing agencies legitimately name the sectors they serve (retail, industrial,
  // healthcare, government), so the sector patterns are skipped for them; the
  // political filter below still applies.
  const skipSectorPatterns = input.sectorFitCategory === 'staffing'
  if (!skipSectorPatterns && EXCLUDED_SECTOR_PATTERNS.some(pattern => sectorPatternHit(pattern, input.rawText))) return 'H3'
  if (POLITICAL_PATTERN.test(input.name) || PARTY_NAME_PATTERN.test(input.name) || POLITICAL_PATTERN.test(input.rawText)) return 'H3'

  if (!input.homepageReachable && input.rawText.trim().length === 0) return 'H4'

  if (input.country && isOutsideEu(input.country)) return 'H6'

  if (SOFTWARE_CORE_BUSINESS_PATTERN.test(input.rawText)) return 'H7'

  const hasB2bSignal = B2B_OPERATIONAL_SIGNAL_PATTERN.test(input.rawText)
  const isCulturalArtistic = CULTURAL_ARTISTIC_PATTERN.test(input.name) || CULTURAL_ARTISTIC_PATTERN.test(input.rawText)
  const isTouristic = TOURISTIC_PATTERN.test(input.name) || TOURISTIC_PATTERN.test(input.rawText)

  if (!hasB2bSignal && STICHTING_NAME_PATTERN.test(input.name) && isCulturalArtistic) return 'H9'
  if (!hasB2bSignal && (isTouristic || isCulturalArtistic)) return 'H10'

  if (hasPastYearInName(input.name)) return 'H11'

  return null
}

// ─── Claude Sonnet scoring call ───────────────────────────────────────────────

const ClaudeQualificationSchema = z.object({
  score_breakdown: z.object({
    operational_fit: z.number().min(0).max(SCORE_MAX.operational_fit),
    financial_fit: z.number().min(0).max(SCORE_MAX.financial_fit),
    access_fit: z.number().min(0).max(SCORE_MAX.access_fit),
    sector_fit: z.number().min(0).max(SCORE_MAX.sector_fit),
  }),
  budget_confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  manual_process_indicators: z.array(z.string()),
  qualification_summary: z.string().min(1),
  pain_hypothesis: z.string().nullable(),
  suggested_angle: z.string().nullable(),
  red_flags: z.array(z.string()),
  // Optional and lenient on purpose: an older/omitted or oddly-formatted value must never
  // fail the qualification (normalizeCountryCode turns it into null).
  operating_country: z.string().nullable().optional(),
})

type ClaudeQualification = z.infer<typeof ClaudeQualificationSchema>

// The outbound ideal customer is NOT in the five profile documents (they describe the
// freelancer, not who he sells to). Until an optional `icp` document is written in
// profile_documents, this is the ICP the prompt has always carried.
const DEFAULT_ICP = 'PMEs NL/EU, 5-50 FTE, operações manuais, eventos/staffing/agências.\nBudget alvo: €3k–€6k.'

function buildQualifierPrompt(input: QualifierInput, profile: ProfileContext): string {
  const companyData = {
    name: input.name,
    sector_fit_category: input.sectorFitCategory,
    country: input.country,
    headcount_estimate: input.headcountEstimate,
    tools_mentioned: input.toolsMentioned,
    decision_maker_name: input.decisionMakerName,
    decision_maker_title: input.decisionMakerTitle,
    site_text_excerpt: input.rawText.slice(0, 4000),
  }

  return `És o agente de qualificação de leads do Jarvis.
Avalia a seguinte empresa como potencial cliente do freelancer descrito abaixo. Usa o perfil dele para julgar se consegue ajudar esta empresa e se o orçamento dela é compatível com o que ele oferece e cobra.

Perfil do freelancer:
${profile.profile_md}

O que oferece e como cobra:
${profile.offer_preferences}

Percurso (contexto):
${profile.pivot_narrative}

Cliente ideal (ICP):
${profile.icp ?? DEFAULT_ICP}

Rubrica de scoring (0-100 total):
- A. Fit Operacional (max 35): coordenação multi-partes, stack manual, volume, recorrência.
- B. Fit Financeiro (max 25): headcount 5-50, serviço premium B2B, sinais de crescimento.
- C. Fit de Acesso (max 25): decisor identificável, cultura de ferramentas, sem IT interno.
- D. Fit de Setor (max 15): Eventos=15, Staffing=15, Criativo=12, Educação=10, Outro=5.

Dados da empresa:
${JSON.stringify(companyData, null, 2)}

Regra de língua: "qualification_summary", "pain_hypothesis" e "suggested_angle" têm de ser escritos em inglês (English) — nunca em português — independentemente da língua deste prompt. Os restantes campos seguem o schema normal (números, enums fixos).

Campo "operating_country": código ISO 3166-1 alpha-2 (ex.: "NL", "US") do país onde a empresa realmente opera, com base na evidência dos dados (morada, telefone, moeda, língua do site, clientes). O campo "country" acima é só o país do registo e pode não coincidir. Usa null se não houver evidência clara — não adivinhes.

Devolve APENAS um objeto JSON válido com esta estrutura exata — sem texto adicional, sem markdown fences:
{
  "score_breakdown": { "operational_fit": number (0-35), "financial_fit": number (0-25), "access_fit": number (0-25), "sector_fit": number (0-15) },
  "budget_confidence": "HIGH" | "MEDIUM" | "LOW",
  "manual_process_indicators": string[],
  "qualification_summary": string,
  "pain_hypothesis": string | null,
  "suggested_angle": string | null,
  "red_flags": string[],
  "operating_country": string | null
}`
}

async function callQualifierLLM(input: QualifierInput): Promise<ClaudeQualification> {
  const client = getSonnetClient('qualifier')
  // Read once and cached (profileContext), not a query per lead; throws when a required
  // profile document is missing rather than scoring without the profile.
  const profile = await loadProfileContext()
  const prompt = buildQualifierPrompt(input, profile)

  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_LLM_ATTEMPTS; attempt++) {
    const response = await client.chat.completions.create({
      model: pipelineModel('qualifier'),
      // Without a cap OpenRouter reserves the model's whole output budget (~64k tokens, about
      // $1) per request and rejects it when the account balance is below that, however small
      // the real answer is. The JSON answer is well under 1k tokens.
      max_tokens: QUALIFIER_MAX_OUTPUT_TOKENS,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = response.choices[0]?.message.content ?? ''

    try {
      return ClaudeQualificationSchema.parse(parseClaudeJson(text))
    } catch (err) {
      lastError = err
      console.warn(
        `[Sales] Qualifier LLM output invalid (attempt ${attempt}/${MAX_LLM_ATTEMPTS}):`,
        err instanceof Error ? err.message : err
      )
    }
  }

  throw new Error(
    `Qualifier LLM returned invalid output after ${MAX_LLM_ATTEMPTS} attempts: ${
      lastError instanceof Error ? lastError.message : lastError
    }`
  )
}

// ─── Public entry point ───────────────────────────────────────────────────────

function hardFilterResult(code: HardFilterCode): QualificationResult {
  return {
    status: 'REJECTED',
    score: null,
    priority: null,
    hardFilterTriggered: code,
    scoreBreakdown: null,
    budgetConfidence: null,
    manualProcessIndicators: [],
    qualificationSummary: `Hard filter ${code} triggered — rejected before qualification (zero cost, Claude not called).`,
    painHypothesis: null,
    suggestedAngle: null,
    redFlags: [],
    operatingCountry: null,
  }
}

/**
 * Qualifies a lead: runs the zero-cost hard filters first (H1-H8); if none
 * trigger, calls Claude Sonnet to score the company against the rubric and
 * derives status/priority from the total (validated) score.
 */
export async function qualifyLead(
  input: QualifierInput,
  isOptedOut: (email: string) => Promise<boolean>
): Promise<QualificationResult> {
  const hardFilter = await checkHardFilters(input, isOptedOut)
  if (hardFilter) return hardFilterResult(hardFilter)

  const claudeOutput = await callQualifierLLM(input)

  const scoreBreakdown: ScoreBreakdown = {
    operationalFit: claudeOutput.score_breakdown.operational_fit,
    financialFit: claudeOutput.score_breakdown.financial_fit,
    accessFit: claudeOutput.score_breakdown.access_fit,
    sectorFit: claudeOutput.score_breakdown.sector_fit,
  }
  const score =
    scoreBreakdown.operationalFit + scoreBreakdown.financialFit + scoreBreakdown.accessFit + scoreBreakdown.sectorFit

  const scoreStatus: QualificationStatus =
    score > REVIEW_BAND_MAX ? 'QUALIFIED' : score >= REVIEW_BAND_MIN ? 'REVIEW' : 'REJECTED'

  // The model's operating country is an inference, not structural data like the ccTLD, so a
  // non-EU answer never rejects: whatever the score, the lead goes to a human as REVIEW. It
  // must not depend on the score: the model already marks foreign companies down on
  // geography, so they land below the review band (Purpose Jobs: 43-49, operating country US).
  const operatingCountry = normalizeCountryCode(claudeOutput.operating_country)
  const outsideEu = operatingCountry !== null && isOutsideEu(operatingCountry)
  const status: QualificationStatus = outsideEu ? 'REVIEW' : scoreStatus

  const priority: Priority | null = status === 'QUALIFIED' ? priorityFor(score) : null
  const redFlags = [
    ...claudeOutput.red_flags,
    ...(scoreStatus === 'REVIEW' ? [REVIEW_BAND_FLAG] : []),
    ...(outsideEu ? [`${NON_EU_OPERATING_COUNTRY_FLAG}:${operatingCountry}`] : []),
  ]

  return {
    status,
    score,
    priority,
    hardFilterTriggered: null,
    scoreBreakdown,
    budgetConfidence: claudeOutput.budget_confidence,
    manualProcessIndicators: claudeOutput.manual_process_indicators,
    qualificationSummary: claudeOutput.qualification_summary,
    painHypothesis: claudeOutput.pain_hypothesis,
    suggestedAngle: claudeOutput.suggested_angle,
    redFlags,
    operatingCountry,
  }
}
