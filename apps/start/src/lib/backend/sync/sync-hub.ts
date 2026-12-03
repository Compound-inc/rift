import { DurableObject } from 'cloudflare:workers'
import type { DurableObjectState } from 'cloudflare:workers'
import type { PlatformBindings, SyncHubRpc } from '@/lib/backend/platform/bindings'
import { withRequestScope } from '@/lib/backend/platform/request-scope'
import { SYNC_USER_HEADER, parseClientMessage } from '@/lib/shared/sync/protocol'
import type { SyncServerMessage } from '@/lib/shared/sync/protocol'
import { readScopeVersions, verifyScopeGrant } from './sync-grants'

/**
 * SyncHub: holds every client's sync WebSocket and pokes clients when a scope
 * they watch changes. This replaces zero-cache's replication + push.
 *
 * - Clients subscribe with scope grants issued alongside query results
 *   (signed per user with an expiry, so no database check is needed here).
 * - Subscriptions are leases in this object's SQLite storage, one row per
 *   (socket, scope) with the newest version the client has been told about
 *   and the grant's expiry. A renewed grant extends the lease; expired rows
 *   stop receiving pokes and are deleted. SQLite survives hibernation and has
 *   no per-socket size limit; a socket's attachment only holds its id and user.
 * - While sockets are connected, an alarm polls `sync_scope_versions` for
 *   every watched scope (one indexed query per tick for all clients). Write
 *   paths call `nudge()` to poke right away; a mutation passes the versions it
 *   committed, so that nudge needs no database read.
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
/** Expired leases and rows of sockets lost during hibernation are swept every this many polls. */
const PRUNE_EVERY_POLLS = 40

export class SyncHub extends DurableObject<PlatformBindings> implements SyncHubRpc {
  private polling: Promise<void> | null = null
  private pollsSincePrune = 0

