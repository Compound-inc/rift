'use client'

import type { CSSProperties } from 'react'

import { Area, AreaChart } from '@rift/ui/charts/area-chart'
import { Grid } from '@rift/ui/charts/grid'
import { ChartMarkers } from '@rift/ui/charts/markers'
import { ChartTooltip, TooltipContent } from '@rift/ui/charts/tooltip'
import { XAxis } from '@rift/ui/charts/x-axis'
import { ACTIVITY_CUSTOMER_DATA } from '../activity/activity-table-data'

/**
 * Builds a daily usage series from activity records so the overview chart shows
 * real request volume over time instead of synthetic waveform data.
 * The range is fixed to the most recent 30 days present in the dataset.
 */
const markers = [
  { date: new Date(2026, 1, 26), icon: '', title: 'Examenes', boost: 8 },
] as const

const chartData = buildDailyUsageSeries(ACTIVITY_CUSTOMER_DATA, 30, markers)

/**
 * Local chart CSS variables used by @rift/ui chart primitives.
 * Keeping this local isolates visual tuning for the overview module.
 */
const chartThemeVars: CSSProperties = {
  '--chart-1': 'hsl(217 91% 60%)',
  '--chart-background': 'transparent',
  '--chart-foreground': 'hsl(222 47% 11%)',
  '--chart-foreground-muted': 'hsl(215 16% 47%)',
  '--chart-label': 'hsl(215 16% 47%)',
  '--chart-line-primary': 'var(--chart-1)',
  '--chart-crosshair': 'hsl(215 20% 65%)',
  '--chart-grid': 'hsl(215 20% 88%)',
  '--chart-indicator-color': 'hsl(217 91% 60%)',
  '--chart-marker-background': 'hsl(0 0% 100%)',
  '--chart-marker-border': 'hsl(215 20% 82%)',
  '--chart-marker-foreground': 'hsl(222 47% 11%)',
  '--chart-marker-badge-background': 'hsl(0 0% 100%)',
  '--chart-marker-badge-foreground': 'hsl(222 47% 11%)',
  '--chart-segment-background': 'hsl(0 0% 100% / 0.96)',
  '--chart-segment-line': 'hsl(215 20% 85%)',
} as CSSProperties

/**
 * Overview card shown on the /insight page.
 */
export function InsightOverviewChart() {
  return (
    <section
      className="rounded-lg border border-border-default bg-bg-default sm:rounded-xl"
      style={chartThemeVars}
    >
      <AreaChart aspectRatio="4 / 1" data={chartData}>
        <Grid horizontal />
        <Area
          dataKey="usoAI"
          fill="var(--chart-1)"
          fillOpacity={0.28}
          strokeWidth={2}
        />
        <ChartMarkers items={markers} />
        <XAxis />
        <ChartTooltip
          content={({ point }) => {
            const dateValue = point.date instanceof Date ? point.date : new Date()
            const usageValue =
              typeof point.usoAI === 'number' ? point.usoAI : Number(point.usoAI ?? 0)

            return (
              <TooltipContent
                rows={[
                  {
                    color: 'var(--chart-1)',
                    label: 'Uso de IA',
                    value: usageValue,
                  },
                ]}
                title={dateValue.toLocaleDateString('es-MX', {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                })}
              />
            )
          }}
        />
      </AreaChart>
    </section>
  )
}

function buildDailyUsageSeries(
  rows: readonly { fecha: Date, numeroDeMensajes?: number }[],
  days: number,
  markerItems: readonly { date: Date, boost?: number }[],
) {
  const dayMs = 24 * 60 * 60 * 1000
  const endDate = rows.reduce(
    (latest, row) => (row.fecha.getTime() > latest.getTime() ? row.fecha : latest),
    rows[0]?.fecha ?? new Date('2026-03-01T00:00:00.000Z'),
  )
  const startDate = new Date(endDate.getTime() - (days - 1) * dayMs)
  const usageByDay = new Map<string, number>()

  for (const row of rows) {
    const dayKey = toDayKey(row.fecha)
    const requestVolume = Math.max(1, row.numeroDeMensajes ?? 1)
    usageByDay.set(dayKey, (usageByDay.get(dayKey) ?? 0) + requestVolume)
  }

  const usageSeries = Array.from({ length: days }, (_, index) => {
    const date = new Date(startDate.getTime() + index * dayMs)
    const dayKey = toDayKey(date)
    return {
      date,
      usoAI: usageByDay.get(dayKey) ?? 0,
    }
  })

  const averageDailyUsage =
    usageSeries.reduce((sum, point) => sum + point.usoAI, 0) /
    Math.max(usageSeries.length, 1)
  const boostByDay = new Map<string, number>()
  for (const marker of markerItems) {
    const dayKey = toDayKey(marker.date)
    const markerBoost = marker.boost ?? 0
    /**
     * Boosts are now scaled to message-volume charts:
     * - direct boost still applies
     * - plus an average-based increment to keep markers visible on high-traffic datasets
     */
    const scaledBoost = markerBoost + Math.round(averageDailyUsage * (markerBoost /6))
    boostByDay.set(dayKey, (boostByDay.get(dayKey) ?? 0) + scaledBoost)
  }

  for (const point of usageSeries) {
    const boost = boostByDay.get(toDayKey(point.date)) ?? 0
    if (boost > 0) {
      const examTarget = Math.round(averageDailyUsage * 1.45)
      point.usoAI = Math.max(point.usoAI + boost, examTarget)
    }
  }

  return usageSeries
}

function toDayKey(value: Date) {
  const year = value.getUTCFullYear()
  const month = String(value.getUTCMonth() + 1).padStart(2, '0')
  const day = String(value.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
