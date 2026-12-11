'use client';

import { ChartColumnIcon, ChartLineIcon, ChartPieIcon } from 'lucide-react';
import {
  type ChartAggregate,
  type ChartType,
  type DatabaseProperties,
  type DatabaseRow,
  type OptionColor,
  readCell,
  type ValueProperty,
  type ViewConfigPatch,
} from 'platejs/database';
import { type ReactNode, useState } from 'react';

import { cn } from '@/lib/utils';

import {
  EmptyRows,
  type LayoutProps,
  MOBILE_BLEED_CLASS,
  useElementWidth,
  ViewSelect,
} from './database-views';

type ChartGroupProperty = ValueProperty & {
  type:
    | 'checkbox'
    | 'created-time'
    | 'date'
    | 'edited-time'
    | 'multi-select'
    | 'person'
    | 'select'
    | 'status';
};

type Bucket = {
  color: OptionColor | null;
  key: string;
  label: string;
  value: number;
};

const CHART_TYPE_OPTIONS: ReadonlyArray<{
  icon: ReactNode;
  label: string;
  type: ChartType;
}> = [
  { icon: <ChartColumnIcon />, label: 'Bar', type: 'bar' },
  { icon: <ChartPieIcon />, label: 'Donut', type: 'donut' },
  { icon: <ChartLineIcon />, label: 'Line', type: 'line' },
];

const OPTION_FILL: Record<OptionColor, string> = {
  blue: 'fill-blue-500 stroke-blue-500 dark:fill-blue-400 dark:stroke-blue-400',
  brown:
    'fill-amber-700 stroke-amber-700 dark:fill-amber-500 dark:stroke-amber-500',
  gray: 'fill-zinc-400 stroke-zinc-400 dark:fill-zinc-500 dark:stroke-zinc-500',
  green:
    'fill-emerald-500 stroke-emerald-500 dark:fill-emerald-400 dark:stroke-emerald-400',
  orange:
    'fill-orange-500 stroke-orange-500 dark:fill-orange-400 dark:stroke-orange-400',
  pink: 'fill-pink-500 stroke-pink-500 dark:fill-pink-400 dark:stroke-pink-400',
  purple:
    'fill-purple-500 stroke-purple-500 dark:fill-purple-400 dark:stroke-purple-400',
  red: 'fill-red-500 stroke-red-500 dark:fill-red-400 dark:stroke-red-400',
  yellow:
    'fill-yellow-500 stroke-yellow-500 dark:fill-yellow-400 dark:stroke-yellow-400',
};

const SERIES: readonly OptionColor[] = [
  'blue',
  'green',
  'orange',
  'purple',
  'pink',
  'yellow',
  'red',
  'brown',
];

const SWATCH: Record<OptionColor, string> = {
  blue: 'bg-blue-500 dark:bg-blue-400',
  brown: 'bg-amber-700 dark:bg-amber-500',
  gray: 'bg-zinc-400 dark:bg-zinc-500',
  green: 'bg-emerald-500 dark:bg-emerald-400',
  orange: 'bg-orange-500 dark:bg-orange-400',
  pink: 'bg-pink-500 dark:bg-pink-400',
  purple: 'bg-purple-500 dark:bg-purple-400',
  red: 'bg-red-500 dark:bg-red-400',
  yellow: 'bg-yellow-500 dark:bg-yellow-400',
};

const NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});

const MONTH_LABEL = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

const isChartGroupProperty = (
  property: DatabaseProperties[number]
): property is ChartGroupProperty =>
  property.type === 'select' ||
  property.type === 'status' ||
  property.type === 'multi-select' ||
  property.type === 'person' ||
  property.type === 'checkbox' ||
  property.type === 'date' ||
  property.type === 'created-time' ||
  property.type === 'edited-time';

const bucketColor = (bucket: Bucket, index: number): OptionColor =>
  bucket.color ?? SERIES[index % SERIES.length];

