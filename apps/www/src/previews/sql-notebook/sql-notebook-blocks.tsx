'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import {
  definePlugin,
  type ElementNode,
  property,
  pluginStoreFacet,
  provide,
  schemaContribution,
} from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  usePluginStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  RecordsChartSvg,
  RecordsDataTable,
} from '@/registry/components/editor/records-static';
import { useIsMobile } from '@/registry/hooks/use-mobile';

import * as eng from './sql-notebook-engine';

export type SqlCellNode = ElementNode & {
  cellId: string;
  collapsed?: boolean;
  sql: string;
  type: 'sqlQueryCell';
};
export const INITIAL_NOTEBOOK_STATE = {
  chartMode: 'bar' as eng.ChartMode,
  ctrl: null as {
    patch: (patch: { chartMode: eng.ChartMode }) => void;
    runCell: (cellId: string, sql: string) => void;
    setFilters: (patch: Partial<eng.NotebookFilters>) => void;
  } | null,
  filters: eng.DEFAULT_NOTEBOOK_FILTERS,
  /** An error the reader has to act on. Progress and success show inline instead. */
  notice: null as string | null,
  preset: 'saas-revenue' as eng.PresetDatasetId | 'custom',
  results: {} as Record<string, eng.SqlQueryResult>,
  status: 'booting' as 'booting' | 'offline' | 'ready',
  summary: eng.EMPTY_SUMMARY,
  table: eng.createPresetTableMeta('saas-revenue'),
  viewMode: 'notebook' as 'markdown' | 'notebook',
};

export type SqlNotebookState = typeof INITIAL_NOTEBOOK_STATE;

export const SqlNotebookPlugin = definePlugin({
  key: 'sqlNotebook',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'sqlNotebook',
        initialState: INITIAL_NOTEBOOK_STATE,
      }),
    ];
  },
});
const QueryCellPlugin = definePlugin({
  key: 'sqlQueryCell',
  build() {
    return [
      schemaContribution(
        {
          element: {
            properties: {
              cellId: property.string({ required: true }),
              collapsed: property.boolean(),
              sql: property.string({ required: true }),
            },
            void: 'block',
          },
        },
        'sqlQueryCell'
      ),
    ];
  },
});

export const BTN_CLS =
  'rounded-md border border-input bg-background px-2 py-0.5 text-xs font-medium hover:bg-muted';
export const CARD_CLS =
  'overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs';
const EMPTY_CLS =
  'flex h-[156px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground';
export const NO_LIGATURES_CLS =
  '[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]';
/** The highlighted mirror and the textarea over it need identical metrics, or the caret drifts. */
const SQL_CODE_CLS = `min-w-0 px-3.5 py-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap [grid-area:1/1] pointer-coarse:text-base pointer-coarse:leading-6 ${NO_LIGATURES_CLS}`;
const SQL_TOKEN_CLS = {
  aggregate: 'text-violet-600 dark:text-violet-400',
  comment: 'text-muted-foreground',
  keyword: 'font-medium text-blue-600 dark:text-blue-400',
  number: 'text-orange-600 dark:text-orange-400',
  param: 'font-medium text-amber-700 dark:text-amber-300',
  string: 'text-emerald-700 dark:text-emerald-400',
};
const SQL_TOKEN_RE =
  /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<string>'(?:''|[^'])*'?)|"(?:""|[^"])*"?|(?<param>\$(?:region|plan|quarter|min_mrr)\b)|\b(?:(?<number>\d+(?:\.\d+)?)|(?<keyword>SELECT|FROM|WHERE|AND|OR|AS|GROUP|BY|ORDER|ASC|DESC|LIMIT|WITH|CASE|WHEN|THEN|ELSE|END|IN|IS|NOT|NULL|DISTINCT)\b|(?<aggregate>[a-z_][a-z0-9_]*)(?=\s*\())/gi;
