/**
 * Common contract for every source that feeds the Lead Pipeline — inbound job
 * platforms (Remotive, ...) and outbound prospect registries (OpenKvK) alike —
 * so a fetcher can call any of them uniformly. Documented in the vault as
 * `PlatformAdapter` (Agent 3 Marketing Arquitectura.md, "Adapter Interface").
 *
 * `TRaw` is the adapter's own raw record type (e.g. `OpportunityRaw` for job
 * platforms, `SeedCompany` for OpenKvK): the two domains carry different
 * fields, so forcing one shared record shape would drop information.
 * `TFilters` is the adapter's own filter shape.
 *
 * `keywords` is the adapter's search vocabulary — free-text queries for job
 * platforms, SBI codes for OpenKvK. Implementations may throw on
 * misconfiguration (e.g. a missing API key); whether a transient per-request
 * failure throws or degrades to an empty result is up to the adapter and
 * must be stated in its own docs.
 */
export interface PlatformAdapter<TRaw, TFilters = Record<string, never>> {
  readonly platform: string
  fetchOpportunities(keywords: string[], filters?: TFilters): Promise<TRaw[]>
}
