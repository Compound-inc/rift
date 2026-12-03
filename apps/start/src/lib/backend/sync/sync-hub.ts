import { DurableObject } from 'cloudflare:workers'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import {
  releaseScopeWhenDone,
  runInRequestScope,
} from '@/lib/backend/platform/request-scope'
import type {
  SyncClientMessage,
  SyncServerMessage,
} from '@/lib/shared/sync/protocol'
import { readScopeVersions, verifyScopeSignature } from './sync-server'
import { SYNC_USER_HEADER } from './sync-http'

/**
 * SyncHub: holds every client's sync WebSocket and pokes clients when a scope
 * they watch changes. This replaces zero-cache's replication + push.
 *
 * - Clients subscribe with scope grants issued alongside query results
 *   (signed per user, so no database check is needed here).
 * - Each socket's attachment records the newest version the client has seen
 *   per scope. Attachments survive hibernation, so the object can sleep with
 *   thousands of idle sockets and still compute exact diffs on wake.
 * - While sockets are connected, an alarm polls `sync_scope_versions` for the
 *   union of watched scopes (one indexed query per tick for all clients).
 *   Write paths call `/nudge` to poll immediately instead of waiting.
 *
 * Pokes carry only scope names and versions, never data: clients refetch the
 * affected queries over HTTP, through the normal permission checks.
 *
 * A single instance (`idFromName('global')`) is plenty for Rift's scale;
 * sharding by user id is a mechanical change if it ever is not.
 */

type SocketState = {
  readonly userId: string
  /** scope -> newest version this client has been told about */
  scopes: Record<string, number>
}

const POLL_INTERVAL_MS = 1_500
const MAX_SCOPES_PER_SOCKET = 512

export class SyncHub extends DurableObject<PlatformBindings> {
  private polling: Promise<void> | null = null

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/nudge') {
      await this.withScope(() => this.poll())
      return new Response(null, { status: 204 })
    }

    const userId = request.headers.get(SYNC_USER_HEADER)
    if (!userId || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Bad request', { status: 400 })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ userId, scopes: {} } satisfies SocketState)
    await this.ensureAlarm()
    return new Response(null, { status: 101, webSocket: client } as ResponseInit)
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let message: SyncClientMessage
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
    } catch {
      return
    }
    const state = ws.deserializeAttachment() as SocketState | null
    if (!state) return

    switch (message.type) {
      case 'ping':
        send(ws, { type: 'pong' })
        return
      case 'unsubscribe':
        for (const scope of message.scopes) delete state.scopes[scope]
        ws.serializeAttachment(state)
        return
      case 'subscribe': {
        const accepted: string[] = []
        for (const grant of message.grants) {
          if (Object.keys(state.scopes).length >= MAX_SCOPES_PER_SOCKET) break
          if (!verifyScopeSignature(state.userId, grant.scope, grant.sig)) continue
          state.scopes[grant.scope] = Math.max(
            state.scopes[grant.scope] ?? 0,
            grant.version,
          )
          accepted.push(grant.scope)
        }
        ws.serializeAttachment(state)
        // Catch changes that landed between the query and this subscription.
        if (accepted.length > 0) {
          await this.withScope(() => this.pokeSockets([ws], accepted))
        }
        await this.ensureAlarm()
        return
      }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, 'closed')
    } catch {
      // Already closed.
    }
  }

  override async alarm() {
    await this.withScope(() => this.poll())
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + POLL_INTERVAL_MS)
    }
  }

  private async ensureAlarm() {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + POLL_INTERVAL_MS)
    }
  }

  private poll(): Promise<void> {
    // Nudges and alarms can overlap; one database read serves both.
    this.polling ??= this.pokeSockets(this.ctx.getWebSockets()).finally(() => {
      this.polling = null
    })
    return this.polling
  }

  private async pokeSockets(sockets: WebSocket[], onlyScopes?: readonly string[]) {
    const watched = new Set<string>()
    for (const ws of sockets) {
      const state = ws.deserializeAttachment() as SocketState | null
      for (const scope of Object.keys(state?.scopes ?? {})) {
        if (!onlyScopes || onlyScopes.includes(scope)) watched.add(scope)
      }
    }
    if (watched.size === 0) return

    const versions = await readScopeVersions([...watched])
    for (const ws of sockets) {
      const state = ws.deserializeAttachment() as SocketState | null
      if (!state) continue
      const changed: Record<string, number> = {}
      for (const [scope, seen] of Object.entries(state.scopes)) {
        const current = versions[scope]
        if (current !== undefined && current > seen) {
          changed[scope] = current
          state.scopes[scope] = current
        }
      }
      if (Object.keys(changed).length === 0) continue
      ws.serializeAttachment(state)
      send(ws, { type: 'poke', scopes: changed })
    }
  }

  private withScope<T>(fn: () => Promise<T>): Promise<T> {
    return runInRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.sync-hub',
      },
      async () => {
        try {
          return await fn()
        } finally {
          releaseScopeWhenDone(null)
        }
      },
    )
  }
}

function send(ws: WebSocket, message: SyncServerMessage) {
  try {
    ws.send(JSON.stringify(message))
  } catch {
    // Socket closing; the runtime drops it from getWebSockets().
  }
}
