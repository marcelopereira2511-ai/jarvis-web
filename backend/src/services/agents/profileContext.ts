import { createClient, SupabaseClient } from '@supabase/supabase-js'

// The freelancer's profile as the scoring prompts' context: what he offers, how he charges,
// his background. Lives in Supabase (`profile_documents`) so it can be edited without a
// deploy (Phase 3's "My Profile" tab) instead of being hardcoded in each agent's prompt.

const PROFILE_DOCUMENTS_TABLE = 'profile_documents'

export const REQUIRED_PROFILE_DOCUMENT_TYPES = ['cv', 'profile_md', 'target_roles', 'pivot_narrative', 'offer_preferences'] as const
export type RequiredProfileDocumentType = (typeof REQUIRED_PROFILE_DOCUMENT_TYPES)[number]

// Optional: the outbound ideal-customer profile. The five documents above describe the
// freelancer, not who he sells to, so the sales qualifier keeps a built-in default ICP and
// only switches to this document once someone writes it.
const OPTIONAL_ICP_TYPE = 'icp'

export type ProfileContext = Readonly<Record<RequiredProfileDocumentType, string> & { icp: string | null }>

interface ProfileDocumentRow {
  document_type: string
  content: string | null
  updated_at?: string | null
}

let supabase: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

// One document per type: when a type has several rows the most recently updated wins
// (a tie goes to the later row).
function latestContentByType(rows: ProfileDocumentRow[]): Map<string, string> {
  const winners = new Map<string, { content: string; updatedAt: string }>()
  for (const row of rows) {
    const content = row.content?.trim() ?? ''
    if (!content) continue
    const updatedAt = row.updated_at ?? ''
    const current = winners.get(row.document_type)
    if (!current || updatedAt >= current.updatedAt) winners.set(row.document_type, { content, updatedAt })
  }
  return new Map([...winners].map(([type, { content }]) => [type, content]))
}

async function fetchProfileContext(): Promise<ProfileContext> {
  const { data, error } = await getSupabaseClient()
    .from(PROFILE_DOCUMENTS_TABLE)
    .select('document_type, content, updated_at')

  if (error) throw new Error(`[Profile] Failed to read ${PROFILE_DOCUMENTS_TABLE}: ${error.message}`)

  const byType = latestContentByType((data ?? []) as ProfileDocumentRow[])
  const missing = REQUIRED_PROFILE_DOCUMENT_TYPES.filter(type => !byType.has(type))
  if (missing.length > 0) {
    throw new Error(`[Profile] ${PROFILE_DOCUMENTS_TABLE} is missing required documents: ${missing.join(', ')}`)
  }

  return Object.freeze({
    cv: byType.get('cv')!,
    profile_md: byType.get('profile_md')!,
    target_roles: byType.get('target_roles')!,
    pivot_narrative: byType.get('pivot_narrative')!,
    offer_preferences: byType.get('offer_preferences')!,
    icp: byType.get(OPTIONAL_ICP_TYPE) ?? null,
  })
}

let cached: Promise<ProfileContext> | null = null

/**
 * The profile context, read once and kept in memory (not one query per lead): the first
 * call queries, concurrent callers share that query, later calls are served from the cache.
 * A failed read is never cached, so the next call retries. Throws when a required document
 * is missing — scoring without the profile would silently degrade every lead.
 */
export function loadProfileContext(): Promise<ProfileContext> {
  if (!cached) {
    cached = fetchProfileContext().catch(err => {
      cached = null
      throw err
    })
  }
  return cached
}

/** Drops the cache and reads the documents again (e.g. after the profile was edited). */
export function refreshProfileContext(): Promise<ProfileContext> {
  cached = null
  return loadProfileContext()
}

/** Test helper: forget the cache without reading. */
export function resetProfileContextCache(): void {
  cached = null
}