  constructor(ctx: DurableObjectState, env: PlatformBindings) {
    super(ctx, env)
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS subs_v2 (
        socket_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        version INTEGER NOT NULL,
        exp INTEGER NOT NULL,
        PRIMARY KEY (socket_id, scope)
      );
      CREATE INDEX IF NOT EXISTS subs_v2_scope ON subs_v2 (scope);
    `)
  }

  async nudge(versions?: Readonly<Record<string, number>>): Promise<void> {
    if (versions) {
      this.pokeBehind(versions)
      return
    }
    await this.inScope(() => this.poll())
  }

  override async fetch(request: Request): Promise<Response> {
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
    const message = parseClientMessage(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
    const tag = ws.deserializeAttachment() as SocketTag | null
    if (!message || !tag) return

    switch (message.type) {
      case 'ping':
        send(ws, { type: 'pong' })
        return
      case 'unsubscribe':
        this.ctx.storage.sql.exec(
          'DELETE FROM subs_v2 WHERE socket_id = ? AND scope IN (SELECT value FROM json_each(?))',
          tag.socketId,
          JSON.stringify(message.scopes),
        )
        return
      case 'subscribe': {
        const held = new Set(
          (
            this.ctx.storage.sql
              .exec('SELECT scope FROM subs_v2 WHERE socket_id = ?', tag.socketId)
              .toArray() as Array<{ scope: string }>
          ).map((row) => row.scope),
        )
        // Renewals of held scopes always apply; only new scopes count
        // against the cap (a full socket must still be able to renew).
        let room = MAX_SCOPES_PER_SOCKET - held.size
        const accepted: string[] = []
        for (const grant of message.grants) {
          if (accepted.includes(grant.scope) || !verifyScopeGrant(tag.userId, grant)) continue
          if (!held.has(grant.scope)) {
            if (room <= 0) continue
            room -= 1
          }
          this.ctx.storage.sql.exec(
            `INSERT INTO subs_v2 (socket_id, scope, version, exp) VALUES (?, ?, ?, ?)
             ON CONFLICT (socket_id, scope) DO UPDATE
               SET version = max(version, excluded.version), exp = max(exp, excluded.exp)`,
            tag.socketId,
            grant.scope,
            grant.version,
            grant.exp,
          )
          accepted.push(grant.scope)
        }
        // Catch changes that landed between the query and this subscription.
        if (accepted.length > 0) {
          await this.inScope(async () =>
            this.pokeBehind(await readScopeVersions(accepted), tag.socketId),
          )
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
      await this.inScope(() => this.poll())
    } finally {
      // Keep polling while anyone is connected, even after a failed tick.
      if (this.ctx.getWebSockets().length > 0) {
        await this.ctx.storage.setAlarm(Date.now() + POLL_INTERVAL_MS)
      }
    }
  }

  private forget(ws: WebSocket) {
    const tag = ws.deserializeAttachment() as SocketTag | null
    if (tag) this.ctx.storage.sql.exec('DELETE FROM subs_v2 WHERE socket_id = ?', tag.socketId)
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
      this.prune()
    }
    const scopes = (
      this.ctx.storage.sql
        .exec('SELECT DISTINCT scope FROM subs_v2 WHERE exp > ?', Date.now())
        .toArray() as Array<{ scope: string }>
    ).map((row) => row.scope)
    if (scopes.length > 0) this.pokeBehind(await readScopeVersions(scopes))
  }

  /**
   * Pokes every socket (optionally only `onlySocketId`) whose live lease on a
   * scope in `versions` is at an older version, then records what each was
   * told. The diff is one SQLite join, so a tick touches only rows that need
   * a poke.
   */
  private pokeBehind(versions: Readonly<Record<string, number>>, onlySocketId?: string) {
    const behind = this.ctx.storage.sql
      .exec(
        `SELECT s.socket_id, s.scope, v.value AS version
           FROM subs_v2 s JOIN json_each(?) v ON v.key = s.scope
          WHERE s.version < v.value AND s.exp > ? AND (? IS NULL OR s.socket_id = ?)`,
        JSON.stringify(versions),
        Date.now(),
        onlySocketId ?? null,
        onlySocketId ?? null,
      )
      .toArray() as Array<{ socket_id: string; scope: string; version: number }>
    if (behind.length === 0) return

    const pokes = new Map<string, Record<string, number>>()
    for (const row of behind) {
      const changed = pokes.get(row.socket_id) ?? {}
      changed[row.scope] = row.version
      pokes.set(row.socket_id, changed)
    }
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
        this.ctx.storage.sql.exec(
          `UPDATE subs_v2 SET version = v.value
             FROM json_each(?) v
            WHERE subs_v2.socket_id = ? AND subs_v2.scope = v.key`,
          JSON.stringify(changed),
          socketId,
        )
        send(ws, { type: 'poke', scopes: changed })
      } catch (error) {
        console.warn('sync_hub.poke_failed', socketId, error)
      }
    }
  }

  /** Drops expired leases and rows of sockets that vanished while hibernated. */
  private prune() {
    this.ctx.storage.sql.exec('DELETE FROM subs_v2 WHERE exp <= ?', Date.now())
    const live = this.ctx
      .getWebSockets()
      .map((ws) => (ws.deserializeAttachment() as SocketTag | null)?.socketId)
      .filter((id): id is string => Boolean(id))
    this.ctx.storage.sql.exec(
      'DELETE FROM subs_v2 WHERE socket_id NOT IN (SELECT value FROM json_each(?))',
      JSON.stringify(live),
    )
  }

  /** Database reads need a request scope (per-invocation Postgres pool). */
  private inScope<T>(fn: () => Promise<T>): Promise<T> {
    return withRequestScope(this.env, this.ctx, 'do.sync-hub', fn)
  }
}

function send(ws: WebSocket, message: SyncServerMessage) {
  try {
    ws.send(JSON.stringify(message))
  } catch {
    // Socket closing; the runtime drops it from getWebSockets().
  }
}
