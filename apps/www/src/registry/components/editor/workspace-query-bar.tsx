'use client';

import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ShieldCheckIcon,
  FileTextIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import type { DocId, DocSummary, ShapeFilter } from 'platejs/labs/workspace';
import type {
  DocSearchSnippetSegment,
  RecordAggregateGroup,
  RecordAggregateResult,
  RecordAggregateSpec,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
} from 'platejs/labs/workspace/query';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

export type WorkspaceQueryFacet = Readonly<{
  id: string;
  label: string;
  where: ShapeFilter;
}>;

type MetricValue = RecordAggregateGroup['metrics'][string];

export type WorkspaceQueryPaletteProps = Readonly<{
  activeDocId?: DocId | null;
  className?: string;
  facets?: readonly WorkspaceQueryFacet[];
  formatMetric?: (metric: string, value: MetricValue) => string;
  onRebuild?: () => Promise<void> | void;
  onSelectDoc: (docId: DocId) => void;
  pageSize?: number;
  placeholder?: string;
  /** Rolled up on mount and after every committed store change. */
  recordAggregate?: RecordAggregateSpec;
  store: WorkspaceQueryStore;
}>;

type ResultRow = Readonly<{
  score?: number;
  segments?: readonly DocSearchSnippetSegment[];
  summary: DocSummary;
}>;

type ResultPage = Readonly<{
  nextCursor: string | null;
  rows: readonly ResultRow[];
  total: number;
}>;

type CacheHealth = Readonly<{
  integrity: Readonly<{ ok: boolean; reason?: string }>;
  status: WorkspaceQueryStoreStatus;
}>;

const ALL_FACET = 'all';

const STATUS_TONES: Readonly<Record<string, string>> = {
  active: 'bg-sky-500',
  'at-risk': 'bg-amber-500',
  blocked: 'bg-rose-500',
  done: 'bg-emerald-500',
  shipped: 'bg-emerald-500',
};

const compactNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
  notation: 'compact',
});

const NO_FACETS: readonly WorkspaceQueryFacet[] = [];

const labelOf = (value: MetricValue) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : '–';

const defaultFormatMetric = (_metric: string, value: MetricValue) =>
  typeof value === 'number' ? compactNumber.format(value) : labelOf(value);

