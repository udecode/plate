import Link from 'next/link';

import { getBenchmark } from '@/lib/bench/loader';
import {
  formatDownloadConditions,
  formatLaneLabel,
  formatValue,
  peerWins,
} from '@/lib/bench/results';
import type { Suite } from '@/lib/bench/schema';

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
        finished painting before every Plate configuration in its group on these
        workloads. Small differences may fall within run-to-run variation.
      </p>
      <div className="mt-4 overflow-hidden rounded-xl border">
        <ul className="max-h-84 scroll-fade-b divide-y overflow-auto sm:max-h-90">
          {wins.map(({ suite, lane, group, best, plate }) => (
            <li
              key={`${suite.id}:${lane.id}:${group}`}
              className="grid grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 text-sm tabular-nums sm:grid-cols-[minmax(0,1fr)_11rem_12rem]"
            >
              <div className="min-w-0 max-sm:col-span-2">
                <Link
                  href={`/bench/${suite.id}`}
                  className="extend-touch-target font-medium hover:underline"
                >
                  {formatLaneLabel(lane.label)}
                </Link>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {suite.label} · {group}
                </span>
              </div>
              <span className="sm:text-right">
                {best.surface.label} {formatValue(best.value, 'ms')}
              </span>
              <span className="text-right text-foreground/75">
                <span className="text-muted-foreground">vs</span>{' '}
                {plate.surface.label} {formatValue(plate.value, 'ms')}
              </span>
            </li>
          ))}
          {!wins.length && (
            <li className="px-4 py-3 text-sm">
              No strictly faster peer in the available pairs.
            </li>
          )}
        </ul>
        {wins.length > 5 && (
          <div className="border-t bg-surface px-4 py-2 text-xs text-muted-foreground">
            Scroll to browse all {wins.length} results.
          </div>
        )}
      </div>
    </section>
  );
}

function DownloadConditions({ conditions }: { conditions: string[] }) {
  return (
    <dl className="mt-3 flex flex-wrap gap-1.5 text-xs">
      {Object.entries(formatDownloadConditions(conditions)).map(
        ([label, value]) => (
          <div
            key={label}
            className="flex min-w-0 gap-1.5 rounded-md bg-muted px-2 py-1"
          >
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 font-mono wrap-anywhere">{value}</dd>
          </div>
        )
      )}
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
      <div className="mt-4 overflow-x-auto rounded-xl border">
        <table className="w-full text-sm tabular-nums max-md:block md:text-right md:whitespace-nowrap lg:table-fixed">
          <caption className="sr-only">
            Compressed bundle sizes by configuration and feature tier
          </caption>
          <thead className="border-b bg-surface text-xs font-medium text-muted-foreground max-md:sr-only">
            <tr className="*:px-4 *:py-3 *:font-medium">
              <th className="text-left lg:w-64 xl:w-72" scope="col">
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
                className="max-md:block max-md:px-4 max-md:py-3.5 md:*:px-4 md:*:py-3"
              >
                <th
                  scope="row"
                  className="text-left font-medium max-md:mb-2.5 max-md:block"
                >
                  {surface.label}
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                    {surface.mode}
                  </span>
                </th>
                {[
                  ['Tier', tier],
                  ['JS gzip', formatValue(gzipBytes)],
                  ['CSS gzip', formatValue(cssGzipBytes)],
                  ['Total', formatValue(gzipBytes + cssGzipBytes)],
                ].map(([label, value]) => (
                  <td
                    key={label}
                    className="last:font-medium max-md:flex max-md:justify-between max-md:gap-4 max-md:py-1"
                  >
                    <span className="font-normal text-muted-foreground md:hidden">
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
