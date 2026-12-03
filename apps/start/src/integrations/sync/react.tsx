import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'
import type {
  BaseDefaultContext,
  BaseDefaultSchema,
  DefaultContext,
  DefaultSchema,
  PullRow,
  QueryOrQueryRequest,
  ReadonlyJSONValue,
} from '@rocicorp/zero'
import type {
  MaybeQueryResult,
  QueryResult,
  UseQueryOptions,
} from '@rocicorp/zero/react'
import type {
  MutationPhaseResult,
  MutatorRequestLike,
  QueryRequestLike,
  QueryView,
} from './sync-client'
import { SyncClient } from './sync-client'

/**
 * React bindings for Rift sync.
 *
 * `useQuery` and `useZero` keep Zero's call shapes (and reuse its types), so
 * components only change their import path:
 *   const [rows, { type }] = useQuery(queries.threads.byId({ threadId }))
 *   const z = useZero(); z.mutate(mutators.threads.rename({...}))
 */

const SyncClientContext = createContext<SyncClient | null>(null)

export function SyncClientProvider({
  client,
  children,
}: {
  client: SyncClient
  children: React.ReactNode
}) {
  return <SyncClientContext.Provider value={client}>{children}</SyncClientContext.Provider>
}

export function useSyncClient(): SyncClient {
  const client = useContext(SyncClientContext)
  if (!client) throw new Error('useSyncClient must be used within a SyncClientProvider')
  return client
}

const NO_QUERY_VIEW: QueryView = Object.freeze([
  undefined,
  Object.freeze({ type: 'unknown' as const }),
]) as QueryView
const noopSubscribe = () => () => undefined

export function useQuery<
  TTable extends keyof TSchema['tables'] & string,
  TInput extends ReadonlyJSONValue | undefined,
  TOutput extends ReadonlyJSONValue | undefined,
  TSchema extends BaseDefaultSchema = DefaultSchema,
  TReturn = PullRow<TTable, TSchema>,
  TContext extends BaseDefaultContext = DefaultContext,
>(
  query: QueryOrQueryRequest<TTable, TInput, TOutput, TSchema, TReturn, TContext>,
  options?: UseQueryOptions | boolean,
): QueryResult<TReturn>
export function useQuery<
  TTable extends keyof TSchema['tables'] & string,
  TInput extends ReadonlyJSONValue | undefined,
  TOutput extends ReadonlyJSONValue | undefined,
  TSchema extends BaseDefaultSchema = DefaultSchema,
  TReturn = PullRow<TTable, TSchema>,
  TContext extends BaseDefaultContext = DefaultContext,
>(
  query: QueryOrQueryRequest<TTable, TInput, TOutput, TSchema, TReturn, TContext> | null | undefined | false,
  options?: UseQueryOptions | boolean,
): MaybeQueryResult<TReturn>
export function useQuery(query: unknown, options?: UseQueryOptions | boolean): unknown {
  const client = useSyncClient()
  const enabled = typeof options === 'boolean' ? options : options?.enabled !== false
  const request = enabled && query ? (query as QueryRequestLike) : null
  const key = request ? client.keyFor(request) : null

  useEffect(() => {
    if (!request) return undefined
    return client.retain(request)
    // `key` captures the request's identity (name + args).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key])

  return useSyncExternalStore(
    key ? (listener) => client.subscribe(key, listener) : noopSubscribe,
    () => (request ? (client.getView(client.keyFor(request)) ?? client.emptyView(request)) : NO_QUERY_VIEW),
    () => (request ? client.emptyView(request) : NO_QUERY_VIEW),
  )
}

/** The part of Zero's client API that Rift components use. */
export type SyncZero = {
  readonly mutate: (request: unknown) => {
    readonly client: Promise<MutationPhaseResult>
    readonly server: Promise<MutationPhaseResult>
  }
  readonly preload: (
    request: unknown,
    options?: unknown,
  ) => { readonly cleanup: () => void; readonly complete: Promise<void> }
}

export function useZero(): SyncZero {
  const client = useSyncClient()
  return {
    mutate: (request) => client.mutate(request as MutatorRequestLike),
    preload: (request) => ({
      cleanup: () => undefined,
      complete: client.preload(request as QueryRequestLike),
    }),
  }
}
