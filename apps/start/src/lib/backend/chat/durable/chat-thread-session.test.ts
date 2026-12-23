import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const markFailed = vi.fn()
const active = new Map<string, { userId: string; streamId: string }>()

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown
    env: unknown
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))
vi.mock('../runtime/chat-runtime', () => ({
  ChatRuntime: { run: async () => markFailed() },
}))
vi.mock('../services/thread.service', () => ({ ThreadService: {} }))
vi.mock('../services/stream-resume.service', () => ({
  findActiveGenerationForThread: (threadId: string) => active.get(threadId) ?? null,
}))
vi.mock('@/lib/backend/platform/ai-default-provider', () => ({
  installAiDefaultProviderOverride: () => undefined,
}))
vi.mock('../http/chat-route-handlers', () => ({
  handleChatRequest: vi.fn(async () => new Response('ok')),
}))

function fakeState() {
  const data = new Map<string, unknown>()
  let alarm: number | null = null
  return {
    data,
    getAlarmTime: () => alarm,
    state: {
      id: { toString: () => 'id' },
      waitUntil: () => undefined,
      blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
      storage: {
        get: async (key: string) => data.get(key),
        put: async (key: string, value: unknown) => void data.set(key, value),
        delete: async (key: string) => data.delete(key),
        getAlarm: async () => alarm,
        setAlarm: async (time: number) => void (alarm = time),
        deleteAlarm: async () => void (alarm = null),
      },
    },
  }
}

async function makeSession(state = fakeState()) {
  const { ChatThreadSession } = await import('./chat-thread-session')
  const session = new ChatThreadSession(state.state as never, {} as never)
  return { session, state }
}

function turn(threadId: string) {
  return new Request('https://rift.test/api/chat', {
    method: 'POST',
    body: '{}',
    headers: { 'x-rift-thread-id': threadId },
  })
}

// The module graph is large; load it once with a generous budget so the
// first test does not pay for it under a busy parallel run.
beforeAll(async () => {
  await import('./chat-thread-session')
}, 30_000)

beforeEach(() => {
  markFailed.mockReset()
  active.clear()
})

