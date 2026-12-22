'use client';

import { cn } from 'cn';
import { definePlugin, type ElementNode, property } from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { chartProjectionToTable } from '@/registry/components/editor/records-plugin';
import {
  RecordsChartSvg,
  RecordsDataTable,
} from '@/registry/components/editor/records-static';

import * as eng from './sql-notebook-engine';

export type SqlCellNode = ElementNode & {
  cellId: string;
  collapsed?: boolean;
  sql: string;
  type: 'sqlQueryCell';
};
export const INITIAL_NOTEBOOK_STATE = {
  ctrl: null as {
    runCell: (cellId: string, sql: string) => void;
    setFilters: (patch: Partial<eng.NotebookFilters>) => void;
  } | null,
  filters: eng.DEFAULT_NOTEBOOK_FILTERS,
  notice: null as [boolean, string] | null,
  preset: 'saas-revenue' as eng.PresetDatasetId | 'custom',
  results: {} as Record<string, eng.SqlQueryResult>,
  status: 'booting' as 'booting' | 'offline' | 'ready',
  summary: eng.EMPTY_SUMMARY,
  table: eng.createPresetTableMeta('saas-revenue'),
  viewMode: 'notebook' as 'markdown' | 'notebook',
};

export const SqlNotebookPlugin = toReactPlugin(
  definePlugin('sqlNotebook', { initialState: INITIAL_NOTEBOOK_STATE })
);
const QueryCellPlugin = toReactPlugin(
  definePlugin('sqlQueryCell', {
    schema: {
      element: {
        properties: {
          cellId: property.string({ required: true }),
          collapsed: property.boolean(),
          sql: property.string({ required: true }),
        },
        void: 'block',
      },
    },
  })
);

export const BTN_CLS =
  'rounded-md border border-border/70 bg-background px-2 py-0.5 text-xs font-medium hover:bg-muted';
export const CARD_CLS =
  'overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs';
const EMPTY_CLS =
  'flex h-[156px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground';
const nFmt = (n: number) => n.toLocaleString('en-US');
const cFmt = eng.formatCurrencyCompact;
const signC = (n: number) => `${n >= 0 ? '+' : ''}${cFmt(n)}`;