const MAX_MIN_MRR = 12_000;
const nFmt = (n: number) => n.toLocaleString('en-US');
const cFmt = eng.formatCurrencyCompact;
const signC = (n: number) => `${n >= 0 ? '+' : ''}${cFmt(n)}`;
const CURRENCY_COL_RE =
  /^(?:revenue|mrr|expansion|avg_mrr|price|amount|cost|spend|usd)$/i;
const formatCurrencyWithScale = (n: number, maxAbs: number) => {
  const [a, s] = [Math.abs(n), n < 0 ? '-' : ''];
  if (maxAbs >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (maxAbs >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  if (maxAbs >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}k`;
  return `${s}$${Math.round(a).toLocaleString('en-US')}`;
};

export function SegmentedChoices(p: {
  items: Record<string, string>;
  label: string;
  onPick: (v: string) => void;
  pfx: string;
  val: string;
}) {
  return (
    <div
      aria-label={p.label}
      className="inline-flex w-fit shrink-0 items-center rounded-lg bg-muted/60 p-0.5"
      role="group"
    >
      {Object.entries(p.items).map(([id, text]) => (
        <button
          key={id}
          aria-pressed={p.val === id}
          className={cn(
            'h-6 rounded-md px-2 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            p.val === id
              ? 'bg-background text-foreground shadow-xs dark:bg-input'
              : 'text-muted-foreground hover:text-foreground'
          )}
          data-slot={`${p.pfx}${id.toLowerCase()}`}
          type="button"
          onClick={() => p.onPick(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const FILTER_ROW_CLS = 'flex shrink-0 items-center gap-x-2';

function InsightBlock(props: EditorElementProps) {
  const {
    filters,
    preset,
    results,
    status,
    summary: s,
    table,
  } = usePluginStore(SqlNotebookPlugin, (st: SqlNotebookState) => st);
  const [pRes, sRes] = [results.revenue_by_month, results.segment_breakdown];
  const format = eng.chartFormatOf(table.columns);
  const text = pRes
    ? eng.describeTakeaway(s, pRes, sRes, format, preset, filters)
    : status === 'booting'
      ? 'Booting DuckDB-WASM…'
      : status === 'offline'
        ? 'DuckDB-WASM is offline.'
        : 'Running queries…';
  return (
    <EditorElement {...props} className="mt-1 mb-2">
      <p
        className="text-sm text-muted-foreground select-none"
        contentEditable={false}
        data-slot="sql-takeaway"
      >
        {text}
      </p>
      {props.children}
    </EditorElement>
  );
}

function FilterBarBlock(props: EditorElementProps) {
  const { ctrl, filters, table } = usePluginStore(
    SqlNotebookPlugin,
    (s: SqlNotebookState) => s
  );
  const [moreOpen, setMoreOpen] = React.useState(false);
  const { dimensions, hasMinMrr } = eng.filterControlsOf(table);
  const fill = (filters.minMrr / MAX_MIN_MRR) * 100;
  const primaryDim = dimensions[0];
  const extraDims = dimensions.slice(1);
  const hasMore = extraDims.length > 0 || hasMinMrr;
  const extraActiveCount =
    extraDims.filter((k) => filters[k] !== 'All').length +
    (hasMinMrr && filters.minMrr > 0 ? 1 : 0);
  const renderDim = (k: (typeof dimensions)[number]) => (
    <div key={k} className={FILTER_ROW_CLS}>
      <span className="capitalize">{k}</span>
      <SegmentedChoices
        items={Object.fromEntries(
          ['All', ...(table.distinctFilters[k] ?? [])].map((o) => [o, o])
        )}
        label={k}
        pfx={`filter-${k}-`}
        val={filters[k]}
        onPick={(v) => ctrl?.setFilters({ [k]: v })}
      />
    </div>
  );
  return (
    <EditorElement {...props} className="my-2">
      <div
        className="flex flex-col gap-y-2 rounded-xl border border-border/80 px-3 py-1.5 text-xs text-muted-foreground select-none sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5"
        contentEditable={false}
        data-slot="sql-filter-bar"
      >
        <span className="hidden font-medium text-foreground sm:inline">
          Filters
        </span>
        {primaryDim && (
          <div className="flex items-center justify-between gap-2 sm:contents">
            {renderDim(primaryDim)}
            {hasMore && (
              <button
                aria-expanded={moreOpen}
                className={cn(
                  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-input bg-background px-2 font-medium text-foreground shadow-xs hover:bg-muted sm:hidden',
                  (moreOpen || extraActiveCount > 0) && 'bg-muted/70'
                )}
                data-slot="sql-more-filters"
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
              >
                <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" />
                <span>Filters</span>
                {extraActiveCount > 0 && (
                  <span className="rounded-full bg-foreground px-1.5 text-xs text-background tabular-nums">
                    {extraActiveCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}
        {hasMore && (
          <div
            className={cn(
              moreOpen
                ? 'flex flex-col gap-y-2 border-t border-border/60 pt-2'
                : 'hidden',
              'sm:contents'
            )}
          >
            {extraDims.map(renderDim)}
            {hasMinMrr && (
              <label
                className={cn(FILTER_ROW_CLS, 'sm:ml-auto')}
                data-slot="filter-min-mrr-pill"
              >
                <span className="whitespace-nowrap">Min MRR</span>
                <span className="flex h-7 min-w-0 flex-1 items-center gap-2 sm:flex-none">
                  <input
                    aria-label="Minimum MRR filter"
                    className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-24 sm:flex-none [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-foreground/30 [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-foreground/30 [&::-webkit-slider-thumb]:bg-background [&::-webkit-slider-thumb]:shadow-sm"
                    data-slot="filter-min-mrr-slider"
                    max={MAX_MIN_MRR}
                    min={0}
                    step={250}
                    style={{
                      background: `linear-gradient(to right, var(--foreground) ${fill}%, var(--border) ${fill}%)`,
                    }}
                    type="range"
                    value={filters.minMrr}
                    onChange={(e) =>
                      ctrl?.setFilters({ minMrr: Number(e.target.value) })
                    }
                  />
                  <span
                    className="min-w-[4.5ch] text-right font-mono font-medium text-foreground tabular-nums"
                    data-slot="filter-min-mrr-value"
                  >
                    ${nFmt(filters.minMrr)}
                  </span>
                </span>
              </label>
            )}
          </div>
        )}
        {!dimensions.length && !hasMinMrr && (
          <span>
            Custom schema ({table.columns.map((c) => c.name).join(', ')}). Edit
            the SQL below to filter it.
          </span>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

function ChartHeader(p: { children?: React.ReactNode; title: string }) {
  return (
    <div className="mb-2 flex min-h-7 items-center justify-between gap-2 text-xs">
      <span className="font-medium whitespace-nowrap">{p.title}</span>
      {p.children}
    </div>
  );
}

function ChartBlock(props: EditorElementProps) {
  const {
    chartMode,
    ctrl,
    results,
    status,
    summary: s,
    table,
  } = usePluginStore(SqlNotebookPlugin, (st: SqlNotebookState) => st);
  const isMobile = useIsMobile();
  const [activeIdx, setActiveIdx] = React.useState<number | null>(null);
  const boot = status === 'booting';
  const [pRes, sRes] = [results.revenue_by_month, results.segment_breakdown];
  const format = eng.chartFormatOf(table.columns);
  const primary = eng.toChartData(
    pRes,
    chartMode === 'line' ? 'line' : 'bar',
    false,
    format
  );
  const segments = eng.toChartData(sRes, 'bar', true, format);
  const segmentMax = Math.max(
    1,
    ...segments.rows.map((r) => Math.abs(Number(r[segments.yField]) || 0))
  );
  const emptyText = (none: string) =>
    boot
      ? 'Booting DuckDB-WASM…'
      : status === 'offline'
        ? 'DuckDB-WASM is offline.'
        : none;
  const kpis = [
    [
      'sql-kpi-arr',
      'Annual run-rate',
      cFmt(s.totalArr),
      boot
        ? 'booting DuckDB-WASM'
        : `${cFmt(s.totalMrr)}/mo ${s.latestMonth ? `(${s.latestMonth})` : 'MRR'}`,
    ],
    [
      'sql-kpi-accounts',
      'Active accounts',
      nFmt(s.accounts),
      s.latestMonth ? `in ${s.latestMonth}` : 'matched rows',
    ],
    [
      'sql-kpi-avg-mrr',
      'Average MRR',
      cFmt(s.avgMrr),
      s.latestMonth ? `per account (${s.latestMonth})` : 'per account',
    ],
    [
      'sql-kpi-expansion',
      'Expansion MRR',
      signC(s.expansionMrr),
      s.latestMonth ? `added in ${s.latestMonth}` : 'monthly total',
    ],
  ] as const;
  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(CARD_CLS, 'select-none')}
        contentEditable={false}
        data-slot="sql-notebook-chart-card"
      >
        <div className="grid grid-cols-2 gap-px border-b border-border/60 bg-border/60 sm:grid-cols-4">
          {kpis.map(([slot, label, val, sub]) => (
            <div
              key={slot}
              className="bg-background px-3 py-1.5 text-xs sm:px-3.5 sm:py-2"
              data-slot={slot}
            >
              <div className="font-medium text-muted-foreground">{label}</div>
              <div
                className={cn(
                  'mt-0.5 font-mono text-base font-semibold tabular-nums',
                  slot === 'sql-kpi-expansion' &&
                    'text-emerald-700 dark:text-emerald-300'
                )}
              >
                {boot ? '…' : val}
              </div>
              <div className="truncate text-muted-foreground">{sub}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 divide-y divide-border/60 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
          <div className="px-3 py-2 sm:px-3.5 sm:py-2.5">
            <ChartHeader title="Revenue by month">
              <SegmentedChoices
                items={{ bar: 'Bar', line: 'Line', table: 'Table' }}
                label="Chart type"
                pfx="sql-chart-mode-"
                val={chartMode}
                onPick={(v) => ctrl?.patch({ chartMode: v as eng.ChartMode })}
              />
            </ChartHeader>
            {chartMode === 'table' && pRes && pRes.rows.length > 0 ? (
              (() => {
                const colMax = Object.fromEntries(
                  pRes.columns.map((c) => [
                    c,
                    Math.max(
                      0,
                      ...pRes.rows.map((r) => Math.abs(Number(r[c]) || 0))
                    ),
                  ])
                );
                return (
                  <RecordsDataTable
                    className="h-[156px] overflow-auto [&_td]:py-[3px] [&_td]:text-xs [&_th]:py-[3px] [&_th]:text-xs"
                    table={{
                      caption: 'Revenue by month',
                      footer: null,
                      header: pRes.columns.map(
                        (c) =>
                          c.charAt(0).toUpperCase() +
                          c.slice(1).replaceAll('_', ' ')
                      ),
                      numeric: pRes.columns.map(
                        (c) => typeof pRes.rows[0]?.[c] === 'number'
                      ),
                      rowHeaderCount: 0,
                      rows: pRes.rows.map((row) =>
                        pRes.columns.map((c) => {
                          const v = row[c];
                          if (typeof v !== 'number') return String(v ?? '');
                          if (
                            format === 'currency' &&
                            CURRENCY_COL_RE.test(c)
                          ) {
                            return formatCurrencyWithScale(v, colMax[c] ?? 0);
                          }
                          return nFmt(v);
                        })
                      ),
                    }}
                  />
                );
              })()
            ) : primary.projection.buckets.length ? (
              <div className="overflow-hidden" data-slot="sql-revenue-svg">
                <div className="-mr-4 -ml-3">
                  <RecordsChartSvg
                    activeIndex={activeIdx}
                    className="block h-[126px] w-full sm:h-[156px]"
                    format={format}
                    height={isMobile ? 126 : 156}
                    projection={primary.projection}
                    width={isMobile ? 362 : 604}
                    onSelectIndex={setActiveIdx}
                  />
                </div>
              </div>
            ) : (
              <div className={EMPTY_CLS}>
                {emptyText(
                  pRes?.error
                    ? 'The revenue query did not run.'
                    : 'No rows matched.'
                )}
              </div>
            )}
          </div>
          <div className="px-3 py-2 sm:px-3.5 sm:py-2.5">
            <ChartHeader title="Revenue by segment">
              {s.monthCount > 0 && (
                <span className="text-muted-foreground">
                  {s.monthCount === 1
                    ? '1-month total'
                    : `${s.monthCount}-month total`}
                </span>
              )}
            </ChartHeader>
            {segments.projection.buckets.length ? (
              <div
                className="flex flex-col gap-1.5 py-0.5 sm:h-[156px] sm:justify-between sm:gap-0 sm:py-2.5"
                data-slot="sql-segment-bars"
              >
                {segments.projection.buckets.map((bucket, idx) => {
                  const val = Math.abs(
                    Number(segments.rows[idx]?.[segments.yField]) || 0
                  );
                  const pct = Math.max(2, Math.round((val / segmentMax) * 100));
                  return (
                    <div
                      key={bucket.key}
                      className="grid grid-cols-[72px_minmax(0,1fr)_52px] items-center gap-2.5 text-xs"
                    >
                      <span className="truncate text-muted-foreground">
                        {bucket.label}
                      </span>
                      <div className="h-2.5 overflow-hidden rounded-[3px] bg-muted/60">
                        <div
                          className="h-full rounded-[3px] transition-[width] duration-150"
                          style={{
                            backgroundColor:
                              'var(--records-chart-accent, #3b82f6)',
                            width: `${pct}%`,
                          }}
                        />
                      </div>
                      <span
                        className="text-right font-mono font-medium text-foreground tabular-nums"
                        data-slot="sql-segment-value"
                      >
                        {bucket.display}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className={EMPTY_CLS}>
                {emptyText('No segments matched.')}
              </div>
            )}
          </div>
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export function highlightSql(sql: string) {
  const nodes: React.ReactNode[] = [];
  let end = 0;
  for (const match of sql.matchAll(SQL_TOKEN_RE)) {
    const [kind] =
      Object.entries(match.groups ?? {}).find(([, text]) => text) ?? [];
    if (!kind) continue;
    nodes.push(
      sql.slice(end, match.index),
      <span
        key={match.index}
        className={SQL_TOKEN_CLS[kind as keyof typeof SQL_TOKEN_CLS]}
      >
        {match[0]}
      </span>
    );
    end = match.index + match[0].length;
  }
  return [...nodes, sql.slice(end)];
}

const MD_ATTR_RE = /(\w+)=("[^"]*")|(\b[a-z][A-Za-z0-9]*\b)/g;

function highlightTagLine(line: string, lineKey: number) {
  const m = /^<([A-Z][A-Za-z0-9]*)([\s\S]*?)(\s*\/>)$/.exec(line);
  if (!m) return line;
  const [, tag, body, close] = m;
  const attrs: React.ReactNode[] = [];
  let end = 0;
  for (const am of body.matchAll(MD_ATTR_RE)) {
    attrs.push(body.slice(end, am.index));
    if (am[1] && am[2]) {
      attrs.push(
        <span
          key={`${lineKey}-k-${am.index}`}
          className="text-muted-foreground"
        >
          {am[1]}
        </span>,
        '=',
        <span
          key={`${lineKey}-v-${am.index}`}
          className="text-emerald-700 dark:text-emerald-400"
        >
          {am[2]}
        </span>
      );
    } else {
      attrs.push(
        <span
          key={`${lineKey}-b-${am.index}`}
          className="text-muted-foreground"
        >
          {am[0]}
        </span>
      );
    }
    end = am.index + am[0].length;
  }
  attrs.push(body.slice(end));
  return (
    <>
      <span className="text-muted-foreground">{'<'}</span>
      <span className="font-medium text-blue-600 dark:text-blue-400">
        {tag}
      </span>
      {attrs}
      <span className="text-muted-foreground">{close}</span>
    </>
  );
}

export function highlightNotebookMarkdown(md: string): React.ReactNode[] {
  const lines = md.split('\n');
  const out: React.ReactNode[] = [];
  let inFrontmatter = false;
  let inSql = false;
  let offset = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineKey = offset;
    offset += line.length + 1;
    const nl = i < lines.length - 1 ? '\n' : '';
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      out.push(
        <span key={lineKey} className="text-muted-foreground">
          {line}
          {nl}
        </span>
      );
      continue;
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false;
      out.push(
        <span key={lineKey} className="text-muted-foreground">
          {line}
          {nl}
        </span>
      );
      continue;
    }
    if (line.startsWith('```sql')) {
      inSql = true;
      out.push(
        <span key={lineKey} className="text-muted-foreground">
          {line}
          {nl}
        </span>
      );
      continue;
    }
    if (inSql && line === '```') {
      inSql = false;
      out.push(
        <span key={lineKey} className="text-muted-foreground">
          {line}
          {nl}
        </span>
      );
      continue;
    }
    if (inSql) {
      out.push(
        <React.Fragment key={lineKey}>
          {highlightSql(line)}
          {nl}
        </React.Fragment>
      );
      continue;
    }
    if (line.startsWith('#')) {
      out.push(
        <span key={lineKey} className="font-semibold text-foreground">
          {line}
          {nl}
        </span>
      );
      continue;
    }
    if (line.startsWith('<') && line.endsWith('/>')) {
      out.push(
        <React.Fragment key={lineKey}>
          {highlightTagLine(line, lineKey)}
          {nl}
        </React.Fragment>
      );
      continue;
    }
    out.push(
      <React.Fragment key={lineKey}>
        {line}
        {nl}
      </React.Fragment>
    );
  }
  return out;
}

