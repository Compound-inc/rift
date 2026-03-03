"use client"

import * as React from "react"
import { Button } from "./button"
import { Input } from "./input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select"
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from "lucide-react"
import { cn } from "@rift/utils"

type SortOrder = "asc" | "desc"

export type FilterableDataTableFilterOption = {
  value: string
  label: string
}

export type FilterableDataTableFilterDefinition<
  TRow,
  TFilterKey extends string,
> = {
  key: TFilterKey
  label: string
  options: FilterableDataTableFilterOption[]
  matches: (row: TRow, value: string) => boolean
}

export type FilterableDataTableSortDefinition<TRow, TSortKey extends string> = {
  key: TSortKey
  compare: (left: TRow, right: TRow) => number
  compareDescending?: (left: TRow, right: TRow) => number
}

export type FilterableDataTableColumn<
  TRow,
  TSortKey extends string = string,
> = {
  id: string
  header: React.ReactNode
  cell: (row: TRow) => React.ReactNode
  headerClassName?: string
  cellClassName?: string
  sortableKey?: TSortKey
}

export type FilterableDataTableProps<
  TRow,
  TFilterKey extends string,
  TSortKey extends string,
> = {
  data: TRow[]
  columns: Array<FilterableDataTableColumn<TRow, TSortKey>>
  filters: Array<FilterableDataTableFilterDefinition<TRow, TFilterKey>>
  sorting?: Array<FilterableDataTableSortDefinition<TRow, TSortKey>>
  getRowId: (row: TRow) => string
  searchPlaceholder?: string
  searchPredicate?: (row: TRow, normalizedSearch: string) => boolean
  initialFilterKey?: TFilterKey
  initialSortKey?: TSortKey
  initialSortOrder?: SortOrder
  emptyStateTitle: string
  emptyStateDescription: string
  filteredEmptyStateTitle?: string
  filteredEmptyStateDescription?: string
  className?: string
  tableClassName?: string
  rowClassName?: string
  initialPageSize?: number
  pageSizeOptions?: number[]
}

type ActiveFilter<TFilterKey extends string> = {
  key: TFilterKey
  value: string
}

/**
 * Generic filterable data table used by app-level wrappers that provide
 * row-specific rendering and data semantics.
 *
 * This component centralizes the "Dub-like" interaction model:
 * - filter key/value selector with filter chips
 * - free-text search
 * - sortable headers
 * - bordered table shell and empty states
 */
export function FilterableDataTable<
  TRow,
  TFilterKey extends string,
  TSortKey extends string,