function bucketKeys(
  property: ChartGroupProperty,
  row: DatabaseRow
): Array<{
  color: OptionColor | null;
  key: string;
  label: string;
  order: number;
}> {
  const view = readCell(property, row.cells[property.id], row);
  const none = {
    color: 'gray' as const,
    key: '\u0000none',
    label: `No ${property.name}`,
    order: Number.MAX_SAFE_INTEGER,
  };

  switch (view.type) {
    case 'checkbox': {
      return [
        view.value
          ? { color: 'green', key: 'checked', label: 'Checked', order: 0 }
          : { color: 'gray', key: 'unchecked', label: 'Unchecked', order: 1 },
      ];
    }
    case 'created-time':
    case 'date':
    case 'edited-time': {
      if (!view.value) return [none];

      const month = view.value.slice(0, 7);

      return [
        {
          color: null,
          key: month,
          label: MONTH_LABEL.format(new Date(`${month}-01T00:00:00Z`)),
          order: Date.parse(`${month}-01T00:00:00Z`),
        },
      ];
    }
    case 'multi-select': {
      return view.value.length > 0
        ? view.value.map((option) => ({
            color: option.color,
            key: option.id,
            label: option.name,
            order: property.options.indexOf(option),
          }))
        : [none];
    }
    case 'person': {
      return view.value.length > 0
        ? view.value.map((value) => ({
            color: null,
            key: value,
            label: value,
            order: 0,
          }))
        : [none];
    }
    case 'select':
    case 'status': {
      return view.value
        ? [
            {
              color: view.value.color,
              key: view.value.id,
              label: view.value.name,
              order: property.options.indexOf(view.value),
            },
          ]
        : [none];
    }
    default: {
      return [none];
    }
  }
}

function chartBuckets(
  rows: readonly DatabaseRow[],
  group: ChartGroupProperty,
  measure: ValueProperty | null,
  aggregate: ChartAggregate
): Bucket[] {
  const acc = new Map<
    string,
    {
      color: OptionColor | null;
      count: number;
      label: string;
      numeric: number;
      order: number;
      sum: number;
    }
  >();

  for (const row of rows) {
    const number = measure
      ? readCell(measure, row.cells[measure.id], row).value
      : null;

    for (const key of bucketKeys(group, row)) {
      const entry = acc.get(key.key) ?? {
        color: key.color,
        count: 0,
        label: key.label,
        numeric: 0,
        order: key.order,
        sum: 0,
      };

      entry.count += 1;
      if (typeof number === 'number') {
        entry.sum += number;
        entry.numeric += 1;
      }
      acc.set(key.key, entry);
    }
  }

  return [...acc.entries()]
    .sort(
      ([aKey, a], [bKey, b]) =>
        a.order - b.order || aKey.localeCompare(bKey, 'en-US')
    )
    .map(([key, entry]) => ({
      color: entry.color,
      key,
      label: entry.label,
      value:
        !measure || aggregate === 'count'
          ? entry.count
          : aggregate === 'sum'
            ? entry.sum
            : entry.numeric > 0
              ? entry.sum / entry.numeric
              : 0,
    }));
}

function niceMax(value: number) {
  if (value <= 0) return 1;

  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find(
    (candidate) => candidate * magnitude >= value
  );

  return (step ?? 10) * magnitude;
}

function truncate(label: string, max: number) {
  return label.length > max
    ? `${label.slice(0, Math.max(1, max - 1))}…`
    : label;
}

const HEIGHT = 240;
const MARGIN = { bottom: 36, left: 40, right: 12, top: 24 };