function QueryCellBlock(props: EditorElementProps<typeof QueryCellPlugin>) {
  const { ctrl, results } = usePluginStore(
    SqlNotebookPlugin,
    (s: SqlNotebookState) => s
  );
  const { cellId, collapsed, sql } = props.element as SqlCellNode;
  const res = results[cellId];
  const [draft, setDraft] = React.useState<[string, string] | null>(null);
  const [open, setOpen] = React.useState(!collapsed);
  const draftSql = draft && draft[0] === sql ? draft[1] : sql;
  const err = res?.error;
  const run = () => ctrl?.runCell(cellId, draftSql);
  const stCls = err
    ? 'rounded-full bg-rose-500/15 px-2 py-0.5 font-medium text-rose-700 dark:text-rose-300'
    : 'font-mono text-muted-foreground tabular-nums';
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const runCls =
    draftSql.trim() !== sql.trim()
      ? `${BTN_CLS} border-blue-600 bg-blue-600 text-white hover:bg-blue-700`
      : BTN_CLS;
  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(CARD_CLS, err && 'border-rose-500/50 bg-rose-500/5')}
        contentEditable={false}
        data-slot={`sql-cell-${cellId}`}
      >
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-2 gap-y-1 bg-muted/35 px-3 py-1.5 text-xs select-none',
            open && 'border-b border-border/60'
          )}
        >
          <button
            aria-expanded={open}
            className="order-1 inline-flex items-center gap-1.5 font-medium"
            type="button"
            onClick={() => setOpen((p) => !p)}
          >
            <Chevron className="size-4 text-muted-foreground" />
            <span className="rounded bg-blue-500/12 px-1.5 py-0.5 font-mono font-semibold text-blue-700 dark:text-blue-300">
              SQL
            </span>
            <span className="font-mono">{cellId}</span>
          </button>
          <span
            className={cn(
              stCls,
              'order-3 w-full sm:order-2 sm:ml-auto sm:w-auto'
            )}
            data-slot={err ? `sql-cell-policy-blocked-${cellId}` : undefined}
            suppressHydrationWarning
          >
            {err ? (
              'Blocked'
            ) : res ? (
              <>
                <span
                  data-slot={
                    cellId === 'revenue_by_month'
                      ? 'sql-query-latency'
                      : undefined
                  }
                >
                  {res.elapsedMs.toFixed(1)} ms
                </span>
                {` · ${res.rows.length} rows · ${nFmt(res.scannedRows)} scanned`}
              </>
            ) : (
              'ready'
            )}
          </span>
          <button
            className={cn(runCls, 'order-2 ml-auto sm:order-3 sm:ml-0')}
            data-slot={`sql-cell-run-${cellId}`}
            type="button"
            onClick={run}
          >
            ▶ Run
          </button>
        </div>
        {open && (
          <>
            <div className="relative grid grid-cols-1 focus-within:bg-muted/25">
              <pre aria-hidden="true" className={SQL_CODE_CLS}>
                {highlightSql(draftSql)}
                {'\n'}
              </pre>
              <textarea
                aria-label={`SQL query for ${cellId}`}
                className={cn(
                  SQL_CODE_CLS,
                  'resize-none overflow-hidden bg-transparent text-transparent caret-foreground outline-none'
                )}
                data-slot={`sql-cell-input-${cellId}`}
                rows={1}
                spellCheck={false}
                value={draftSql}
                onChange={(e) => setDraft([sql, e.target.value])}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    run();
                  }
                }}
              />
            </div>
            {err && (
              <div
                className="border-t border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200"
                data-slot={`sql-cell-error-${cellId}`}
                role="alert"
              >
                {err}
              </div>
            )}
          </>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

