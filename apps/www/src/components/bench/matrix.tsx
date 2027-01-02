'use client';

import {
  ChevronDownIcon,
  ChevronRightIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  checkpoints,
  formatLaneLabel,
  formatValue,
  matchesMatrixQuery,
  matrixRows,
  recordedMetrics,
} from '@/lib/bench/results';
import type { Benchmark, Measurement } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

const COLLAPSED_WORKLOADS = 4;

// WebKit paints no box shadow on collapsed table rows, so from md up the accent
// sits on the header cell.
const PLATE_ROW =
  'bg-chart-2/8 hover:bg-chart-2/12 max-md:shadow-[inset_2px_0_0_var(--chart-3)] md:[&>th]:shadow-[inset_2px_0_0_var(--chart-3)] dark:bg-chart-2/15 dark:hover:bg-chart-2/20 dark:max-md:shadow-[inset_2px_0_0_var(--chart-2)] dark:md:[&>th]:shadow-[inset_2px_0_0_var(--chart-2)]';

function Stages({ stages }: { stages: NonNullable<Measurement['stages']> }) {
  return (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer font-medium">Memory stages</summary>
      <dl className="mt-2 space-y-1.5">
        {checkpoints.map(([key, label, gloss]) => (
          <div className="flex items-baseline justify-between gap-3" key={key}>
            <dt className="min-w-0 text-muted-foreground">
              <span className="font-medium text-foreground/85">{label}</span>
              <span className="block leading-snug text-muted-foreground">
                {gloss}
              </span>
            </dt>
            <dd className="shrink-0" title={`${stages[key]} B`}>
              {formatValue(stages[key])}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function Matrix({
  suites,
  surfaces,
  versions,
}: Pick<Benchmark, 'suites' | 'surfaces'> & {
  versions: Record<string, string>;
}) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const clearFilter = () => {
    setFilter('');
    inputRef.current?.focus();
  };
  const query = filter.trim().toLowerCase();
  const crossSuite = suites.length > 1;
  const metrics = recordedMetrics(suites.flatMap((suite) => suite.lanes));
  const rows = matrixRows(suites, surfaces).filter((row) =>
    matchesMatrixQuery(row, query)
  );
  const workloads = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.suite.id}:${row.lane.id}`;
    const group = workloads.get(key);
    if (group) group.push(row);
    else workloads.set(key, [row]);
  }
  const collapsible = !query && workloads.size > COLLAPSED_WORKLOADS;
  const visible = [...workloads].slice(
    0,
    collapsible && !expanded ? COLLAPSED_WORKLOADS : undefined
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <SearchIcon
            aria-hidden
            className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            type="search"
            className={cn(
              'pl-9 text-base md:text-sm [&::-webkit-search-cancel-button]:hidden',
              filter ? 'pr-9' : 'pr-3'
            )}
            aria-label="Filter by workload, editor or rendering mode"
            placeholder="Search workloads or editors"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {filter && (
            <span className="absolute inset-y-0 right-1.5 flex items-center">
              <Button
                aria-label="Clear search"
                className="extend-touch-target text-muted-foreground"
                size="icon-xs"
                type="button"
                variant="ghost"
                onClick={clearFilter}
              >
                <XIcon aria-hidden />
              </Button>
            </span>
          )}
        </div>
        <div className="flex items-center justify-between gap-4 max-sm:w-full">
          <Button
            aria-controls={guideId}
            aria-expanded={guideOpen}
            className="extend-touch-target -ml-2.5 text-muted-foreground md:hidden"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => setGuideOpen(!guideOpen)}
          >
            Metric guide
            <ChevronDownIcon
              aria-hidden
              className={cn(
                'transition-transform motion-reduce:transition-none',
                guideOpen && 'rotate-180'
              )}
            />
          </Button>
          <span
            aria-live="polite"
            className="text-sm text-muted-foreground tabular-nums"
          >
            {rows.length} {rows.length === 1 ? 'result' : 'results'}
          </span>
        </div>
      </div>
      <dl
        aria-label="Metric guide"
        className={cn(
          'grid gap-x-6 gap-y-2.5 rounded-lg border bg-surface/50 px-4 py-3 text-xs sm:grid-cols-2',
          metrics.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3',
          !guideOpen && 'max-md:hidden'
        )}
        id={guideId}
      >
        {metrics.map((metric) => (
          <div key={metric.id} className="min-w-0">
            <dt className="font-medium text-foreground">{metric.label}</dt>
            <dd className="mt-0.5 text-pretty text-muted-foreground">
              {metric.description}
            </dd>
          </div>
        ))}
      </dl>
      {!rows.length ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm">
          No matching results.{' '}
          <button
            className="extend-touch-target underline underline-offset-4"
            type="button"
            onClick={clearFilter}
          >
            Clear search
          </button>
        </p>
      ) : (
        // Clip instead of scroll from lg up, so the header sticks to the page.
        <div className="overflow-x-auto rounded-xl border lg:overflow-clip">
          <table className="w-full text-sm tabular-nums max-md:block md:text-right md:whitespace-nowrap lg:table-fixed">
            <caption className="sr-only">
              Browser timings and memory by workload and editor
            </caption>
            <thead className="bg-surface text-xs font-medium text-muted-foreground max-md:sr-only lg:sticky lg:top-(--header-height) lg:z-10">
              <tr className="*:px-3 *:py-3 *:font-medium *:shadow-[inset_0_-1px_0_var(--border)] lg:*:px-4">
                <th scope="col" className="text-left lg:w-64 xl:w-72">
                  Editor
                </th>
                {metrics.map((metric) => (
                  <th scope="col" key={metric.id} title={metric.description}>
                    {metric.label}
                  </th>
                ))}
              </tr>
            </thead>
            {visible.map(([key, results]) => {
              const [{ lane, suite }] = results;
              return (
                <tbody
                  key={key}
                  className="divide-y border-b last:border-b-0 max-md:block"
                >
                  <tr className="max-md:block">
                    <th
                      scope="rowgroup"
                      colSpan={metrics.length + 1}
                      className="px-4 pt-5 pb-3 text-left font-semibold whitespace-normal max-md:block md:px-3 lg:px-4"
                    >
                      {crossSuite ? (
                        <>
                          <Link
                            className="extend-touch-target hover:underline"
                            href={`/bench/${suite.id}`}
                          >
                            {formatLaneLabel(lane.label)}
                          </Link>
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            {suite.label}
                          </span>
                        </>
                      ) : (
                        formatLaneLabel(lane.label)
                      )}
                    </th>
                  </tr>
                  {results.map(({ surface, result }) => (
                    <tr
                      key={surface.id}
                      className={cn(
                        'align-top max-md:block max-md:px-4 max-md:py-3.5 md:*:px-3 md:*:py-2.5 lg:*:px-4',
                        surface.editor === 'plate'
                          ? PLATE_ROW
                          : 'hover:bg-surface'
                      )}
                    >
                      <th
                        scope="row"
                        className="text-left font-medium max-md:mb-2.5 max-md:block"
                      >
                        {surface.label}
                        <span
                          className={cn(
                            'mt-0.5 block text-xs font-normal',
                            surface.editor === 'plate'
                              ? 'text-foreground/70 dark:text-muted-foreground'
                              : 'text-muted-foreground'
                          )}
                        >
                          {versions[surface.package]} · {surface.mode}
                        </span>
                        {result.stages && <Stages stages={result.stages} />}
                      </th>
                      {metrics.map((metric) => {
                        const value = result[metric.id];
                        return (
                          <td
                            key={metric.id}
                            className="max-md:flex max-md:justify-between max-md:gap-4 max-md:py-1"
                            title={
                              value != null
                                ? `${value} ${metric.unit}`
                                : 'Unavailable'
                            }
                          >
                            <span
                              className={cn(
                                'md:hidden',
                                surface.editor === 'plate'
                                  ? 'text-foreground/70 dark:text-muted-foreground'
                                  : 'text-muted-foreground'
                              )}
                            >
                              {metric.label}
                            </span>
                            {value == null
                              ? 'n/a'
                              : formatValue(value, metric.unit)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      {collapsible && (
        <Button
          aria-expanded={expanded}
          className="w-full shadow-none max-sm:h-10"
          type="button"
          variant="outline"
          onClick={(event) => {
            const button = event.currentTarget;
            setExpanded(!expanded);
            // Collapsing removes the rows above the button, so follow it up.
            if (expanded) {
              requestAnimationFrame(() => {
                button.scrollIntoView({ block: 'center' });
              });
            }
          }}
        >
          {expanded ? 'Show fewer' : `Show all ${rows.length} results`}
        </Button>
      )}
    </div>
  );
}

export function AllResults(props: Parameters<typeof Matrix>[0]) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group rounded-lg border px-5 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 py-4 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        All results across suites
      </summary>
      {open && (
        <div className="pb-5">
          <Matrix {...props} />
        </div>
      )}
    </details>
  );
}
