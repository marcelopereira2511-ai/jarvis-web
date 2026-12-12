import { z } from 'zod'
import { targetRoleMatch } from '../inboundTargets'
import type { OpportunityRaw } from '../tracker'

// calibration-data/labeled.jsonl: one JSON object per line, the human verdict plus everything the
// matcher needs to score the posting again offline. posted_at travels as an ISO string.
// `industries` (Jobicy's jobIndustry) feeds the Jobicy target-role pre-filter. `passes_prefilter` is a
// calculated field: written when the file is built for readability, and always recomputed from the
// current pre-filter configuration when the file is read, so a changed keyword list is never stale.

export type Label = 'yes' | 'no'

/** yes/no for Jobicy postings (does the pre-filter let it through), n/a for sources without that pre-filter. */
export type PassesPrefilter = 'yes' | 'no' | 'n/a'

export interface LabeledItem {
  id: string
  label: Label
  opportunity: OpportunityRaw
  industries?: string[]
  notes?: string
}

/** Calculated from the current pre-filter configuration; n/a for every source but Jobicy. */
export function passesPrefilter(item: LabeledItem): PassesPrefilter {
  if (item.opportunity.platform !== 'jobicy') return 'n/a'
  return targetRoleMatch(item.opportunity.title, item.industries ?? []) !== null ? 'yes' : 'no'
}

const opportunitySchema = z.object({
  platform: z.enum(['remotive', 'himalayas', 'jobicy', 'linkedin', 'manual']),
  platform_job_id: z.string().nullable(),
  original_url: z.string(),
  title: z.string().min(1),
  description_raw: z.string(),
  posted_at: z.string().nullable(),
  budget: z.object({
    type: z.enum(['fixed', 'hourly', 'unknown']),
    amount: z.number().nullable(),
    currency: z.string(),
    rate_min: z.number().nullable(),
    rate_max: z.number().nullable(),
  }),
  remote: z.boolean(),
  location: z.string().nullable(),
  client: z.object({
    name: z.string().nullable(),
    country: z.string().nullable(),
    rating: z.number().nullable(),
    reviews_count: z.number().nullable(),
  }),
  employment_hint: z.string().nullable().optional(),
  employment_type: z.enum(['contract', 'freelance', 'full_time', 'part_time', 'unknown']).optional(),
  eligible_regions: z.array(z.string()).optional(),
  eligible_from_pt: z.enum(['yes', 'probable', 'no', 'unknown']).optional(),
  required_languages: z.array(z.string()).optional(),
  seniority_hint: z.string().nullable().optional(),
  source_attribution: z.object({ name: z.string(), url: z.string().nullable() }).nullable().optional(),
  prefilter_match: z.string().optional(),
})

const lineSchema = z.object({
  id: z.string().min(1),
  label: z.enum(['yes', 'no']),
  notes: z.string().optional(),
  industries: z.array(z.string()).optional(),
  passes_prefilter: z.enum(['yes', 'no', 'n/a']).optional(), // calculated; ignored on read
  opportunity: opportunitySchema,
})

/** Parses the file; a malformed line throws with its 1-based line number. Blank lines are skipped. */
export function parseLabeledJsonl(text: string): LabeledItem[] {
  const items: LabeledItem[] = []
  const ids = new Set<string>()
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '') return
    const where = `labeled.jsonl line ${index + 1}`
    let json: unknown
    try {
      json = JSON.parse(line)
    } catch {
      throw new Error(`${where}: not valid JSON`)
    }
    const parsed = lineSchema.safeParse(json)
    if (!parsed.success) throw new Error(`${where}: ${parsed.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`)
    if (ids.has(parsed.data.id)) throw new Error(`${where}: duplicate id "${parsed.data.id}"`)
    ids.add(parsed.data.id)
    const { opportunity, passes_prefilter: _calculated, ...rest } = parsed.data
    items.push({ ...rest, opportunity: { ...opportunity, posted_at: opportunity.posted_at ? new Date(opportunity.posted_at) : null } as OpportunityRaw })
  })
  return items
}

/** One JSONL line for an item (the inverse of parseLabeledJsonl). */
export function serializeLabeledItem(item: LabeledItem): string {
  return JSON.stringify({
    id: item.id,
    label: item.label,
    ...(item.notes ? { notes: item.notes } : {}),
    ...(item.industries ? { industries: item.industries } : {}),
    passes_prefilter: passesPrefilter(item),
    opportunity: { ...item.opportunity, posted_at: item.opportunity.posted_at ? item.opportunity.posted_at.toISOString() : null },
  })
}
