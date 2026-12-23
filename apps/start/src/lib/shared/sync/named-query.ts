import { mustGetQuery } from '@rocicorp/zero'
import type { AnyQuery, AST, ReadonlyJSONValue } from '@rocicorp/zero'
import { addContextToQuery, asQueryInternals } from '@rocicorp/zero/bindings'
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

/** What the client evaluates locally: a compiled query's AST and result format. */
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
 * an executable Zero query: the server runs it, the client reads its shape.
 */
export function compileQuery(request: QueryRequestLike, ctx: ZeroContext): AnyQuery {
  return addContextToQuery(request as never, ctx) as AnyQuery
}

export function queryShape(query: AnyQuery): CompiledQuery {
  const internals = asQueryInternals(query)
  return { ast: internals.ast, format: internals.format }
}
