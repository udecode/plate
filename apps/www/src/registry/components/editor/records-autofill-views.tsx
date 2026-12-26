'use client';

import {
  Grid2X2,
  ListIcon,
  MapPinIcon,
  PlusIcon,
  RefreshCwIcon,
  Search,
  TableIcon,
} from 'lucide-react';
import {
  allocateAutoId,
  type AutofillColumnSpec,
  type AutofillProvider,
  classifyAutofillRowState,
  type ConditionalColorToken,
  createLocalPreviewAutofillProvider,
  type DataSourceCellValue,
  type DataSourceDefinition,
  formatCellDisplay,
  type LinkedViewType,
  type MapPinProjection,
  resolveLinkedView,
  runAutofillColumn,
} from 'platejs/database/records';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  BaseLinkedViewPlugin,
  parseLinkedViewSpecJson,
} from './records-autofill-views-plugin';
import { LinkedViewMapSvgStatic } from './records-autofill-views-static';

const LINKED_CURRENCY_RE =
  /\(\$\)|\b(?:arr|mrr|usd|price|budget|amount|revenue|cost)\b/iu;
const LINKED_CURRENCY_FORMAT = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  style: 'currency',
});
const LINKED_NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});

function formatLinkedNumeric(value: number, label: string): string {
  return LINKED_CURRENCY_RE.test(label)
    ? LINKED_CURRENCY_FORMAT.format(value)
    : LINKED_NUMBER_FORMAT.format(value);
}

function formatLinkedKpiValue(formattedValue: string, title: string): string {
  const num = Number(formattedValue.replaceAll(',', ''));
  if (!Number.isFinite(num)) return formattedValue;
  return formatLinkedNumeric(num, title);
}

function getLinkedStageTone(value: string): string {
  const lower = value.trim().toLowerCase();
  if (/^(?:closed won|done|won|approved|completed)$/u.test(lower)) {
    return 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200';
  }
  if (/^(?:at risk|blocked|declined|overdue)$/u.test(lower)) {
    return 'bg-rose-500/15 text-rose-800 dark:text-rose-200';
  }
  if (/^(?:negotiation|in progress|proposal|active)$/u.test(lower)) {
    return 'bg-sky-500/15 text-sky-800 dark:text-sky-200';
  }
  return 'bg-muted text-muted-foreground';
}

export const LinkedViewPlugin = BaseLinkedViewPlugin;

const EMPTY_DATA_SOURCES: readonly DataSourceDefinition[] = [];

export type DataSourcesContextValue = Readonly<{
  onAddRow?: (sourceId: string) => void;
  onCellChange?: (
    sourceId: string,
    rowId: string,
    columnId: string,
    value: DataSourceCellValue
  ) => void;
  onRunAutofill?: (
    sourceId: string,
    column: AutofillColumnSpec
  ) => Promise<void>;
  provider?: AutofillProvider;
  runningColumnKey?: string | null;
  sources: readonly DataSourceDefinition[];
}>;

const DataSourcesContext = React.createContext<DataSourcesContextValue | null>(
  null
);