const formatMs = (ms: number) => `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest('input, textarea, select') !== null);

export function WorkspaceQueryPalette({
  activeDocId,
  className,
  facets = NO_FACETS,
  formatMetric = defaultFormatMetric,
  onRebuild,
  onSelectDoc,
  pageSize = 8,
  placeholder = 'Search workspace…',
  recordAggregate,
  store,
}: WorkspaceQueryPaletteProps) {
  const listId = React.useId();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState('');
  const [facetId, setFacetId] = React.useState(ALL_FACET);
  const [cursors, setCursors] = React.useState<readonly string[]>([]);
  const [page, setPage] = React.useState<ResultPage>();
  const [latency, setLatency] = React.useState<number>();
  const [generation, setGeneration] = React.useState<number>();
  const [revision, setRevision] = React.useState(0);
  const [aggregate, setAggregate] = React.useState<RecordAggregateResult>();
  const [highlight, setHighlight] = React.useState(-1);
  const [health, setHealth] = React.useState<CacheHealth>();
  const [rebuildMs, setRebuildMs] = React.useState<number>();
  const [rebuilding, setRebuilding] = React.useState(false);

  const where = facets.find((facet) => facet.id === facetId)?.where;
  const cursor = cursors.at(-1);
  const term = query.trim();

  React.useEffect(() => {
    let active = true;
    void store.status().then((status) => {
      if (active) setGeneration(status.indexGeneration);
    });
    const unsubscribe = store.subscribe((event) => {
      setGeneration(event.indexGeneration);
      setRevision((value) => value + 1);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [store]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const started = performance.now();
    const request: Promise<ResultPage> = term
      ? store
          .searchDocs({
            cursor,
            includeTotal: true,
            limit: pageSize,
            prefix: true,
            query: term,
            signal,
            snippet: { maxTokens: 18 },
            where,
          })
          .then((result) => ({
            nextCursor: result.nextCursor,
            rows: result.items.map((hit) => ({
              score: hit.score,
              segments: hit.snippetSegments,
              summary: hit.summary,
            })),
            total: result.totalCount ?? result.items.length,
          }))
      : store
          .queryDocs({
            cursor,
            includeTotal: true,
            limit: pageSize,
            orderBy: [{ direction: 'asc', field: 'title' }],
            signal,
            where,
          })
          .then((result) => ({
            nextCursor: result.nextCursor,
            rows: result.items.map((summary) => ({ summary })),
            total: result.totalCount ?? result.items.length,
          }));
    request.then(
      (next) => {
        if (signal.aborted) return;
        setLatency(performance.now() - started);
        setPage(next);
      },
      () => {
        if (!signal.aborted) setPage({ nextCursor: null, rows: [], total: 0 });
      }
    );
    return () => controller.abort();
  }, [store, term, where, cursor, pageSize, revision]);

  React.useEffect(() => {
    if (!recordAggregate) return undefined;
    const controller = new AbortController();
    store
      .aggregateRecords({ ...recordAggregate, signal: controller.signal })
      .then(
        (result) => {
          if (!controller.signal.aborted) setAggregate(result);
        },
        () => {}
      );
    return () => controller.abort();
  }, [store, recordAggregate, revision]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (typeof event.key !== 'string') return;
      const commandK =
        (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      if (!commandK && (event.key !== '/' || isTypingTarget(event.target))) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const rows = page?.rows ?? [];
  const highlighted =
    highlight < 0 ? -1 : Math.min(highlight, Math.max(rows.length - 1, 0));
  const start = cursors.length * pageSize;
  const total = page?.total ?? 0;

  const search = (value: string) => {
    setQuery(value);
    setCursors([]);
    setHighlight(value.trim() ? 0 : -1);
  };

  const loadHealth = async () => {
    const [status, integrity] = await Promise.all([
      store.status(),
      store.verifyIntegrity(),
    ]);
    setHealth({ integrity, status });
  };

  const rebuild = async () => {
    if (!onRebuild) return;
    setRebuilding(true);
    const started = performance.now();
    try {
      await onRebuild();
      setRebuildMs(performance.now() - started);
      await loadHealth();
    } finally {
      setRebuilding(false);
    }
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const base =
        highlighted < 0
          ? event.key === 'ArrowDown'
            ? -1
            : rows.length
          : highlighted;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight(
        Math.min(Math.max(base + step, 0), Math.max(rows.length - 1, 0))
      );
    } else if (event.key === 'Enter' && rows[Math.max(highlighted, 0)]) {
      event.preventDefault();
      onSelectDoc(rows[Math.max(highlighted, 0)].summary.id);
    } else if (event.key === 'Escape') {
      if (query) search('');
      else event.currentTarget.blur();
    }
  };

  return (
    <div
      className={cn('flex min-h-0 min-w-0 flex-col', className)}
      data-slot="workspace-query-palette"
    >
      <div className="relative border-b border-border p-2">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          aria-activedescendant={
            rows.length && highlighted >= 0
              ? `${listId}-${highlighted}`
              : undefined
          }
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded
          aria-label="Search workspace"
          className="h-9 w-full rounded-md bg-muted/50 ps-8 pe-14 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          data-slot="workspace-query-input"
          onChange={(event) => search(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder={placeholder}
          ref={inputRef}
          role="combobox"
          spellCheck={false}
          value={query}
        />
        <div className="absolute top-1/2 right-4 flex -translate-y-1/2 items-center gap-1">
          {query ? (
            <Button
              aria-label="Clear search"
              onClick={() => {
                search('');
                inputRef.current?.focus();
              }}
              size="icon-xs"
              variant="ghost"
            >
              <XIcon />
            </Button>
          ) : (
            <kbd className="rounded border border-border bg-background px-1.5 font-mono text-[10px] text-muted-foreground">
              ⌘K
            </kbd>
          )}
        </div>
      </div>

      {facets.length > 0 && (
        <div
          aria-label="Filter documents"
          className="flex flex-wrap gap-1.5 border-b border-border px-2 py-2"
          data-slot="workspace-query-facets"
          role="toolbar"
        >
          {[{ id: ALL_FACET, label: 'All' }, ...facets].map((facet) => {
            const active = facet.id === facetId;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  'h-6 shrink-0 rounded-full border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  active
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground'
                )}
                data-state={active ? 'active' : 'inactive'}
                key={facet.id}
                onClick={() => {
                  setFacetId(facet.id);
                  setCursors([]);
                  setHighlight(-1);
                }}
                type="button"
              >
                {facet.label}
              </button>
            );
          })}
        </div>
      )}

      {aggregate && aggregate.groups.length > 0 && (
        <dl
          className="grid grid-cols-3 divide-x divide-border border-b border-border bg-muted/30 text-xs"
          data-slot="workspace-query-aggregates"
        >
          {aggregate.groups.map((group) => {
            const label =
              group.groupKeys.length === 0
                ? 'Total'
                : group.groupKeys
                    .map((value, idx) =>
                      (group.groupingMask & (1 << idx)) !== 0
                        ? 'All'
                        : (group.missingMask & (1 << idx)) !== 0
                          ? '–'
                          : labelOf(value)
                    )
                    .join(' / ');
            return (
              <div className="min-w-0 px-2.5 py-1.5" key={group.key}>
                <dt className="flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      STATUS_TONES[label] ?? 'bg-muted-foreground'
                    )}
                  />
                  <span className="truncate">{label}</span>
                </dt>
                <dd className="flex items-baseline gap-1.5 font-medium tabular-nums">
                  <span>{group.count}</span>
                  {Object.entries(group.metrics).map(([metric, value]) => (
                    <span
                      className="truncate text-muted-foreground"
                      key={metric}
                    >
                      {formatMetric(metric, value)}
                    </span>
                  ))}
                </dd>
              </div>
            );
          })}
        </dl>
      )}

      <div
        aria-label="Workspace documents"
        className="min-h-0 flex-1 overflow-y-auto p-1 outline-none"
        id={listId}
        onMouseLeave={() => setHighlight(-1)}
        role="listbox"
        tabIndex={-1}
      >
        {page && rows.length === 0 && (
          <div className="px-3 py-8 text-center text-sm text-muted-foreground">
            No documents match.
          </div>
        )}
        {rows.map((row, index) => {
          const { summary } = row;
          return (
            <button
              aria-selected={index === highlighted}
              className="group/row flex w-full gap-2.5 rounded-md px-2.5 py-2 text-left outline-none data-[highlighted]:bg-accent data-[state=active]:ring-1 data-[state=active]:ring-primary/40"
              data-highlighted={index === highlighted || undefined}
              data-state={summary.id === activeDocId ? 'active' : 'inactive'}
              id={`${listId}-${index}`}
              key={summary.id}
              onClick={() => onSelectDoc(summary.id)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setHighlight(index)}
              role="option"
              tabIndex={-1}
              type="button"
            >
              <FileTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground group-data-[state=active]/row:text-foreground" />
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {summary.title}
                  </span>
                  {row.score !== undefined && (
                    <span
                      className="ms-auto shrink-0 rounded-full bg-muted px-1.5 font-mono text-[10px] text-muted-foreground tabular-nums"
                      title="BM25 relevance"
                    >
                      {Math.abs(row.score).toFixed(2)}
                    </span>
                  )}
                </span>
                {row.segments && row.segments.length > 0 && (
                  <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {row.segments.map((segment, segmentIndex) =>
                      segment.highlight ? (
                        <mark
                          className="rounded-sm bg-amber-200/80 px-0.5 text-foreground dark:bg-amber-400/25"
                          key={`${segmentIndex}-${segment.text}`}
                        >
                          {segment.text}
                        </mark>
                      ) : (
                        <React.Fragment key={`${segmentIndex}-${segment.text}`}>
                          {segment.text}
                        </React.Fragment>
                      )
                    )}
                  </span>
                )}
                <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  {summary.collection && (
                    <span className="rounded bg-muted px-1.5 py-px font-medium text-foreground/80">
                      {summary.collection}
                    </span>
                  )}
                  {summary.tags.map((tag) => (
                    <span
                      className="rounded px-1 py-px ring-1 ring-border"
                      key={tag}
                    >
                      #{tag}
                    </span>
                  ))}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-2 py-1.5 text-xs text-muted-foreground">
        <nav
          aria-label="Result pages"
          className="flex items-center gap-1"
          data-slot="workspace-query-pagination"
        >
          <Button
            aria-label="Previous page"
            disabled={cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
            size="icon-xs"
            variant="ghost"
          >
            <ChevronLeftIcon />
          </Button>
          <span className="tabular-nums">
            {total === 0
              ? '0 of 0'
              : `${start + 1}–${start + rows.length} of ${total}`}
          </span>
          <Button
            aria-label="Next page"
            disabled={!page?.nextCursor}
            onClick={() => {
              if (page?.nextCursor) setCursors([...cursors, page.nextCursor]);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <ChevronRightIcon />
          </Button>
          <span className="tabular-nums">{`p${cursors.length + 1}`}</span>
        </nav>
        <div className="ms-auto flex items-center gap-1.5">
          {latency !== undefined && (
            <span
              className={cn(
                'rounded-full px-1.5 py-px font-mono text-[10px] tabular-nums',
                latency < 1
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'bg-muted text-muted-foreground'
              )}
              data-slot="workspace-query-latency"
              data-state={latency < 1 ? 'fast' : 'slow'}
              title="SQLite query time"
            >
              {formatMs(latency)}
            </span>
          )}
          {generation !== undefined && (
            <span className="font-mono text-[10px] tabular-nums">
              {`gen #${generation}`}
            </span>
          )}
          {onRebuild && (
            <Button
              aria-label="Rebuild disposable cache"
              data-slot="workspace-query-rebuild-trigger"
              disabled={rebuilding}
              onClick={() => void rebuild()}
              size="icon-xs"
              title={
                rebuildMs !== undefined
                  ? `Rebuild cache (last ${formatMs(rebuildMs)})`
                  : 'Rebuild disposable SQLite cache'
              }
              variant="ghost"
            >
              <RefreshCwIcon className={cn(rebuilding && 'animate-spin')} />
            </Button>
          )}
          <Popover
            onOpenChange={(open) => {
              if (open) void loadHealth();
            }}
          >
            <PopoverTrigger
              aria-label="Cache health"
              render={
                <Button
                  data-slot="workspace-query-health"
                  size="icon-xs"
                  variant="ghost"
                />
              }
            >
              <ShieldCheckIcon />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-3 text-xs">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums">
                <dt className="text-muted-foreground">Cache</dt>
                <dd>{health?.status.state ?? '…'}</dd>
                <dt className="text-muted-foreground">Documents</dt>
                <dd>{health?.status.docCount ?? '…'}</dd>
                <dt className="text-muted-foreground">Records</dt>
                <dd>{health?.status.recordCount ?? '…'}</dd>
                <dt className="text-muted-foreground">FTS5</dt>
                <dd>{health?.status.ftsEnabled ? 'on' : 'off'}</dd>
                <dt className="text-muted-foreground">Integrity</dt>
                <dd
                  className={cn(
                    health?.integrity.ok
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-rose-700 dark:text-rose-300'
                  )}
                  data-state={health?.integrity.ok ? 'ok' : 'failed'}
                >
                  {health
                    ? health.integrity.ok
                      ? 'ok'
                      : (health.integrity.reason ?? 'failed')
                    : '…'}
                </dd>
                <dt className="text-muted-foreground">Schema</dt>
                <dd className="truncate font-mono">
                  {health?.status.schemaFingerprint.slice(0, 12) ?? '…'}
                </dd>
                {rebuildMs !== undefined && (
                  <>
                    <dt className="text-muted-foreground">Last rebuild</dt>
                    <dd>{formatMs(rebuildMs)}</dd>
                  </>
                )}
              </dl>
              {onRebuild && (
                <Button
                  className="mt-3 w-full"
                  data-slot="workspace-query-rebuild"
                  disabled={rebuilding}
                  onClick={() => void rebuild()}
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon className={cn(rebuilding && 'animate-spin')} />
                  Rebuild cache
                </Button>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </div>
  );
}
