import { describe, expect, it } from 'vitest'
import { queries } from '@/integrations/zero'
import { compileQuery, queryShape } from '@/lib/shared/sync/named-query'
import { AmbiguousLocalRead, relatedTree, runLocalQuery } from './overlay'

const ctx = { userID: 'u1', organizationId: 'o1', isAnonymous: false }
const query = queryShape(compileQuery(queries.threads.byId({ threadId: 't1' }), ctx))
const shape = { ast: query.ast, singular: true, related: relatedTree(query.ast) }

const row = (title: string) => ({
  id: 't1',
  threadId: 't1',
  userId: 'u1',
  title,
  visibility: 'visible',
  ownerOrgId: 'o1',
})
const grants = (versions: Record<string, number>) =>
  new Map(Object.entries(versions).map(([scope, version]) => [scope, { scope, version, exp: 0, sig: '' }]))
const read = (snapshots: Array<{ title: string; versions: Record<string, number> }>) =>
  runLocalQuery(
    query,
    snapshots.map(({ title, versions }) => ({ shape, data: row(title), grants: grants(versions) })),
    [],
  ) as { title: string } | undefined

describe('runLocalQuery', () => {
  it('uses the copy that is newest on the scopes the copies share, in any order', () => {
    const detail = { title: 'Newer', versions: { 'user:u1': 11, 'thread:t1': 4 } }
    const history = { title: 'Older', versions: { 'user:u1': 10 } }
    expect(read([detail, history])?.title).toBe('Newer')
    expect(read([history, detail])?.title).toBe('Newer')
  })

  it('accepts copies that agree even when their versions cannot be compared', () => {
    const a = { title: 'Same', versions: { 'user:u1': 10 } }
    const b = { title: 'Same', versions: { 'thread:t1': 3 } }
    expect(read([a, b])?.title).toBe('Same')
  })

  it('refuses to guess between disagreeing copies with no shared scope', () => {
    const a = { title: 'One', versions: { 'user:u1': 10 } }
    const b = { title: 'Two', versions: { 'thread:t1': 3 } }
    expect(() => read([a, b])).toThrow(AmbiguousLocalRead)
  })

  it('treats equal versions as no evidence when copies disagree', () => {
    const a = { title: 'One', versions: { 'user:u1': 10 } }
    const b = { title: 'Two', versions: { 'user:u1': 10 } }
    expect(() => read([a, b])).toThrow(AmbiguousLocalRead)
  })
})
