import { describe, expect, it } from 'vitest'
import {
  MAX_QUERIES_PER_BATCH,
  isMutationRequest,
  isQueryBatchRequest,
  parseClientMessage,
} from './protocol'

const identity = { userID: 'u1', organizationId: null }

describe('sync protocol checks', () => {
  it('accepts a well-formed query batch up to the limit and nothing else', () => {
    const query = { key: 'k', name: 'threads.byId', args: { threadId: 't' } }
    expect(isQueryBatchRequest({ identity, queries: [query] })).toBe(true)
    expect(
      isQueryBatchRequest({ identity, queries: Array(MAX_QUERIES_PER_BATCH + 1).fill(query) }),
    ).toBe(false)
    expect(isQueryBatchRequest({ identity, queries: [null] })).toBe(false)
    expect(isQueryBatchRequest({ identity, queries: [{ key: 1, name: 'x' }] })).toBe(false)
    expect(isQueryBatchRequest({ queries: [query] })).toBe(false)
  })

  it('requires an id, a name and an identity on mutations', () => {
    expect(isMutationRequest({ identity, id: 'm1', name: 'threads.rename', args: {} })).toBe(true)
    expect(isMutationRequest({ identity, id: '', name: 'threads.rename' })).toBe(false)
    expect(isMutationRequest({ id: 'm1', name: 'threads.rename' })).toBe(false)
    expect(isMutationRequest({ identity: { userID: 'u1' }, id: 'm1', name: 'x' })).toBe(false)
  })

  it('parses socket frames and drops malformed ones', () => {
    const grant = { scope: 'user:u1', version: 3, exp: 1, sig: 's' }
    expect(parseClientMessage(JSON.stringify({ type: 'subscribe', grants: [grant] }))).toEqual({
      type: 'subscribe',
      grants: [grant],
    })
    expect(parseClientMessage(JSON.stringify({ type: 'unsubscribe', scopes: ['user:u1'] }))).toEqual({
      type: 'unsubscribe',
      scopes: ['user:u1'],
    })
    expect(parseClientMessage('{"type":"ping"}')).toEqual({ type: 'ping' })
    expect(parseClientMessage('not json')).toBeNull()
    expect(parseClientMessage(JSON.stringify({ type: 'subscribe' }))).toBeNull()
    expect(parseClientMessage(JSON.stringify({ type: 'subscribe', grants: [{ scope: 1 }] }))).toBeNull()
    expect(parseClientMessage(JSON.stringify({ type: 'unsubscribe', scopes: [1] }))).toBeNull()
  })
})
