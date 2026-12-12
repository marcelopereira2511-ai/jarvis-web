import { createThrottle, createConcurrencyLimiter, normalizeWebsite, normalizeWebsiteKey, detectToolsMentioned } from '../../../../src/services/agents/sales/shared'

describe('createThrottle', () => {
  test('paces successive calls at least rateLimitMs apart by start time', async () => {
    const throttled = createThrottle(60)
    const timestamps: number[] = []

    await Promise.all([
      throttled(async () => {
        timestamps.push(Date.now())
      }),
      throttled(async () => {
        timestamps.push(Date.now())
      }),
      throttled(async () => {
        timestamps.push(Date.now())
      }),
    ])

    expect(timestamps).toHaveLength(3)
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(50)
    expect(timestamps[2] - timestamps[1]).toBeGreaterThanOrEqual(50)
  })

  test('a slow call does not block a later call from starting beyond its own pacing delay', async () => {
    // Regression test for the exact bug fixed in round 2: the throttle used to
    // chain the next call on the FULL completion of the previous call's fn(),
    // fully serializing work that should only be paced by start time.
    const throttled = createThrottle(50)
    const order: string[] = []

    const slow = throttled(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
      order.push('slow-done')
      return 'slow'
    })
    const fast = throttled(async () => {
      order.push('fast-started')
      return 'fast'
    })

    const startedAt = Date.now()
    await fast
    const fastDuration = Date.now() - startedAt

    // fast's fn() should start ~50ms in (its own pacing delay), not wait for
    // slow's 300ms fn() to finish.
    expect(fastDuration).toBeLessThan(200)
    expect(order[0]).toBe('fast-started')

    await slow // let it finish so the test doesn't leave a dangling timer
  })

  test('independent createThrottle() instances do not share pacing', async () => {
    const throttledA = createThrottle(50)
    const throttledB = createThrottle(50)

    const start = Date.now()
    await Promise.all([throttledA(async () => 'a'), throttledB(async () => 'b')])
    const duration = Date.now() - start

    // Both fire ~immediately since they're unrelated clocks — a shared clock
    // would force the second one to wait ~50ms.
    expect(duration).toBeLessThan(40)
  })
})

describe('createConcurrencyLimiter', () => {
  test('never runs more than maxConcurrent calls at once', async () => {
    const limited = createConcurrencyLimiter(1)
    let active = 0
    let maxObserved = 0

    function track() {
      active++
      maxObserved = Math.max(maxObserved, active)
      return new Promise(resolve => setTimeout(resolve, 30)).then(() => {
        active--
        return 'done'
      })
    }

    await Promise.all([limited(track), limited(track), limited(track)])

    expect(maxObserved).toBe(1)
  })

  test('allows up to maxConcurrent calls to genuinely overlap', async () => {
    const limited = createConcurrencyLimiter(2)
    let active = 0
    let maxObserved = 0

    function track() {
      active++
      maxObserved = Math.max(maxObserved, active)
      return new Promise(resolve => setTimeout(resolve, 30)).then(() => {
        active--
        return 'done'
      })
    }

    await Promise.all([limited(track), limited(track), limited(track)])

    expect(maxObserved).toBe(2)
  })

  test('a call that throws still releases its slot for the next queued call', async () => {
    const limited = createConcurrencyLimiter(1)
    const order: string[] = []

    const first = limited(async () => {
      order.push('first-start')
      throw new Error('boom')
    })
    const second = limited(async () => {
      order.push('second-start')
      return 'ok'
    })

    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBe('ok')
    expect(order).toEqual(['first-start', 'second-start'])
  })
})

describe('normalizeWebsite', () => {
  test('leaves an already-absolute URL unchanged', () => {
    expect(normalizeWebsite('https://example.nl')).toBe('https://example.nl')
    expect(normalizeWebsite('http://example.nl')).toBe('http://example.nl')
  })

  test('prepends https:// to a bare domain', () => {
    expect(normalizeWebsite('example.nl')).toBe('https://example.nl')
  })
})

describe('normalizeWebsiteKey', () => {
  test('strips protocol, www, and trailing slash — all forms normalize the same', () => {
    expect(normalizeWebsiteKey('https://www.Example.nl/')).toBe('example.nl')
    expect(normalizeWebsiteKey('http://example.nl')).toBe('example.nl')
    expect(normalizeWebsiteKey('example.nl')).toBe('example.nl')
    expect(normalizeWebsiteKey('www.example.nl')).toBe('example.nl')
  })

  test('discards a path, keeping only the hostname', () => {
    expect(normalizeWebsiteKey('https://example.nl/en/contact')).toBe('example.nl')
  })
})

describe('detectToolsMentioned', () => {
  test('detects known tools by word-boundary match', () => {
    expect(detectToolsMentioned('We use WhatsApp and Slack daily.')).toEqual(
      expect.arrayContaining(['whatsapp', 'slack'])
    )
  })

  test('does not false-positive on a tool name embedded in another word', () => {
    expect(detectToolsMentioned('Our clients are never disappointed.')).not.toContain('sap')
  })
})
