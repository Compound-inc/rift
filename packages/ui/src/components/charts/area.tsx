"use client";

import { curveNatural } from "@visx/curve";
import { AreaClosed, LinePath } from "@visx/shape";

// CurveFactory type - simplified version compatible with visx
// biome-ignore lint/suspicious/noExplicitAny: d3 curve factory type
type CurveFactory = any;

import { useEffect, useMemo, useState } from "react";
import { chartCssVars, useChart } from "./chart-context";

export interface AreaProps {
  /** Key in data to use for y values */
  dataKey: string;
  /** Fill color for the area. Default: var(--chart-line-primary) */
  fill?: string;
  /** Fill opacity for the area. Default: 0.25 */
  fillOpacity?: number;
  /** Stroke color for area outline. Defaults to fill color */
  stroke?: string;
  /** Stroke width for area outline. Default: 2 */
  strokeWidth?: number;
  /** Curve function. Default: curveNatural */
  curve?: CurveFactory;
  /** Whether to animate initial reveal with a left-to-right clip. Default: true */
  animate?: boolean;
}

/**
 * Area series for charts rendered inside `LineChart`/`AreaChart`.
 *
 * This component reuses the shared chart context so tooltip, crosshair,
 * and x-axis behavior stay consistent between line and area charts.
 */
export function Area({
  dataKey,
  fill = chartCssVars.linePrimary,
  fillOpacity = 0.25,
  stroke,
  strokeWidth = 2,
  curve = curveNatural,
  animate = true,
}: AreaProps) {
  const {
    data,
    xScale,
    yScale,
    innerHeight,
    innerWidth,
    xAccessor,
    isLoaded,
    animationDuration,
  } = useChart();

  const [clipWidth, setClipWidth] = useState(0);

  // Unique clip path id keeps multiple area series isolated.
  const clipId = useMemo(
    () => `area-grow-clip-${dataKey}-${Math.random().toString(36).slice(2, 9)}`,
    [dataKey]
  );

  useEffect(() => {
    if (animate && !isLoaded) {
      requestAnimationFrame(() => {
        setClipWidth(innerWidth);
      });
    }
  }, [animate, innerWidth, isLoaded]);

  const getYValue = (d: Record<string, unknown>) => {
    const value = d[dataKey];
    return typeof value === "number" ? value : 0;
  };
  const getYPixel = (d: Record<string, unknown>) => yScale(getYValue(d)) ?? 0;
  const baselinePixel = yScale(0) ?? innerHeight;

  const outlineStroke = stroke ?? fill;

  return (
    <>
      {animate && (
        <defs>
          <clipPath id={clipId}>
            <rect
              height={innerHeight + 20}
              style={{
                transition: !isLoaded
                  ? `width ${animationDuration}ms cubic-bezier(0.85, 0, 0.15, 1)`
                  : "none",
              }}
              width={isLoaded ? innerWidth : clipWidth}
              x={0}
              y={0}
            />
          </clipPath>
        </defs>
      )}

      <g clipPath={animate ? `url(#${clipId})` : undefined}>
        <AreaClosed
          curve={curve}
          data={data}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke="none"
          x={(d) => xScale(xAccessor(d)) ?? 0}
          // In visx AreaClosed, y/y0 are interpreted as pixel positions.
          // We scale values explicitly so area fill and stroke share coordinates.
          y={getYPixel}
          y0={baselinePixel}
          yScale={yScale}
        />
        <LinePath
          curve={curve}
          data={data}
          stroke={outlineStroke}
          strokeLinecap="round"
          strokeWidth={strokeWidth}
          x={(d) => xScale(xAccessor(d)) ?? 0}
          y={getYPixel}
        />
      </g>
    </>
  );
}

Area.displayName = "Area";

export default Area;
