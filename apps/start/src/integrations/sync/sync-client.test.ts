import { describe, expect, it, vi } from 'vitest'
import { mutators, queries } from '@/integrations/zero'
import type { SyncMutationResult } from '@/lib/shared/sync/protocol'
import { SyncClient } from './sync-client'

const ctx = { userID: 'u1', organizationId: 'o1', isAnonymous: false }

function thread(overrides: Record<string, unknown>) {
  return {
    id: overrides.threadId,
    userId: 'u1',
    title: 'Untitled',
    pinned: false,
    visibility: 'visible',
    projectId: null,
    ownerOrgId: 'o1',
    updatedAt: 1,
    ...overrides,
  }
}

/** In-memory fake of /api/sync/query and /api/sync/mutate. */
function fakeServer(initialThreads: Array<Record<string, unknown>>) {
  let threads = initialThreads.map((t) => ({ ...t }))
  let version = 1
  const batches: string[][] = []
  let mutationResult: (name: string, args: any) => SyncMutationResult = (name, args) => {
    if (name === 'threads.rename') {
      threads = threads.map((t) => (t.threadId === args.threadId ? { ...t, title: args.title, userSetTitle: true } : t))
    }
    if (name === 'threads.create') {
      threads = [...threads, thread({ threadId: args.threadId, title: 'Nuevo Chat', updatedAt: args.createdAt })]
    }
    if (name === 'threads.setPinned') {
      threads = threads.map((t) => (t.threadId === args.threadId ? { ...t, pinned: args.pinned } : t))
    }
    version += 1
    return { type: 'success', scopes: { 'user:u1': version } }
  }
  let releaseQuery: (() => void) | null = null
  let holdQueries = false
  let failQueries = 0
  let identityChanged = false
  const failingQueryNames = new Set<string>()

  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (identityChanged) return new Response('changed', { status: 409 })
    if (url.endsWith('/api/sync/mutate')) {
      return Response.json(mutationResult(body.name, body.args))
    }
    if (holdQueries) await new Promise<void>((resolve) => (releaseQuery = resolve))
    if (failQueries > 0) {
      failQueries -= 1
      return new Response('down', { status: 503 })
    }
    batches.push(body.queries.map((q: any) => q.name))
    const results: Record<string, unknown> = {}
    for (const q of body.queries) {
      if (failingQueryNames.has(q.name)) {
        results[q.key] = { ok: false, error: 'database_error:57P01' }
        continue
      }
      const sorted = [...threads].sort((a: any, b: any) =>
        a.pinned === b.pinned ? b.updatedAt - a.updatedAt : a.pinned ? -1 : 1,
      )
      const data =
        q.name === 'threads.byId'
          ? (threads.find((t) => t.threadId === q.args.threadId) ?? null)
          : q.name === 'orgBilling.currentSummary'
            ? { id: 'o1', name: 'Org', subscriptions: [], entitlementSnapshots: [], members: [] }
            : sorted
      results[q.key] = {
        ok: true,
        result: { data, scopes: [{ scope: 'user:u1', version, exp: Date.now() + 60_000, sig: 's' }] },
      }
    }
    return Response.json({ results })
  })

  return {
    fetchImpl,
    batches,
    get threads() {
      return threads
    },
    setMutationResult(fn: typeof mutationResult) {
      mutationResult = fn
    },
    hold() {
      holdQueries = true
    },
    release() {
      holdQueries = false
      releaseQuery?.()
    },
    failNextQueries(count: number) {
      failQueries = count
    },
    failQueriesNamed(name: string, fail: boolean) {
      if (fail) failingQueryNames.add(name)
      else failingQueryNames.delete(name)
    },
    changeIdentity() {
      identityChanged = true
    },
    bump(change: (t: typeof threads) => typeof threads) {
      threads = change(threads)
      version += 1
      return version
    },
  }
}

