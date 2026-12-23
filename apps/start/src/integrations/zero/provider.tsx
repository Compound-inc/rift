import { useEffect, useMemo, useRef } from 'react'
import { useLocation } from '@tanstack/react-router'
import { toast } from 'sonner'
import { m } from '@/paraglide/messages'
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

  const clientKey = ready && userID && context ? SyncClient.identityKey(context) : null
  // Construction is pure (no I/O), so building it during render is safe; the
  // effect below starts and disposes it (twice under StrictMode, which the
  // client supports).
  const client = useMemo(
    () => (clientKey && context ? new SyncClient(context) : null),
    // The key captures every identity field the client depends on.
    [clientKey],
  )
  useEffect(() => {
    if (!client) return undefined
    client.start()
    return () => client.dispose()
  }, [client])

  if (isPublicSelfHostedRoute && !client) {
    return <>{children}</>
  }
  if (!client) return null

  return <SyncClientProvider client={client}>{children}</SyncClientProvider>
}

/**
 * A deploy replaces the hashed JS chunks, so a tab opened before it fails to
 * lazy-load code afterwards. Offer a refresh instead of reloading on its own,
 * so unsent drafts stay on screen (same prompt the Zero provider showed when
 * its schema changed). A stable toast id avoids repeated prompts.
 */
function useStaleBundlePrompt() {
  useEffect(() => {
    const onPreloadError = () => {
      toast(m.app_update_available(), {
        id: 'app-update-needed',
        duration: Infinity,
        action: {
          label: m.app_refresh_to_update(),
          onClick: () => window.location.reload(),
        },
      })
    }
    window.addEventListener('vite:preloadError', onPreloadError)
    return () => window.removeEventListener('vite:preloadError', onPreloadError)
  }, [])
}

/** Shared routes must render for visitors without provisioning a sync identity. */
export default function ZeroProvider({ children }: { children: React.ReactNode }) {
  useStaleBundlePrompt()
  const location = useLocation()
  if (location.pathname.startsWith('/share/')) return <>{children}</>
  return <AuthenticatedSyncProvider>{children}</AuthenticatedSyncProvider>
}
