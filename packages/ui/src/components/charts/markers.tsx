"use client";

import { chartCssVars, useChart } from "./chart-context";

export interface ChartMarkerItem {
  /** Date where the marker should be placed on the x-axis */
  date: Date;
  /** Optional short icon text, for example "EX" */
  icon?: string;
  /** Marker label shown in a badge near the top of the chart */
  title: string;
}

export interface ChartMarkersProps {
  items: readonly ChartMarkerItem[];
}

/**
 * Draws vertical event markers over line/area charts.
 *
 * Markers are rendered in the post-overlay layer so they stay visible above
 * series paths and can be paired with notable usage spikes.
 */
export function ChartMarkers({ items }: ChartMarkersProps) {
  const { xScale, innerHeight } = useChart();

  return (
    <g aria-label="Chart markers" className="chart-markers pointer-events-none">
      {items.map((item, index) => {
        const x = xScale(item.date);
        if (typeof x !== "number" || Number.isNaN(x)) {
          return null;
        }

        const badgeText = item.icon ? `${item.icon} ${item.title}` : item.title;

        return (
          <g key={`${item.title}-${index}`} transform={`translate(${x}, 0)`}>
            <line
              stroke={chartCssVars.indicatorColor}
              strokeDasharray="3,3"
              strokeOpacity={0.8}
              strokeWidth={1}
              x1={0}
              x2={0}
              y1={0}
              y2={innerHeight}
            />
            <circle
              cx={0}
              cy={14}
              fill={chartCssVars.markerBackground}
              r={4}
              stroke={chartCssVars.indicatorColor}
              strokeWidth={1.5}
            />
            <g transform="translate(8, 4)">
              <rect
                fill={chartCssVars.badgeBackground}
                height={18}
                rx={4}
                ry={4}
                stroke={chartCssVars.markerBorder}
                width={88}
                x={0}
                y={0}
              />
              <text
                dominantBaseline="middle"
                fill={chartCssVars.badgeForeground}
                fontSize={10}
                x={6}
                y={9}
              >
                {badgeText}
              </text>
            </g>
          </g>
        );
      })}
    </g>
  );
}

ChartMarkers.displayName = "ChartMarkers";

(ChartMarkers as typeof ChartMarkers & { __isChartMarkers?: boolean }).__isChartMarkers =
  true;

export default ChartMarkers;
