import { schema } from '@/integrations/zero/schema'
import type { SyncScopeGrant } from '@/lib/shared/sync/protocol'
import { applyQuery } from './ast-eval'
import type { AST, Row } from './ast-eval'

/**
 * Optimistic overlay: the one place that knows how recorded mutator writes
 * change rows.
 *
 * A mutator running on the client records its table writes as ops. Views are
 * server snapshots with the pending ops merged in (by primary key, at every
 * nesting level) and the query's own where/orderBy/limit reapplied. Mutator
 * reads (`tx.run`) use the same merge over every row the client has cached.
 */

export type Op = {
  readonly table: string
  readonly kind: 'insert' | 'upsert' | 'update' | 'delete'
  readonly value: Row
}

/** alias -> related table, recursively, as the query's `.related()` nests them. */
export type RelatedTree = Readonly<Record<string, { table: string; children: RelatedTree }>>

/** A query's shape as far as the overlay is concerned. */
export type QueryShape = {
  readonly ast: AST
  readonly singular: boolean
  readonly related: RelatedTree
}

export function relatedTree(ast: AST): RelatedTree {
  const tree: Record<string, { table: string; children: RelatedTree }> = {}
  for (const related of ast.related ?? []) {
    const alias = related.subquery.alias
    if (alias) tree[alias] = { table: related.subquery.table, children: relatedTree(related.subquery) }
  }
  return tree
}

/** Every table a query reads, at any depth. */
export function tablesOf(shape: Pick<QueryShape, 'ast' | 'related'>): Set<string> {
  const tables = new Set([shape.ast.table])
  const walk = (tree: RelatedTree) => {
    for (const node of Object.values(tree)) {
      tables.add(node.table)
      walk(node.children)
    }
  }
  walk(shape.related)
  return tables
}

/** Zero's server drops undefined fields before writing; match it locally. */
export function withoutUndefined(row: Row): Row {
  const clean: Row = {}
  for (const [key, value] of Object.entries(row)) if (value !== undefined) clean[key] = value
  return clean
}

function primaryKey(table: string): readonly string[] {
  const def = (schema.tables as Record<string, { primaryKey: readonly string[] } | undefined>)[table]
  if (!def) throw new Error(`Unknown table ${table}`)
  return def.primaryKey
}

function pkOf(table: string, row: Row): string {
  return primaryKey(table)
    .map((column) => String(row[column]))
    .join('\u0000')
}

/**
 * Applies `ops` for `table` to `rows`. Inserts and upserts of unknown keys are
 * appended only when `allowInsert` (nested relations have no correlation
 * data to place a new child, so the server answer adds those).
 */
export function mergeOps(
  table: string,
  rows: readonly Row[],
  ops: readonly Op[],
  allowInsert = true,
): Row[] {
  const relevant = ops.filter((op) => op.table === table)
  if (relevant.length === 0) return rows as Row[]
  const byPk = new Map(rows.map((row) => [pkOf(table, row), row]))
  for (const op of relevant) {
    const key = pkOf(table, op.value)
    const existing = byPk.get(key)
    if (op.kind === 'delete') byPk.delete(key)
    else if (existing) byPk.set(key, { ...existing, ...op.value })
    else if (op.kind !== 'update' && allowInsert) byPk.set(key, { ...op.value })
  }
  return [...byPk.values()]
}

/** Applies ops to a row's nested related rows, recursively. */
function patchRelated(row: Row, tree: RelatedTree, ops: readonly Op[]): Row {
  let next: Row | undefined
  for (const [alias, node] of Object.entries(tree)) {
    const nested = row[alias]
    if (nested === undefined || nested === null) continue
    const list = Array.isArray(nested) ? (nested as Row[]) : [nested as Row]
    const patched = mergeOps(node.table, list, ops, false).map((child) =>
      patchRelated(child, node.children, ops),
    )
    const changed = patched.length !== list.length || patched.some((child, i) => child !== list[i])
    if (!changed) continue
    next ??= { ...row }
    next[alias] = Array.isArray(nested) ? patched : patched[0]
  }
  return next ?? row
}

/** A server snapshot with pending ops layered on top. */
export function overlay(shape: QueryShape, data: unknown, ops: readonly Op[]): unknown {
  if (ops.length === 0) return data
  const table = shape.ast.table
  const base = shape.singular ? (data ? [data as Row] : []) : ((data as Row[] | undefined) ?? [])
  let rows = mergeOps(table, base, ops).map((row) => patchRelated(row, shape.related, ops))
  if (ops.some((op) => op.table === table)) rows = applyQuery(shape.ast, rows)
  return shape.singular ? rows[0] : rows
}

