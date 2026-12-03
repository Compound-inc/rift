'use client'

import { useEffect } from 'react'
import { useZero } from '@/integrations/sync/react'
import { CHAT_SIDEBAR_PAGE_SIZE } from '@/components/chat/chat-sidebar'
import { queries } from '@/integrations/zero'
import { CACHE_CHAT_NAV } from '@/integrations/zero/query-cache-policy'
import { useAppAuth } from '@/lib/frontend/auth/use-auth'

/**
 * Keeps the chat thread list query desired while users browse other app pages.
 * This preserves local-first sidebar hydration when returning to /chat.
 */
export function SidebarChatThreadPreloader() {
  const z = useZero()
  const { activeOrganizationId, loading, user } = useAppAuth()

  useEffect(() => {
    if (loading || user == null) {
      return
    }

    const { cleanup } = z.preload(
      queries.threads.historyPage({
        organizationId: activeOrganizationId?.trim() || undefined,
        limit: CHAT_SIDEBAR_PAGE_SIZE,
        start: null,
        dir: 'forward',
        inclusive: true,
      }),
      CACHE_CHAT_NAV,
    )
    return cleanup
  }, [activeOrganizationId, loading, user?.id, z])

  return null
}
