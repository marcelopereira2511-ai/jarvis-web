import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { SectorFitCategory } from './qualifier'

// Agent Dashboard's Tab 4 (Configurações) — persists the pipeline's seed
// parameters so a run triggered with no explicit options (voice "corre o
// pipeline", or the dashboard's "Run Pipeline" button) uses what the user
// last configured instead of the hardcoded DEFAULT_SEEDS placeholder in
// index.ts. Single-row table — there's only ever one active configuration,
// not per-user/per-campaign ones. The row's identity is whichever one was
// created first (ORDER BY created_at ASC LIMIT 1), not a fixed id — the
// table's `id` is a real uuid (gen_random_uuid()), not a literal.
//
// Requires a `sales_config` table — run this once if reads/writes error with
// an unknown-table message:
//   CREATE TABLE IF NOT EXISTS sales_config (
//     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
//     created_at timestamptz NOT NULL DEFAULT now(),
//     sbi_codes text[] NOT NULL DEFAULT ARRAY['8230'],
//     city text NOT NULL DEFAULT 'Amsterdam',
//     limit_per_run integer NOT NULL DEFAULT 10,
//     cadence_per_week integer NOT NULL DEFAULT 20,
//     updated_at timestamptz DEFAULT now()
//   );

const SALES_CONFIG_TABLE = 'sales_config'

export interface SalesConfigInput {
  sbiCodes: string[]
  city: string
  limitPerRun: number
  cadencePerWeek: number
}

export interface SalesConfig extends SalesConfigInput {
  updatedAt: string
}

// Best-effort SBI → sector mapping so a config that only asks for "which SBI
// codes" (not "which ICP sector") still qualifies correctly — real Dutch SBI
// codes are themselves sector-specific. Unrecognized codes fall back to
// 'other' (sector_fit maxes at 5/15 rather than misclassifying). Expand this
// table as new SBI codes get added via the dashboard.
const SBI_SECTOR_MAP: Record<string, SectorFitCategory> = {
  '8230': 'events', // organisatie van congressen en beurzen
  '7820': 'staffing', // uitzendbureaus
  '7021': 'creative_agency', // communicatie- en pr-bureaus
  '8552': 'education', // culturele educatie
  // Seed list verified against the real OpenKvK API (Sep 2026). OpenKvK still
  // indexes SBI 2008 — the SBI 2025 5-digit codes (e.g. 78100, 82300) return
  // zero results there. 78101/78103/85593 exist in neither SBI 2008 nor 2025.
  '7810': 'staffing', // arbeidsbemiddeling
  '7311': 'creative_agency', // reclamebureaus
  '85592': 'education', // bedrijfsopleiding en -training (B2B fit)
  // 70221 (organisatie-adviesbureaus) is deliberately unmapped -> 'other':
  // the sector rubric (qualifier.ts) has no separate consulting category.
}

export function inferSectorFromSbi(sbiCode: string): SectorFitCategory {
  return SBI_SECTOR_MAP[sbiCode] ?? 'other'
}

const DEFAULT_CONFIG: SalesConfigInput = {
  sbiCodes: ['8230'],
  city: 'Amsterdam',
  limitPerRun: 10,
  cadencePerWeek: 20,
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

/** Reads the persisted config, or DEFAULT_CONFIG (updatedAt epoch) if no row
 *  has ever been saved — a fresh install shouldn't have to configure anything
 *  before its first pipeline run works. */
export async function getConfig(): Promise<SalesConfig> {
  const { data, error } = await getSupabaseClient()
    .from(SALES_CONFIG_TABLE)
    .select('*')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) throw new Error(`[Sales] Failed to read pipeline config: ${error.message}`)
  if (!data) return { ...DEFAULT_CONFIG, updatedAt: new Date(0).toISOString() }

  return {
    sbiCodes: data.sbi_codes ?? DEFAULT_CONFIG.sbiCodes,
    city: data.city ?? DEFAULT_CONFIG.city,
    limitPerRun: data.limit_per_run ?? DEFAULT_CONFIG.limitPerRun,
    cadencePerWeek: data.cadence_per_week ?? DEFAULT_CONFIG.cadencePerWeek,
    updatedAt: data.updated_at,
  }
}

/** Writes the single config row — updates the existing one (whichever row
 *  getConfig() would read: ORDER BY created_at ASC LIMIT 1) if one exists,
 *  otherwise inserts the first one and lets the table defaults generate its
 *  id/created_at. No fixed id to upsert against — the table's `id` is a
 *  real uuid, not a literal we control.
 *  cadencePerWeek is recorded but not enforced anywhere yet (no scheduler
 *  reads it) — the dashboard's field is forward-looking until that lands. */
export async function saveConfig(input: SalesConfigInput): Promise<SalesConfig> {
  const updatedAt = new Date().toISOString()
  const client = getSupabaseClient()

  const { data: existing, error: readError } = await client
    .from(SALES_CONFIG_TABLE)
    .select('id')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (readError) throw new Error(`[Sales] Failed to save pipeline config: ${readError.message}`)

  const payload = {
    sbi_codes: input.sbiCodes,
    city: input.city,
    limit_per_run: input.limitPerRun,
    cadence_per_week: input.cadencePerWeek,
    updated_at: updatedAt,
  }

  const { error } = existing
    ? await client.from(SALES_CONFIG_TABLE).update(payload).eq('id', existing.id)
    : await client.from(SALES_CONFIG_TABLE).insert(payload)

  if (error) throw new Error(`[Sales] Failed to save pipeline config: ${error.message}`)
  return { ...input, updatedAt }
}
