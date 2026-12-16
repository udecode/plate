'use client';

import { cn } from 'cn';
import { BarChart3Icon, Table2Icon, TrendingUpIcon } from 'lucide-react';
import * as React from 'react';

import {
  formatCurrencyCompact,
  type NotebookSummaryMetrics,
  type SqlQueryResult,
} from './sql-notebook-engine';

export type ChartViewMode = 'area' | 'bar' | 'table';

type ChartPoint = Readonly<{
  accounts: number;
  expansion: number;
  label: string;
  revenue: number;
}>;

const MONTH_RANK: Readonly<Record<string, number>> = {
  Apr: 4,
  Aug: 8,
  Dec: 12,
  Feb: 2,
  Jan: 1,
  Jul: 7,
  Jun: 6,
  Mar: 3,
  May: 5,
  Nov: 11,
  Oct: 10,
  Sep: 9,
};

function extractChartPoints(result: SqlQueryResult | undefined): ChartPoint[] {
  if (!result || result.error || result.rows.length === 0) return [];

  const labelCol = result.columns[0] ?? 'month';
  const metricCol =
    result.columns.find((col) =>
      ['revenue', 'mrr', 'sum_mrr', 'total'].includes(col)
    ) ??
    result.columns[1] ??
    labelCol;

  const points = result.rows.map((row) => ({
    accounts: Number(row.accounts ?? row.count_rows ?? 0),
    expansion: Number(row.expansion ?? row.expansion_mrr ?? 0),
    label: String(row[labelCol] ?? ''),
    revenue: Number(row[metricCol] ?? 0),
  }));

  if (
    labelCol === 'month' &&
    points.every((point) => point.label in MONTH_RANK)
  ) {
    points.sort((a, b) => MONTH_RANK[a.label] - MONTH_RANK[b.label]);
  }

  return points;
}

