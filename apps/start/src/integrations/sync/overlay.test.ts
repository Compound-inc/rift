import { describe, expect, it } from 'vitest'
import { queries } from '@/integrations/zero'
import { compileQuery, queryShape } from '@/lib/shared/sync/named-query'
import { AmbiguousLocalRead, relatedTree, runLocalQuery } from './overlay'

const ctx = { userID: 'u1', organizationId: 'o1', isAnonymous: false }
const byId = (threadId: string) =>
  queryShape(compileQuery(queries.threads.byId({ threadId }), ctx))
const query = byId('t1')
const shape = { ast: query.ast, singular: true, related: relatedTree(query.ast) }

const thread = (threadId: string, overrides: Record<string, unknown> = {}) => ({
  id: threadId,
  threadId,
  userId: 'u1',
  title: 'Title',
  visibility: 'visible',
  ownerOrgId: 'o1',
  ...overrides,
})
const read = (q: typeof query, rows: Array<Record<string, unknown>>) =>
  runLocalQuery(
    q,
    rows.map((data) => ({ shape, data })),
    [],
  ) as { title: string } | undefined

describe('runLocalQuery', () => {
  it('uses a row whose cached copies agree, comparing JSON columns by value', () => {
    const a = thread('t1', { activeChildByParent: { m1: 'm2' } })
    const b = thread('t1', { activeChildByParent: { m1: 'm2' } })
    expect(read(query, [a, b])?.title).toBe('Title')
  })

  it('refuses to guess between disagreeing copies of a row the read needs', () => {
    expect(() =>
      read(query, [thread('t1', { title: 'One' }), thread('t1', { title: 'Two' })]),
    ).toThrow(AmbiguousLocalRead)
  })

  it('ignores disagreeing copies of rows the read cannot match', () => {
    const rows = [
      thread('t1', { title: 'Wanted' }),
      thread('t2', { title: 'One' }),
      thread('t2', { title: 'Two' }),
    ]
    expect(read(query, rows)?.title).toBe('Wanted')
  })
})