>({
  data,
  columns,
  filters,
  sorting = [],
  getRowId,
  searchPlaceholder = "Search",
  searchPredicate,
  initialFilterKey,
  initialSortKey,
  initialSortOrder = "desc",
  emptyStateTitle,
  emptyStateDescription,
  filteredEmptyStateTitle,
  filteredEmptyStateDescription,
  className,
  tableClassName,
  rowClassName,
  initialPageSize = 50,
  pageSizeOptions = [25, 50, 100],
}: FilterableDataTableProps<TRow, TFilterKey, TSortKey>) {
  const [search, setSearch] = React.useState("")
  const [activeFilters, setActiveFilters] = React.useState<
    Array<ActiveFilter<TFilterKey>>
  >([])
  const [selectedFilter, setSelectedFilter] = React.useState<TFilterKey | null>(
    initialFilterKey ?? filters[0]?.key ?? null,
  )
  const [pendingFilterValue, setPendingFilterValue] = React.useState("")
  const [sortBy, setSortBy] = React.useState<TSortKey | null>(
    initialSortKey ?? sorting[0]?.key ?? null,
  )
  const [sortOrder, setSortOrder] = React.useState<SortOrder>(initialSortOrder)
  const [pageSize, setPageSize] = React.useState<number>(initialPageSize)
  const [currentPage, setCurrentPage] = React.useState(1)

  const filtersByKey = React.useMemo(() => {
    return new Map(filters.map((filter) => [filter.key, filter]))
  }, [filters])

  const sortingByKey = React.useMemo(() => {
    return new Map(sorting.map((sorter) => [sorter.key, sorter]))
  }, [sorting])

  /**
   * Keep selection state valid even when wrappers provide a new filter set.
   * This avoids stale key/value pairs after data shape changes.
   */
  React.useEffect(() => {
    if (!selectedFilter || filtersByKey.has(selectedFilter)) return
    setSelectedFilter(filters[0]?.key ?? null)
    setPendingFilterValue("")
  }, [filters, filtersByKey, selectedFilter])

  const filteredData = React.useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()

    return data.filter((row) => {
      if (normalizedSearch && searchPredicate) {
        if (!searchPredicate(row, normalizedSearch)) return false
      }

      for (const filter of activeFilters) {
        const filterDefinition = filtersByKey.get(filter.key)
        if (!filterDefinition) return false
        if (!filterDefinition.matches(row, filter.value)) return false
      }

      return true
    })
  }, [activeFilters, data, filtersByKey, search, searchPredicate])

  const sortedData = React.useMemo(() => {
    if (!sortBy) return filteredData

    const sorter = sortingByKey.get(sortBy)
    if (!sorter) return filteredData

    const rows = [...filteredData]
    rows.sort((left, right) => {
      if (sortOrder === "desc" && sorter.compareDescending) {
        return sorter.compareDescending(left, right)
      }
      const compared = sorter.compare(left, right)
      return sortOrder === "asc" ? compared : -compared
    })
    return rows
  }, [filteredData, sortBy, sortOrder, sortingByKey])

  const totalPages = Math.max(1, Math.ceil(sortedData.length / pageSize))
  const safeCurrentPage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safeCurrentPage - 1) * pageSize
  const paginatedData = React.useMemo(
    () => sortedData.slice(pageStartIndex, pageStartIndex + pageSize),
    [pageSize, pageStartIndex, sortedData],
  )

  const addFilter = React.useCallback(() => {
    if (!selectedFilter || !pendingFilterValue.trim()) return

    setActiveFilters((current) => {
      const exists = current.some(
        (filter) =>
          filter.key === selectedFilter && filter.value === pendingFilterValue,
      )

      if (exists) return current
      return [...current, { key: selectedFilter, value: pendingFilterValue }]
    })
  }, [pendingFilterValue, selectedFilter])

  const removeFilter = React.useCallback(
    (key: TFilterKey, value: string) => {
      setActiveFilters((current) =>
        current.filter(
          (activeFilter) =>
            !(activeFilter.key === key && activeFilter.value === value),
        ),
      )
    },
    [],
  )

  const clearFilters = React.useCallback(() => {
    setActiveFilters([])
  }, [])

  const onSort = React.useCallback(
    (key: TSortKey) => {
      if (sortBy !== key) {
        setSortBy(key)
        setSortOrder(initialSortOrder)
        return
      }
      setSortOrder((current) => (current === "desc" ? "asc" : "desc"))
    },
    [initialSortOrder, sortBy],
  )

  const isFiltered = activeFilters.length > 0 || search.trim().length > 0
  const selectedFilterDefinition = selectedFilter
    ? filtersByKey.get(selectedFilter) ?? null
    : null

  /**
   * Reset to first page whenever table criteria change, so users never land on
   * an empty page after filtering/sorting/searching with a smaller result set.
   */
  React.useEffect(() => {
    setCurrentPage(1)
  }, [activeFilters, search, sortBy, sortOrder, pageSize])

  /**
   * Clamp current page when data length shrinks due to upstream data refreshes.
   */
  React.useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const renderSortIcon = (columnSortKey?: TSortKey) => {
    if (!columnSortKey) return null

    if (sortBy === columnSortKey) {
      return sortOrder === "desc" ? (
        <ArrowDown className="size-3.5" />
      ) : (
        <ArrowUp className="size-3.5" />
      )
    }

    return <ArrowUpDown className="size-3.5 opacity-70" />
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex w-full flex-col gap-2 md:w-fit md:flex-row md:items-center">
            <div className="flex gap-2">
              <Select
                value={selectedFilter ?? undefined}
                onValueChange={(value) => {
                  setSelectedFilter((value as TFilterKey | null) ?? null)
                  setPendingFilterValue("")
                }}
              >
                <SelectTrigger className="h-9 min-w-[140px]">
                  <SelectValue placeholder="Filter" />
                </SelectTrigger>
                <SelectContent align="start">
                  {filters.map((filter) => (
                    <SelectItem key={filter.key} value={filter.key}>
                      {filter.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={pendingFilterValue}
                onValueChange={(value) => setPendingFilterValue(value ?? "")}
              >
                <SelectTrigger className="h-9 min-w-[180px]">
                  <SelectValue placeholder="Select value" />
                </SelectTrigger>
                <SelectContent align="start">
                  {(selectedFilterDefinition?.options ?? []).map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="h-9 rounded-md border border-border-default px-3"
              onClick={addFilter}
              disabled={!pendingFilterValue}
            >
              Add filter
            </Button>
          </div>
          <div className="relative w-full md:w-[16rem]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-content-subtle" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={searchPlaceholder}
              className="h-9 pl-8"
            />
          </div>
        </div>
        {activeFilters.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-3">
            {activeFilters.map((filter) => (
              <button
                type="button"
                key={`${filter.key}-${filter.value}`}
                onClick={() => removeFilter(filter.key, filter.value)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border-default bg-bg-default px-2 text-xs text-content-default hover:bg-bg-inverted/5"
              >
                <span className="font-medium">
                  {filtersByKey.get(filter.key)?.label ?? String(filter.key)}:
                </span>
                <span>
                  {filtersByKey
                    .get(filter.key)
                    ?.options.find((option) => option.value === filter.value)
                    ?.label ?? filter.value}
                </span>
                <X className="size-3.5" />
              </button>
            ))}
            <button
              type="button"
              onClick={clearFilters}
              className="text-xs text-content-subtle underline-offset-2 hover:text-content-default hover:underline"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border-default bg-bg-default">
        <table className={cn("w-full min-w-[960px] border-collapse", tableClassName)}>
          <thead>
            <tr className="border-b border-border-default">
              {columns.map((column) => {
                const sortable = !!column.sortableKey
                return (
                  <th
                    key={column.id}
                    className={cn(
                      "px-3 py-2 text-left text-xs font-medium text-content-muted",
                      column.headerClassName,
                    )}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => onSort(column.sortableKey!)}
                        className="inline-flex items-center gap-1 font-medium text-content-muted hover:text-content-default"
                      >
                        <span>{column.header}</span>
                        {renderSortIcon(column.sortableKey)}
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {paginatedData.map((row) => (
              <tr
                key={getRowId(row)}
                className={cn(
                  "h-14 border-b border-border-muted text-sm text-content-default transition-colors hover:bg-bg-muted",
                  rowClassName,
                )}
              >
                {columns.map((column) => (
                  <td
                    key={`${column.id}-${getRowId(row)}`}
                    className={cn("px-3 py-2", column.cellClassName)}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {sortedData.length === 0 && (
          <div className="flex h-[240px] flex-col items-center justify-center gap-2 border-t border-border-muted text-center">
            <p className="text-sm font-medium text-content-default">
              {isFiltered && filteredEmptyStateTitle
                ? filteredEmptyStateTitle
                : emptyStateTitle}
            </p>
            <p className="max-w-md text-sm text-content-muted">
              {isFiltered && filteredEmptyStateDescription
                ? filteredEmptyStateDescription
                : emptyStateDescription}
            </p>
          </div>
        )}
        {sortedData.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-border-muted px-3 py-2 text-xs text-content-muted sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <span>Rows per page</span>
              <Select
                value={String(pageSize)}
                onValueChange={(value) => {
                  const parsedValue = Number(value)
                  if (!Number.isNaN(parsedValue) && parsedValue > 0) {
                    setPageSize(parsedValue)
                  }
                }}
              >
                <SelectTrigger className="h-8 min-w-[84px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {pageSizeOptions.map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span>
                {pageStartIndex + 1}-
                {Math.min(pageStartIndex + pageSize, sortedData.length)} of{" "}
                {sortedData.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                className="h-8 px-2 text-xs"
                onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                disabled={safeCurrentPage <= 1}
              >
                Previous
              </Button>
              <span>
                Page {safeCurrentPage} / {totalPages}
              </span>
              <Button
                type="button"
                variant="ghost"
                className="h-8 px-2 text-xs"
                onClick={() =>
                  setCurrentPage((page) => Math.min(totalPages, page + 1))
                }
                disabled={safeCurrentPage >= totalPages}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
