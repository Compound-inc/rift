/**
 * Workers-only WebSocket surface used by the SyncHub Durable Object
 * (WebSocketPair and hibernation attachments). Kept out of
 * cloudflare-workers.d.ts, which must stay a script file so its
 * `declare module` remains ambient.
 */
declare global {
  // eslint-disable-next-line no-var
  var WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }
  interface WebSocket {
    serializeAttachment: (value: unknown) => void
    deserializeAttachment: () => unknown
  }
}

export {}