export function SqlNotebookChartCard({
  primaryResult,
  segmentResult,
  summary,
}: Readonly<{
  primaryResult: SqlQueryResult | undefined;
  segmentResult: SqlQueryResult | undefined;
  summary: NotebookSummaryMetrics;
}>) {
  const [viewMode, setViewMode] = React.useState<ChartViewMode>('bar');
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);

  const points = extractChartPoints(primaryResult);
  const segmentPoints = extractChartPoints(segmentResult);
  const maxRevenue = Math.max(1, ...points.map((point) => point.revenue));
  const maxSegmentRevenue = Math.max(
    1,
    ...segmentPoints.map((point) => point.revenue)
  );
  const activePoint =
    hoveredIndex !== null && hoveredIndex < points.length
      ? points[hoveredIndex]
      : null;

  const chartWidth = 540;
  const chartHeight = 148;
  const padLeft = 10;
  const padRight = 10;
  const padTop = 18;
  const padBottom = 24;
  const plotWidth = chartWidth - padLeft - padRight;
  const plotHeight = chartHeight - padTop - padBottom;

  const areaCoords = points.map((point, index) => {
    const x =
      points.length === 1
        ? padLeft + plotWidth / 2
        : padLeft + (index / (points.length - 1)) * plotWidth;
    const y = padTop + plotHeight - (point.revenue / maxRevenue) * plotHeight;

    return { point, x, y };
  });

  const linePath = areaCoords
    .map((coord, index) => `${index === 0 ? 'M' : 'L'} ${coord.x} ${coord.y}`)
    .join(' ');
  const firstCoord = areaCoords[0];
  const lastCoord = areaCoords.at(-1);
  const areaPath =
    firstCoord && lastCoord
      ? `${linePath} L ${lastCoord.x} ${padTop + plotHeight} L ${firstCoord.x} ${padTop + plotHeight} Z`
      : '';

  return (
    <div
      className="my-2 overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs select-none"
      data-slot="sql-notebook-chart-card"
    >
      <div className="grid grid-cols-2 divide-x divide-y divide-border/60 border-b border-border/60 sm:grid-cols-4 sm:divide-y-0">
        <MetricTile
          dataSlot="sql-kpi-arr"
          label="Annual run-rate"
          sublabel={`${formatCurrencyCompact(summary.totalMrr)}/mo MRR`}
          value={formatCurrencyCompact(summary.totalArr)}
        />
        <MetricTile
          dataSlot="sql-kpi-accounts"
          label="Matched rows"
          sublabel={
            primaryResult
              ? `of ${primaryResult.scannedRows.toLocaleString('en-US')} scanned`
              : '50,000 scanned'
          }
          value={summary.accounts.toLocaleString('en-US')}
        />
        <MetricTile
          dataSlot="sql-kpi-avg-mrr"
          label="Average MRR"
          sublabel="per active account"
          value={formatCurrencyCompact(summary.avgMrr)}
        />
        <MetricTile
          dataSlot="sql-kpi-expansion"
          label="Net expansion"
          sublabel="monthly upsell"
          tone="emerald"
          value={`+${formatCurrencyCompact(summary.expansionMrr)}`}
        />
      </div>

      <div className="grid grid-cols-1 divide-y divide-border/60 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
        <div className="p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium whitespace-nowrap text-foreground">
                  Revenue by period
                </span>
                {primaryResult && !primaryResult.error && (
                  <span
                    className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-xs font-medium whitespace-nowrap text-emerald-700 tabular-nums dark:text-emerald-300"
                    data-slot="sql-query-latency"
                    suppressHydrationWarning
                  >
                    {primaryResult.elapsedMs.toFixed(1)} ms
                  </span>
                )}
              </div>
              <p className="truncate text-xs text-muted-foreground tabular-nums">
                {activePoint
                  ? `${activePoint.label}: ${formatCurrencyCompact(activePoint.revenue)} · ${activePoint.accounts.toLocaleString('en-US')} rows`
                  : 'Hover a bar or scrub a filter pill above'}
              </p>
            </div>

            <div
              className="inline-flex shrink-0 items-center rounded-lg border border-border/70 bg-muted/40 p-0.5"
              role="group"
            >
              {(
                [
                  { icon: BarChart3Icon, id: 'bar', label: 'Bar' },
                  { icon: TrendingUpIcon, id: 'area', label: 'Area' },
                  { icon: Table2Icon, id: 'table', label: 'Table' },
                ] as const
              ).map(({ icon: Icon, id, label }) => (
                <button
                  key={id}
                  aria-pressed={viewMode === id}
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                    viewMode === id
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-slot={`sql-chart-mode-${id}`}
                  type="button"
                  onClick={() => setViewMode(id)}
                >
                  <Icon className="size-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          {points.length === 0 ? (
            <div className="flex h-[148px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground">
              No rows matched the current filter pills.
            </div>
          ) : viewMode === 'table' ? (
            <div className="max-h-[148px] overflow-auto rounded-lg border border-border/70">
              <table className="w-full border-collapse text-left text-xs tabular-nums">
                <thead className="sticky top-0 bg-muted/60 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-2.5 py-1.5 font-medium">Period</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">
                      Revenue
                    </th>
                    <th className="px-2.5 py-1.5 text-right font-medium">
                      Expansion
                    </th>
                    <th className="px-2.5 py-1.5 text-right font-medium">
                      Rows
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {points.map((point) => (
                    <tr key={point.label} className="hover:bg-muted/30">
                      <td className="px-2.5 py-1.5 font-medium text-foreground">
                        {point.label}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        {formatCurrencyCompact(point.revenue)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-emerald-700 dark:text-emerald-300">
                        +{formatCurrencyCompact(point.expansion)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-muted-foreground">
                        {point.accounts.toLocaleString('en-US')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <svg
              aria-label="Reactive monthly revenue chart"
              className="h-[148px] w-full overflow-visible"
              data-slot="sql-revenue-svg"
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            >
              <defs>
                <linearGradient
                  id="sql-notebook-area-fill"
                  x1="0"
                  x2="0"
                  y1="0"
                  y2="1"
                >
                  <stop
                    offset="0%"
                    stopColor="currentColor"
                    stopOpacity="0.24"
                  />
                  <stop
                    offset="100%"
                    stopColor="currentColor"
                    stopOpacity="0.02"
                  />
                </linearGradient>
              </defs>

              {[0.25, 0.5, 0.75, 1].map((step) => {
                const y = padTop + plotHeight * (1 - step);

                return (
                  <line
                    key={step}
                    className="stroke-border/60"
                    strokeDasharray="2 3"
                    strokeWidth="1"
                    x1={padLeft}
                    x2={chartWidth - padRight}
                    y1={y}
                    y2={y}
                  />
                );
              })}

              {viewMode === 'bar' ? (
                points.map((point, index) => {
                  const slotW = plotWidth / points.length;
                  const barW = Math.min(54, Math.max(18, slotW * 0.58));
                  const barH = Math.max(
                    4,
                    (point.revenue / maxRevenue) * plotHeight
                  );
                  const x = padLeft + index * slotW + (slotW - barW) / 2;
                  const y = padTop + plotHeight - barH;
                  const isHovered = hoveredIndex === index;

                  return (
                    <g
                      key={point.label}
                      className="cursor-pointer"
                      data-slot="sql-chart-bar"
                      onMouseEnter={() => setHoveredIndex(index)}
                      onMouseLeave={() => setHoveredIndex(null)}
                    >
                      <rect
                        className={cn(
                          'transition-[fill,opacity] duration-150',
                          isHovered
                            ? 'fill-blue-600 dark:fill-blue-400'
                            : 'fill-blue-500/85 dark:fill-blue-500/80'
                        )}
                        height={barH}
                        rx="5"
                        width={barW}
                        x={x}
                        y={y}
                      />
                      <text
                        className="fill-muted-foreground font-mono text-xs tabular-nums"
                        textAnchor="middle"
                        x={x + barW / 2}
                        y={Math.max(11, y - 5)}
                      >
                        {formatCurrencyCompact(point.revenue)}
                      </text>
                      <text
                        className="fill-muted-foreground text-xs font-medium"
                        textAnchor="middle"
                        x={x + barW / 2}
                        y={chartHeight - 7}
                      >
                        {point.label}
                      </text>
                    </g>
                  );
                })
              ) : (
                <g className="text-blue-600 dark:text-blue-400">
                  <path d={areaPath} fill="url(#sql-notebook-area-fill)" />
                  <path
                    d={linePath}
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2.25"
                  />
                  {areaCoords.map(({ point, x, y }, index) => (
                    <g
                      key={point.label}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredIndex(index)}
                      onMouseLeave={() => setHoveredIndex(null)}
                    >
                      <circle
                        className="fill-background stroke-current"
                        cx={x}
                        cy={y}
                        r={hoveredIndex === index ? 5 : 3.5}
                        strokeWidth="2"
                      />
                      <text
                        className="fill-muted-foreground text-xs font-medium"
                        textAnchor="middle"
                        x={x}
                        y={chartHeight - 7}
                      >
                        {point.label}
                      </text>
                    </g>
                  ))}
                </g>
              )}
            </svg>
          )}
        </div>

        <div className="p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              Top segments
            </span>
            <span
              className="font-mono text-xs text-muted-foreground tabular-nums"
              suppressHydrationWarning
            >
              {segmentResult && !segmentResult.error
                ? `${segmentResult.elapsedMs.toFixed(1)} ms`
                : 'live'}
            </span>
          </div>

          {segmentPoints.length === 0 ? (
            <div className="flex h-[164px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground">
              No segment rows matched.
            </div>
          ) : (
            <div
              className="flex flex-col gap-2.5 pt-1"
              data-slot="sql-segment-bars"
            >
              {segmentPoints.map((segment) => {
                const ratio = Math.max(
                  0.06,
                  segment.revenue / maxSegmentRevenue
                );

                return (
                  <div key={segment.label} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-foreground">
                        {segment.label}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                        {formatCurrencyCompact(segment.revenue)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full origin-left rounded-full bg-blue-500/80 transition-transform duration-150 dark:bg-blue-400/80"
                        style={{ transform: `scaleX(${ratio})` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MetricTile({
  dataSlot,
  label,
  sublabel,
  tone = 'default',
  value,
}: Readonly<{
  dataSlot: string;
  label: string;
  sublabel: string;
  tone?: 'default' | 'emerald';
  value: string;
}>) {
  return (
    <div className="px-3.5 py-2.5" data-slot={dataSlot}>
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div
        className={cn(
          'mt-0.5 font-mono text-base font-semibold tracking-tight tabular-nums',
          tone === 'emerald'
            ? 'text-emerald-700 dark:text-emerald-300'
            : 'text-foreground'
        )}
      >
        {value}
      </div>
      <div className="truncate text-xs text-muted-foreground">{sublabel}</div>
    </div>
  );
}