type Grants = ReadonlyMap<string, SyncScopeGrant>

/** Thrown when cached copies of a row disagree and none is provably newest. */
export class AmbiguousLocalRead extends Error {}

/**
 * `a` is provably newer than `b`: not behind on any shared scope and strictly
 * ahead on one. Grant versions are lower bounds read before each query ran,
 * so equal versions say nothing about which copy saw a later write.
 */
function provablyNewer(a: Grants, b: Grants): boolean {
  let ahead = false
  for (const [scope, grant] of a) {
    const other = b.get(scope)
    if (!other) continue
    if (grant.version < other.version) return false
    if (grant.version > other.version) ahead = true
  }
  return ahead
}

function sameColumns(table: string, a: Row, b: Row): boolean {
  const def = (schema.tables as Record<string, { columns: Record<string, unknown> }>)[table]
  return Object.keys(def.columns).every((column) => Object.is(a[column], b[column]))
}

/**
 * Answers a mutator read (`tx.run`) from every cached snapshot plus pending
 * ops, the closest client-side equivalent of Zero's local replica.
 *
 * A row can be cached by several queries, fetched at different times. Each
 * row uses the copy that agrees with, or is provably newer (by scope version)
 * than, every other copy; responses for different queries arrive in any
 * order, so arrival time proves nothing. When copies disagree and none is
 * provably newest, the read throws `AmbiguousLocalRead`; the mutation then
 * skips its optimistic run and the server decides.
 */
export function runLocalQuery(
  query: { readonly ast: AST; readonly format: { readonly singular: boolean } },
  snapshots: Iterable<{ readonly shape: QueryShape; readonly data: unknown; readonly grants: Grants }>,
  ops: readonly Op[],
): unknown {
  const table = query.ast.table
  const copies = new Map<string, Array<{ row: Row; grants: Grants }>>()
  const collect = (row: Row, rowTable: string, tree: RelatedTree, grants: Grants) => {
    if (rowTable === table) {
      const key = pkOf(table, row)
      copies.set(key, [...(copies.get(key) ?? []), { row, grants }])
    }
    for (const [alias, node] of Object.entries(tree)) {
      const nested = row[alias]
      const list = Array.isArray(nested) ? nested : nested ? [nested] : []
      for (const child of list as Row[]) collect(child, node.table, node.children, grants)
    }
  }
  for (const { shape, data, grants } of snapshots) {
    const list = shape.singular ? (data ? [data] : []) : ((data as Row[] | undefined) ?? [])
    for (const row of list as Row[]) collect(row, shape.ast.table, shape.related, grants)
  }
  const rows = [...copies.values()].map((candidates) => {
    const winner = candidates.find((candidate) =>
      candidates.every(
        (other) =>
          other === candidate ||
          sameColumns(table, candidate.row, other.row) ||
          provablyNewer(candidate.grants, other.grants),
      ),
    )
    if (!winner) throw new AmbiguousLocalRead(`Cached copies of a ${table} row disagree`)
    return winner.row
  })
  const result = applyQuery(query.ast, mergeOps(table, rows, ops))
  return query.format.singular ? result[0] : result
}

/**
 * The subset of Zero's client `Transaction` that Rift's mutators use. Writes
 * are recorded into `ops`; reads (`tx.run`) are answered by `read`.
 */
export function recordingTransaction(
  ops: Op[],
  read: (query: { readonly ast: AST; readonly format: { readonly singular: boolean } }) => unknown,
) {
  const record = (table: string, kind: Op['kind']) => async (value: Row) => {
    ops.push({ table, kind, value: withoutUndefined(value) })
  }
  return {
    location: 'client' as const,
    reason: 'optimistic' as const,
    clientID: 'rift-sync',
    mutationID: 0,
    mutate: new Proxy(
      {},
      {
        get: (_target, table: string) => ({
          insert: record(table, 'insert'),
          upsert: record(table, 'upsert'),
          update: record(table, 'update'),
          delete: record(table, 'delete'),
        }),
      },
    ),
    run: async (query: unknown) => read(query as Parameters<typeof read>[0]),
  }
}
