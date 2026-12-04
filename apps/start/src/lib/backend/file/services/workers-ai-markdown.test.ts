import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/backend/upload/storage-config', () => ({
  readUploadPublicBaseUrl: () => 'https://files.rift.test',
}))
vi.mock('@/lib/backend/upload/upload.service', () => ({
  verifyStorageKeySignature: ({ key, signature }: { key: string; signature: string }) =>
    signature === `valid-for:${key}`,
}))

afterEach(() => vi.restoreAllMocks())

describe('resolveOwnStorageKey', () => {
  it('reads proxy URLs through the binding only with a valid signature', async () => {
    const { resolveOwnStorageKey } = await import('./workers-ai-markdown')
    const key = 'uploads/me/1-a.pdf'
    expect(
      resolveOwnStorageKey(
        `https://rift.test/api/files/object?key=${encodeURIComponent(key)}&sig=valid-for:${key}`,
      ),
    ).toBe(key)
    expect(
      resolveOwnStorageKey(
        `https://rift.test/api/files/object?key=uploads/victim/2-b.pdf&sig=junk`,
      ),
    ).toBeNull()
    expect(
      resolveOwnStorageKey('https://rift.test/api/files/object?key=uploads/x.pdf'),
    ).toBeNull()
  })

  it('maps public base URL paths to keys and ignores foreign URLs', async () => {
    const { resolveOwnStorageKey } = await import('./workers-ai-markdown')
    expect(resolveOwnStorageKey('https://files.rift.test/uploads/me/a%20b.pdf')).toBe(
      'uploads/me/a b.pdf',
    )
    expect(resolveOwnStorageKey('https://elsewhere.test/uploads/me/a.pdf')).toBeNull()
    expect(resolveOwnStorageKey('not a url')).toBeNull()
  })
})

describe('convertWithWorkersAi', () => {
  it('falls back to fetching the URL when the signature does not verify', async () => {
    const { convertWithWorkersAi } = await import('./workers-ai-markdown')
    const get = vi.fn()
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('denied', { status: 403 }))
    const result = await convertWithWorkersAi({
      ai: { toMarkdown: vi.fn() },
      uploads: { get, put: vi.fn(), head: vi.fn(), delete: vi.fn() },
      fileUrl: 'https://rift.test/api/files/object?key=uploads/victim/x.pdf&sig=junk',
      fileName: 'x.pdf',
      signal: new AbortController().signal,
    })
    expect(get).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(result).toEqual({ ok: false, status: 400, error: 'Failed to fetch source file' })
  })
})

describe('source blob typing', () => {
  it('gives R2 bodies a MIME type so toMarkdown can pick a converter', async () => {
    const { convertWithWorkersAi } = await import('./workers-ai-markdown')
    const key = 'uploads/me/1-a.pdf'
    const toMarkdown = vi.fn(async (file: { name: string; blob: Blob }) => ({
      format: 'markdown' as const,
      data: `type=${file.blob.type}`,
      name: file.name,
      mimeType: file.blob.type,
    }))
    const result = await convertWithWorkersAi({
      ai: { toMarkdown },
      uploads: {
        get: vi.fn(async () => ({
          body: new Response('%PDF-1.7').body!,
          size: 8,
          httpEtag: '"e"',
          httpMetadata: {},
        })),
        put: vi.fn(),
        head: vi.fn(),
        delete: vi.fn(),
      },
      fileUrl: `https://rift.test/api/files/object?key=${encodeURIComponent(key)}&sig=valid-for:${key}`,
      fileName: 'a.pdf',
      signal: new AbortController().signal,
    })
    expect(result).toEqual({ ok: true, markdown: 'type=application/pdf', tokens: 0 })
  })
})
