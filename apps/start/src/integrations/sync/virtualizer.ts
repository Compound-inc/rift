import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Key } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useQuery } from './react'

/**
 * Virtualized, live list backed by one growing page query (replaces
 * `@rocicorp/zero-virtual`'s `useZeroVirtualizer` for the chat sidebar).
 *
 * zero-virtual paged with cursors because each Zero page was a separate live
 * subscription. Here a single query is live; scrolling near the end raises its
 * limit by a page. The sync engine keeps the list ordered and applies
 * optimistic changes (pin, rename, archive, new threads) to it directly.
 */

export type SyncScrollState = Readonly<{
  scrollTop: number
  /** Rows loaded when the state was saved; restored so the offset is valid. */
  limit: number
  listContextKey: string
}>

type PageQuery = {
  readonly query: unknown
  readonly options?: unknown
}

export function useSyncVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element,
  TListContextParams,
  TRow,
  TStartRow,
>(options: {
  readonly listContextParams: TListContextParams
  readonly getPageQuery: (input: {
    limit: number
    start: TStartRow | null
    dir: 'forward' | 'backward'
    settled: boolean
  }) => PageQuery
  /** Kept for call-site compatibility; single-row lookups are not needed. */
  readonly getSingleQuery?: unknown
  /** Kept for call-site compatibility; paging no longer needs cursors. */
  readonly toStartRow?: (row: TRow) => TStartRow
  readonly getRowKey?: (row: TRow) => Key
  readonly estimateSize: (index: number) => number
  readonly overscan?: number
  readonly getScrollElement: () => TScrollElement | null
  readonly scrollState?: SyncScrollState | null
  readonly onScrollStateChange?: (state: SyncScrollState) => void
  readonly pageSize?: number
}) {
  const pageSize = options.pageSize ?? 100
  const listContextKey = JSON.stringify(options.listContextParams ?? null)
  const restored =
    options.scrollState?.listContextKey === listContextKey ? options.scrollState : null
  const [limit, setLimit] = useState(() => Math.max(pageSize, restored?.limit ?? pageSize))

  // A different list (org switch, owner change) starts from the top.
  const previousContext = useRef(listContextKey)
  useEffect(() => {
    if (previousContext.current === listContextKey) return
    previousContext.current = listContextKey
    setLimit(pageSize)
  }, [listContextKey, pageSize])

  const page = options.getPageQuery({ limit, start: null, dir: 'forward', settled: true })
  const [data, details] = useQuery(page.query as never) as unknown as readonly [
    readonly TRow[] | undefined,
    { readonly type: 'complete' | 'unknown' },
  ]
  // Raising the limit changes the query key, and the new key starts empty.
  // Keep the previous page on screen until the larger one arrives so the
  // list (and scroll position) never collapses during "load more".
  const previousRows = useRef<readonly TRow[]>([])
  const previousContextKey = useRef(listContextKey)
  if (previousContextKey.current !== listContextKey) {
    previousContextKey.current = listContextKey
    previousRows.current = []
  }
  const fetched = data ?? []
  const rows =
    details.type !== 'complete' && fetched.length < previousRows.current.length
      ? previousRows.current
      : fetched
  if (details.type === 'complete' || fetched.length >= previousRows.current.length) {
    previousRows.current = fetched
  }
  const complete = details.type === 'complete'
  const mayHaveMore = rows.length >= limit
  const count = rows.length + (mayHaveMore || !complete ? 1 : 0)

  const getRowKey = options.getRowKey
  const virtualizer = useVirtualizer<TScrollElement, TItemElement>({
    count,
    getScrollElement: options.getScrollElement,
    estimateSize: options.estimateSize,
    overscan: options.overscan,
    initialOffset: restored?.scrollTop,
    getItemKey: useCallback(
      (index: number) => {
        const row = rows[index]
        return row && getRowKey ? getRowKey(row) : `placeholder-${index}`
      },
      [rows, getRowKey],
    ),
  })

  // Load the next page when the last rendered item approaches the end.
  const virtualItems = virtualizer.getVirtualItems()
  const lastIndex = virtualItems.at(-1)?.index ?? 0
  useEffect(() => {
    if (complete && mayHaveMore && lastIndex >= rows.length - 10) {
      setLimit((current) => (current <= rows.length ? current + pageSize : current))
    }
  }, [complete, lastIndex, mayHaveMore, pageSize, rows.length])

  // Persist scroll position (throttled) so navigation restores the sidebar.
  const onScrollStateChange = options.onScrollStateChange
  const scrollTop = virtualizer.scrollOffset ?? 0
  useEffect(() => {
    if (!onScrollStateChange) return undefined
    const timer = setTimeout(() => onScrollStateChange({ scrollTop, limit, listContextKey }), 100)
    return () => clearTimeout(timer)
  }, [limit, listContextKey, onScrollStateChange, scrollTop])

  const rowAt = useCallback((index: number): TRow | undefined => rows[index], [rows])

  return useMemo(
    () => ({ virtualizer, rowAt, complete, rowsEmpty: rows.length === 0 }),
    [complete, rowAt, rows.length, virtualizer],
  )
}

/** Scroll state kept per tab in sessionStorage (survives reloads and navigation). */
export function useSyncScrollState(
  storageKey: string,
): readonly [SyncScrollState | null, (state: SyncScrollState) => void] {
  const [state] = useState<SyncScrollState | null>(() => {
    if (typeof sessionStorage === 'undefined') return null
    try {
      const raw = sessionStorage.getItem(storageKey)
      return raw ? (JSON.parse(raw) as SyncScrollState) : null
    } catch {
      return null
    }
  })
  const save = useCallback(
    (next: SyncScrollState) => {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next))
      } catch {
        // Storage unavailable (private mode); the sidebar just starts at the top.
      }
    },
    [storageKey],
  )
  return [state, save] as const
}
