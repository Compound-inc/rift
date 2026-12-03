import { DurableObject } from 'cloudflare:workers'
import type { DurableObjectState } from 'cloudflare:workers'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import {
  releaseScopeWhenDone,
  runInRequestScope,
} from '@/lib/backend/platform/request-scope'
import type {
  SyncClientMessage,
  SyncServerMessage,
} from '@/lib/shared/sync/protocol'
import { readScopeVersions, verifyScopeGrant } from './sync-server'
import { SYNC_USER_HEADER } from './sync-http'

/**
 * SyncHub: holds every client's sync WebSocket and pokes clients when a scope
 * they watch changes. This replaces zero-cache's replication + push.
 *
 * - Clients subscribe with scope grants issued alongside query results
 *   (signed per user with an expiry, so no database check is needed here).
 * - Subscriptions live in this object's SQLite storage, one row per
 *   (socket, scope, newest version the client has been told about). That
 *   survives hibernation and has no per-socket size limit; a socket's
 *   attachment only holds its id and user.
 * - While sockets are connected, an alarm polls `sync_scope_versions` for
 *   every watched scope (one indexed query per tick for all clients). Write
 *   paths call `/nudge` to poll immediately instead of waiting.
 *
 * Pokes carry only scope names and versions, never data: clients refetch the
 * affected queries over HTTP, through the normal permission checks.
 *
 * A single instance (`idFromName('global')`) is plenty for Rift's scale;
 * sharding by user id is a mechanical change if it ever is not.
 */

type SocketTag = { readonly socketId: string; readonly userId: string }

const POLL_INTERVAL_MS = 1_500
const MAX_SCOPES_PER_SOCKET = 2_000
/** Rows of sockets lost during hibernation are swept every this many polls. */
const PRUNE_EVERY_POLLS = 40

export class SyncHub extends DurableObject<PlatformBindings> {
  private polling: Promise<void> | null = null
  private pollsSincePrune = 0

