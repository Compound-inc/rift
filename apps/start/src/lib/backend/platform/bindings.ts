/**
 * Cloudflare bindings Rift's backend uses, declared structurally so shared
 * backend modules never import `cloudflare:workers` (that module only exists
 * inside workerd and would break Vitest and the Bun CLI scripts).
 *
 * The authoritative list lives in `apps/start/wrangler.jsonc`; keep the two in
 * sync. `src/server.ts` passes the real `env` object into the request scope.
 */
export type PlatformBindings = {
  /** Hyperdrive config in front of the upstream Postgres database. */
  readonly HYPERDRIVE?: { readonly connectionString: string }
  /** One Durable Object per thread; runs chat generation and stream resume. */
  readonly CHAT_THREADS?: DurableObjectNamespaceLike
  /** Rift sync hub: client WebSockets and scope-change pokes. */
  readonly SYNC_HUB?: DurableObjectNamespaceLike<SyncHubRpc>
  /** Singleton Durable Object that schedules memory purges. */
  readonly MEMORY_PURGE?: DurableObjectNamespaceLike<MemoryPurgeRpc>
  /** Uploaded files and attachments. */
  readonly UPLOADS?: R2BucketLike
  /** Workers AI, used for document-to-markdown conversion. */
  readonly AI?: WorkersAiLike
  /** The app's own static assets (Vite client build output). */
  readonly ASSETS?: { fetch: (request: Request | string) => Promise<Response> }
  /** Cloudflare region hint for Durable Objects that talk to Postgres. */
  readonly DURABLE_OBJECT_LOCATION_HINT?: string
}

export type DurableObjectStubLike = {
  fetch: (request: Request) => Promise<Response>
}

/** `TRpc` lists the object's RPC methods callable on its stub. */
export type DurableObjectNamespaceLike<TRpc = unknown> = {
  idFromName: (name: string) => unknown
  get: (id: unknown, options?: { locationHint?: string }) => DurableObjectStubLike & TRpc
}

/** RPC surface of `SyncHub` (sync-hub.ts). */
export type SyncHubRpc = {
  /**
   * Pokes subscribers now instead of at the next poll. With `versions` (scope
   * -> version just committed) only those scopes are diffed, with no database
   * read; without, every watched scope is polled.
   */
  nudge: (versions?: Readonly<Record<string, number>>) => Promise<void>
}

/** RPC surface of `MemoryPurgeCoordinator` (memory-purge-coordinator.ts). */
export type MemoryPurgeRpc = {
  /** A deletion queued purge targets: drain once they become due. */
  kick: () => Promise<void>
  /** Cron: drain whatever is due now. */
  tick: () => Promise<void>
}

export type R2ObjectBodyLike = {
  readonly body: ReadableStream<Uint8Array>
  readonly size: number
  readonly httpEtag: string
  readonly httpMetadata?: { contentType?: string }
}

export type R2BucketLike = {
  put: (
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob,
    options?: {
      httpMetadata?: { contentType?: string; contentDisposition?: string }
    },
  ) => Promise<unknown>
  get: (key: string) => Promise<R2ObjectBodyLike | null>
  head: (key: string) => Promise<unknown>
  delete: (keys: string | string[]) => Promise<void>
}

export type WorkersAiLike = {
  toMarkdown: (file: { name: string; blob: Blob }) => Promise<
    | {
        format: 'markdown'
        data: string
        name: string
        mimeType: string
        tokens?: number
      }
    | { format: 'error'; error: string; name: string; mimeType: string }
  >
}
