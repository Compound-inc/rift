import { mustGetQuery } from '@rocicorp/zero'
import type { AST, ReadonlyJSONValue } from '@rocicorp/zero'
import { addContextToQuery } from '@rocicorp/zero/bindings'
import { queries } from '@/integrations/zero/queries'
import type { ZeroContext } from '@/integrations/zero/schema'

/**
 * Named-query resolution shared by the sync client and server: the only place
 * that crosses from Zero's generic query types to the plain shapes sync uses.
 */

/** What `queries.x.y(args)` returns, as far as sync needs to know. */
export type QueryRequestLike = {
  readonly query: { readonly queryName: string }
  readonly args: unknown
}

/** A query with the caller's context applied. */
export type CompiledQuery = {
  readonly ast: AST
  readonly format: { readonly singular: boolean }
}

/** Rebuilds a request from its name and args; throws for unknown names or invalid args. */
export function namedQuery(name: string, args: unknown): QueryRequestLike {
  return mustGetQuery(queries, name)(args as ReadonlyJSONValue | undefined)
}

/**
 * Applies the caller's context (permission filters included). The result is
 * Zero's query object; `ast` and `format` are what the client evaluates, and
 * the server hands the whole object to `zeroNodePg`.
 */
export function compileQuery(request: QueryRequestLike, ctx: ZeroContext): CompiledQuery {
  return addContextToQuery(request as never, ctx) as unknown as CompiledQuery
}
