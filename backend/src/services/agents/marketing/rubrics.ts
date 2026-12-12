import { z, type ZodRawShape } from 'zod'
import type { OpportunityType } from '../opportunityType'

// Bloco 2 — per-type scoring rubrics (Lead Pipeline doc decision #6:
// "Ramificar o scorer por opportunity_type... inbound_freelance = fit contra
// brief; inbound_employment = fit com roles-alvo, senioridade, skills
// pedidas, língua, elegibilidade remota PT/UE"). Freelance's 4 dimensions and
// weights are UNCHANGED from the pre-Bloco-2 matcher (same 40/25/20/15, same
// text) — only moved here so matcher.ts can pick a rubric generically instead
// of hardcoding one. Employment's 5 dimensions and weights are the user's own
// exact numbers (role 30 / skills 25 / seniority 15 / eligibility+language 15
// / strategic 15 — total 100, same as freelance and outbound).

export interface RubricDimension {
  /** snake_case key — becomes the score_breakdown jsonb field name and the
   *  Claude JSON schema field name. */
  key: string
  /** Letter + short name, used in the prompt's rubric list (e.g. "A. Fit Técnico"). */
  label: string
  max: number
  /** What this dimension evaluates — prompt copy, in Portuguese to match the
   *  rest of this codebase's prompts. */
  description: string
}

export interface Rubric {
  type: OpportunityType
  dimensions: RubricDimension[]
  totalMax: number
}

const FREELANCE_DIMENSIONS: RubricDimension[] = [
  {
    key: 'technical_fit',
    label: 'A. Fit Técnico',
    max: 40,
    description:
      'stack match com as skills e projectos do CV (as tecnologias centrais do CV são o core), skills adjacentes aceitáveis, complexidade adequada',
  },
  {
    key: 'commercial_fit',
    label: 'B. Fit Comercial',
    max: 25,
    description:
      'rate/budget face ao que ele cobra, duração/escopo realistas, plataforma/cliente credíveis. Não há rejeição automática por rate baixo, mas um rate muito baixo deve REDUZIR esta pontuação de forma real, nunca ser ignorado',
  },
  {
    key: 'operational_fit',
    label: 'C. Fit Operacional',
    max: 20,
    description: 'remote garantido, timezone compatível, timeline realista, tipo de compromisso',
  },
  {
    key: 'strategic_fit',
    label: 'D. Fit Estratégico',
    max: 15,
    description: 'alinha com B2B SaaS/AI automation, valor de portfolio, setor interessante',
  },
]

const EMPLOYMENT_DIMENSIONS: RubricDimension[] = [
  {
    key: 'role_fit',
    label: 'A. Fit de Role',
    max: 30,
    description: 'alinhamento com os roles-alvo explícitos do perfil (ex.: Technical Customer Success, AI Automation Specialist, Implementation Specialist, AI Builder) — título, âmbito e responsabilidades do dia-a-dia',
  },
  {
    key: 'skills_fit',
    label: 'B. Fit de Skills',
    max: 25,
    description: 'skills pedidas na vaga vs. as do CV — stack técnico, ferramentas, domínio funcional',
  },
  {
    key: 'seniority_fit',
    label: 'C. Fit de Senioridade',
    max: 15,
    description: 'nível de senioridade pedido vs. a experiência real do candidato — nem júnior demais nem a exigir uma liderança que não tem',
  },
  {
    key: 'eligibility_language_fit',
    label: 'D. Elegibilidade e Língua',
    max: 15,
    description:
      'confiança de que o trabalho é remoto e elegível a partir de Portugal/UE (para além do hard filter, que só rejeita os casos explícitos) e línguas pedidas vs. as línguas do candidato (Português nativo, Inglês C2, Espanhol C1 em conversa, B2 em contexto técnico/profissional de tecnologia, Italiano B1, Francês/Holandês A2)',
  },
  {
    key: 'strategic_fit',
    label: 'E. Fit Estratégico',
    max: 15,
    description: 'valor da empresa/role para a narrativa de pivot do candidato (hospitality → builder técnico), potencial de crescimento, setor interessante',
  },
]

export const FREELANCE_RUBRIC: Rubric = { type: 'inbound_freelance', dimensions: FREELANCE_DIMENSIONS, totalMax: 100 }
export const EMPLOYMENT_RUBRIC: Rubric = { type: 'inbound_employment', dimensions: EMPLOYMENT_DIMENSIONS, totalMax: 100 }

export function getRubric(type: OpportunityType): Rubric {
  return type === 'inbound_employment' ? EMPLOYMENT_RUBRIC : FREELANCE_RUBRIC
}

/**
 * Zod schema for Claude's score_breakdown output — one number field per
 * dimension, bounded [0, effective max]. `maxOverrides` lets a caller lower
 * one dimension's ceiling below its rubric default (matcher.ts uses this for
 * freelance's technical_fit, whose real max is 40 minus the deterministic
 * keyword bump already decided in code — see matcher.ts).
 */
export function buildScoreBreakdownSchema(rubric: Rubric, maxOverrides: Record<string, number> = {}) {
  const shape: ZodRawShape = {}
  for (const dimension of rubric.dimensions) {
    const max = maxOverrides[dimension.key] ?? dimension.max
    shape[dimension.key] = z.number().min(0).max(max)
  }
  return z.object(shape)
}

/**
 * Renders the "Rubrica de scoring" section of the matcher prompt from a
 * rubric's dimensions — same text format the pre-Bloco-2 freelance prompt
 * used inline, now generic so matcher.ts doesn't need a second copy for
 * employment. `maxOverrides` mirrors buildScoreBreakdownSchema's.
 */
export function renderRubricPromptSection(rubric: Rubric, maxOverrides: Record<string, number> = {}): string {
  const lines = rubric.dimensions.map(dimension => {
    const max = maxOverrides[dimension.key] ?? dimension.max
    return `- ${dimension.label} (max ${max}): ${dimension.description}.`
  })
  return lines.join('\n')
}

/** JSON shape description for the "Devolve APENAS um objeto JSON..." block —
 *  one `"key": number (0-max)` line per dimension, in rubric order. */
export function renderScoreBreakdownJsonShape(rubric: Rubric, maxOverrides: Record<string, number> = {}): string {
  const lines = rubric.dimensions.map(dimension => {
    const max = maxOverrides[dimension.key] ?? dimension.max
    return `    "${dimension.key}": number (0-${max})`
  })
  return lines.join(',\n')
}
