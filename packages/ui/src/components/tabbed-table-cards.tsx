"use client"

import * as React from "react"
import { cn } from "@rift/utils"

const ROW_BAR_COLORS = [
  "rgb(254 226 226 / 0.75)", // red-100
  "rgb(254 243 199 / 0.75)", // amber-100
  "rgb(220 252 231 / 0.75)", // green-100
  "rgb(219 234 254 / 0.75)", // blue-100
  "rgb(243 232 255 / 0.75)", // purple-100
  "rgb(255 228 230 / 0.75)", // rose-100
] as const

/**
 * Extracts a trailing percentage value (e.g. "42.5%") from a table cell.
 * The value is clamped so malformed inputs never overflow row backgrounds.
 */
function getRowPercentage(cells: readonly string[]) {
  const candidate = cells[cells.length - 1]?.trim()
  if (!candidate?.endsWith("%")) return null

  const parsed = Number.parseFloat(candidate.slice(0, -1))
  if (Number.isNaN(parsed)) return null

  return Math.max(0, Math.min(parsed, 100))
}

export type TabbedTableCardDefinition = {
  /**
   * Unique identifier used for stable rendering and local tab state tracking.
   */
  id: string
  /**
   * Top row "main" tabs (e.g. Request Segments / Request Topics).
   */
  titleTabs: readonly string[]
  /**
   * Secondary compact tabs shown below the header.
   */
  filterTabs: readonly string[]
  /**
   * Optional table data resolver for the selected tab combination.
   * Keeping this callback in app code allows each product area to provide
   * domain-specific analytics without coupling logic into the shared shell.
   */
  getTableData?: (state: {
    activeTitleTab: string
    activeFilterTab: string
  }) => {
    columns: readonly string[]
    rows: ReadonlyArray<{
      id: string
      cells: readonly string[]
    }>
  }
}

export type TabbedTableCardsProps = {
  cards: readonly TabbedTableCardDefinition[]
  metricLabel?: string
  metricIcon?: React.ReactNode
  emptyStateText?: string
  className?: string
}

/**
 * Generic tabbed cards shell for analytics tables.
 *
 * This primitive intentionally handles only layout and interaction mechanics:
 * - card shell and spacing
 * - top-level and secondary tab toggles
 * - shared empty-state body
 *
 * Domain-specific table semantics (which cards to show and labels) stay in
 * the app layer so this component is reusable across product surfaces.
 */
export function TabbedTableCards({
  cards,
  metricLabel,
  metricIcon,
  emptyStateText = "No data available",
  className,
}: TabbedTableCardsProps) {
  const [activeTitleTabByCard, setActiveTitleTabByCard] = React.useState<
    Record<string, string>
  >(() =>
    Object.fromEntries(cards.map((card) => [card.id, card.titleTabs[0]])),
  )
  const [activeFilterTabByCard, setActiveFilterTabByCard] = React.useState<
    Record<string, string>
  >(() =>
    Object.fromEntries(cards.map((card) => [card.id, card.filterTabs[0]])),
  )

  /**
   * Re-sync local state when callers replace card sets.
   * Existing card state is preserved while newly introduced cards get defaults.
   */
  React.useEffect(() => {
    setActiveTitleTabByCard((current) => ({
      ...Object.fromEntries(cards.map((card) => [card.id, card.titleTabs[0]])),
      ...current,
    }))
    setActiveFilterTabByCard((current) => ({
      ...Object.fromEntries(cards.map((card) => [card.id, card.filterTabs[0]])),
      ...current,
    }))
  }, [cards])

  return (
    <section className={cn("grid grid-cols-1 gap-5 md:grid-cols-2", className)}>
      {cards.map((card) => {
        const activeTitleTab = activeTitleTabByCard[card.id] ?? card.titleTabs[0]
        const activeFilterTab =
          activeFilterTabByCard[card.id] ?? card.filterTabs[0]
        const tableData = card.getTableData?.({
          activeTitleTab,
          activeFilterTab,
        })

        return (
          <article
            key={card.id}
            className="group relative z-0 h-[400px] overflow-hidden rounded-lg border border-border-default bg-bg-default sm:rounded-xl"
          >
            <header className="border-b border-border-default">
              <div className="flex items-center justify-between border-b border-border-default px-4">
                <nav className="flex items-center gap-8">
                  {card.titleTabs.map((tab) => {
                    const isActive = tab === activeTitleTab
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() =>
                          setActiveTitleTabByCard((current) => ({
                            ...current,
                            [card.id]: tab,
                          }))
                        }
                        className={cn(
                          "-mb-px border-b-2 pb-3 pt-4 text-base leading-none transition-colors",
                          isActive
                            ? "border-content-emphasis text-content-emphasis"
                            : "border-transparent text-content-muted hover:text-content-emphasis",
                        )}
                      >
                        {tab}
                      </button>
                    )
                  })}
                </nav>
                {(metricLabel || metricIcon) && (
                  <div className="flex items-center gap-1.5 pr-2 text-content-muted">
                    {metricIcon}
                    {metricLabel && (
                      <span className="text-xs uppercase">{metricLabel}</span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 bg-bg-muted px-6 py-2.5">
                {card.filterTabs.map((tab) => {
                  const isActive = tab === activeFilterTab
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() =>
                        setActiveFilterTabByCard((current) => ({
                          ...current,
                          [card.id]: tab,
                        }))
                      }
                      className={cn(
                        "rounded-md px-2 py-0.5 text-xs font-normal transition-colors",
                        isActive
                          ? "bg-bg-emphasis text-content-emphasis"
                          : "text-content-default hover:bg-bg-subtle hover:text-content-emphasis",
                      )}
                    >
                      {tab}
                    </button>
                  )
                })}
              </div>
            </header>
            {tableData && tableData.rows.length > 0 ? (
              <div className="h-[300px] overflow-auto">
                <table className="w-full min-w-[480px] border-collapse">
                  <thead className="sticky top-0 z-[1] bg-bg-default">
                    <tr>
                      {tableData.columns.map((columnName) => (
                        <th
                          key={columnName}
                          className="border-b border-border-default px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-content-muted"
                        >
                          {columnName}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tableData.rows.map((row, rowIndex) => {
                      const rowPercentage = getRowPercentage(row.cells)
                      const barColor =
                        ROW_BAR_COLORS[rowIndex % ROW_BAR_COLORS.length]
                      const rowStyle =
                        rowPercentage === null
                          ? undefined
                          : {
                              backgroundImage: `linear-gradient(90deg, ${barColor} ${rowPercentage}%, transparent ${rowPercentage}%)`,
                            }

                      return (
                      <tr
                        key={row.id}
                        className="border-b border-border-subtle last:border-b-0"
                        style={rowStyle}
                      >
                        {row.cells.map((cell, cellIndex) => (
                          <td
                            key={`${row.id}_${cellIndex}`}
                            className={cn(
                              'px-4 py-2.5 text-sm text-content-default',
                              cellIndex === 0 && 'font-medium text-content-emphasis',
                            )}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex h-[300px] items-center justify-center">
                <p className="text-sm text-content-subtle">{emptyStateText}</p>
              </div>
            )}
          </article>
        )
      })}
    </section>
  )
}
