import { createFileRoute } from '@tanstack/react-router'
import {
  handleChatResume,
  handleChatStop,
  handleChatTurn,
} from '@/lib/backend/chat/http/chat-route-handlers'
import { forwardToChatThreadSession } from '@/lib/backend/chat/http/forward-to-thread-session'

/**
 * Chat API: GET resumes a running stream, DELETE stops it, POST starts a turn.
 *
 * All three are forwarded to the thread's Durable Object, which owns
 * generation and the in-memory stream registry for that thread.
 */
export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      GET: ({ request }) => forwardToChatThreadSession(request, handleChatResume),
      DELETE: ({ request }) => forwardToChatThreadSession(request, handleChatStop),
      POST: ({ request }) => forwardToChatThreadSession(request, handleChatTurn),
    },
  },
})