function CartesianChart({
  active,
  buckets,
  kind,
  onActive,
  width,
}: {
  active: number | null;
  buckets: readonly Bucket[];
  kind: 'bar' | 'line';
  onActive: (index: number | null) => void;
  width: number;
}) {
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const rawMax = Math.max(0, ...buckets.map((bucket) => bucket.value));
  const rawMin = Math.min(0, ...buckets.map((bucket) => bucket.value));
  const max = rawMax > 0 ? niceMax(rawMax) : rawMin < 0 ? 0 : 1;
  const min = rawMin < 0 ? -niceMax(Math.abs(rawMin)) : 0;
  const span = Math.max(1, max - min);
  const band = plotWidth / buckets.length;
  const barWidth = Math.min(band * 0.62, 56);
  const y = (value: number) =>
    MARGIN.top + plotHeight - ((value - min) / span) * plotHeight;
  const zeroY = y(0);
  const x = (index: number) => MARGIN.left + band * index + band / 2;
  const ticks =
    min === 0 && max <= 4 && Number.isInteger(max)
      ? Array.from({ length: max + 1 }, (_, index) => index)
      : [0, 0.25, 0.5, 0.75, 1].map((ratio) => min + ratio * span);
  const maxChars = Math.max(3, Math.floor(band / 6.5));

  return (
    <svg
      aria-label="Chart"
      className="block overflow-visible text-xs"
      height={HEIGHT}
      onPointerLeave={() => onActive(null)}
      role="img"
      width={width}
    >
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            className="stroke-border"
            strokeDasharray={tick === 0 ? undefined : '2 3'}
            x1={MARGIN.left}
            x2={width - MARGIN.right}
            y1={y(tick)}
            y2={y(tick)}
          />
          <text
            className="fill-muted-foreground tabular-nums"
            dominantBaseline="middle"
            textAnchor="end"
            x={MARGIN.left - 6}
            y={y(tick)}
          >
            {NUMBER_FORMAT.format(tick)}
          </text>
        </g>
      ))}
      {kind === 'line' && buckets.length > 1 && (
        <polyline
          className="fill-none stroke-blue-500 dark:stroke-blue-400"
          points={buckets
            .map((bucket, index) => `${x(index)},${y(bucket.value)}`)
            .join(' ')}
          strokeLinejoin="round"
          strokeWidth={2}
        />
      )}
      {buckets.map((bucket, index) => {
        const color = bucketColor(bucket, index);
        const dim = active !== null && active !== index;

        return (
          <g
            className="transition-opacity duration-150"
            key={bucket.key}
            onPointerEnter={() => onActive(index)}
            opacity={dim ? 0.45 : 1}
          >
            <title>{`${bucket.label}: ${NUMBER_FORMAT.format(
              bucket.value
            )}`}</title>
            <rect
              fill="transparent"
              height={plotHeight + MARGIN.bottom}
              width={band}
              x={MARGIN.left + band * index}
              y={MARGIN.top}
            />
            {kind === 'bar' ? (
              <rect
                className={OPTION_FILL[color]}
                height={Math.abs(zeroY - y(bucket.value))}
                rx={4}
                strokeWidth={0}
                width={barWidth}
                x={x(index) - barWidth / 2}
                y={Math.min(zeroY, y(bucket.value))}
              />
            ) : (
              <circle
                className="fill-background stroke-blue-500 dark:stroke-blue-400"
                cx={x(index)}
                cy={y(bucket.value)}
                r={active === index ? 5 : 3.5}
                strokeWidth={2}
              />
            )}
            <text
              className="fill-foreground font-medium tabular-nums"
              textAnchor="middle"
              x={x(index)}
              y={bucket.value < 0 ? y(bucket.value) + 14 : y(bucket.value) - 8}
            >
              {NUMBER_FORMAT.format(bucket.value)}
            </text>
            <text
              className="fill-muted-foreground"
              textAnchor="middle"
              x={x(index)}
              y={HEIGHT - MARGIN.bottom + 18}
            >
              {truncate(bucket.label, maxChars)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function DonutChart({
  active,
  buckets,
  onActive,
}: {
  active: number | null;
  buckets: readonly Bucket[];
  onActive: (index: number | null) => void;
}) {
  const radius = 72;
  const stroke = 26;
  const size = (radius + stroke) * 2;
  const circumference = 2 * Math.PI * radius;
  const total = buckets.reduce(
    (sum, bucket) => sum + Math.max(0, bucket.value),
    0
  );
  const focus = active === null ? null : buckets[active];
  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-8">
      <svg
        aria-label="Donut chart"
        className="shrink-0"
        height={size}
        onPointerLeave={() => onActive(null)}
        role="img"
        viewBox={`0 0 ${size} ${size}`}
        width={size}
      >
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          <circle
            className="fill-none stroke-muted"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            strokeWidth={stroke}
          />
          {total > 0 &&
            buckets.map((bucket, index) => {
              const positive = Math.max(0, bucket.value);
              if (positive === 0) return null;

              const length = (positive / total) * circumference;
              const dashOffset = -offset;

              offset += length;

              return (
                <circle
                  className={cn(
                    'fill-none transition-opacity duration-150',
                    OPTION_FILL[bucketColor(bucket, index)]
                  )}
                  cx={size / 2}
                  cy={size / 2}
                  key={bucket.key}
                  onPointerEnter={() => onActive(index)}
                  opacity={active !== null && active !== index ? 0.4 : 1}
                  r={radius}
                  strokeDasharray={`${length} ${circumference - length}`}
                  strokeDashoffset={dashOffset}
                  strokeWidth={stroke}
                  style={{ fill: 'none' }}
                >
                  <title>{`${bucket.label}: ${NUMBER_FORMAT.format(
                    bucket.value
                  )}`}</title>
                </circle>
              );
            })}
        </g>
        <text
          className="fill-foreground text-lg font-semibold tabular-nums"
          dominantBaseline="middle"
          textAnchor="middle"
          x={size / 2}
          y={size / 2 - 8}
        >
          {NUMBER_FORMAT.format(focus ? focus.value : total)}
        </text>
        <text
          className="fill-muted-foreground text-xs"
          dominantBaseline="middle"
          textAnchor="middle"
          x={size / 2}
          y={size / 2 + 12}
        >
          {truncate(focus ? focus.label : 'Total', 16)}
        </text>
      </svg>
      <ul className="flex w-full max-w-72 min-w-0 flex-col gap-0.5 text-xs">
        {buckets.map((bucket, index) => (
          <li
            className={cn(
              'flex min-w-0 items-center gap-2 rounded px-1.5 py-1 transition-colors',
              active === index && 'bg-accent'
            )}
            key={bucket.key}
            onPointerEnter={() => onActive(index)}
            onPointerLeave={() => onActive(null)}
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-2 shrink-0 rounded-full',
                SWATCH[bucketColor(bucket, index)]
              )}
            />
            <span className="min-w-0 flex-1 truncate">{bucket.label}</span>
            <span className="font-medium tabular-nums">
              {NUMBER_FORMAT.format(bucket.value)}
            </span>
            <span className="w-9 text-right text-muted-foreground tabular-nums">
              {total > 0 ? Math.round((bucket.value / total) * 100) : 0}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DatabaseChart({
  database,
  hasActiveQuery,
  onClearQuery,
  onPatchConfig,
  rows,
  view,
}: LayoutProps & { onPatchConfig: (patch: ViewConfigPatch) => void }) {
  const [active, setActive] = useState<number | null>(null);
  const [container, containerWidth] = useElementWidth<HTMLDivElement>();
  const groupCandidates = database.properties.filter(isChartGroupProperty);
  const numberProperties = database.properties.filter(
    (property): property is ValueProperty => property.type === 'number'
  );
  const chartType = view.config.chartType ?? 'bar';
  const group =
    groupCandidates.find(
      (property) => property.id === view.config.chartGroupBy
    ) ??
    groupCandidates.find(
      (property) => property.type === 'status' || property.type === 'select'
    ) ??
    groupCandidates[0] ??
    null;
  const measure =
    numberProperties.find(
      (property) => property.id === view.config.chartValueBy
    ) ?? null;
  const aggregate: ChartAggregate =
    measure && view.config.chartAggregate
      ? view.config.chartAggregate
      : 'count';
  const buckets = group ? chartBuckets(rows, group, measure, aggregate) : [];
  const measureValue =
    aggregate === 'count' || !measure ? 'count' : `${aggregate}:${measure.id}`;
  const minWidth = buckets.length * 44 + MARGIN.left + MARGIN.right;
  const width = Math.max(containerWidth, minWidth, 280);

  return (
    <div className="space-y-3" data-database-chart="">
      <div className="flex flex-wrap items-center gap-2">
        <div
          aria-label="Chart type"
          className="inline-flex rounded-md border border-border p-0.5"
          role="radiogroup"
        >
          {CHART_TYPE_OPTIONS.map((option) => (
            <button
              aria-checked={chartType === option.type}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded px-2 text-xs transition-colors [&_svg]:size-3.5',
                chartType === option.type
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              key={option.type}
              onClick={() => onPatchConfig({ chartType: option.type })}
              role="radio"
              type="button"
            >
              {option.icon}
              {option.label}
            </button>
          ))}
        </div>
        {groupCandidates.length > 0 && (
          <ViewSelect
            label="Group by"
            onValueChange={(value) => onPatchConfig({ chartGroupBy: value })}
            options={groupCandidates.map((property) => ({
              label: property.name,
              value: property.id,
            }))}
            value={group?.id ?? ''}
          />
        )}
        <ViewSelect
          label="Measure"
          onValueChange={(value) => {
            if (value === 'count') {
              onPatchConfig({ chartAggregate: 'count', chartValueBy: null });

              return;
            }

            const separator = value.indexOf(':');
            const nextAggregate =
              separator === -1 ? value : value.slice(0, separator);
            const propertyId =
              separator === -1 ? '' : value.slice(separator + 1);

            onPatchConfig({
              chartAggregate: nextAggregate === 'sum' ? 'sum' : 'average',
              chartValueBy: propertyId,
            });
          }}
          options={[
            { label: 'Count', value: 'count' },
            ...numberProperties.flatMap((property) => [
              { label: `Sum of ${property.name}`, value: `sum:${property.id}` },
              {
                label: `Average of ${property.name}`,
                value: `average:${property.id}`,
              },
            ]),
          ]}
          value={measureValue}
        />
      </div>

      {rows.length === 0 ? (
        <EmptyRows hasActiveQuery={hasActiveQuery} onClearQuery={onClearQuery}>
          <span>Add pages to see them charted.</span>
        </EmptyRows>
      ) : !group ? (
        <EmptyRows hasActiveQuery={false} onClearQuery={onClearQuery}>
          <span>
            Add a select, status, person, checkbox, or date property to chart.
          </span>
        </EmptyRows>
      ) : (
        <div
          className={cn(
            'overflow-x-auto rounded-lg border border-border p-3',
            MOBILE_BLEED_CLASS
          )}
          ref={container}
        >
          {chartType === 'donut' ? (
            <DonutChart
              active={active}
              buckets={buckets}
              onActive={setActive}
            />
          ) : (
            <CartesianChart
              active={active}
              buckets={buckets}
              kind={chartType}
              onActive={setActive}
              width={width}
            />
          )}
        </div>
      )}
    </div>
  );
}
