import { describe, expect, it } from 'vitest'
import { grantedScopes } from './sync-grants'

describe('grantedScopes', () => {
  it('keeps allowed scopes as declared', () => {
    expect(grantedScopes(['org:o1'], new Set(['org:o1']), 'user:u1')).toEqual(['org:o1'])
  })

  it("stands in the caller's user scope for a refused one, so regaining access wakes the query", () => {
    expect(grantedScopes(['org:o1'], new Set(), 'user:u1')).toEqual(['user:u1'])
    expect(grantedScopes(['project:p1', 'org:o1'], new Set(['org:o1']), 'user:u1')).toEqual([
      'org:o1',
      'user:u1',
    ])
  })

  it('does not add the user scope twice', () => {
    expect(grantedScopes(['user:u1', 'thread:t1'], new Set(['user:u1']), 'user:u1')).toEqual([
      'user:u1',
    ])
  })
})