  constructor(ctx: DurableObjectState, env: PlatformBindings) {
    super(ctx, env)
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS subs (
        socket_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        version INTEGER NOT NULL,
        PRIMARY KEY (socket_id, scope)
      );
      CREATE INDEX IF NOT EXISTS subs_scope ON subs (scope);
    `)
  }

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
    server.serializeAttachment({ socketId: crypto.randomUUID(), userId } satisfies SocketTag)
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
    const tag = ws.deserializeAttachment() as SocketTag | null
    if (!tag) return

    switch (message.type) {
      case 'ping':
        send(ws, { type: 'pong' })
        return
      case 'unsubscribe':
        for (const scope of message.scopes) {
          this.ctx.storage.sql.exec(
            'DELETE FROM subs WHERE socket_id = ? AND scope = ?',
            tag.socketId,
            scope,
          )
        }
        return
      case 'subscribe': {
        const count = Number(
          this.ctx.storage.sql
            .exec('SELECT COUNT(*) AS n FROM subs WHERE socket_id = ?', tag.socketId)
            .one().n,
        )
        const accepted: string[] = []
        for (const grant of message.grants.slice(0, Math.max(0, MAX_SCOPES_PER_SOCKET - count))) {
          if (!verifyScopeGrant(tag.userId, grant)) continue
          this.ctx.storage.sql.exec(
            `INSERT INTO subs (socket_id, scope, version) VALUES (?, ?, ?)
             ON CONFLICT (socket_id, scope) DO UPDATE SET version = max(version, excluded.version)`,
            tag.socketId,
            grant.scope,
            grant.version,
          )
          accepted.push(grant.scope)
        }
        // Catch changes that landed between the query and this subscription.
        if (accepted.length > 0) {
          await this.withScope(() => this.pokeScopes(accepted, tag.socketId))
        }
        await this.ensureAlarm()
        return
      }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    this.forget(ws)
    try {
      ws.close(code, 'closed')
    } catch {
      // Already closed.
    }
  }

  override async webSocketError(ws: WebSocket) {
    this.forget(ws)
  }

  override async alarm() {
    try {
      await this.withScope(() => this.poll())
    } finally {
      // Keep polling while anyone is connected, even after a failed tick.
      if (this.ctx.getWebSockets().length > 0) {
        await this.ctx.storage.setAlarm(Date.now() + POLL_INTERVAL_MS)
      }
    }
  }

  private forget(ws: WebSocket) {
    const tag = ws.deserializeAttachment() as SocketTag | null
    if (tag) this.ctx.storage.sql.exec('DELETE FROM subs WHERE socket_id = ?', tag.socketId)
  }

  private async ensureAlarm() {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + POLL_INTERVAL_MS)
    }
  }

  private poll(): Promise<void> {
    // Nudges and alarms can overlap; one database read serves both.
    this.polling ??= this.pollAll().finally(() => {
      this.polling = null
    })
    return this.polling
  }

  private async pollAll() {
    if (++this.pollsSincePrune >= PRUNE_EVERY_POLLS) {
      this.pollsSincePrune = 0
      this.pruneDeadSockets()
    }
    const scopes = (
      this.ctx.storage.sql.exec('SELECT DISTINCT scope FROM subs').toArray() as Array<{
        scope: string
      }>
    ).map((row) => row.scope)
    await this.pokeScopes(scopes)
  }

  /**
   * Reads the current version of `scopes` and pokes every socket (optionally
   * only `onlySocketId`) holding an older one. The diff runs in SQLite per
   * changed scope, so a tick touches only rows that actually need a poke.
   */
  private async pokeScopes(scopes: readonly string[], onlySocketId?: string) {
    if (scopes.length === 0) return
    const versions = await readScopeVersions(scopes)
    const pokes = new Map<string, Record<string, number>>()
    for (const [scope, current] of Object.entries(versions)) {
      const behind = (
        onlySocketId
          ? this.ctx.storage.sql.exec(
              'SELECT socket_id FROM subs WHERE scope = ? AND version < ? AND socket_id = ?',
              scope,
              current,
              onlySocketId,
            )
          : this.ctx.storage.sql.exec(
              'SELECT socket_id FROM subs WHERE scope = ? AND version < ?',
              scope,
              current,
            )
      ).toArray() as Array<{ socket_id: string }>
      for (const { socket_id } of behind) {
        const changed = pokes.get(socket_id) ?? {}
        changed[scope] = current
        pokes.set(socket_id, changed)
      }
    }
    if (pokes.size === 0) return

    const byId = new Map<string, WebSocket>()
    for (const ws of this.ctx.getWebSockets()) {
      const tag = ws.deserializeAttachment() as SocketTag | null
      if (tag) byId.set(tag.socketId, ws)
    }
    for (const [socketId, changed] of pokes) {
      const ws = byId.get(socketId)
      if (!ws) continue
      // One bad socket must not stop pokes for everyone else.
      try {
        for (const [scope, version] of Object.entries(changed)) {
          this.ctx.storage.sql.exec(
            'UPDATE subs SET version = ? WHERE socket_id = ? AND scope = ?',
            version,
            socketId,
            scope,
          )
        }
        send(ws, { type: 'poke', scopes: changed })
      } catch (error) {
        console.warn('sync_hub.poke_failed', socketId, error)
      }
    }
  }

  /** Drops rows for sockets that vanished while the object hibernated. */
  private pruneDeadSockets() {
    const live = new Set(
      this.ctx
        .getWebSockets()
        .map((ws) => (ws.deserializeAttachment() as SocketTag | null)?.socketId)
        .filter((id): id is string => Boolean(id)),
    )
    const known = this.ctx.storage.sql
      .exec('SELECT DISTINCT socket_id FROM subs')
      .toArray() as Array<{ socket_id: string }>
    for (const { socket_id } of known) {
      if (!live.has(socket_id)) {
        this.ctx.storage.sql.exec('DELETE FROM subs WHERE socket_id = ?', socket_id)
      }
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
