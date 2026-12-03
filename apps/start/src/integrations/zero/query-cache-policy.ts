/**
 * Query options passed by chat navigation call sites. Rift sync keeps every
 * fetched query in memory (and IndexedDB) regardless, so this is a no-op kept
 * for call-site compatibility with the Zero-era API.
 */
export const CACHE_CHAT_NAV = { ttl: 'none' } as const