export function DataSourcesProvider({
  children,
  onSourcesChange,
  provider,
  sources,
}: {
  children: React.ReactNode;
  onSourcesChange?: (next: readonly DataSourceDefinition[]) => void;
  provider?: AutofillProvider;
  sources: readonly DataSourceDefinition[];
}) {
  const [runningColumnKey, setRunningColumnKey] = React.useState<string | null>(
    null
  );
  const activeProvider = React.useMemo(
    () => provider ?? createLocalPreviewAutofillProvider(),
    [provider]
  );

  const onAddRow = React.useCallback(
    (sourceId: string) => {
      if (!onSourcesChange) return;
      const next = sources.map((source) => {
        if (source.id !== sourceId) return source;
        const cells: Record<string, DataSourceCellValue> = {};
        const nextSequenceStates: Record<string, { nextNumber: number }> = {
          ...source.sequenceStates,
        };
        for (const col of source.columns) {
          if (col.kind === 'auto-id' && col.autoId) {
            const existing = source.rows.map((r) => r.cells[col.id]);
            const alloc = allocateAutoId(
              col.autoId,
              nextSequenceStates[col.id],
              existing
            );
            cells[col.id] = alloc.id;
            nextSequenceStates[col.id] = alloc.nextState;
          } else if (col.kind === 'select' && col.options?.[0]) {
            cells[col.id] = col.options[0];
          } else if (col.kind === 'number') {
            cells[col.id] = 45_000;
          } else if (col.kind === 'place') {
            cells[col.id] = {
              country: 'US',
              kind: 'place',
              label: 'Austin, TX',
              lat: 30.2672,
              lng: -97.7431,
              region: 'North America',
            };
          } else if (col.kind === 'text') {
            cells[col.id] =
              col.id === 'title' || col.id === 'account'
                ? `New ${source.name.slice(0, -1)} item`
                : 'Enterprise expansion launch ready for review';
          } else if (col.kind === 'date') {
            cells[col.id] = '2026-12-04';
          }
        }
        const rowId = `row-${Date.now()}-${source.rows.length + 1}`;
        return {
          ...source,
          rows: [...source.rows, { cells, id: rowId }],
          sequenceStates: nextSequenceStates,
        };
      });
      onSourcesChange(next);
    },
    [onSourcesChange, sources]
  );

  const onCellChange = React.useCallback(
    (
      sourceId: string,
      rowId: string,
      columnId: string,
      value: DataSourceCellValue
    ) => {
      if (!onSourcesChange) return;
      onSourcesChange(
        sources.map((source) => {
          if (source.id !== sourceId) return source;
          return {
            ...source,
            rows: source.rows.map((row) =>
              row.id === rowId
                ? {
                    ...row,
                    cells: {
                      ...row.cells,
                      [columnId]: value,
                    },
                  }
                : row
            ),
          };
        })
      );
    },
    [onSourcesChange, sources]
  );

  const onRunAutofill = React.useCallback(
    async (sourceId: string, column: AutofillColumnSpec) => {
      if (!onSourcesChange) return;
      const source = sources.find((s) => s.id === sourceId);
      if (!source) return;
      const key = `${sourceId}:${column.id}`;
      setRunningColumnKey(key);
      try {
        const result = await runAutofillColumn(source, column, activeProvider, {
          onlyStale: true,
        });
        if (!result.ok || result.patches.length === 0) return;
        const patchByRow = new Map(result.patches.map((p) => [p.rowId, p]));
        const updatedAt = new Date().toISOString();
        onSourcesChange(
          sources.map((src) => {
            if (src.id !== sourceId) return src;
            return {
              ...src,
              rows: src.rows.map((row) => {
                const patch = patchByRow.get(row.id);
                if (!patch) return row;
                return {
                  ...row,
                  autofillMeta: {
                    ...row.autofillMeta,
                    [column.id]: {
                      configRevision: patch.configRevision,
                      inputHash: patch.inputHash,
                      ...(patch.model ? { model: patch.model } : {}),
                      updatedAt,
                    },
                  },
                  cells: {
                    ...row.cells,
                    [column.id]: patch.value,
                  },
                };
              }),
            };
          })
        );
      } finally {
        setRunningColumnKey(null);
      }
    },
    [activeProvider, onSourcesChange, sources]
  );

  const value = React.useMemo<DataSourcesContextValue>(
    () => ({
      onAddRow,
      onCellChange,
      onRunAutofill,
      provider: activeProvider,
      runningColumnKey,
      sources,
    }),
    [
      activeProvider,
      onAddRow,
      onCellChange,
      onRunAutofill,
      runningColumnKey,
      sources,
    ]
  );

  return (
    <DataSourcesContext.Provider value={value}>
      {children}
    </DataSourcesContext.Provider>
  );
}

const ROW_TINT: Record<ConditionalColorToken, string> = {
  amber: 'bg-amber-500/10',
  blue: 'bg-blue-500/10',
  gray: 'bg-muted/50',
  green: 'bg-emerald-500/10',
  pink: 'bg-pink-500/10',
  purple: 'bg-purple-500/10',
  red: 'bg-red-500/10',
};

