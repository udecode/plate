'use client';

import { ChevronsUpDownIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  downloadComparison,
  formatDocumentLabel,
  formatValue,
  formatValueParts,
  groups,
  metrics,
  overviewLanes,
  rank,
  type Group,
} from '@/lib/bench/results';
import type { Benchmark } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

import { BenchmarkBars, type BarRow } from './bars';

type CompactOption = { description?: string; id: string; label: string };

function CompactMenu({
  label,
  onChange,
  options,
  selected,
}: {
  label: string;
  onChange: (id: string) => void;
  options: readonly CompactOption[];
  selected: CompactOption;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label}, ${selected.label}`}
        className="flex min-h-9 max-w-full min-w-0 items-center gap-2 rounded-lg border bg-background px-3 py-1.5 text-left text-xs shadow-xs outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate font-medium text-foreground">
          {selected.label}
        </span>
        <ChevronsUpDownIcon
          aria-hidden
          className="ml-auto size-3.5 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={12}
        className="w-72 max-w-[calc(100vw-2rem)] overscroll-contain"
      >
        <DropdownMenuRadioGroup value={selected.id} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.id}
              value={option.id}
              textValue={option.label}
              className="py-2"
            >
              <span>
                <span className="block font-medium">{option.label}</span>
                {option.description && (
                  <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                    {option.description}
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

/** Matches the menu trigger's box, so captions and menus share one line. */
function ScopeCaption({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-h-9 max-w-full min-w-0 items-center rounded-lg bg-muted/60 px-3 text-xs font-medium text-foreground/75">
      <span className="truncate">{children}</span>
    </p>
  );
}

function OverviewCard({
  children,
  controls,
  description,
  id,
  title,
}: {
  children: ReactNode;
  controls: ReactNode;
  description: string;
  id: string;
  title: string;
}) {
  return (
    <figure
      aria-labelledby={id}
      className="flex min-w-0 flex-col rounded-xl border bg-card p-5 sm:p-6 lg:row-span-4 lg:grid lg:grid-rows-subgrid"
    >
      <figcaption className="min-w-0">
        <h3 id={id} className="text-lg font-semibold tracking-tight">
          {title}
        </h3>
        <p className="mt-1.5 text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
      <hr className="my-4 border-border" />
      <div className="mb-5 flex min-h-9 min-w-0 items-center">{controls}</div>
      <div aria-live="polite" aria-atomic="true" className="min-w-0">
        {children}
      </div>
    </figure>
  );
}

const paintMetric = metrics[0];
const heapMetric = metrics[3];

export function Overview({
  downloads,
  suites,
  surfaces,
}: Pick<Benchmark, 'downloads' | 'suites' | 'surfaces'>) {
  const lanes = overviewLanes(suites);
  const [group, setGroup] = useState<Group>('React');
  const [laneId, setLaneId] = useState(lanes[0].id);
  const [tierId, setTierId] = useState<string>();

  const lane = lanes.find((row) => row.id === laneId) ?? lanes[0];
  const groupSurfaces = surfaces.filter((surface) => surface.group === group);

  const paintRows: BarRow[] = rank(lane, groupSurfaces, paintMetric).map(
    ({ surface, value }) => ({
      highlight: surface.editor === 'plate',
      id: surface.id,
      label: surface.label,
      value,
    })
  );
  const paintMax = Math.max(0, ...paintRows.map((row) => row.value));

  const heapRows: BarRow[] = rank(lane, groupSurfaces, heapMetric).map(
    ({ surface, value }) => ({
      highlight: surface.editor === 'plate',
      id: surface.id,
      label: surface.label,
      value,
    })
  );
  const heapValues = heapRows.map((row) => row.value);
  const heapMin = Math.min(0, ...heapValues);
  const heapMax = Math.max(0, ...heapValues);

  const downloadData = downloadComparison(
    { downloads, surfaces },
    group,
    tierId
  );
  const downloadRows: BarRow[] = downloadData.rows.map((row) => ({
    highlight: row.highlight,
    id: row.id,
    label: row.label,
    value: row.bytes,
  }));
  const downloadMax = Math.max(0, ...downloadRows.map((row) => row.value));
  const singleDownload =
    downloadData.rows.length === 1 ? downloadData.rows[0] : null;
  const referenceGroup: Group = group === 'React' ? 'Vanilla' : 'React';
  const referenceDownloads = singleDownload
    ? downloadComparison({ downloads, surfaces }, referenceGroup).rows
    : [];

  const documentOptions: CompactOption[] = lanes.map((item) => ({
    id: item.id,
    label: formatDocumentLabel(item.label),
  }));
  const selectedDocument =
    documentOptions.find((option) => option.id === lane.id) ??
    documentOptions[0];

  return (
    <section aria-labelledby="bench-overview" className="space-y-4">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="bench-overview"
              className="text-xl font-semibold tracking-tight"
            >
              At a glance
            </h2>
            <p className="mt-1 text-sm text-pretty text-muted-foreground">
              Cold open, memory kept, and gzipped bundle size in one view.
            </p>
          </div>
          <div
            role="group"
            aria-label="Rendering group"
            className="inline-flex rounded-lg border bg-muted/50 p-0.5 text-sm"
          >
            {groups.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={group === option}
                onClick={() => setGroup(option)}
                className={cn(
                  'rounded-md px-3 py-1 font-medium transition-colors',
                  group === option
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
          <span
            aria-hidden
            className="mr-1.5 inline-block size-2 rounded-full bg-chart-3 dark:bg-chart-2"
          />
          Two blue bars in React:{' '}
          <span className="font-medium text-foreground">Plate</span> (headless
          React hooks + DOM) and{' '}
          <span className="font-medium text-foreground">Plate UI</span>{' '}
          (pre-styled toolbar and blocks kit).{' '}
          <span className="font-medium text-foreground">Vanilla</span> runs
          zero-React direct DOM.
        </p>
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:gap-y-0">
        <OverviewCard
          id="overview-paint"
          title="Opening a large doc"
          description={paintMetric.description}
          controls={
            <CompactMenu
              label="Document"
              options={documentOptions}
              selected={selectedDocument}
              onChange={setLaneId}
            />
          }
        >
          <BenchmarkBars
            rows={paintRows}
            maximum={paintMax}
            size="compact"
            unit="ms"
          />
        </OverviewCard>

        <OverviewCard
          id="overview-memory"
          title={heapMetric.label}
          description={heapMetric.description}
          controls={
            <ScopeCaption>{selectedDocument.label} · V8 heap</ScopeCaption>
          }
        >
          <BenchmarkBars
            rows={heapRows}
            minimum={heapMin}
            maximum={heapMax}
            size="compact"
            unit="B"
          />
          {heapMin < 0 && (
            <p className="mt-3 text-xs text-pretty text-muted-foreground">
              Negative bars show net heap shrinkage after garbage collection,
              not a chart error.
            </p>
          )}
        </OverviewCard>

        <OverviewCard
          id="overview-download"
          title="Browser download"
          description={
            downloadData.hasPeers
              ? 'Minified JavaScript and CSS sent over the network, gzipped. Lower is better.'
              : 'Plate gzipped package sizes (peer bundle sizes vary by plugin set). Lower is better.'
          }
          controls={
            downloadData.hasPeers && downloadData.tiers.length > 1 ? (
              <CompactMenu
                label="Bundle tier"
                options={downloadData.tiers.map((tier) => ({
                  id: tier,
                  label: `${tier} tier`,
                }))}
                selected={{
                  id: downloadData.tier ?? downloadData.tiers[0],
                  label: `${downloadData.tier ?? downloadData.tiers[0]} tier`,
                }}
                onChange={setTierId}
              />
            ) : (
              <ScopeCaption>
                {downloadData.hasPeers
                  ? `${downloadData.tier} tier · ${group === 'React' ? 'React external' : 'direct DOM'}`
                  : group === 'React'
                    ? 'Plate React only · React external'
                    : 'Plate Vanilla only · direct DOM'}
              </ScopeCaption>
            )
          }
        >
          {singleDownload ? (
            (() => {
              const parts = formatValueParts(singleDownload.bytes, 'B');
              return (
                <div className="space-y-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium text-foreground">
                      {singleDownload.label}
                    </span>
                    <span className="text-xl font-semibold whitespace-nowrap text-foreground tabular-nums sm:text-2xl">
                      {parts.amount}
                      <span className="ml-1 text-xs font-normal text-muted-foreground">
                        {parts.unit}
                      </span>
                    </span>
                  </div>
                  <dl className="divide-y rounded-lg border bg-muted/30 px-3.5 text-xs tabular-nums">
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="text-muted-foreground">
                        JavaScript (gzip)
                      </dt>
                      <dd className="font-medium text-foreground">
                        {formatValue(singleDownload.gzipBytes)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <dt className="text-muted-foreground">CSS (gzip)</dt>
                      <dd className="font-medium text-foreground">
                        {formatValue(singleDownload.cssGzipBytes)}
                      </dd>
                    </div>
                    {referenceDownloads.map((other) => (
                      <div
                        key={other.id}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <dt className="truncate text-muted-foreground">
                          {other.label} ({referenceGroup})
                        </dt>
                        <dd className="shrink-0 text-foreground/80">
                          {formatValue(other.bytes)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              );
            })()
          ) : (
            <BenchmarkBars
              rows={downloadRows}
              maximum={downloadMax}
              size="compact"
              unit="B"
            />
          )}
        </OverviewCard>
      </div>
    </section>
  );
}