export function SegmentedChoices(p: {
  items: Record<string, string>;
  label?: string;
  onPick: (v: string) => void;
  pfx: string;
  pill?: boolean;
  val: string;
}) {
  const [box, on, off] = p.pill
    ? [
        'inline-flex items-center gap-1 rounded-full border border-border/80 bg-background px-1.5 py-0.5',
        'rounded-full bg-foreground px-2 py-0.5 font-medium text-background',
        'rounded-full px-2 py-0.5 font-medium text-muted-foreground hover:bg-muted',
      ]
    : [
        'inline-flex shrink-0 rounded-lg border border-border/70 bg-muted/40 p-0.5',
        'h-6 rounded-md bg-background px-2 text-xs font-medium text-foreground shadow-xs',
        'h-6 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground',
      ];
  return (
    <div className={box} role="group">
      {p.label && (
        <span className="pl-1 font-medium text-muted-foreground capitalize">
          {p.label}
        </span>
      )}
      {Object.entries(p.items).map(([id, text]) => (
        <button
          key={id}
          aria-pressed={p.val === id}
          className={p.val === id ? on : off}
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

const rowsTable = (caption: string, res: eng.SqlQueryResult) => ({
  caption,
  footer: null,
  header: res.columns,
  numeric: res.columns.map((c) => typeof res.rows[0]?.[c] === 'number'),
  rowHeaderCount: 0,
  rows: res.rows
    .slice(0, 100)
    .map((r) =>
      res.columns.map((c) =>
        typeof r[c] === 'number' ? nFmt(r[c]) : String(r[c] ?? '')
      )
    ),
});

function FilterBarBlock(props: EditorElementProps) {
  const { ctrl, filters, table } = usePluginStore(SqlNotebookPlugin, (s) => s);
  const groups = (['region', 'plan', 'quarter'] as const).filter(
    (k) => (table.distinctFilters[k]?.length ?? 0) > 0
  );
  const hasMrr = table.columns.some((c) => c.name === 'mrr');
  return (
    <EditorElement {...props} className="my-2">
      <div
        className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-muted/35 px-3 py-1.5 text-xs select-none"
        contentEditable={false}
        data-slot="sql-filter-bar"
      >
        <span className="font-medium text-muted-foreground">Filters</span>
        {groups.map((k) => (
          <SegmentedChoices
            key={k}
            items={Object.fromEntries(
              ['All', ...(table.distinctFilters[k] ?? [])].map((o) => [o, o])
            )}
            label={k}
            pfx={`filter-${k}-`}
            pill
            val={filters[k]}
            onPick={(v) => ctrl?.setFilters({ [k]: v })}
          />
        ))}
        {hasMrr && (
          <label
            className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-background px-2.5 py-0.5"
            data-slot="filter-min-mrr-pill"
          >
            <span className="font-medium text-muted-foreground">Min MRR</span>
            <input
              aria-label="Minimum MRR filter"
              className="h-5 w-24 cursor-pointer accent-blue-600"
              data-slot="filter-min-mrr-slider"
              max={12_000}
              min={0}
              step={250}
              type="range"
              value={filters.minMrr}
              onChange={(e) =>
                ctrl?.setFilters({ minMrr: Number(e.target.value) })
              }
            />
            <span
              className="min-w-[46px] text-right font-mono font-semibold tabular-nums"
              data-slot="filter-min-mrr-value"
            >
              ${nFmt(filters.minMrr)}
            </span>
          </label>
        )}
        {!groups.length && !hasMrr && (
          <span className="text-muted-foreground">
            Custom schema ({table.columns.map((c) => c.name).join(', ')}) — edit
            SQL below.
          </span>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

function ChartBlock(props: EditorElementProps) {
  const {
    results,
    status,
    summary: s,
    table,
  } = usePluginStore(SqlNotebookPlugin, (st) => st);
  const [mode, setMode] = React.useState('bar');
  const [idx, setIdx] = React.useState<Array<number | null>>([null, null]);
  const boot = status === 'booting';
  const [pRes, sRes] = [results.revenue_by_month, results.segment_breakdown];
  const format = eng.chartFormatOf(table.columns);
  const primary = eng.toChartData(
    pRes,
    mode === 'area' ? 'line' : 'bar',
    false,
    format
  );
  const segments = eng.toChartData(sRes, 'bar', true, format);
  const kpis = [
    [
      'sql-kpi-arr',
      'Annual run-rate',
      cFmt(s.totalArr),
      boot ? 'booting DuckDB-WASM' : `${cFmt(s.totalMrr)}/mo MRR`,
    ],
    [
      'sql-kpi-accounts',
      'Matched rows',
      nFmt(s.accounts),
      pRes ? `of ${nFmt(pRes.scannedRows)} scanned` : 'mounting',
    ],
    ['sql-kpi-avg-mrr', 'Average MRR', cFmt(s.avgMrr), 'per active account'],
    [
      'sql-kpi-expansion',
      'Net expansion',
      signC(s.expansionMrr),
      'monthly upsell',
    ],
  ] as const;
  const svg = (
    slot: string,
    proj: typeof primary.projection,
    pos: 0 | 1,
    width: number,
    empty: string
  ) =>
    proj.buckets.length ? (
      <div data-slot={slot}>
        <RecordsChartSvg
          activeIndex={idx[pos]}
          className="h-[156px] w-full"
          format={format}
          height={156}
          projection={proj}
          width={width}
          onSelectIndex={(i) => setIdx(pos ? [idx[0], i] : [i, idx[1]])}
        />
      </div>
    ) : (
      <div className={EMPTY_CLS}>{empty}</div>
    );
  const segMs =
    !sRes || sRes.error
      ? boot
        ? 'booting'
        : 'live'
      : `${sRes.elapsedMs.toFixed(1)} ms`;
  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(CARD_CLS, 'select-none')}
        contentEditable={false}
        data-slot="sql-notebook-chart-card"
      >
        <div className="grid grid-cols-2 divide-x divide-y divide-border/60 border-b border-border/60 sm:grid-cols-4 sm:divide-y-0">
          {kpis.map(([slot, label, val, sub]) => (
            <div key={slot} className="px-3.5 py-2.5 text-xs" data-slot={slot}>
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
          <div className="p-3.5">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-medium">Revenue by period</span>
                {pRes && !pRes.error && (
                  <span
                    className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono font-medium whitespace-nowrap text-emerald-700 tabular-nums dark:text-emerald-300"
                    data-slot="sql-query-latency"
                    suppressHydrationWarning
                  >
                    {pRes.elapsedMs.toFixed(1)} ms
                  </span>
                )}
              </div>
              <SegmentedChoices
                items={{ bar: 'Bar', area: 'Area', table: 'Table' }}
                pfx="sql-chart-mode-"
                val={mode}
                onPick={setMode}
              />
            </div>
            {mode === 'table' &&
            pRes &&
            primary.projection.buckets.length > 0 ? (
              <RecordsDataTable
                className="max-h-[156px] overflow-auto rounded-lg border border-border/70"
                table={chartProjectionToTable(
                  primary.projection,
                  { [primary.xField]: 'Period', [primary.yField]: 'Revenue' },
                  'Revenue by period'
                )}
              />
            ) : (
              svg(
                'sql-revenue-svg',
                primary.projection,
                0,
                540,
                boot ? 'Booting DuckDB-WASM…' : 'No rows matched.'
              )
            )}
          </div>
          <div className="p-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium">Top segments</span>
              <span
                className="font-mono text-muted-foreground tabular-nums"
                suppressHydrationWarning
              >
                {segMs}
              </span>
            </div>
            {svg(
              'sql-segment-bars',
              segments.projection,
              1,
              320,
              boot ? 'Waiting for DuckDB-WASM…' : 'No segments matched.'
            )}
          </div>
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

function QueryCellBlock(props: EditorElementProps<typeof QueryCellPlugin>) {
  const { ctrl, results } = usePluginStore(SqlNotebookPlugin, (s) => s);
  const { cellId, collapsed, sql } = props.element;
  const res = results[cellId];
  const [draft, setDraft] = React.useState<[string, string] | null>(null);
  const [open, setOpen] = React.useState(!collapsed);
  const [showRows, setShowRows] = React.useState(false);
  const draftSql = draft?.[0] === sql ? draft[1] : sql;
  const err = res?.error;
  const hasRows = Boolean(res && !err && res.rows.length > 0);
  const run = () => ctrl?.runCell(cellId, draftSql);
  const stCls = err
    ? 'rounded-full bg-rose-500/15 px-2 py-0.5 font-medium text-rose-700 dark:text-rose-300'
    : 'font-mono text-muted-foreground tabular-nums';
  const stText = err
    ? 'Blocked'
    : res
      ? `${res.elapsedMs.toFixed(1)} ms · ${res.rows.length} rows`
      : 'ready';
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-1.5 text-xs select-none">
          <button
            className="inline-flex items-center gap-1.5 font-medium"
            type="button"
            onClick={() => setOpen((p) => !p)}
          >
            <span className="text-muted-foreground">{open ? '▾' : '▸'}</span>
            <span className="rounded bg-blue-500/12 px-1.5 py-0.5 font-mono font-semibold text-blue-700 dark:text-blue-300">
              SQL
            </span>
            <span className="font-mono">{cellId}</span>
          </button>
          <div className="flex items-center gap-2">
            <span
              className={stCls}
              data-slot={err ? `sql-cell-policy-blocked-${cellId}` : undefined}
              suppressHydrationWarning
            >
              {stText}
            </span>
            {hasRows && (
              <button
                className={BTN_CLS}
                type="button"
                onClick={() => setShowRows((p) => !p)}
              >
                {showRows ? 'Hide rows' : 'Rows'}
              </button>
            )}
            <button
              className={runCls}
              data-slot={`sql-cell-run-${cellId}`}
              type="button"
              onClick={run}
            >
              ▶ Run
            </button>
          </div>
        </div>
        {open && (
          <div className="p-2.5">
            <textarea
              aria-label={`SQL query for ${cellId}`}
              className="min-h-[88px] w-full resize-y rounded-lg border border-border/60 bg-muted/25 px-3 py-2 font-mono text-xs leading-relaxed outline-none focus:border-blue-500/60"
              data-slot={`sql-cell-input-${cellId}`}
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
            {err && (
              <div
                className="mt-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
                data-slot={`sql-cell-error-${cellId}`}
                role="alert"
              >
                {err}
              </div>
            )}
            {showRows && hasRows && res && (
              <RecordsDataTable
                className="mt-2 max-h-40 overflow-auto rounded-lg border border-border/70"
                table={rowsTable(`${cellId} rows`, res)}
              />
            )}
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

const voidBlock = (
  id: string,
  component: React.ComponentType<EditorElementProps>
) =>
  toReactPlugin(
    definePlugin(id, { schema: { element: { void: 'block' } } })
  ).configure({ component });

export const SqlNotebookKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  SqlNotebookPlugin,
  voidBlock('sqlFilterBar', FilterBarBlock),
  voidBlock('sqlChart', ChartBlock),
  QueryCellPlugin.configure({ component: QueryCellBlock }),
] as const;

const [C0, C1] = eng.DEFAULT_SQL_CELLS;
const blk = (type: string, text = '', extra?: Record<string, unknown>) => ({
  children: [{ text }],
  type,
  ...extra,
});
export const INITIAL_NOTEBOOK_DOC = [
  blk('heading', 'Q4 SaaS Revenue Notebook', { level: 1 }),
  blk(
    'paragraph',
    'Drop any CSV or Parquet file onto this Markdown document and scrub a filter pill to re-query 50,000 rows locally in browser DuckDB-WASM.'
  ),
  blk('sqlFilterBar'),
  blk('sqlChart'),
  blk('sqlQueryCell', '', { cellId: C0.id, collapsed: false, sql: C0.sql }),
  blk(
    'paragraph',
    'Enterprise expansion drives the Q4 inflection. Edit prose directly or inspect the segment query below.'
  ),
  blk('sqlQueryCell', '', { cellId: C1.id, collapsed: true, sql: C1.sql }),
];
