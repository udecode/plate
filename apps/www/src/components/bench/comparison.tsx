import { ArrowUpRightIcon } from 'lucide-react';
import Link from 'next/link';

import { getBenchmark } from '@/lib/bench/loader';
import { plateFeatures } from '@/lib/bench/peers';
import { formatValue, peerSlices } from '@/lib/bench/results';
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
      <div className="hidden grid-cols-[1fr_1.2fr_1.3fr_1.3fr] gap-6 bg-surface px-5 py-3 text-xs font-medium text-muted-foreground md:grid">
        <span>Editor</span>
        {features.map(([key, label]) => (
          <span key={key}>{label}</span>
        ))}
      </div>
      {[plateFeatures, ...peers].map((row) => (
        <div
          key={row.name}
          className={cn(
            'grid gap-3 p-5 text-sm md:grid-cols-[1fr_1.2fr_1.3fr_1.3fr] md:gap-6',
            row.id === 'plate' && 'bg-chart-2/5'
          )}
        >
          <h2 className="font-semibold">
            {row.id !== 'plate' && peers.length > 1 ? (
              <Link
                className="inline-flex items-center gap-1.5 hover:underline"
                href={`/compare/${row.id}`}
              >
                {row.name}{' '}
                <ArrowUpRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
              </Link>
            ) : (
              row.name
            )}
          </h2>
          {features.map(([key, label]) => (
            <p className="min-w-0 text-pretty" key={key}>
              <span className="mb-0.5 block text-xs text-muted-foreground md:hidden">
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
  return (
    <section>
      <h2 className="text-xl font-semibold tracking-tight">Time to frame</h2>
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
            Each row pairs the same workload and rendering group. Lower is
            better. Open a suite for memory, synchronous work and frame gaps.
          </p>
          <div className="mt-4 max-h-[34rem] overflow-auto rounded-lg border">
            <table className="w-full text-sm tabular-nums max-md:block md:text-right md:whitespace-nowrap">
              <caption className="sr-only">
                Paired time to frame in milliseconds
              </caption>
              <thead className="sticky top-0 bg-muted text-xs text-muted-foreground max-md:sr-only">
                <tr className="*:px-4 *:py-3 *:font-medium">
                  <th scope="col" className="text-left">
                    Workload
                  </th>
                  <th scope="col">Plate</th>
                  <th scope="col">{peer.name}</th>
                </tr>
              </thead>
              <tbody className="divide-y max-md:block">
                {slices.map(({ suite, lane, group, matches, plate }) => (
                  <tr
                    key={`${suite.id}:${lane.id}:${group}`}
                    className="max-md:grid max-md:grid-cols-2 max-md:gap-3 max-md:p-4 max-md:text-left md:*:px-4 md:*:py-3"
                  >
                    <th
                      scope="row"
                      className="text-left font-medium max-md:col-span-2"
                    >
                      <Link
                        href={`/bench/${suite.id}`}
                        className="hover:underline"
                      >
                        {lane.label}
                      </Link>
                      <span className="block text-xs font-normal text-muted-foreground">
                        {suite.label} · {group}
                      </span>
                    </th>
                    {[plate, matches].map((rows) => (
                      <td key={rows[0].surface.editor} className="space-y-2">
                        <span className="text-xs text-muted-foreground md:hidden">
                          {rows[0].surface.editor === 'plate'
                            ? 'Plate'
                            : peer.name}
                        </span>
                        {rows.map(({ surface, value }) => (
                          <div key={surface.id}>
                            {formatValue(value, 'ms')}
                            <span className="block text-xs text-muted-foreground">
                              {report.provenance.versions[surface.package]} ·{' '}
                              {surface.mode}
                            </span>
                          </div>
                        ))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
