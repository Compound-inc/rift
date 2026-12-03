import type {
  SyncClientMessage,
  SyncScopeGrant,
  SyncServerMessage,
} from '@/lib/shared/sync/protocol'
import { SYNC_SOCKET_PATH } from '@/lib/shared/sync/protocol'
import { RETRY_DELAYS_MS } from './transport'

const PING_INTERVAL_MS = 25_000
/** No pong within this window means a half-open socket: reconnect. */
const PONG_TIMEOUT_MS = 10_000

/**
 * The client's WebSocket to the SyncHub.
 *
 * Owns connection lifecycle only: reconnect with backoff, ping/pong liveness,
 * waking on `online`/`visibilitychange`, and subscriptions. Subscriptions are
 * leases: each scope remembers its grant's expiry and a renewed grant is
 * re-sent. Everything that arrives is handed to the callbacks.
 */
export class SyncSocket {
  private socket: WebSocket | null = null
  private attempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private pongTimer: ReturnType<typeof setTimeout> | null = null
  /** scope -> expiry of the grant the hub holds */
  private readonly leases = new Map<string, number>()
  private stopped = true
  private readonly onWake = () => this.wake()

  constructor(
    private readonly callbacks: {
      readonly onPoke: (scopes: Readonly<Record<string, number>>) => void
      /** The socket came back after a drop; changes may have been missed. */
      readonly onReconnected: () => void
      /** Grants to (re)send after a reconnect. */
      readonly currentGrants: () => readonly SyncScopeGrant[]
    },
  ) {}

  start() {
    if (!this.stopped) return
    this.stopped = false
    window.addEventListener('online', this.onWake)
    document.addEventListener('visibilitychange', this.onWake)
    this.connect(false)
  }

  stop() {
    this.stopped = true
    window.removeEventListener('online', this.onWake)
    document.removeEventListener('visibilitychange', this.onWake)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.clearTimers()
    this.socket?.close()
    this.socket = null
  }

  /** Sends grants for scopes not yet leased, or leased with an older expiry. */
  subscribe(grants: readonly SyncScopeGrant[]) {
    const now = Date.now()
    const fresh = grants.filter(
      (grant) => grant.exp > now && grant.exp > (this.leases.get(grant.scope) ?? 0),
    )
    if (fresh.length === 0) return
    for (const grant of fresh) this.leases.set(grant.scope, grant.exp)
    this.send({ type: 'subscribe', grants: fresh })
  }

  /** Drops leases for scopes nothing needs anymore. */
  retainOnly(needed: ReadonlySet<string>) {
    const idle = [...this.leases.keys()].filter((scope) => !needed.has(scope))
    if (idle.length === 0) return
    for (const scope of idle) this.leases.delete(scope)
    this.send({ type: 'unsubscribe', scopes: idle })
  }

  private send(message: SyncClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private connect(isReconnect: boolean) {
    if (this.stopped) return
    const socket = new WebSocket(`${window.location.origin.replace(/^http/, 'ws')}${SYNC_SOCKET_PATH}`)
    this.socket = socket
    socket.onopen = () => {
      this.attempt = 0
      // The hub forgets subscriptions with the old socket; lease again.
      this.leases.clear()
      this.subscribe(this.callbacks.currentGrants())
      this.pingTimer = setInterval(() => {
        this.send({ type: 'ping' })
        this.pongTimer ??= setTimeout(() => socket.close(), PONG_TIMEOUT_MS)
      }, PING_INTERVAL_MS)
      if (isReconnect) this.callbacks.onReconnected()
    }
    socket.onmessage = (event) => {
      if (this.pongTimer) clearTimeout(this.pongTimer)
      this.pongTimer = null
      let message: SyncServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (message.type === 'poke') this.callbacks.onPoke(message.scopes)
    }
    socket.onclose = () => {
      this.clearTimers()
      if (this.socket !== socket || this.stopped) return
      this.socket = null
      const delay = RETRY_DELAYS_MS[Math.min(this.attempt, RETRY_DELAYS_MS.length - 1)]
      this.attempt += 1
      this.reconnectTimer = setTimeout(() => this.connect(true), delay)
    }
  }

  /** Back online or tab visible again: recover a dead socket right away. */
  private wake() {
    if (document.visibilityState === 'hidden') return
    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) return
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.attempt = 0
    this.connect(true)
  }

  private clearTimers() {
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.pongTimer) clearTimeout(this.pongTimer)
    this.pingTimer = null
    this.pongTimer = null
  }
}
