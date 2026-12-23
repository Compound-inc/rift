import { afterEach, describe, expect, it, vi } from 'vitest'

const created: Array<{ config: Record<string, unknown> }> = []

vi.mock('pg', () => {
  class Pool {
    options: Record<string, unknown>
    constructor(config: Record<string, unknown> = {}) {
      this.options = config
      created.push({ config })
    }
    on() {
      return this
    }
    async connect() {
      return { pool: this, release: () => undefined }
    }
    async query(text: string) {
      return { rows: [{ text, connectionString: this.options.connectionString }] }
    }
    async end() {}
  }
  return { Pool }
})

afterEach(() => {
  created.length = 0
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function load() {
  const pool = await import('./zero-upstream-pool')
  const scope = await import('@/lib/backend/platform/request-scope')
  return { ...pool, ...scope }
}

describe('upstream pool facade', () => {
  it('gives every request scope its own pool built from Hyperdrive', async () => {
    vi.stubEnv('ZERO_UPSTREAM_DB', 'postgres://env')
    const { requireZeroUpstreamPool, runInRequestScope } = await load()
    const facade = requireZeroUpstreamPool()
    const bindings = { HYPERDRIVE: { connectionString: 'postgres://hyperdrive' } }

    const [a, b] = await Promise.all([
      runInRequestScope({ bindings, label: 'a' }, () => facade.query('select 1')),
      runInRequestScope({ bindings, label: 'b' }, () => facade.query('select 1')),
    ])
    expect(a.rows[0].connectionString).toBe('postgres://hyperdrive')
    expect(b.rows[0].connectionString).toBe('postgres://hyperdrive')
    // facade + one backing pool per scope
    expect(created.filter((c) => c.config.connectionString)).toHaveLength(2)
  })

  it('reuses the scope pool within one request', async () => {
    vi.stubEnv('ZERO_UPSTREAM_DB', 'postgres://env')
    const { requireZeroUpstreamPool, runInRequestScope } = await load()
    const facade = requireZeroUpstreamPool()
    await runInRequestScope({ bindings: undefined, label: 'one' }, async () => {
      const first = (await facade.connect()) as unknown as { pool: unknown }
      const second = (await facade.connect()) as unknown as { pool: unknown }
      expect(first.pool).toBe(second.pool)
    })
  })

  it('falls back to one process pool from ZERO_UPSTREAM_DB outside a scope', async () => {
    vi.stubEnv('ZERO_UPSTREAM_DB', 'postgres://env')
    const { requireZeroUpstreamPool } = await load()
    const facade = requireZeroUpstreamPool()
    const first = await facade.query('select 1')
    await facade.query('select 2')
    expect(first.rows[0].connectionString).toBe('postgres://env')
    expect(created.filter((c) => c.config.connectionString)).toHaveLength(1)
  })

  it('reports no database when nothing is configured', async () => {
    vi.stubEnv('ZERO_UPSTREAM_DB', '')
    const { getZeroUpstreamPool } = await load()
    expect(getZeroUpstreamPool()).toBeNull()
  })
})
