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
  formatLaneDescription,
  formatLaneLabel,
  groups,
  metrics,
  rank,
  recordedMetrics,
  widestLane,
  type Metric,
} from '@/lib/bench/results';
import type { Benchmark } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

import { BenchmarkBars } from './bars';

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

export function Charts({
  stamp,
  suites,
  surfaces,
  versions,
}: Pick<Benchmark, 'suites' | 'surfaces'> & {
  stamp: string;
  versions: Record<string, string>;
}) {
  const [suiteId, setSuiteId] = useState<string>();
  const [laneId, setLaneId] = useState<string>();
  const suite = suites.find((row) => row.id === suiteId) ?? suites[0];
  const lane =
    suite.lanes.find((row) => row.id === laneId) ?? widestLane(suite);
  const workloads = suite.lanes.map(({ description, id, label }) => ({
    description: formatLaneDescription(label, description),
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
      rows: rows
        .filter((row) => row.surface.group === group)
        .map(({ surface, value }) => ({
          highlight: surface.editor === 'plate',
          id: surface.id,
          label: surface.label,
          meta: (
            <>
              <span className="max-sm:hidden">
                {versions[surface.package]} ·{' '}
              </span>
              {surface.mode}
            </>
          ),
          value,
        })),
    }))
    .filter((chart) => chart.rows.length);

  return (
    <section aria-labelledby="compare-workload">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2
            id="compare-workload"
            className="text-xl font-semibold tracking-tight"
          >
            Compare every workload
          </h2>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            {suite.description}
          </p>
        </div>
        <Link
          className="extend-touch-target inline-flex shrink-0 items-center gap-1 text-sm font-medium hover:underline"
          href={`/bench/${suite.id}`}
        >
          View suite <ArrowRightIcon aria-hidden className="size-4" />
        </Link>
      </div>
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
          selected={workloads.find((row) => row.id === lane.id) ?? workloads[0]}
          onChange={(next) => setLaneId(next.id)}
        />
        <Picker
          label="Metric"
          options={available}
          selected={metric}
          onChange={setChoice}
        />
      </div>
      <p className="mb-4 text-sm text-pretty text-muted-foreground">
        {formatLaneDescription(lane.label, lane.description)}
      </p>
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
            className="grid min-w-0 content-start rounded-xl border bg-card p-5 sm:p-7 lg:row-span-2 lg:grid-rows-subgrid"
          >
            <figcaption className="mb-6 border-b pb-4">
              <h3 className="text-xl font-semibold tracking-tight">
                {chart.group} · {metric.label}
              </h3>
              <p className="mt-1 text-sm text-pretty text-muted-foreground">
                {metric.description}
              </p>
            </figcaption>
            <BenchmarkBars
              rows={chart.rows}
              unit={metric.unit}
              maximum={maximum}
              minimum={minimum}
            />
          </figure>
        ))}
      </div>
      <div className="mt-4 space-y-1.5 text-xs leading-relaxed text-muted-foreground">
        <p>
          <span
            aria-hidden
            className="mr-1.5 inline-block size-2 rounded-full bg-chart-3 dark:bg-chart-2"
          />
          Blue bars mark Plate. Charts share one scale, and each suite opens on
          the workload with the widest spread.
        </p>
        <p className="tabular-nums">
          {stamp} ·{' '}
          <a
            href="#method"
            className="font-medium text-foreground underline underline-offset-4"
            onClick={() => {
              document.getElementById('method')?.setAttribute('open', '');
            }}
          >
            Methodology and raw data
          </a>
        </p>
      </div>
    </section>
  );
}
