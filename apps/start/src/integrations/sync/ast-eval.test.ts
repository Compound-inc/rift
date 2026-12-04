import { describe, expect, it } from 'vitest'
import { applyQuery, evalCondition } from './ast-eval'
import type { AST, Condition } from './ast-eval'
import type { LiteralValue, SimpleOperator } from '@rocicorp/zero'

const col = (name: string) => ({ type: 'column' as const, name })
const lit = (value: LiteralValue) => ({ type: 'literal' as const, value })
const cmp = (name: string, op: SimpleOperator, value: LiteralValue): Condition => ({
  type: 'simple',
  op,
  left: col(name),
  right: lit(value),
})

describe('ast-eval', () => {
  it('follows SQL semantics for NULL and IS', () => {
    expect(evalCondition(cmp('a', '=', 1), { a: null })).toBe(false)
    expect(evalCondition(cmp('a', 'IS', null), { a: undefined })).toBe(true)
    expect(evalCondition(cmp('a', 'IS NOT', null), { a: 0 })).toBe(true)
    expect(evalCondition(cmp('t', 'ILIKE', '%owl%'), { t: 'Night OWLS' })).toBe(true)
    expect(evalCondition(cmp('a', 'IN', [1, 2]), { a: 2 })).toBe(true)
  })

  it('treats correlated subqueries as unknown so they never hide rows', () => {
    const exists: Condition = {
      type: 'correlatedSubquery',
      op: 'EXISTS',
      related: { correlation: { parentField: ['id'], childField: ['id'] }, subquery: { table: 'other' } },
    }
    expect(evalCondition({ type: 'and', conditions: [cmp('a', '=', 1), exists] }, { a: 1 })).toBeUndefined()
    expect(evalCondition({ type: 'and', conditions: [cmp('a', '=', 2), exists] }, { a: 1 })).toBe(false)
    expect(evalCondition({ type: 'or', conditions: [cmp('a', '=', 2), exists] }, { a: 1 })).toBeUndefined()
  })

  it('applies where, compound ordering, start cursor and limit', () => {
    const ast: AST = {
      table: 'thread',
      where: cmp('visibility', '=', 'visible'),
      orderBy: [
        ['pinned', 'desc'],
        ['updatedAt', 'desc'],
      ],
      start: { row: { pinned: true, updatedAt: 5 }, exclusive: true },
      limit: 2,
    }
    const rows = [
      { id: 'a', visibility: 'visible', pinned: true, updatedAt: 5 },
      { id: 'b', visibility: 'visible', pinned: false, updatedAt: 9 },
      { id: 'c', visibility: 'archived', pinned: false, updatedAt: 8 },
      { id: 'd', visibility: 'visible', pinned: false, updatedAt: 1 },
      { id: 'e', visibility: 'visible', pinned: false, updatedAt: 3 },
    ]
    expect(applyQuery(ast, rows).map((r) => r.id)).toEqual(['b', 'e'])
  })
})