const voidBlock = (
  id: string,
  component: React.ComponentType<EditorElementProps>
) => [
  definePlugin({
    key: id,
    build: () => [schemaContribution({ element: { void: 'block' } }, id)],
  }),
  nodeView({
    component,
    hydrate: 'eager',
    type: definePlugin({
      key: id,
      build: () => [schemaContribution({ element: { void: 'block' } }, id)],
    }).key,
  }),
];

export const SqlNotebookKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  SqlNotebookPlugin,
  voidBlock('sqlInsight', InsightBlock),
  voidBlock('sqlFilterBar', FilterBarBlock),
  voidBlock('sqlChart', ChartBlock),
  QueryCellPlugin,
  nodeView({
    component: QueryCellBlock,
    hydrate: 'eager',
    type: QueryCellPlugin.key,
  }),
] as const;

const [C0, C1] = eng.DEFAULT_SQL_CELLS;
const PROSE = eng.notebookProse(
  'saas-revenue',
  INITIAL_NOTEBOOK_STATE.table.fileName
);
const blk = (type: string, text = '', extra?: Record<string, unknown>) => ({
  children: [{ text }],
  type,
  ...extra,
});
export const INITIAL_NOTEBOOK_DOC = [
  blk('heading', PROSE.title, { level: 1 }),
  blk('sqlInsight'),
  blk('sqlFilterBar'),
  blk('sqlChart'),
  blk('sqlQueryCell', '', { cellId: C0.id, collapsed: false, sql: C0.sql }),
  blk('sqlQueryCell', '', { cellId: C1.id, collapsed: true, sql: C1.sql }),
  blk('paragraph', PROSE.note),
];
