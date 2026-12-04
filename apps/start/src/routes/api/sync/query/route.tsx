import { createFileRoute } from '@tanstack/react-router'
import { handleSyncQuery } from '@/lib/backend/sync/sync-http'

/** Rift sync: run a batch of named queries for the signed-in user. */
export const Route = createFileRoute('/api/sync/query')({
  server: {
    handlers: {
      POST: ({ request }) => handleSyncQuery(request),
    },
  },
})
