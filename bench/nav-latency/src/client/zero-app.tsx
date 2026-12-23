/**
 * Zero modes, wired the way Rift does it:
 * - the sidebar list query is held with `ttl: 'none'` (SidebarChatThreadPreloader);
 * - hovering a sidebar row calls `z.preload(messages.byThread)` (chat-sidebar.tsx);
 * - routes have no loaders; the thread view reads `messages.byThread` via useQuery.
 *
 * `zero-eager` additionally preloads every sidebar thread's messages once the
 * list arrives. That's the Zero equivalent of the heavy prefetch mode.
 */
import { ZeroProvider, useQuery, useZero } from '@rocicorp/zero/react'
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
} from '@tanstack/react-router'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { initBench } from './bench'
import { Shell, Sidebar, ThreadView } from './ui'
import { BENCH_USER_ID, CACHE_CHAT_NAV, SIDEBAR_PAGE_SIZE, mutators, queries, schema } from '../zero'

const bench = initBench()
const eager = bench.mode === 'zero-eager'
const ZERO_URL = `https://${location.hostname}:${Number(location.port) + 1}`

function ZeroSidebar() {
  const z = useZero()
  const [threads, result] = useQuery(queries.threads.list({ limit: SIDEBAR_PAGE_SIZE }), CACHE_CHAT_NAV)
  const loaded = threads.length > 0

  useEffect(() => {
    bench.rename = (threadId, title) => {
      void z.mutate(mutators.threads.rename({ threadId, title }))
    }
  }, [z])

  useEffect(() => {
    if (!eager || !loaded || result.type !== 'complete') return
    const cleanups: Array<() => void> = []
    let remaining = threads.length
    for (const t of threads) {
      const { cleanup, complete } = z.preload(queries.messages.byThread({ threadId: t.id }), CACHE_CHAT_NAV)
      cleanups.push(cleanup)
      void complete.then(() => {
        bench.eagerCount++
        if (--remaining === 0) bench.eagerDone ??= performance.now()
      })
    }
    return () => cleanups.forEach((c) => c())
    // Preload the first complete page once; later reorders shouldn't re-fan-out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, result.type, z])

  return (
    <Sidebar
      threads={loaded ? threads : undefined}
      onIntent={(threadId) => z.preload(queries.messages.byThread({ threadId }), CACHE_CHAT_NAV)}
    />
  )
}

function ZeroThread() {
  const { threadId } = useParams({ from: '/t/$threadId' })
  const [messages] = useQuery(queries.messages.byThread({ threadId }), CACHE_CHAT_NAV)
  return <ThreadView threadId={threadId} messages={messages} />
}

const rootRoute = createRootRoute({
  component: () => (
    <Shell sidebar={<ZeroSidebar />}>
      <Outlet />
    </Shell>
  ),
})
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null })
const threadRoute = createRoute({ getParentRoute: () => rootRoute, path: '/t/$threadId', component: ZeroThread })
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, threadRoute]),
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
})

createRoot(document.getElementById('root')!).render(
  <ZeroProvider
    userID={BENCH_USER_ID}
    cacheURL={ZERO_URL}
    schema={schema}
    mutators={mutators}
    context={{ userID: BENCH_USER_ID }}
  >
    <RouterProvider router={router} />
  </ZeroProvider>,
)
