import { describe, expect, it, vi } from 'vitest'
import {
  getRequestScope,
  keepAlive,
  releaseScopeWhenDone,
  runInRequestScope,
} from './request-scope'

function scoped<T>(fn: () => T) {
  const waited: Array<Promise<unknown>> = []
  const result = runInRequestScope(
    { bindings: undefined, waitUntil: (p) => waited.push(p), label: 'test' },
    fn,
  )
  return { result, settle: () => Promise.all(waited) }
}

describe('request scope', () => {
  it('closes the pool only after the body is consumed and background work settles', async () => {
    const end = vi.fn(async () => undefined)
    let finishWork!: () => void
    const { result, settle } = scoped(() => {
      getRequestScope()!.pool = { end } as never
      keepAlive(new Promise<void>((resolve) => (finishWork = resolve)))
      return releaseScopeWhenDone(new Response('body'))
    })

    await Promise.resolve()
    expect(end).not.toHaveBeenCalled()
    expect(await result.text()).toBe('body')
    await new Promise((r) => setTimeout(r, 0))
    expect(end).not.toHaveBeenCalled()

    finishWork()
    await settle()
    expect(end).toHaveBeenCalledOnce()
    expect(getRequestScope()).toBeUndefined()
  })

  it('treats a cancelled body as done', async () => {
    const end = vi.fn(async () => undefined)
    const { result, settle } = scoped(() => {
      getRequestScope()!.pool = { end } as never
      return releaseScopeWhenDone(
        new Response(new ReadableStream({ pull: () => undefined })),
      )
    })
    await result.body!.cancel()
    await settle()
    expect(end).toHaveBeenCalledOnce()
  })

  it('keeps status and headers of the wrapped response', async () => {
    const { result } = scoped(() => {
      getRequestScope()!.pool = { end: async () => undefined } as never
      return releaseScopeWhenDone(
        new Response('x', { status: 201, headers: { 'x-test': '1' } }),
      )
    })
    expect(result.status).toBe(201)
    expect(result.headers.get('x-test')).toBe('1')
  })

  it('passes responses through untouched when the scope never used Postgres', async () => {
    const original = new Response('stream')
    const { result, settle } = scoped(() => releaseScopeWhenDone(original))
    expect(result).toBe(original)
    await settle()
  })
})
