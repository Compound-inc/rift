import { describe, expect, it, vi } from 'vitest'
import { runInRequestScope } from '@/lib/backend/platform/request-scope'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import {
  forwardToChatThreadSession,
  readForwardedThreadId,
  THREAD_ID_HEADER,
} from './forward-to-thread-session'

function namespaceDouble() {
  const fetch = vi.fn(async (_request: Request) => new Response('from-do'))
  const get = vi.fn((_id: unknown, _options?: { locationHint?: string }) => ({
    fetch,
  }))
  const idFromName = vi.fn((name: string) => `id:${name}`)
  return { namespace: { idFromName, get }, fetch, get, idFromName }
}

function inScope<T>(bindings: PlatformBindings | undefined, fn: () => T) {
  return runInRequestScope({ bindings, label: 'test' }, fn)
}

describe('forwardToChatThreadSession', () => {
  it('runs locally when no Durable Object binding exists', async () => {
    const local = vi.fn(async () => new Response('local'))
    const response = await forwardToChatThreadSession(
      new Request('https://rift.test/api/chat?threadId=t1'),
      local,
    )
    expect(await response.text()).toBe('local')
    expect(local).toHaveBeenCalledOnce()
  })

  it('routes GET/DELETE by the threadId query param with the location hint', async () => {
    const d = namespaceDouble()
    const local = vi.fn(async () => new Response('local'))
    const response = await inScope(
      {
        CHAT_THREADS: d.namespace,
        DURABLE_OBJECT_LOCATION_HINT: 'enam',
      },
      () =>
        forwardToChatThreadSession(
          new Request('https://rift.test/api/chat?threadId=thread-a', {
            method: 'DELETE',
          }),
          local,
        ),
    )
    expect(await response.text()).toBe('from-do')
    expect(local).not.toHaveBeenCalled()
    expect(d.idFromName).toHaveBeenCalledWith('thread-a')
    expect(d.get).toHaveBeenCalledWith('id:thread-a', { locationHint: 'enam' })
  })

  it('routes POST by the body threadId, forwards the body intact and overrides the thread header', async () => {
    const d = namespaceDouble()
    const body = JSON.stringify({ threadId: 'thread-b', message: 'hi' })
    await inScope({ CHAT_THREADS: d.namespace }, () =>
      forwardToChatThreadSession(
        new Request('https://rift.test/api/chat', {
          method: 'POST',
          body,
          headers: { [THREAD_ID_HEADER]: 'spoofed' },
        }),
        async () => new Response('local'),
      ),
    )
    expect(d.idFromName).toHaveBeenCalledWith('thread-b')
    expect(d.get).toHaveBeenCalledWith('id:thread-b', undefined)
    const forwarded = d.fetch.mock.calls[0][0]
    expect(forwarded.headers.get(THREAD_ID_HEADER)).toBe('thread-b')
    expect(await forwarded.text()).toBe(body)
  })

  it('hands the session the exact id it was routed by, whitespace included', async () => {
    // Headers strip surrounding whitespace; a lossy id would let one object's
    // recovery act on a different thread than the one it hosts.
    const d = namespaceDouble()
    await inScope({ CHAT_THREADS: d.namespace }, () =>
      forwardToChatThreadSession(
        new Request('https://rift.test/api/chat', {
          method: 'POST',
          body: JSON.stringify({ threadId: ' thread-c ' }),
        }),
        async () => new Response('local'),
      ),
    )
    expect(d.idFromName).toHaveBeenCalledWith(' thread-c ')
    expect(readForwardedThreadId(d.fetch.mock.calls[0][0])).toBe(' thread-c ')
  })

  it('lets the local handler reject requests without a thread id', async () => {
    const d = namespaceDouble()
    const local = vi.fn(async () => new Response('invalid', { status: 400 }))
    const response = await inScope({ CHAT_THREADS: d.namespace }, () =>
      forwardToChatThreadSession(
        new Request('https://rift.test/api/chat', { method: 'POST', body: '{' }),
        local,
      ),
    )
    expect(response.status).toBe(400)
    expect(d.fetch).not.toHaveBeenCalled()
  })
})
