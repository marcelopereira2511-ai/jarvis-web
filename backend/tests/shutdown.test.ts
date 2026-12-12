import { createShutdown, ShutdownDeps } from '../src/shutdown'

interface FakeTimer {
  fn: () => void
  ms: number
  unrefCalled: boolean
}

function setup(overrides: Partial<ShutdownDeps> = {}) {
  const timers: FakeTimer[] = []
  const calls: string[] = []
  const deps: ShutdownDeps = {
    saveMemory: null,
    closeSockets: jest.fn(async () => { calls.push('sockets') }),
    closeHttp: jest.fn(async () => { calls.push('http') }),
    exit: jest.fn((code: number) => { calls.push(`exit:${code}`) }),
    log: jest.fn(),
    saveDeadlineMs: 3_000,
    forceExitMs: 5_000,
    setTimer: (fn, ms) => {
      const timer: FakeTimer = { fn, ms, unrefCalled: false }
      timers.push(timer)
      return { unref: () => { timer.unrefCalled = true } }
    },
    ...overrides,
  }
  return { deps, timers, calls, shutdown: createShutdown(deps) }
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

describe('createShutdown', () => {
  it('closes sockets before the HTTP server and exits 0 when nothing needs saving', async () => {
    const { shutdown, calls } = setup()

    shutdown('SIGINT')
    await flush()

    expect(calls).toEqual(['sockets', 'http', 'exit:0'])
  })

  it('saves memory first when there are unsaved interactions', async () => {
    const order: string[] = []
    const { shutdown, calls } = setup({
      saveMemory: async () => { order.push('saved') },
    })

    shutdown('SIGTERM')
    await flush()

    expect(order).toEqual(['saved'])
    expect(calls).toEqual(['sockets', 'http', 'exit:0'])
  })

  it('is idempotent: repeated signals do not close twice, the second one exits at once', async () => {
    const { shutdown, deps, calls } = setup({ closeHttp: jest.fn(() => new Promise<void>(() => undefined)) })

    shutdown('SIGINT')
    shutdown('SIGINT')
    shutdown('SIGINT')
    await flush()

    expect(deps.closeSockets).toHaveBeenCalledTimes(1)
    expect(deps.closeHttp).toHaveBeenCalledTimes(1)
    expect(calls.filter(c => c === 'exit:1')).toHaveLength(2)
  })

  it('gives the memory save its own deadline and carries on when it hangs', async () => {
    const { shutdown, timers, calls } = setup({ saveMemory: () => new Promise<void>(() => undefined) })

    shutdown('SIGINT')
    await flush()
    expect(calls).toEqual([])

    const saveTimer = timers.find(t => t.ms === 3_000)
    expect(saveTimer).toBeDefined()
    saveTimer!.fn()
    await flush()

    expect(calls).toEqual(['sockets', 'http', 'exit:0'])
  })

  it('carries on when the memory save rejects', async () => {
    const { shutdown, calls } = setup({ saveMemory: () => Promise.reject(new Error('model down')) })

    shutdown('SIGINT')
    await flush()

    expect(calls).toEqual(['sockets', 'http', 'exit:0'])
  })

  it('forces exit 1 from an unref-ed backstop timer when closing hangs', async () => {
    const { shutdown, timers, calls } = setup({ closeSockets: () => new Promise<void>(() => undefined) })

    shutdown('SIGINT')
    await flush()
    const backstop = timers.find(t => t.ms === 5_000)

    expect(backstop?.unrefCalled).toBe(true)
    backstop!.fn()
    expect(calls).toEqual(['exit:1'])
  })

  it('still closes HTTP and exits 0 when closing the sockets fails', async () => {
    const { shutdown, calls } = setup({ closeSockets: () => Promise.reject(new Error('boom')) })

    shutdown('SIGINT')
    await flush()

    expect(calls).toEqual(['http', 'exit:0'])
  })
})
