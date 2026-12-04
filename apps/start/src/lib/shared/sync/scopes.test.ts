import { describe, expect, it } from 'vitest'
import { queries } from '@/integrations/zero/queries'
import { knownSyncQueryNames, scopesForQuery } from './scopes'

/** Collects `namespace.name` for every query in the registry. */
function registryQueryNames(): string[] {
  const names: string[] = []
  for (const [namespace, group] of Object.entries(queries as Record<string, unknown>)) {
    if (!group || typeof group !== 'object') continue
    for (const name of Object.keys(group)) {
      // '~' holds Zero's registry metadata, not a query.
      if (!name.startsWith('~')) names.push(`${namespace}.${name}`)
    }
  }
  return names.sort()
}

describe('sync scopes', () => {
  it('declares scopes for every registered query (and nothing else)', () => {
    expect(knownSyncQueryNames().sort()).toEqual(registryQueryNames())
  })

  it('scopes queries to the caller and the ids in their arguments', () => {
    const ctx = { userID: 'u1', organizationId: 'o1' }
    expect(scopesForQuery('messages.byThread', { threadId: 't1' }, ctx)).toEqual(['thread:t1', 'org:o1'])
    expect(scopesForQuery('orgBilling.currentUsageSummary', undefined, ctx)).toEqual(['billing:o1'])
    expect(scopesForQuery('threads.historyPage', { limit: 1 }, ctx)).toEqual(['user:u1'])
    expect(scopesForQuery('projects.byId', { projectId: 'p1' }, ctx)).toEqual(['project:p1', 'org:o1'])
    expect(scopesForQuery('orgPolicy.current', undefined, { userID: 'u1' })).toEqual([])
    expect(() => scopesForQuery('nope.nothing', {}, ctx)).toThrow()
  })
})