const ROW_TINT_SOLID: Record<ConditionalColorToken, string> = {
  amber:
    'bg-[color-mix(in_oklab,var(--color-amber-500)_10%,var(--color-background))]',
  blue: 'bg-[color-mix(in_oklab,var(--color-blue-500)_10%,var(--color-background))]',
  gray: 'bg-[color-mix(in_oklab,var(--color-muted)_50%,var(--color-background))]',
  green:
    'bg-[color-mix(in_oklab,var(--color-emerald-500)_10%,var(--color-background))]',
  pink: 'bg-[color-mix(in_oklab,var(--color-pink-500)_10%,var(--color-background))]',
  purple:
    'bg-[color-mix(in_oklab,var(--color-purple-500)_10%,var(--color-background))]',
  red: 'bg-[color-mix(in_oklab,var(--color-red-500)_10%,var(--color-background))]',
};

const CELL_BADGE: Record<ConditionalColorToken, string> = {
  amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-200',
  blue: 'bg-blue-500/15 text-blue-800 dark:text-blue-200',
  gray: 'bg-muted text-muted-foreground',
  green: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  pink: 'bg-pink-500/15 text-pink-800 dark:text-pink-200',
  purple: 'bg-purple-500/15 text-purple-800 dark:text-purple-200',
  red: 'bg-red-500/15 text-red-800 dark:text-red-200',
};

const COL_SPAN_CLASS: Record<3 | 4 | 6 | 8 | 12, string> = {
  3: 'col-span-12 sm:col-span-6 lg:col-span-3',
  4: 'col-span-12 sm:col-span-6 lg:col-span-4',
  6: 'col-span-12 lg:col-span-6',
  8: 'col-span-12 lg:col-span-8',
  12: 'col-span-12',
};

function ViewIcon({ type }: { type: LinkedViewType }) {
  if (type === 'dashboard') return <Grid2X2 className="size-3.5" />;
  if (type === 'feed') return <ListIcon className="size-3.5" />;
  if (type === 'map') return <MapPinIcon className="size-3.5" />;
  return <TableIcon className="size-3.5" />;
}

