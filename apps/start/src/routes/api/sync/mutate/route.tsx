import { createFileRoute } from '@tanstack/react-router'
import { handleSyncMutate } from '@/lib/backend/sync/sync-http'

/** Rift sync: run one named mutator for the signed-in user. */
export const Route = createFileRoute('/api/sync/mutate')({
  server: {
    handlers: {
      POST: ({ request }) => handleSyncMutate(request),
    },
  },
})
