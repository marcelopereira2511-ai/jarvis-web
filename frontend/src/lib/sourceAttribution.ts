// Per-source credit the sources' terms require wherever one of their postings is shown. Keyed by
// the inbound `source_type` of GET /pipeline/leads ('inbound_' + platform).
//   Remotive:  name the source and link to the original listing; never republish the text.
//   Himalayas: visible link back to himalayas.app and a mention that the data comes from Himalayas.
//   Jobicy:    credit Jobicy with a direct link to the source; applicants go to the original job URL.

export interface SourceAttributionInfo {
  /** Shown as "Source: <label>". */
  label: string
  /** Where the credit itself links; null = the credit is plain text. */
  creditHref: (originalUrl: string | null) => string | null
}

const SOURCE_ATTRIBUTIONS: Record<string, SourceAttributionInfo> = {
  inbound_remotive: { label: 'Remotive', creditHref: () => null },
  inbound_himalayas: { label: 'Himalayas', creditHref: () => 'https://himalayas.app' },
  inbound_jobicy: { label: 'Jobicy', creditHref: originalUrl => originalUrl },
}

/** Attribution for a source type, or null when it needs none (outbound, unknown sources). */
export function attributionFor(sourceType: string): SourceAttributionInfo | null {
  return SOURCE_ATTRIBUTIONS[sourceType] ?? null
}

/** Display name of an inbound platform key as used in funnel_by_source ('himalayas' -> 'Himalayas'). */
export function sourceLabel(platform: string): string {
  return SOURCE_ATTRIBUTIONS[`inbound_${platform}`]?.label ?? platform
}