export function LinkedViewElement(
  props: EditorElementProps<typeof LinkedViewPlugin>
) {
  const ctx = React.useContext(DataSourcesContext);
  const spec = React.useMemo(
    () => parseLinkedViewSpecJson(props.element.spec ?? ''),
    [props.element.spec]
  );

  const [activeTabId, setActiveTabId] = React.useState<string | undefined>(
    spec?.activeTabId ?? spec?.tabs[0]?.id
  );
  const [search, setSearch] = React.useState('');
  const [selectedPin, setSelectedPin] = React.useState<MapPinProjection | null>(
    null
  );
  const tableScrollRef = React.useRef<HTMLDivElement | null>(null);
  const [showTableLeftFade, setShowTableLeftFade] = React.useState(false);
  const [showTableRightFade, setShowTableRightFade] = React.useState(false);

  const syncTableRightFade = React.useCallback(() => {
    const el = tableScrollRef.current;
    if (!el) {
      setShowTableLeftFade(false);
      setShowTableRightFade(false);
      return;
    }
    setShowTableLeftFade(el.scrollLeft > 4);
    setShowTableRightFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);

  React.useEffect(() => {
    syncTableRightFade();
    const el = tableScrollRef.current;
    if (!el) return undefined;
    return observeResize(el, syncTableRightFade);
  }, [activeTabId, syncTableRightFade]);

  const handleRunAutofill = React.useCallback(
    async (sourceId: string, column: AutofillColumnSpec) => {
      await ctx?.onRunAutofill?.(sourceId, column);
      requestAnimationFrame(() => {
        const container = tableScrollRef.current;
        if (!container || container.scrollWidth <= container.clientWidth) {
          syncTableRightFade();
          return;
        }
        const th = container.querySelector<HTMLElement>(
          `th[data-column-id="${CSS.escape(column.id)}"]`
        );
        if (!th) return;
        const maxScrollLeft = Math.max(
          0,
          container.scrollWidth - container.clientWidth
        );
        const stickyWidth =
          container.querySelector<HTMLElement>('th[data-sticky-col="true"]')
            ?.offsetWidth ?? 0;
        const targetLeft = Math.min(
          maxScrollLeft,
          Math.max(0, th.offsetLeft - stickyWidth)
        );
        const reducedMotion =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        container.scrollTo({
          behavior: reducedMotion ? 'auto' : 'smooth',
          left: targetLeft,
        });
        syncTableRightFade();
      });
    },
    [ctx, syncTableRightFade]
  );

  const sources = ctx?.sources ?? EMPTY_DATA_SOURCES;
  const resolved = React.useMemo(
    () =>
      spec ? resolveLinkedView(sources, spec, { activeTabId, search }) : null,
    [activeTabId, search, sources, spec]
  );

  const autofillButtons = React.useMemo(() => {
    if (!resolved) return [];
    const sourceById = new Map(sources.map((s) => [s.id, s]));
    const list: Array<{
      column: AutofillColumnSpec;
      sourceId: string;
      staleCount: number;
    }> = [];
    for (const srcMeta of resolved.sourcesUsed) {
      const src = sourceById.get(srcMeta.id);
      if (!src) continue;
      for (const col of src.columns) {
        if (col.kind !== 'ai-autofill' || !col.autofill) continue;
        let staleCount = 0;
        for (const row of src.rows) {
          const st = classifyAutofillRowState(
            col.autofill,
            row.cells,
            row.autofillMeta?.[col.id]
          );
          if (st !== 'fresh' && !row.locked) staleCount += 1;
        }
        list.push({ column: col.autofill, sourceId: src.id, staleCount });
      }
    }
    return list;
  }, [resolved, sources]);

  if (!spec || !resolved) {
    return (
      <EditorElement {...props}>
        <div
          className="my-3 rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground"
          contentEditable={false}
          data-slot="linked-view-element"
        >
          Invalid linked view block
        </div>
        {props.children}
      </EditorElement>
    );
  }

  const primarySourceId = resolved.sourcesUsed[0]?.id;
  const firstStaleIdx = autofillButtons.findIndex((btn) => btn.staleCount > 0);

  return (
    <EditorElement {...props}>
      <section
        aria-label={spec.title}
        className="my-4 overflow-hidden rounded-lg border border-border bg-background text-sm shadow-xs"
        contentEditable={false}
        data-slot="linked-view-element"
        data-view-id={spec.id}
        data-view-type={resolved.activeTab.viewType}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">{spec.title}</span>
            {spec.tabs.length > 1 ? (
              <div
                aria-label="Linked view tabs"
                className="flex flex-wrap items-center gap-1"
                role="tablist"
              >
                {spec.tabs.map((tab) => {
                  const isSelected = tab.id === resolved.activeTab.id;
                  return (
                    <button
                      aria-selected={isSelected}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                        isSelected
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                      data-state={isSelected ? 'active' : 'inactive'}
                      data-tab-id={tab.id}
                      key={tab.id}
                      role="tab"
                      type="button"
                      onClick={() => {
                        setActiveTabId(tab.id);
                        setSelectedPin(null);
                      }}
                    >
                      <ViewIcon type={tab.viewType} />
                      {tab.name}
                    </button>
                  );
                })}
              </div>
            ) : (
              spec.tabs[0] && (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <ViewIcon type={spec.tabs[0].viewType} />
                  {spec.tabs[0].name}
                </span>
              )
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {resolved.activeTab.viewType !== 'dashboard' && (
              <label className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
                <input
                  aria-label={`Filter ${spec.title}`}
                  className="h-7 w-36 rounded-md border border-border bg-background pr-2 pl-7 text-xs text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none"
                  placeholder="Filter rows..."
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            )}

            {resolved.activeTab.viewType !== 'dashboard' &&
              autofillButtons.map(({ column, sourceId, staleCount }, idx) => {
                const btnKey = `${sourceId}:${column.id}`;
                const isRunning = ctx?.runningColumnKey === btnKey;
                const isPrimary = staleCount > 0 && idx === firstStaleIdx;
                return (
                  <Button
                    className="h-7 gap-1 px-2 text-xs"
                    data-autofill-column={column.id}
                    data-stale-count={staleCount}
                    disabled={isRunning || staleCount === 0}
                    key={btnKey}
                    size="sm"
                    type="button"
                    variant={isPrimary ? 'default' : 'outline'}
                    onClick={() => void handleRunAutofill(sourceId, column)}
                  >
                    {isRunning ? (
                      <RefreshCwIcon className="size-3 animate-spin" />
                    ) : (
                      <PlateAiIcon className="size-3" />
                    )}
                    {column.name}
                    {staleCount > 0 ? ` (${staleCount})` : ' · Fresh'}
                  </Button>
                );
              })}

            {primarySourceId &&
              ctx?.onAddRow &&
              resolved.activeTab.viewType !== 'dashboard' && (
                <Button
                  className="h-7 gap-1 px-2 text-xs"
                  data-action="add-row"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => ctx.onAddRow?.(primarySourceId)}
                >
                  <PlusIcon className="size-3" />
                  New row
                </Button>
              )}
          </div>
        </div>

        <div className="p-3">
          {resolved.activeTab.viewType === 'dashboard' && resolved.dashboard ? (
            <div
              className="grid grid-cols-12 gap-3"
              data-slot="linked-view-dashboard"
            >
              {resolved.dashboard.widgets.map((widget) => (
                <div
                  className={`${COL_SPAN_CLASS[widget.colSpan]} rounded-md border border-border bg-card p-3`}
                  data-widget-id={widget.id}
                  data-widget-kind={widget.kind}
                  key={widget.id}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {widget.title}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                      {widget.sourceName}
                    </span>
                  </div>

                  {widget.kind === 'kpi' && (
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                        {formatLinkedKpiValue(
                          widget.formattedValue,
                          widget.title
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {widget.agg} · {widget.count} rows
                      </span>
                    </div>
                  )}

                  {widget.kind === 'bar_chart' && (
                    <div className="mt-2.5 space-y-1.5">
                      {widget.buckets.map((bucket) => (
                        <div
                          className="flex items-center gap-2 text-xs"
                          key={bucket.key}
                        >
                          <span className="w-24 truncate text-muted-foreground">
                            {bucket.label}
                          </span>
                          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary transition-colors"
                              style={{
                                width: `${widget.maxValue > 0 ? Math.max(4, Math.round((Math.abs(bucket.value) / widget.maxValue) * 100)) : 0}%`,
                              }}
                            />
                          </div>
                          <span className="w-20 text-right font-medium text-foreground tabular-nums">
                            {formatLinkedNumeric(bucket.value, widget.title)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {widget.kind === 'feed' && (
                    <div className="mt-2 space-y-2">
                      {widget.items.map((item) => (
                        <div
                          className={`rounded border border-border/70 p-2 text-xs ${item.color.rowColor ? ROW_TINT[item.color.rowColor] : ''}`}
                          key={item.rowKey}
                        >
                          <div className="font-medium text-foreground">
                            {item.title}
                          </div>
                          {item.excerpt && (
                            <p className="mt-0.5 text-muted-foreground">
                              {item.excerpt}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {widget.kind === 'map' && (
                    <div className="mt-2">
                      <LinkedViewMapSvgStatic
                        map={widget.map}
                        title={widget.title}
                      />
                    </div>
                  )}

                  {widget.kind === 'table' && (
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-muted-foreground">
                            {widget.columns.map((colId) => (
                              <th className="px-2 py-1 font-medium" key={colId}>
                                {colId}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {widget.rows.map((row) => (
                            <tr
                              className={`border-b border-border/50 last:border-b-0 ${row.color.rowColor ? ROW_TINT[row.color.rowColor] : ''}`}
                              key={row.rowKey}
                            >
                              {widget.columns.map((colId) => (
                                <td className="px-2 py-1" key={colId}>
                                  {formatCellDisplay(row.cells[colId])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : resolved.activeTab.viewType === 'feed' && resolved.feed ? (
            <div className="space-y-2.5" data-slot="linked-view-feed">
              {resolved.feed.map((item) => (
                <article
                  className={`rounded-md border border-border p-3 ${item.color.rowColor ? ROW_TINT[item.color.rowColor] : 'bg-card'}`}
                  key={item.rowKey}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {item.sourceName}
                      </span>
                      <h4 className="font-medium text-foreground">
                        {item.title}
                      </h4>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {item.status && (
                        <span className="rounded bg-secondary px-1.5 py-0.5 text-secondary-foreground">
                          {item.status}
                        </span>
                      )}
                      {item.timestamp && <span>{item.timestamp}</span>}
                    </div>
                  </div>
                  {item.excerpt && (
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      {item.excerpt}
                    </p>
                  )}
                  {(item.author || item.tags.length > 0) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      {item.author && <span>By {item.author}</span>}
                      {item.tags.map((tag) => (
                        <span
                          className="rounded-full border border-border px-2 py-0.5"
                          key={tag}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          ) : resolved.activeTab.viewType === 'map' && resolved.map ? (
            <div className="space-y-2.5" data-slot="linked-view-map">
              <LinkedViewMapSvgStatic map={resolved.map} title={spec.title} />
              <div className="flex flex-wrap items-center gap-1.5">
                {resolved.map.pins.map((pin) => (
                  <button
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                      selectedPin?.rowKey === pin.rowKey
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                    key={pin.rowKey}
                    type="button"
                    onClick={() => setSelectedPin(pin)}
                  >
                    <MapPinIcon className="size-3" />
                    {pin.label}
                  </button>
                ))}
              </div>
              {selectedPin && (
                <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-foreground">
                  <strong>{selectedPin.label}</strong> ({selectedPin.sourceName}
                  ) · {selectedPin.lat.toFixed(3)}, {selectedPin.lng.toFixed(3)}
                </div>
              )}
              {resolved.map.unmappedRowKeys.length > 0 && (
                <div className="text-xs text-muted-foreground">
                  {resolved.map.unmappedRowKeys.length} row(s) missing
                  coordinates
                </div>
              )}
            </div>
          ) : (
            <div className="relative">
              <div
                ref={tableScrollRef}
                className="overflow-x-auto"
                data-slot="linked-view-table"
                onScroll={syncTableRightFade}
              >
                <table className="w-full min-w-[52rem] table-fixed border-collapse text-left text-xs">
                  <colgroup>
                    {resolved.sourcesUsed.length > 1 && (
                      <col className="w-28" />
                    )}
                    {resolved.columns.map((col) => {
                      const widthClass =
                        col.kind === 'auto-id'
                          ? 'w-[84px]'
                          : col.kind === 'select'
                            ? 'w-[100px]'
                            : col.kind === 'number'
                              ? 'w-[84px]'
                              : col.kind === 'ai-autofill'
                                ? 'w-[168px]'
                                : col.id === 'notes'
                                  ? 'w-[216px]'
                                  : 'w-[134px]';
                      return <col className={widthClass} key={col.id} />;
                    })}
                  </colgroup>
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      {resolved.sourcesUsed.length > 1 && (
                        <th className="px-2 py-1.5 align-middle font-medium">
                          <span className="flex h-4 items-center leading-4">
                            Source
                          </span>
                        </th>
                      )}
                      {resolved.columns.map((col) => (
                        <th
                          className={`px-2 py-1.5 align-middle font-medium whitespace-nowrap ${
                            col.kind === 'number' ? 'text-right' : ''
                          } ${
                            col.kind === 'auto-id'
                              ? `sticky left-0 z-10 bg-background ${showTableLeftFade ? 'border-r border-border/60' : ''}`
                              : ''
                          }`}
                          data-column-id={col.id}
                          data-sticky-col={
                            col.kind === 'auto-id' ? 'true' : undefined
                          }
                          key={col.id}
                        >
                          <span
                            className={`flex h-4 items-center gap-1 leading-4 ${col.kind === 'number' ? 'justify-end' : ''}`}
                          >
                            {col.kind === 'ai-autofill' && (
                              <PlateAiIcon className="size-3 shrink-0 text-foreground" />
                            )}
                            {col.name}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {resolved.rows.map((row) => (
                      <tr
                        className={`border-b border-border/60 last:border-b-0 ${row.color.rowColor ? ROW_TINT_SOLID[row.color.rowColor] : ''}`}
                        data-row-color={row.color.rowColor ?? undefined}
                        data-row-id={row.rowId}
                        key={row.rowKey}
                      >
                        {resolved.sourcesUsed.length > 1 && (
                          <td className="px-2 py-2 align-top leading-5">
                            <span className="inline-flex h-5 items-center rounded bg-muted px-1.5 text-[11px] text-muted-foreground">
                              {row.sourceName}
                            </span>
                          </td>
                        )}
                        {resolved.columns.map((col) => {
                          const rawVal = row.cells[col.id];
                          const display =
                            typeof rawVal === 'number'
                              ? formatLinkedNumeric(rawVal, col.name)
                              : formatCellDisplay(rawVal);
                          const cellColor = row.color.cellColors[col.id];
                          const autofillState =
                            col.kind === 'ai-autofill' && col.autofill
                              ? classifyAutofillRowState(
                                  col.autofill,
                                  row.cells,
                                  row.autofillMeta?.[col.id]
                                )
                              : null;

                          if (col.kind === 'auto-id') {
                            return (
                              <td
                                className={`sticky left-0 z-10 px-2 py-2 align-top font-mono text-[11px] leading-5 ${
                                  row.color.rowColor
                                    ? ROW_TINT_SOLID[row.color.rowColor]
                                    : 'bg-background'
                                } ${showTableLeftFade ? 'border-r border-border/60' : ''}`}
                                key={col.id}
                              >
                                <span className="inline-flex h-5 items-center rounded border border-border bg-muted/50 px-1.5 whitespace-nowrap">
                                  {display}
                                </span>
                              </td>
                            );
                          }

                          if (col.kind === 'ai-autofill') {
                            return (
                              <td
                                className="px-2 py-2 align-top leading-5"
                                data-autofill-state={autofillState ?? undefined}
                                key={col.id}
                              >
                                <div className="flex items-start justify-between gap-1.5">
                                  <span className="text-foreground">
                                    {display || (
                                      <span className="text-muted-foreground/60">
                                        —
                                      </span>
                                    )}
                                  </span>
                                  {autofillState === 'stale' && (
                                    <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
                                      stale
                                    </span>
                                  )}
                                </div>
                              </td>
                            );
                          }

                          if (
                            col.kind === 'text' &&
                            ctx?.onCellChange &&
                            !row.locked &&
                            col.id === 'notes'
                          ) {
                            return (
                              <td
                                className="px-2 py-2 align-top leading-5"
                                key={col.id}
                              >
                                <textarea
                                  aria-label={`${col.name} for ${row.rowId}`}
                                  className="-mx-1 block [field-sizing:content] w-[calc(100%+0.5rem)] resize-none overflow-hidden rounded border-0 bg-transparent px-1 py-0 text-xs leading-5 text-foreground ring-1 ring-transparent ring-inset hover:ring-border focus:bg-background focus:ring-ring focus:outline-none"
                                  rows={1}
                                  value={display}
                                  onChange={(e) =>
                                    ctx.onCellChange?.(
                                      row.sourceId,
                                      row.rowId,
                                      col.id,
                                      e.target.value
                                    )
                                  }
                                />
                              </td>
                            );
                          }

                          if (col.kind === 'select' && display) {
                            return (
                              <td
                                className="px-2 py-2 align-top leading-5 whitespace-nowrap"
                                key={col.id}
                              >
                                <span
                                  className={`inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap ${cellColor ? CELL_BADGE[cellColor] : getLinkedStageTone(display)}`}
                                >
                                  {display}
                                </span>
                              </td>
                            );
                          }

                          return (
                            <td
                              className={`px-2 py-2 align-top leading-5 whitespace-nowrap ${col.kind === 'number' ? 'text-right tabular-nums' : 'truncate'}`}
                              key={col.id}
                            >
                              {cellColor ? (
                                <span
                                  className={`inline-flex h-5 items-center rounded px-1.5 font-medium whitespace-nowrap ${col.kind === 'number' ? '-mr-1.5' : ''} ${CELL_BADGE[cellColor]}`}
                                >
                                  {display}
                                </span>
                              ) : (
                                display
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {showTableRightFade && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-background via-background/85 to-transparent"
                />
              )}
            </div>
          )}
        </div>
      </section>
      {props.children}
    </EditorElement>
  );
}

export const LinkedViewKit = [
  LinkedViewPlugin,
  nodeView({
    component: LinkedViewElement,
    hydrate: 'eager',
    type: LinkedViewPlugin.key,
  }),
];
