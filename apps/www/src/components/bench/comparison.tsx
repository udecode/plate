import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import { getBenchmark } from '@/lib/bench/loader';
import { plateFeatures } from '@/lib/bench/peers';
import {
  formatLaneLabel,
  formatValue,
  groups,
  peerSlices,
  representativePeerSlices,
} from '@/lib/bench/results';
import type { Peer } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

const features = [
  ['model', 'Document model'],
  ['ui', 'Interface'],
  ['collaboration', 'Collaboration'],
] as const;

export function Comparison({ peers }: { peers: Peer[] }) {
  return (
    <section
      aria-label="Editor architecture and features"
      className="divide-y overflow-hidden rounded-xl border"
    >
      <div className="hidden grid-cols-[1fr_1.2fr_1.3fr_1.3fr] gap-6 bg-surface px-5 py-3 text-xs font-medium text-foreground/70 md:grid dark:text-muted-foreground">
        <span>Editor</span>
        {features.map(([key, label]) => (
          <span key={key}>{label}</span>
        ))}
      </div>
      {[plateFeatures, ...peers].map((row) => (
        <div
          key={row.name}
          className={cn(
            'relative grid gap-2 px-5 py-4 text-sm md:grid-cols-[1fr_1.2fr_1.3fr_1.3fr] md:gap-6',
            row.id === 'plate'
              ? 'bg-muted shadow-[inset_2px_0_0_var(--foreground)] dark:bg-muted/60'
              : peers.length > 1 &&
                  'group transition-colors hover:bg-surface has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset'
          )}
        >
          <h2 className="font-semibold">
            {row.id !== 'plate' && peers.length > 1 ? (
              <Link
                className="inline-flex items-center gap-1.5 outline-none after:absolute after:inset-0"
                href={`/compare/${row.id}`}
              >
                {row.name}{' '}
                <ArrowRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground transition-colors group-hover:text-foreground"
                />
              </Link>
            ) : (
              row.name
            )}
          </h2>
          {features.map(([key, label]) => (
            <p
              className="min-w-0 text-pretty max-md:grid max-md:grid-cols-[6.5rem_minmax(0,1fr)] max-md:gap-3"
              key={key}
            >
              <span
                className={cn(
                  'text-xs leading-5 md:hidden',
                  row.id === 'plate'
                    ? 'text-foreground/70 dark:text-muted-foreground'
                    : 'text-muted-foreground'
                )}
              >
                {label}
              </span>
              {row[key]}
            </p>
          ))}
        </div>
      ))}
    </section>
  );
}

export function PeerResults({ peer }: { peer: Peer }) {
  const report = getBenchmark();
  const slices = peerSlices(report, peer);
  const featured = representativePeerSlices(slices);
  // React and Vanilla measure different configurations, so each group gets its
  // own columns.
  const tables = groups.flatMap((group) => {
    const rows = featured
      .filter((slice) => slice.group === group)
      .map(({ lane, matches, plate, suite }) => ({
        lane,
        suite,
        values: new Map(
          [...plate, ...matches].map(({ surface, value }) => [
            surface.id,
            value,
          ])
        ),
      }));
    const measured = report.surfaces.filter((surface) =>
      rows.some(({ values }) => values.has(surface.id))
    );
    const columns = [
      ...measured.filter((surface) => surface.editor === 'plate'),
      ...measured.filter((surface) => surface.editor !== 'plate'),
    ];
    return rows.length ? [{ columns, group, rows }] : [];
  });
  const { versions } = report.provenance;
  return (
    <section>
      <h2 className="text-xl font-semibold tracking-tight">Time to paint</h2>
      {!slices.length ? (
        <p className="mt-2 text-sm text-muted-foreground">
          This report has no paired runs for Plate and {peer.name}.{' '}
          <Link
            className="text-foreground underline underline-offset-4"
            href="/bench"
          >
            See benchmark coverage
          </Link>
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            Heaviest paired workload in each suite within the same rendering
            group. Time from the action until the browser finishes painting the
            screen. Lower is better. Open a suite for main-thread work, worst
            frame gap, and memory.
          </p>
          <div className="mt-4 space-y-4">
            {tables.map(({ columns, group, rows }) => (
              <div
                key={group}
                className="overflow-x-auto rounded-xl border tabular-nums"
              >
                <p className="border-b bg-surface px-5 py-3 text-xs text-pretty text-foreground/70 md:hidden dark:text-muted-foreground">
                  <span className="font-medium text-foreground">{group}</span>
                  {[
                    ...new Set(
                      columns.map(
                        (surface) =>
                          `${surface.editor === 'plate' ? 'Plate' : peer.name} ${versions[surface.package]}`
                      )
                    ),
                  ].map((version) => (
                    <span key={version}> · {version}</span>
                  ))}
                </p>
                <table className="w-full text-sm max-md:block md:text-right">
                  <caption className="sr-only">
                    Paired time to paint in milliseconds, {group}
                  </caption>
                  <thead className="border-b bg-surface text-xs font-medium text-foreground/70 max-md:hidden dark:text-muted-foreground">
                    <tr className="align-top *:px-5 *:py-3">
                      <th scope="col" className="text-left font-medium">
                        <span className="block text-foreground">Workload</span>
                        <span className="mt-0.5 block font-normal">
                          {group}
                        </span>
                      </th>
                      {columns.map((surface) => (
                        <th key={surface.id} scope="col">
                          <span className="block font-medium text-foreground">
                            {surface.label}
                          </span>
                          <span className="mt-0.5 block font-normal">
                            {versions[surface.package]} · {surface.mode}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y max-md:block">
                    {rows.map(({ lane, suite, values }) => {
                      const fastest = Math.min(...values.values());
                      return (
                        <tr
                          key={`${suite.id}:${lane.id}`}
                          className="max-md:block max-md:px-5 max-md:py-4 md:*:px-5 md:*:py-3"
                        >
                          <th
                            scope="row"
                            className="text-left font-medium max-md:mb-2 max-md:block"
                          >
                            <Link
                              href={`/bench/${suite.id}`}
                              className="extend-touch-target hover:underline"
                            >
                              {formatLaneLabel(lane.label)}
                            </Link>
                            <span className="block text-xs font-normal text-muted-foreground">
                              {suite.label}
                            </span>
                          </th>
                          {columns.map((surface) => {
                            const value = values.get(surface.id);
                            return (
                              <td
                                key={surface.id}
                                className={cn(
                                  'whitespace-nowrap max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4 max-md:py-0.5',
                                  value === fastest
                                    ? 'font-semibold text-foreground'
                                    : 'text-muted-foreground'
                                )}
                              >
                                <span className="md:hidden">
                                  {surface.label}
                                </span>
                                {value === fastest ? (
                                  <span className="-mx-1.5 rounded-sm bg-muted px-1.5 py-0.5">
                                    {formatValue(value, 'ms')}
                                    <span className="sr-only"> (fastest)</span>
                                  </span>
                                ) : value == null ? (
                                  'n/a'
                                ) : (
                                  formatValue(value, 'ms')
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
          {slices.length > featured.length && (
            <p className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Showing {featured.length} representative workloads of{' '}
                {slices.length} paired runs.
              </span>
              <Link
                className="extend-touch-target inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
                href="/bench"
              >
                View all {slices.length} workloads
                <ArrowRightIcon aria-hidden className="size-3.5" />
              </Link>
            </p>
          )}
        </>
      )}
    </section>
  );
}
