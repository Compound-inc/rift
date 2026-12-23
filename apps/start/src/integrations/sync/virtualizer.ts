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

export function useSyncVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element,
  TRow,
>(options: {
  /** Identifies the list; a different value starts again from the top. */
  readonly listContextParams: unknown
  /** The live query for the first `limit` rows. */
  readonly getPageQuery: (limit: number) => unknown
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
  // The limit belongs to the list it was raised for (org switch, owner change).
  const [paging, setPaging] = useState(() => ({
    listContextKey,
    limit: Math.max(pageSize, restored?.limit ?? pageSize),
  }))
  const limit = paging.listContextKey === listContextKey ? paging.limit : pageSize

  const [data, details] = useQuery(options.getPageQuery(limit) as never) as unknown as readonly [
    readonly TRow[] | undefined,
    { readonly type: 'complete' | 'unknown' },
  ]
  // Raising the limit changes the query key, and the new key starts empty.
  // Keep the previous page on screen until the larger one arrives so the
  // list (and scroll position) never collapses during "load more".
  const previous = useRef<{ listContextKey: string; rows: readonly TRow[] }>({
    listContextKey,
    rows: [],
  })
  if (previous.current.listContextKey !== listContextKey) {
    previous.current = { listContextKey, rows: [] }
  }
  const fetched = data ?? []
  const rows =
    details.type !== 'complete' && fetched.length < previous.current.rows.length
      ? previous.current.rows
      : fetched
  if (details.type === 'complete' || fetched.length >= previous.current.rows.length) {
    previous.current.rows = fetched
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
      setPaging((current) => {
        const currentLimit = current.listContextKey === listContextKey ? current.limit : pageSize
        return {
          listContextKey,
          limit: currentLimit <= rows.length ? currentLimit + pageSize : currentLimit,
        }
      })
    }
  }, [complete, lastIndex, listContextKey, mayHaveMore, pageSize, rows.length])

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
