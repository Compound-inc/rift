import { describe, expect, it } from 'vitest'
import { queries } from '@/integrations/zero'
import { compileQuery } from '@/lib/shared/sync/named-query'
import { relatedTree, runLocalQuery } from './overlay'

const ctx = { userID: 'u1', organizationId: 'o1', isAnonymous: false }

describe('runLocalQuery', () => {
  it('answers from the freshest copy of a row across snapshots', () => {
    const query = compileQuery(queries.threads.byId({ threadId: 't1' }), ctx)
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
