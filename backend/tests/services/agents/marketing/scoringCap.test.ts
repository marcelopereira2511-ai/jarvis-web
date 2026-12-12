import { MAX_SCORED_PER_RUN, MIN_SCORED_PER_SOURCE, capForScoring } from '../../../../src/services/agents/marketing/scoringCap'
import type { OpportunityRaw, Platform } from '../../../../src/services/agents/marketing/tracker'

const DAY_MS = 24 * 3600_000
const NOW = Date.parse('2026-10-04T00:00:00Z')

/** `daysOld` null = undated. Ids are `${platform}-${daysOld}-${n}` so every posting is unique. */
function job(platform: Platform, daysOld: number | null, n = 0): OpportunityRaw {
  return {
    platform,
    platform_job_id: `${platform}-${daysOld}-${n}`,
    original_url: `https://example.test/${platform}/${daysOld}/${n}`,
    title: `Role ${platform} ${daysOld} ${n}`,
    description_raw: 'desc',
    posted_at: daysOld === null ? null : new Date(NOW - daysOld * DAY_MS),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: null,
    client: { name: `Co ${platform} ${daysOld} ${n}`, country: null, rating: null, reviews_count: null },
  }
}

/** `count` postings for a platform, aged startDays, startDays+1, ... */
function batch(platform: Platform, count: number, startDays = 0): OpportunityRaw[] {
  return Array.from({ length: count }, (_, i) => job(platform, startDays + i))
}

const countBy = (jobs: OpportunityRaw[], platform: Platform): number => jobs.filter(j => j.platform === platform).length

describe('capForScoring', () => {
  test('constants: 20 per run, 5 guaranteed per source', () => {
    expect(MAX_SCORED_PER_RUN).toBe(20)
    expect(MIN_SCORED_PER_SOURCE).toBe(5)
  })

  test('at or under the cap the input comes back untouched, in its own order', () => {
    const input = [job('jobicy', 3), job('himalayas', 0), job('remotive', 9)]
    const result = capForScoring(input)
    expect(result.toScore).toBe(input)
    expect(result.deferredCount).toBe(0)
    expect(result.deferredBySource).toEqual({})
  })

  describe('three sources all over-filling', () => {
    // himalayas freshest (0-29 days), jobicy mid (30-59), remotive oldest (60-89): by pure recency
    // himalayas would take all 20 slots — the per-source guarantee is what changes that.
    const input = [...batch('himalayas', 30, 0), ...batch('jobicy', 30, 30), ...batch('remotive', 30, 60)]
    const result = capForScoring(input)

    test('exactly 20 are scored and 70 deferred', () => {
      expect(result.toScore).toHaveLength(20)
      expect(result.deferredCount).toBe(70)
    })

    test('every source gets its guaranteed 5, its own freshest ones', () => {
      expect(countBy(result.toScore, 'jobicy')).toBe(5)
      expect(countBy(result.toScore, 'remotive')).toBe(5)
      const remotiveAges = result.toScore.filter(j => j.platform === 'remotive').map(j => Math.round((NOW - j.posted_at!.getTime()) / DAY_MS))
      expect(remotiveAges.sort((a, b) => a - b)).toEqual([60, 61, 62, 63, 64])
    })

    test('the 5 slots left over go to the globally freshest, so himalayas takes them', () => {
      expect(countBy(result.toScore, 'himalayas')).toBe(10)
    })

    test('the scored set is ordered by recency', () => {
      const times = result.toScore.map(j => j.posted_at!.getTime())
      expect(times).toEqual([...times].sort((a, b) => b - a))
    })

    test('deferred counts add up per source', () => {
      expect(result.deferredBySource).toEqual({ himalayas: 20, jobicy: 25, remotive: 25 })
    })
  })

  describe('one source empty (no postings in the pool)', () => {
    test('it takes no slot: nothing is reserved for it, the others share all 20', () => {
      const result = capForScoring([...batch('himalayas', 30, 0), ...batch('jobicy', 30, 30)])
      expect(result.toScore).toHaveLength(20)
      expect(countBy(result.toScore, 'remotive')).toBe(0)
      expect(countBy(result.toScore, 'jobicy')).toBe(5)
      expect(countBy(result.toScore, 'himalayas')).toBe(15)
    })

    test('a small source takes only what it has and the unused guarantee flows to the others', () => {
      const result = capForScoring([...batch('himalayas', 30, 0), ...batch('jobicy', 2, 30), ...batch('remotive', 30, 60)])
      expect(countBy(result.toScore, 'jobicy')).toBe(2)
      expect(countBy(result.toScore, 'remotive')).toBe(5)
      expect(countBy(result.toScore, 'himalayas')).toBe(13)
      expect(result.toScore).toHaveLength(20)
    })
  })

  describe('one source blocked by quota (contributes nothing to the pool)', () => {
    test('the two remaining sources share all 20 slots, each guaranteed its 5', () => {
      // jobicy skipped before the run: only himalayas + remotive reach the pool.
      const result = capForScoring([...batch('himalayas', 30, 0), ...batch('remotive', 30, 60)])
      expect(result.toScore).toHaveLength(20)
      expect(countBy(result.toScore, 'jobicy')).toBe(0)
      expect(countBy(result.toScore, 'remotive')).toBe(5)
      expect(countBy(result.toScore, 'himalayas')).toBe(15)
    })
  })

  describe('Remotive alone', () => {
    test('behaves as the old cap did: the 20 most recent, undated last, rest deferred', () => {
      const input = [...batch('remotive', 25, 1), job('remotive', null, 0)]
      const result = capForScoring(input)

      expect(result.toScore).toHaveLength(20)
      expect(result.toScore.every(j => j.posted_at !== null)).toBe(true)
      expect(result.toScore[0].posted_at!.getTime()).toBeGreaterThan(result.toScore[19].posted_at!.getTime())
      expect(result.deferredCount).toBe(6)
      expect(result.deferredBySource).toEqual({ remotive: 6 })
    })
  })

  test('undated postings are scored last: only when nothing dated is left to take their slot', () => {
    const input = [...batch('himalayas', 18, 0), job('himalayas', null, 1), job('himalayas', null, 2), job('himalayas', null, 3)]
    const result = capForScoring(input)
    expect(result.toScore).toHaveLength(20)
    expect(result.toScore.filter(j => j.posted_at === null)).toHaveLength(2)
    expect(result.toScore.slice(-2).every(j => j.posted_at === null)).toBe(true)
  })

  test('with more sources than cap/5 the guarantee shrinks so it never exceeds the cap', () => {
    const sources: Platform[] = ['himalayas', 'jobicy', 'remotive', 'linkedin', 'manual']
    const result = capForScoring(sources.flatMap(platform => batch(platform, 10)), 12)
    expect(result.toScore).toHaveLength(12)
    for (const platform of sources) expect(countBy(result.toScore, platform)).toBeGreaterThanOrEqual(2)
  })
})