function client(server: ReturnType<typeof fakeServer>) {
  return new SyncClient(ctx, { fetch: server.fetchImpl as never, connectSocket: false })
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('SyncClient', () => {
  it('batches queries mounted together and reports complete results', async () => {
    const server = fakeServer([thread({ threadId: 't1', updatedAt: 2 }), thread({ threadId: 't2' })])
    const sync = client(server)
    const list = queries.threads.historyPage({ limit: 10, dir: 'forward' })
    const one = queries.threads.byId({ threadId: 't1' })
    expect(sync.view(list)).toEqual([[], { type: 'unknown' }])
    expect(sync.view(one)).toEqual([undefined, { type: 'unknown' }])

    sync.retain(list)
    sync.retain(one)
    await flush()
    await flush()

    expect(server.batches).toEqual([['threads.historyPage', 'threads.byId']])
    const [rows, details] = sync.view(list)
    expect(details.type).toBe('complete')
    expect((rows as any[]).map((r) => r.threadId)).toEqual(['t1', 't2'])
    expect((sync.view(one)[0] as any).threadId).toBe('t1')
  })

  it('applies a mutation optimistically, keeps it through confirmation, then shows server data', async () => {
    const server = fakeServer([thread({ threadId: 't1', updatedAt: 2 }), thread({ threadId: 't2' })])
    const sync = client(server)
    const list = queries.threads.historyPage({ limit: 10, dir: 'forward' })
    sync.retain(list)
    // setPinned reads the active organization; the sidebar keeps it cached.
    sync.retain(queries.orgBilling.currentSummary({ organizationId: 'o1' }))
    await flush()
    await flush()

    const views: string[] = []
    sync.subscribe(sync.keyFor(list), () => {
      const rows = sync.view(list)[0] as any[]
      views.push(rows.map((r) => `${r.threadId}:${r.pinned ? 'P' : '-'}`).join(','))
    })

    server.hold()
    const result = sync.mutate(mutators.threads.setPinned({ threadId: 't2', pinned: true }))
    expect(await result.client).toEqual({ type: 'success' })
    // Pinned thread jumps to the top before the server answers.
    expect(views.at(-1)).toBe('t2:P,t1:-')

    await flush()
    server.release()
    expect(await result.server).toEqual({ type: 'success' })
    expect(views.at(-1)).toBe('t2:P,t1:-')
    // Never flickered back to the unpinned order.
    expect(views).not.toContain('t1:-,t2:-')
  })

  it('rolls back an optimistic write when the server rejects it', async () => {
    const server = fakeServer([thread({ threadId: 't1', title: 'Old' })])
    server.setMutationResult(() => ({ type: 'error', error: { type: 'app', message: 'nope' } }))
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    await flush()
    await flush()

    const result = sync.mutate(mutators.threads.rename({ threadId: 't1', title: 'New' }))
    await result.client
    expect((sync.view(one)[0] as any).title).toBe('New')
    expect(await result.server).toEqual({ type: 'error', error: { type: 'app', message: 'nope' } })
    expect((sync.view(one)[0] as any).title).toBe('Old')
  })

  it('refetches live queries on a poke for a newer scope version', async () => {
    const server = fakeServer([thread({ threadId: 't1', title: 'A' })])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    await flush()
    await flush()

    const version = server.bump((t) => t.map((row) => ({ ...row, title: 'From another device' })))
    await sync.applyPoke({ 'user:u1': version })
    expect((sync.view(one)[0] as any).title).toBe('From another device')

    // An older or equal version does not refetch.
    const before = server.batches.length
    await sync.applyPoke({ 'user:u1': version })
    expect(server.batches.length).toBe(before)
  })

  it('still sends a mutation whose local run fails and reports the server result', async () => {
    const server = fakeServer([thread({ threadId: 't1' })])
    const sync = client(server)
    // No organization cached: setPinned cannot run locally.
    const result = sync.mutate(mutators.threads.setPinned({ threadId: 't1', pinned: true }))
    expect(await result.client).toEqual({ type: 'success' })
    expect(server.threads[0].pinned).toBe(true)
  })

  it('lets a mutation issued right after another see its optimistic writes', async () => {
    const server = fakeServer([])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 'n2' })
    sync.retain(one)
    server.hold()
    sync.mutate(
      mutators.threads.create({ threadId: 'n2', createdAt: 5, modelId: 'alibaba/qwen3.8-omni-flash', disabledToolKeys: [] }),
    )
    // Same tick: rename reads the thread created above.
    const rename = sync.mutate(mutators.threads.rename({ threadId: 'n2', title: 'Second' }))
    expect(await rename.client).toEqual({ type: 'success' })
    expect((sync.view(one)[0] as any)?.title).toBe('Second')
    server.release()
  })

  it('keeps a confirmed optimistic write until a refetch succeeds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const server = fakeServer([thread({ threadId: 't1', title: 'Old' })])
      const sync = client(server)
      const one = queries.threads.byId({ threadId: 't1' })
      sync.retain(one)
      await vi.advanceTimersByTimeAsync(10)

      // Every refetch attempt fails: the confirmed rename must stay on screen.
      server.failNextQueries(100)
      const result = sync.mutate(mutators.threads.rename({ threadId: 't1', title: 'New' }))
      await result.client
      await vi.advanceTimersByTimeAsync(30_000)
      await result.server
      expect((sync.view(one)[0] as any).title).toBe('New')

      // Later the server is reachable again and a poke arrives.
      server.failNextQueries(0)
      await sync.applyPoke({ 'user:u1': 999 })
      expect((sync.view(one)[0] as any).title).toBe('New')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a created thread through byId before the server has it', async () => {
    const server = fakeServer([])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 'new' })
    sync.retain(one)
    server.hold()
    const result = sync.mutate(
      mutators.threads.create({
        threadId: 'new',
        createdAt: 5,
        modelId: 'alibaba/qwen3.8-omni-flash',
        disabledToolKeys: [],
      }),
    )
    await result.client
    const row = sync.view(one)[0] as any
    expect(row?.threadId).toBe('new')
    server.release()
  })

  it('retries a live query whose fetch failed instead of leaving it stale', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const server = fakeServer([thread({ threadId: 't1', title: 'A' })])
      const sync = client(server)
      const one = queries.threads.byId({ threadId: 't1' })
      sync.retain(one)
      await vi.advanceTimersByTimeAsync(10)

      const version = server.bump((t) => t.map((row) => ({ ...row, title: 'B' })))
      // More failures than one batch retries: the batch gives up.
      server.failNextQueries(6)
      void sync.applyPoke({ 'user:u1': version })
      // The batch's own retries take ~19s.
      await vi.advanceTimersByTimeAsync(20_000)
      expect((sync.view(one)[0] as any).title).toBe('A')

      // The client is still behind the poked version, so it tries again.
      await vi.advanceTimersByTimeAsync(10_000)
      expect((sync.view(one)[0] as any).title).toBe('B')
    } finally {
      vi.useRealTimers()
    }
  })

  it('omits args for queries that take none', async () => {
    const server = fakeServer([])
    const sync = client(server)
    sync.retain(queries.orgBilling.currentUsageSummary())
    await flush()
    await flush()
    const body = JSON.parse(String(server.fetchImpl.mock.calls[0][1].body))
    expect('args' in body.queries[0]).toBe(false)
  })

  it('does no I/O before start() and none after dispose()', async () => {
    const server = fakeServer([thread({ threadId: 't1' })])
    const sync = client(server)
    expect(server.fetchImpl).not.toHaveBeenCalled()
    const one = queries.threads.byId({ threadId: 't1' })
    server.hold()
    sync.retain(one)
    await flush()
    sync.dispose()
    server.release()
    await flush()
    await flush()
    expect(sync.view(one)[1].type).toBe('unknown')
  })

  it('sends the identity it was built for with every request', async () => {
    const server = fakeServer([thread({ threadId: 't1' })])
    const sync = client(server)
    sync.retain(queries.threads.byId({ threadId: 't1' }))
    await flush()
    await sync.mutate(mutators.threads.rename({ threadId: 't1', title: 'X' })).server
    for (const [, init] of server.fetchImpl.mock.calls) {
      expect(JSON.parse(String(init.body)).identity).toEqual({ userID: 'u1', organizationId: 'o1' })
    }
  })

  it('reports a mutation refused because the session changed identity, and rolls it back', async () => {
    const server = fakeServer([thread({ threadId: 't1', title: 'Old' })])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    await flush()
    await flush()
    server.changeIdentity()
    const result = sync.mutate(mutators.threads.rename({ threadId: 't1', title: 'New' }))
    expect(await result.server).toEqual({
      type: 'error',
      error: { type: 'app', message: 'identity_changed' },
    })
    expect((sync.view(one)[0] as any).title).toBe('Old')
  })

  it('works after start, dispose and start again (StrictMode effects)', async () => {
    const server = fakeServer([thread({ threadId: 't1' })])
    const sync = client(server)
    sync.start()
    sync.dispose()
    sync.start()
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    await flush()
    await flush()
    expect(sync.view(one)[1].type).toBe('complete')
    sync.dispose()
  })

  it('stops overlaying a confirmed write on snapshots that already contain it', async () => {
    const server = fakeServer([thread({ threadId: 't1', title: 'Old' })])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    sync.retain(queries.threads.historyPage({ limit: 10, dir: 'forward' }))
    await flush()
    await flush()

    // The history list cannot refresh, so the rename stays pending for it.
    server.failQueriesNamed('threads.historyPage', true)
    await sync.mutate(mutators.threads.rename({ threadId: 't1', title: 'New' })).server
    await flush()
    await flush()

    // Another device renames again; the detail query must show it.
    const version = server.bump((t) => t.map((row) => ({ ...row, title: 'Remote' })))
    await sync.applyPoke({ 'user:u1': version })
    expect((sync.view(one)[0] as any).title).toBe('Remote')
  })

  it('splits more queries than one batch allows into several requests', async () => {
    const server = fakeServer([])
    const sync = client(server)
    for (let i = 0; i < 70; i += 1) sync.retain(queries.threads.byId({ threadId: `t${i}` }))
    await flush()
    await flush()
    expect(server.batches.map((batch) => batch.length).sort((a, b) => b - a)).toEqual([64, 6])
  })

  it('keeps one request in flight per query and sends a single follow-up for changes meanwhile', async () => {
    const server = fakeServer([thread({ threadId: 't1', title: 'A' })])
    const sync = client(server)
    const one = queries.threads.byId({ threadId: 't1' })
    sync.retain(one)
    await flush()
    await flush()
    const before = server.batches.length

    server.hold()
    const first = server.bump((t) => t.map((row) => ({ ...row, title: 'B' })))
    void sync.applyPoke({ 'user:u1': first })
    await flush()
    // Three more changes land while that request is held.
    for (const title of ['C', 'D', 'E']) {
      const version = server.bump((t) => t.map((row) => ({ ...row, title })))
      void sync.applyPoke({ 'user:u1': version })
    }
    await flush()
    server.release()
    await flush()
    await flush()
    await flush()

    expect(server.batches.length - before).toBe(2)
    expect((sync.view(one)[0] as any).title).toBe('E')
  })

  it('shows an optimistic write in a query first mounted after it', async () => {
    const server = fakeServer([])
    const sync = client(server)
    server.hold()
    const created = sync.mutate(
      mutators.threads.create({
        threadId: 'later',
        createdAt: 5,
        modelId: 'alibaba/qwen3.8-omni-flash',
        disabledToolKeys: [],
      }),
    )
    await created.client
    // Navigation to the new thread happens only now, server still pending.
    const one = queries.threads.byId({ threadId: 'later' })
    expect((sync.view(one)[0] as any)?.threadId).toBe('later')
    server.release()
  })
})
