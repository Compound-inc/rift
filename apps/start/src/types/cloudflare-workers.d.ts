/**
 * Narrow typings for the `cloudflare:workers` runtime module.
 *
 * `@cloudflare/workers-types` redefines `Request`, `Response` and friends
 * globally, which clashes with the DOM lib the rest of this app (client and
 * server share one tsconfig) compiles against. Only the Durable Object
 * classes import this module, so declaring the surface they use is enough.
 */
declare module 'cloudflare:workers' {
  export interface DurableObjectStorage {
    get: <T = unknown>(key: string) => Promise<T | undefined>
    put: <T>(key: string, value: T) => Promise<void>
    delete: (key: string) => Promise<boolean>
    getAlarm: () => Promise<number | null>
    setAlarm: (scheduledTime: number | Date) => Promise<void>
    deleteAlarm: () => Promise<void>
    /** SQLite storage (Durable Objects declared with new_sqlite_classes). */
    readonly sql: {
      exec: (
        query: string,
        ...bindings: unknown[]
      ) => {
        toArray: () => Array<Record<string, unknown>>
        one: () => Record<string, unknown>
      }
    }
  }

  export interface DurableObjectState {
    readonly id: { readonly name?: string; toString: () => string }
    readonly storage: DurableObjectStorage
    waitUntil: (promise: Promise<unknown>) => void
    blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>
    /** Hibernation API: the runtime owns the socket while the object sleeps. */
    acceptWebSocket: (ws: WebSocket, tags?: string[]) => void
    getWebSockets: (tag?: string) => WebSocket[]
  }

  export abstract class DurableObject<TEnv = unknown> {
    protected readonly ctx: DurableObjectState
    protected readonly env: TEnv
    constructor(ctx: DurableObjectState, env: TEnv)
    fetch?(request: Request): Promise<Response>
    alarm?(): Promise<void>
    webSocketMessage?(ws: WebSocket, message: string | ArrayBuffer): Promise<void>
    webSocketClose?(
      ws: WebSocket,
      code: number,
      reason: string,
      wasClean: boolean,
    ): Promise<void>
    webSocketError?(ws: WebSocket, error: unknown): Promise<void>
  }
}
