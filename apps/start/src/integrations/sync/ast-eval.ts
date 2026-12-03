/**
 * Client-side evaluation of ZQL query ASTs over plain rows.
 *
 * The server is authoritative for every query result. This evaluator only
 * re-applies a query's filter, ordering and window after optimistic writes
 * have been layered onto a server snapshot (an inserted thread appearing at
 * the top of the history list, an archived one disappearing), and answers
 * `tx.run(...)` reads inside mutators running on the client.
 *
 * Correlated subqueries (`EXISTS ...`) cannot be decided from one table's rows,
 * so they evaluate to "unknown", which passes. Rows in a snapshot already
 * passed them on the server; optimistic rows are assumed to (the server
 * re-checks when the mutation is confirmed).
 */

export type Row = Record<string, unknown>

type ValuePosition =
  | { type: 'column'; name: string }
  | { type: 'literal'; value: unknown }
  | { type: 'static'; [key: string]: unknown }

export type Condition =
  | {
      type: 'simple'
      op: string
      left: ValuePosition
      right: ValuePosition
    }
  | { type: 'and' | 'or'; conditions: Condition[] }
  | { type: 'correlatedSubquery'; op: string; related: unknown }

export type Ordering = ReadonlyArray<readonly [string, 'asc' | 'desc']>

export type AST = {
  table: string
  where?: Condition
  orderBy?: Ordering
  limit?: number
  start?: { row: Row; exclusive: boolean }
  related?: ReadonlyArray<{
    subquery: AST & { alias?: string }
    correlation: { parentField: string[]; childField: string[] }
  }>
}

/** `undefined` means "cannot decide here" (treated as pass by callers). */
type Tri = boolean | undefined

function value(position: ValuePosition, row: Row): unknown {
  if (position.type === 'column') return row[position.name]
  if (position.type === 'literal') return position.value
  return undefined
}

function likeToRegExp(pattern: string, flags: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/%/g, '.*').replace(/_/g, '.')}$`, flags)
}

function evalSimple(condition: Extract<Condition, { type: 'simple' }>, row: Row): Tri {
  if (condition.right.type === 'static') return undefined
  const left = value(condition.left, row)
  const right = value(condition.right, row)
  switch (condition.op) {
    case 'IS':
      return (left ?? null) === (right ?? null)
    case 'IS NOT':
      return (left ?? null) !== (right ?? null)
  }
  // SQL semantics: comparisons with NULL are never true.
  if (left === null || left === undefined) return false
  switch (condition.op) {
    case '=':
      return left === right
    case '!=':
      return left !== right
    case '<':
      return (left as number) < (right as number)
    case '>':
      return (left as number) > (right as number)
    case '<=':
      return (left as number) <= (right as number)
    case '>=':
      return (left as number) >= (right as number)
    case 'IN':
      return Array.isArray(right) && right.includes(left)
    case 'NOT IN':
      return Array.isArray(right) && !right.includes(left)
    case 'LIKE':
      return likeToRegExp(String(right), '').test(String(left))
    case 'NOT LIKE':
      return !likeToRegExp(String(right), '').test(String(left))
    case 'ILIKE':
      return likeToRegExp(String(right), 'i').test(String(left))
    case 'NOT ILIKE':
      return !likeToRegExp(String(right), 'i').test(String(left))
    default:
      return undefined
  }
}

export function evalCondition(condition: Condition | undefined, row: Row): Tri {
  if (!condition) return true
  switch (condition.type) {
    case 'simple':
      return evalSimple(condition, row)
    case 'correlatedSubquery':
      return undefined
    case 'and': {
      let unknown = false
      for (const child of condition.conditions) {
        const result = evalCondition(child, row)
        if (result === false) return false
        if (result === undefined) unknown = true
      }
      return unknown ? undefined : true
    }
    case 'or': {
      let unknown = false
      for (const child of condition.conditions) {
        const result = evalCondition(child, row)
        if (result === true) return true
        if (result === undefined) unknown = true
      }
      return unknown ? undefined : false
    }
  }
}

export function matches(condition: Condition | undefined, row: Row): boolean {
  return evalCondition(condition, row) !== false
}

/** Zero's ordering: NULL sorts before any value; booleans false < true. */
function compareValues(a: unknown, b: unknown): number {
  const aNull = a === null || a === undefined
  const bNull = b === null || b === undefined
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? -1 : 1
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

export function compareRows(ordering: Ordering, a: Row, b: Row): number {
  for (const [column, direction] of ordering) {
    const result = compareValues(a[column], b[column])
    if (result !== 0) return direction === 'asc' ? result : -result
  }
  return 0
}

/** Applies where, orderBy, start and limit (top level only). */
export function applyQuery(ast: AST, rows: readonly Row[]): Row[] {
  let result = rows.filter((row) => matches(ast.where, row))
  if (ast.orderBy && ast.orderBy.length > 0) {
    const ordering = ast.orderBy
    result = [...result].sort((a, b) => compareRows(ordering, a, b))
    if (ast.start) {
      const { row: anchor, exclusive } = ast.start
      result = result.filter((row) => {
        const cmp = compareRows(ordering, row, anchor)
        return exclusive ? cmp > 0 : cmp >= 0
      })
    }
  }
  if (ast.limit !== undefined) result = result.slice(0, ast.limit)
  return result
}
