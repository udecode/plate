import Link from 'next/link';

import { getBenchmark } from '@/lib/bench/loader';
import { formatLaneLabel, formatValue, peerWins } from '@/lib/bench/results';
import type { Suite } from '@/lib/bench/schema';

export function Summary() {
  const { suites, surfaces, downloads } = getBenchmark();
  const stats = [
    { label: 'Suites', value: suites.length },
    {
      label: 'Workloads',
      value: suites.reduce((count, suite) => count + suite.lanes.length, 0),
    },
    {
      label: 'Editors',
      value: new Set(surfaces.map((row) => row.editor)).size,
    },
    {
      label: 'Bundles',
      value: downloads.length,
    },
  ];
  return (
    <dl className="grid grid-cols-4 border-y py-3 sm:py-4">
      {stats.map(({ label, value }) => (
        <div
          key={label}
          className="flex flex-col-reverse gap-0.5 border-l pl-2 first:border-0 first:pl-0 sm:pl-5"
        >
          <dt className="text-xs text-muted-foreground sm:text-sm">{label}</dt>
          <dd className="text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function PeerWins() {
  const report = getBenchmark();
  const wins = peerWins(report);
  return (
    <section>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-xl font-semibold tracking-tight">
          Where peers win
        </h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          {wins.length} {wins.length === 1 ? 'result' : 'results'}
        </span>
      </div>
      <p className="mt-2 text-sm text-pretty text-muted-foreground">
        {report.provenance.draft ? 'In this sample, the' : 'The'} fastest peer
        reached the second frame before every Plate configuration in its group
        on these workloads. Small differences can fall within run-to-run
        variation.
      </p>
      <ul className="mt-4 max-h-84 scroll-fade-b divide-y overflow-auto border-y">
        {wins.map(({ suite, lane, group, best, plate }) => (
          <li
            key={`${suite.id}:${lane.id}:${group}`}
            className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm tabular-nums"
          >
            <div>
              <Link
                href={`/bench/${suite.id}`}
                className="extend-touch-target font-medium hover:underline"
              >
                {formatLaneLabel(lane.label)}
              </Link>
              <span className="block text-xs text-muted-foreground">
                {suite.label} · {group}
              </span>
            </div>
            <span>
              {best.surface.label} {formatValue(best.value, 'ms')}{' '}
              <span className="text-muted-foreground">
                vs {plate.surface.label} {formatValue(plate.value, 'ms')}
              </span>
            </span>
          </li>
        ))}
        {!wins.length && (
          <li className="py-3 text-sm">
            No strictly faster peer in the available pairs.
          </li>
        )}
      </ul>
    </section>
  );
}

function DownloadConditions({ conditions }: { conditions: string[] }) {
  return (
    <dl className="mt-3 flex flex-wrap gap-1.5 text-xs">
      {conditions.map((line) => {
        const [key, ...value] = line.split(': ');
        return (
          <div
            key={line}
            className="flex min-w-0 gap-1.5 rounded-md bg-muted px-2 py-1"
          >
            <dt className="shrink-0 text-muted-foreground">{key}</dt>
            <dd className="min-w-0 font-mono wrap-anywhere">
              {value
                .join(': ')
                .replaceAll(/[[\]"]/g, '')
                .replaceAll(',', ', ')}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function Downloads({ suite }: { suite: Suite }) {
  const { downloads, downloadRun, surfaces } = getBenchmark();
  const active = surfaces.filter((surface) =>
    suite.lanes.some((lane) => lane.results[surface.id])
  );
  const rows = downloads
    .flatMap((row) => {
      const surface = active.find((item) => item.id === row.surface);
      return surface ? [{ ...row, surface }] : [];
    })
    .sort(
      (a, b) =>
        a.gzipBytes + a.cssGzipBytes - (b.gzipBytes + b.cssGzipBytes) ||
        a.surface.label.localeCompare(b.surface.label)
    );
  return (
    <section>
      <h2 className="text-xl font-semibold tracking-tight">Browser download</h2>
      <DownloadConditions conditions={downloadRun.conditions} />
      <div className="mt-4 overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums max-md:block md:text-right md:whitespace-nowrap">
          <caption className="sr-only">
            Compressed bundle sizes by configuration and feature tier
          </caption>
          <thead className="bg-muted text-xs text-muted-foreground max-md:sr-only">
            <tr className="*:px-4 *:py-3 *:font-medium">
              <th className="text-left" scope="col">
                Configuration
              </th>
              <th scope="col">Tier</th>
              <th scope="col">JS gzip</th>
              <th scope="col">CSS gzip</th>
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y max-md:block">
            {rows.map(({ surface, tier, gzipBytes, cssGzipBytes }) => (
              <tr
                key={surface.id + tier}
                className="max-md:grid max-md:grid-cols-2 max-md:gap-3 max-md:p-4 md:*:px-4 md:*:py-3"
              >
                <th
                  scope="row"
                  className="text-left font-medium max-md:col-span-2"
                >
                  {surface.label}{' '}
                  <span className="text-muted-foreground">
                    · {surface.mode}
                  </span>
                </th>
                {[
                  ['Tier', tier],
                  ['JS gzip', formatValue(gzipBytes)],
                  ['CSS gzip', formatValue(cssGzipBytes)],
                  ['Total', formatValue(gzipBytes + cssGzipBytes)],
                ].map(([label, value]) => (
                  <td key={label} className="last:font-medium">
                    <span className="block text-xs font-normal text-muted-foreground md:hidden">
                      {label}
                    </span>
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
