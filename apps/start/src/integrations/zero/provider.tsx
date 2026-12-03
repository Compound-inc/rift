import { useEffect, useMemo, useRef } from 'react'
import { useLocation } from '@tanstack/react-router'
import type { ZeroContext } from './schema'
import { useAppAuth } from '@/lib/frontend/auth/use-auth'
import { resolveZeroAuthSnapshot } from './zero-auth'
import type { ZeroAuthSnapshot } from './zero-auth'
import { isSelfHosted } from '@/utils/app-feature-flags'
import { SyncClient } from '@/integrations/sync/sync-client'
import { SyncClientProvider } from '@/integrations/sync/react'

/**
 * Sync identity derives from Better Auth sessions.
 * Anonymous users are provisioned with Better Auth anonymous sessions.
 */
function useSyncAuth(): {
  ready: boolean
  userID?: string
  context?: ZeroContext
} {
  const {
    user,
    loading,
    activeOrganizationId,
    isAnonymous,
    signInAnonymously,
  } = useAppAuth()
  const lastSnapshotRef = useRef<ZeroAuthSnapshot | null>(null)
  const anonymousBootstrapRef = useRef(false)

  useEffect(() => {
    if (isSelfHosted || loading || user || anonymousBootstrapRef.current) return
    anonymousBootstrapRef.current = true
    void signInAnonymously().finally(() => {
      anonymousBootstrapRef.current = false
    })
  }, [loading, signInAnonymously, user])

  return useMemo(() => {
    const resolved = resolveZeroAuthSnapshot({
      userId: user?.id,
      isAnonymous,
      activeOrganizationId,
      loading,
      lastSnapshot: lastSnapshotRef.current,
    })

    if (resolved.snapshot) {
      lastSnapshotRef.current = resolved.snapshot
      return {
        ready: true,
        userID: resolved.snapshot.userID,
        context: resolved.snapshot.context,
      }
    }

    return { ready: false }
  }, [activeOrganizationId, isAnonymous, loading, user?.id])
}

/**
 * Provides the Rift sync client (see integrations/sync). One client per
 * user + active organization: switching either starts from a clean cache,
 * exactly like the Zero provider it replaced.
 */
function AuthenticatedSyncProvider({ children }: { children: React.ReactNode }) {
  const { ready, userID, context } = useSyncAuth()
  const location = useLocation()

  const isPublicSelfHostedRoute =
    isSelfHosted &&
    (location.pathname === '/' ||
      location.pathname === '/setup' ||
      location.pathname === '/pricing' ||
      location.pathname.startsWith('/auth'))

  const clientKey =
    ready && userID && context ? `${userID}:${context.organizationId ?? 'personal'}` : null
  const client = useMemo(
    () => (clientKey && context ? new SyncClient(context) : null),
    // The key captures every identity field the client depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clientKey],
  )
  useEffect(() => () => client?.dispose(), [client])

  if (isPublicSelfHostedRoute && !client) {
    return <>{children}</>
  }
  if (!client) return null

  return <SyncClientProvider client={client}>{children}</SyncClientProvider>
}

/** Shared routes must render for visitors without provisioning a sync identity. */
export default function ZeroProvider({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  if (location.pathname.startsWith('/share/')) return <>{children}</>
  return <AuthenticatedSyncProvider>{children}</AuthenticatedSyncProvider>
}
