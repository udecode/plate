'use client';

import { ArrowRightIcon, ChevronsUpDownIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  formatLaneLabel,
  formatValue,
  groups,
  metrics,
  rank,
  recordedMetrics,
  widestLane,
  type Metric,
} from '@/lib/bench/results';
import type { Benchmark } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

type Option = { id: string; label: string; description?: string };

function Picker<T extends Option>({
  className,
  label,
  options,
  selected,
  onChange,
}: {
  className?: string;
  label: string;
  options: readonly T[];
  selected: T;
  onChange: (choice: T) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label}, ${selected.label}`}
        className={cn(
          'flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border bg-background px-3.5 py-2.5 text-left text-sm shadow-xs outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring',
          className
        )}
      >
        <span className="min-w-0">
          <span className="mb-0.5 block text-xs text-muted-foreground">
            {label}
          </span>
          <span className="block truncate font-medium">{selected.label}</span>
        </span>
        <ChevronsUpDownIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={12}
        className="w-80 max-w-[calc(100vw-1.5rem)] overscroll-contain"
      >
        <DropdownMenuRadioGroup
          value={selected.id}
          onValueChange={(id) => {
            const choice = options.find((row) => row.id === id);
            if (choice) onChange(choice);
          }}
        >
          {options.map((row) => (
            <DropdownMenuRadioItem
              key={row.id}
              value={row.id}
              textValue={row.label}
              className="py-2.5"
            >
              <span>
                <span className="block font-medium">{row.label}</span>
                {row.description && (
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                    {row.description}
                  </span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Bars({
  rows,
  metric,
  versions,
  minimum,
  maximum,
}: {
  rows: ReturnType<typeof rank>;
  metric: Metric;
  versions: Record<string, string>;
  minimum: number;
  maximum: number;
}) {
  const range = maximum - minimum;
  // Signed heap deltas need a visible floor on each side of zero.
  const floor = minimum < 0 && maximum > 0 ? 12 : 6;
  const extent = (amount: number) => {
    if (!amount) return 0;
    const ratio = Math.abs(amount) / range;
    return `calc(${6 - floor * ratio}px + ${ratio * 100}%)`;
  };
  return (
    <dl className="space-y-5 tabular-nums">
      {rows.map(({ surface, value }) => {
        const plate = surface.editor === 'plate';
        return (
          <div
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_6.5rem]"
            key={surface.id}
          >
            <dt className="col-start-1 row-start-2 flex flex-col gap-x-1.5 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-baseline">
              <span className="text-sm font-medium text-foreground">
                {surface.label}
              </span>
              {versions[surface.package]} · {surface.mode}
            </dt>
            <dd className="contents">
              <div
                aria-hidden
                className="relative col-span-2 row-start-1 h-2.5 rounded-xs bg-muted sm:col-span-1 sm:col-start-1 dark:bg-muted/80"
              >
                <div
                  className={cn(
                    'absolute h-full rounded-xs transition-[width] duration-300 ease-out motion-reduce:transition-none',
                    plate
                      ? 'bg-chart-3 dark:bg-chart-2'
                      : 'bg-foreground/35 dark:bg-foreground/45'
                  )}
                  style={{
                    left: value >= 0 ? extent(minimum) : undefined,
                    right: value < 0 ? extent(maximum) : undefined,
                    width: extent(value),
                  }}
                />
              </div>
              <span className="col-start-2 row-start-2 self-start text-right text-base font-medium whitespace-nowrap sm:row-span-2 sm:row-start-1 sm:self-center sm:text-lg">
                {formatValue(value, metric.unit)}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function Charts({
  suites,
  surfaces,
  versions,
}: Pick<Benchmark, 'suites' | 'surfaces'> & {
  versions: Record<string, string>;
}) {
  const [suiteId, setSuiteId] = useState<string>();
  const [laneId, setLaneId] = useState<string>();
  const suite = suites.find((row) => row.id === suiteId) ?? suites[0];
  const lane =
    suite.lanes.find((row) => row.id === laneId) ?? widestLane(suite);
  const workloads = suite.lanes.map(({ id, label }) => ({
    id,
    label: formatLaneLabel(label),
  }));
  const [choice, setChoice] = useState<Metric>(metrics[0]);
  const available = recordedMetrics([lane]);
  const metric = available.includes(choice) ? choice : available[0];
  const rows = rank(lane, surfaces, metric);
  const values = rows.map((row) => row.value);
  const minimum = Math.min(0, ...values);
  const maximum = Math.max(0, ...values);
  const charts = groups
    .map((group) => ({
      group,
      rows: rows.filter((row) => row.surface.group === group),
    }))
    .filter((chart) => chart.rows.length);

  return (
    <section aria-label="Compare a workload">
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
        <Picker
          label="Suite"
          options={suites}
          selected={suite}
          onChange={(next) => {
            setSuiteId(next.id);
            setLaneId(undefined);
          }}
        />
        <Picker
          className="order-last col-span-2 sm:order-none sm:col-span-1"
          label="Workload"
          options={workloads}
          selected={{ id: lane.id, label: formatLaneLabel(lane.label) }}
          onChange={(next) => setLaneId(next.id)}
        />
        <Picker
          label="Metric"
          options={available}
          selected={metric}
          onChange={setChoice}
        />
      </div>
      <div className="mb-4 flex items-baseline justify-between gap-4 text-sm">
        <p className="text-pretty text-muted-foreground">{suite.description}</p>
        <Link
          className="extend-touch-target inline-flex shrink-0 items-center gap-1 font-medium hover:underline"
          href={`/bench/${suite.id}`}
        >
          View suite <ArrowRightIcon aria-hidden className="size-4" />
        </Link>
      </div>
      <div
        aria-live="polite"
        className={cn(
          'grid gap-4',
          charts.length > 1 && 'lg:grid-cols-2 lg:gap-y-0'
        )}
      >
        {charts.map((chart) => (
          <figure
            key={chart.group}
            className="grid min-w-0 content-start rounded-xl border bg-card p-5 sm:p-6 lg:row-span-2 lg:grid-rows-subgrid"
          >
            <figcaption className="mb-6 border-b pb-4">
              <h2 className="text-xl font-semibold tracking-tight">
                {chart.group} · {metric.label}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {metric.description}{' '}
                {metric.higherIsBetter ? 'Higher' : 'Lower'} is better.
              </p>
            </figcaption>
            <Bars
              rows={chart.rows}
              versions={versions}
              metric={metric}
              maximum={maximum}
              minimum={minimum}
            />
          </figure>
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        <span
          aria-hidden
          className="mr-1.5 inline-block size-2 rounded-full bg-chart-3 dark:bg-chart-2"
        />
        Blue bars show Plate. Charts share a scale. Only configurations with a
        value appear. Each suite opens on the workload with the widest gap
        between editors.
      </p>
    </section>
  );
}
