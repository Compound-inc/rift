"use client";

import { LineChart, type LineChartProps } from "./line-chart";

export type AreaChartProps = LineChartProps;

/**
 * Area chart container.
 *
 * This is an alias of `LineChart` so area series can reuse the same
 * layout, interaction, tooltip, and x-axis infrastructure.
 */
export function AreaChart(props: AreaChartProps) {
  return <LineChart {...props} />;
}

AreaChart.displayName = "AreaChart";

export { Area, type AreaProps } from "./area";

export default AreaChart;
