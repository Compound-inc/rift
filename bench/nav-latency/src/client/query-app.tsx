/**
 * Non-sync modes built on TanStack Router + TanStack Query.
 *
 * - `fetch`: the plain SPA baseline. Route loaders fetch on navigation, no
 *   preloading, rename waits for the server and then refetches the list.
 * - `hover`: the standard TanStack "heavy preload" setup. `defaultPreload:
 *   'intent'` runs the loader on hover/focus (50 ms default delay), messages are
 *   cached for 5 minutes, rename is optimistic.
 * - `eager`: `hover` plus background prefetch of every sidebar thread's
 *   messages, an IndexedDB-persisted query cache (instant reloads), and a 10 s
 *   poll on the sidebar list so other clients' changes eventually show up.
 */
import { QueryClient, QueryClientProvider, queryOptions, useMutation, useQuery } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { del, get, set } from 'idb-keyval'
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
} from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { initBench } from './bench'
import { Shell, Sidebar, ThreadView } from './ui'
import type { MessageRow, ThreadRow } from './ui'

const bench = initBench()
const mode = bench.mode as 'fetch' | 'hover' | 'eager'
const STALE = mode === 'fetch' ? 0 : 5 * 60_000
const EAGER_CONCURRENCY = 6

const getJson = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${res.status} ${url}`)
  return res.json() as Promise<T>
}

const threadsQuery = queryOptions({
  queryKey: ['threads'],
  queryFn: () => getJson<ThreadRow[]>('/api/threads?limit=100'),
  staleTime: STALE,
  refetchInterval: mode === 'eager' ? 10_000 : false,
})
const messagesQuery = (threadId: string) =>
  queryOptions({
    queryKey: ['messages', threadId],
    queryFn: () => getJson<MessageRow[]>(`/api/threads/${threadId}/messages`),
    staleTime: STALE,
    gcTime: 24 * 60 * 60_000,
  })

const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 24 * 60 * 60_000 } } })

function QuerySidebar() {
  const { data } = useQuery(threadsQuery)
  const started = useRef(false)

  const rename = useMutation({
    mutationFn: ({ threadId, title }: { threadId: string; title: string }) =>
      fetch(`/api/threads/${threadId}/rename`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      }).then((r) => r.json()),
    onMutate: async ({ threadId, title }) => {
      if (mode === 'fetch') return
      await queryClient.cancelQueries({ queryKey: ['threads'] })
      queryClient.setQueryData<ThreadRow[]>(['threads'], (rows) =>
        rows?.map((r) => (r.id === threadId ? { ...r, title, updatedAt: Date.now() } : r)),
      )
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['threads'] }),
  })
  useEffect(() => {
    bench.rename = (threadId, title) => rename.mutate({ threadId, title })
  }, [rename])

  // Eager: once the list is known, fetch every thread's messages in the
  // background with bounded concurrency (what a "prefetch everything" app does).
  useEffect(() => {
    if (mode !== 'eager' || !data || started.current) return
    started.current = true
    const ids = data.map((t) => t.id)
    let next = 0
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++]
        await queryClient.prefetchQuery(messagesQuery(id)).catch(() => undefined)
        bench.eagerCount++
      }
    }
    void Promise.all(Array.from({ length: EAGER_CONCURRENCY }, worker)).then(() => {
      bench.eagerDone ??= performance.now()
    })
  }, [data])

  return <Sidebar threads={data} />
}

function QueryThread() {
  const { threadId } = useParams({ from: '/t/$threadId' })
  const { data } = useQuery(messagesQuery(threadId))
  return <ThreadView threadId={threadId} messages={data} />
}

const rootRoute = createRootRoute({
  component: () => (
    <Shell sidebar={<QuerySidebar />}>
      <Outlet />
    </Shell>
  ),
})
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null })
const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/t/$threadId',
  loader: ({ params }) => queryClient.ensureQueryData(messagesQuery(params.threadId)),
  component: QueryThread,
})
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, threadRoute]),
  defaultPreload: mode === 'fetch' ? false : 'intent',
  // Let React Query own freshness; the router just triggers the loader.
  defaultPreloadStaleTime: 0,
})

const root = createRoot(document.getElementById('root')!)
if (mode === 'eager') {
  const persister = createAsyncStoragePersister({
    storage: { getItem: get, setItem: set, removeItem: del },
    throttleTime: 500,
  })
  root.render(
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister, maxAge: 24 * 60 * 60_000 }}>
      <RouterProvider router={router} />
    </PersistQueryClientProvider>,
  )
} else {
  root.render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}
