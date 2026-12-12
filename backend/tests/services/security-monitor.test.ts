// Bloco 4 (security review) — no test file existed for security-monitor.ts before this one
// (confirmed by search across tests/); the user's own condition 4 assumed existing coverage
// that turned out not to exist, flagged explicitly rather than silently written around.
//
// The module keeps its state (requestMap/blockMap/lastAlertMap) at module scope, so every test
// gets a fresh instance via jest.resetModules() + a fresh require() in beforeEach — otherwise
// state would leak between tests. Real timers are never used: startMonitor()'s 60s interval is
// driven by Jest's fake timers instead.

import { createSupabaseFake, type FakeResult } from '../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockSynthesize = jest.fn()
jest.mock('../../src/services/tts', () => ({ synthesize: mockSynthesize }))

let result: FakeResult
let fake: ReturnType<typeof createSupabaseFake>

type SecurityMonitorModule = typeof import('../../src/services/security-monitor')
let trackRequest: SecurityMonitorModule['trackRequest']
let startMonitor: SecurityMonitorModule['startMonitor']
let isBlocked: SecurityMonitorModule['isBlocked']
let onAlert: SecurityMonitorModule['onAlert']

beforeEach(() => {
  jest.resetModules()
  jest.useFakeTimers()
  jest.clearAllMocks()

  result = { data: null, error: null }
  fake = createSupabaseFake(() => result)
  mockFrom.mockImplementation(fake.from)
  mockSynthesize.mockResolvedValue(Buffer.from('fake-audio'))

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('../../src/services/security-monitor') as SecurityMonitorModule
  trackRequest = mod.trackRequest
  startMonitor = mod.startMonitor
  isBlocked = mod.isBlocked
  onAlert = mod.onAlert
})

afterEach(() => {
  jest.useRealTimers()
})

/**
 * Modern fake timers advance Date.now() in lockstep with advanceTimersByTime — trackRequest's
 * entries and analyzeRequests' 60s window filter both read it. Tracking requests at fake t=0 and
 * then advancing by exactly 60_000ms to fire the interval would make every entry exactly 60_000ms
 * old at analysis time, failing the strict `age < 60_000` filter at the boundary. Advancing a
 * small amount first (so entries are NOT stamped at t=0) avoids that off-by-the-window-size trap.
 */
async function trackAndAnalyze(track: () => void): Promise<void> {
  jest.advanceTimersByTime(100)
  track()
  await jest.advanceTimersByTimeAsync(59_900) // completes the 60s tick startMonitor() is waiting on
}

describe('loopback exemption from auto-ban (Bloco 4)', () => {
  test('a loopback IP (safeLoopback=true) making >100 req/min is never blocked, but still gets a suspicious alert', async () => {
    startMonitor()
    const alerts: { type: string }[] = []
    onAlert(a => alerts.push(a))
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    await trackAndAnalyze(() => {
      for (let i = 0; i < 101; i++) trackRequest('127.0.0.1', 200, '/pipeline/runs/abc', true)
    })

    expect(isBlocked('127.0.0.1')).toBe(false)
    expect(fake.queries.some(q => q.table === 'ip_blocklist')).toBe(false)
    expect(alerts.some(a => a.type === 'auto_ban')).toBe(false)
    expect(alerts.some(a => a.type === 'suspicious')).toBe(true)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('127.0.0.1'))
    // No request body/path in the skip log — only IP and count.
    expect(warnSpy.mock.calls[0][0]).not.toMatch(/\/pipeline\/runs\/abc/)

    warnSpy.mockRestore()
  })

  test('a non-loopback IP making >100 req/min is still auto-banned', async () => {
    startMonitor()
    const alerts: { type: string }[] = []
    onAlert(a => alerts.push(a))

    await trackAndAnalyze(() => {
      for (let i = 0; i < 101; i++) trackRequest('203.0.113.5', 200, '/some/path', false)
    })

    expect(isBlocked('203.0.113.5')).toBe(true)
    expect(fake.queries.some(q => q.table === 'ip_blocklist')).toBe(true)
    expect(alerts.some(a => a.type === 'auto_ban')).toBe(true)
  })

  test('a loopback-addressed request that carried a forwarding header (safeLoopback=false) is still bannable', async () => {
    startMonitor()
    const alerts: { type: string }[] = []
    onAlert(a => alerts.push(a))

    // Simulates middleware/logger.ts's isSafeLoopback() refusing the exemption because
    // X-Forwarded-For/Forwarded was present — the caller passes safeLoopback=false in that case.
    await trackAndAnalyze(() => {
      for (let i = 0; i < 101; i++) trackRequest('127.0.0.1', 200, '/some/path', false)
    })

    expect(isBlocked('127.0.0.1')).toBe(true)
    expect(alerts.some(a => a.type === 'auto_ban')).toBe(true)
  })

  test('one non-safe request in the window revokes the exemption for the whole window', async () => {
    startMonitor()
    const alerts: { type: string }[] = []
    onAlert(a => alerts.push(a))

    await trackAndAnalyze(() => {
      for (let i = 0; i < 100; i++) trackRequest('127.0.0.1', 200, '/a', true)
      trackRequest('127.0.0.1', 200, '/b', false) // one request without the exemption
    })

    expect(isBlocked('127.0.0.1')).toBe(true)
    expect(alerts.some(a => a.type === 'auto_ban')).toBe(true)
  })

  test('trackRequest defaults safeLoopback to false when the caller omits it', async () => {
    startMonitor()
    const alerts: { type: string }[] = []
    onAlert(a => alerts.push(a))

    await trackAndAnalyze(() => {
      for (let i = 0; i < 101; i++) trackRequest('198.51.100.9', 200, '/x')
    })

    expect(isBlocked('198.51.100.9')).toBe(true)
  })
})
