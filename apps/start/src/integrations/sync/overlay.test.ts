import { describe, expect, it } from 'vitest'
import { queries } from '@/integrations/zero'
import { compileQuery, queryShape } from '@/lib/shared/sync/named-query'
import { olderSnapshotFirst, relatedTree, runLocalQuery } from './overlay'

const ctx = { userID: 'u1', organizationId: 'o1', isAnonymous: false }

describe('runLocalQuery', () => {
  it('answers from the freshest copy of a row across snapshots', () => {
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
    const result = runLocalQuery(
      query,
      [
        { shape, data: row('Older') },
        { shape, data: row('Newer') },
      ],
      [],
    ) as { title: string } | undefined
    expect(result?.title).toBe('Newer')
  })
})

describe('olderSnapshotFirst', () => {
  const snapshot = (fetchedAt: number, versions: Record<string, number>) => ({
    fetchedAt,
    grants: new Map(
      Object.entries(versions).map(([scope, version]) => [scope, { scope, version, exp: 0, sig: '' }]),
    ),
  })

  it('puts the snapshot at the newer shared scope version last, even if it arrived first', () => {
    const detail = snapshot(1, { 'user:u1': 11, 'thread:t1': 4 })
    const historyArrivingLate = snapshot(2, { 'user:u1': 10 })
    expect([historyArrivingLate, detail].sort(olderSnapshotFirst)).toEqual([historyArrivingLate, detail])
    expect([detail, historyArrivingLate].sort(olderSnapshotFirst)).toEqual([historyArrivingLate, detail])
  })

  it('falls back to arrival order when no shared scope tells them apart', () => {
    const first = snapshot(1, { 'user:u1': 10 })
    const second = snapshot(2, { 'thread:t1': 3 })
    expect([second, first].sort(olderSnapshotFirst)).toEqual([first, second])
  })
})