describe('ChatThreadSession recovery', () => {
  it('records a marker for a started turn and keeps checking while it streams', async () => {
    const { session, state } = await makeSession()
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await session.fetch(turn('t1'))
    expect(state.data.get('generation')).toMatchObject({ threadId: 't1' })
    expect(state.getAlarmTime()).not.toBeNull()

    await session.alarm()
    expect(state.data.has('generation')).toBe(true)
    expect(markFailed).not.toHaveBeenCalled()
  })

  it('settles the marker once its turn is over, in this instance too', async () => {
    // Covers a turn whose finalization could not write its status; after a
    // normal finish the conditional update changes nothing.
    const { session, state } = await makeSession()
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await session.fetch(turn('t1'))
    active.clear()
    await session.alarm()
    expect(markFailed).toHaveBeenCalledOnce()
    expect(state.data.has('generation')).toBe(false)
  })

  it('arms recovery before the turn runs', async () => {
    const { session, state } = await makeSession()
    const { handleChatRequest } = await import('../http/chat-route-handlers')
    let armedBeforeTurn = false
    vi.mocked(handleChatRequest).mockImplementationOnce(async () => {
      armedBeforeTurn = state.data.has('generation') && state.getAlarmTime() !== null
      return new Response('ok')
    })
    await session.fetch(turn('t1'))
    expect(armedBeforeTurn).toBe(true)
  })

  it('settles the marker of a rejected turn without touching anything else', async () => {
    const { session, state } = await makeSession()
    await session.fetch(turn('t1'))
    await session.alarm()
    // The conditional update finds no pending/generating status to change.
    expect(markFailed).toHaveBeenCalledOnce()
    expect(state.data.has('generation')).toBe(false)
  })

  it('marks the thread failed when a restarted instance finds a dead instance marker', async () => {
    const shared = fakeState()
    const first = await makeSession(shared)
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await first.session.fetch(turn('t1'))

    // Restart: registry is empty and a new instance handles the alarm,
    // even if a rejected POST reached it first.
    active.clear()
    const second = await makeSession(shared)
    await second.session.fetch(turn('t1'))
    await second.session.alarm()
    expect(markFailed).toHaveBeenCalledOnce()
    expect(shared.data.has('generation')).toBe(false)
  })

  it('keeps watching a long generation in its own instance', async () => {
    const { session, state } = await makeSession()
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await session.fetch(turn('t1'))
    const marker = state.data.get('generation') as { startedAt: number }
    state.data.set('generation', { ...marker, startedAt: Date.now() - 60 * 60_000 })
    await session.alarm()
    expect(markFailed).not.toHaveBeenCalled()
    expect(state.data.has('generation')).toBe(true)
  })

  it('does not fail a new turn that is still starting when a dead marker is checked', async () => {
    const shared = fakeState()
    const first = await makeSession(shared)
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await first.session.fetch(turn('t1'))
    active.clear()

    // The new turn has written its status but not registered its stream yet.
    const { handleChatRequest } = await import('../http/chat-route-handlers')
    let finishTurn!: () => void
    vi.mocked(handleChatRequest).mockImplementationOnce(
      () => new Promise((resolve) => (finishTurn = () => resolve(new Response('ok')))),
    )
    const second = await makeSession(shared)
    const starting = second.session.fetch(turn('t1'))
    await second.session.alarm()
    expect(markFailed).not.toHaveBeenCalled()
    expect(shared.data.has('generation')).toBe(true)
    finishTurn()
    await starting
  })

  it('keeps a dead marker and retries when recovery fails', async () => {
    const shared = fakeState()
    const first = await makeSession(shared)
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await first.session.fetch(turn('t1'))
    active.clear()

    markFailed.mockImplementationOnce(() => {
      throw new Error('database down')
    })
    const second = await makeSession(shared)
    const before = shared.getAlarmTime()
    await second.session.alarm()
    expect(shared.data.has('generation')).toBe(true)
    expect(shared.getAlarmTime()).not.toBe(before)

    await second.session.alarm()
    expect(markFailed).toHaveBeenCalledTimes(2)
    expect(shared.data.has('generation')).toBe(false)
  })

  it('leaves no recovery behind for a request rejected before any turn', async () => {
    const { session, state } = await makeSession()
    const { handleChatRequest } = await import('../http/chat-route-handlers')
    vi.mocked(handleChatRequest).mockImplementationOnce(async () => new Response('no', { status: 403 }))
    await session.fetch(turn('t1'))
    expect(state.data.has('generation')).toBe(false)
  })

  it("restores an earlier turn's marker when a later request is rejected", async () => {
    const { session, state } = await makeSession()
    active.set('t1', { userId: 'u1', streamId: 's1' })
    await session.fetch(turn('t1'))
    const earlier = state.data.get('generation')
    active.clear()

    const { handleChatRequest } = await import('../http/chat-route-handlers')
    vi.mocked(handleChatRequest).mockImplementationOnce(async () => new Response('no', { status: 400 }))
    await session.fetch(turn('t1'))
    expect(state.data.get('generation')).toEqual(earlier)
  })

  it("keeps recovery for a POST still setting up when an earlier overlapping one is rejected", async () => {
    const { session, state } = await makeSession()
    const { handleChatRequest } = await import('../http/chat-route-handlers')
    let rejectA!: () => void
    let finishB!: () => void
    vi.mocked(handleChatRequest)
      // A starts first (no marker before it) and is rejected later.
      .mockImplementationOnce(
        () => new Promise((resolve) => (rejectA = () => resolve(new Response('no', { status: 400 })))),
      )
      // B starts second and is still setting up its turn when A is rejected.
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishB = () => {
              active.set('t1', { userId: 'u1', streamId: 'sB' })
              resolve(new Response('ok'))
            }
          }),
      )

    const a = session.fetch(turn('t1'))
    const b = session.fetch(turn('t1'))
    await new Promise((r) => setTimeout(r, 0))
    rejectA()
    await a
    expect(state.data.has('generation')).toBe(true)

    finishB()
    await b
    expect(state.data.has('generation')).toBe(true)
  })
})
