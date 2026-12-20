'use client';

import { cn } from 'cn';
import { DatabaseIcon, UploadIcon } from 'lucide-react';
import { definePlugin, type ElementNode, property } from 'platejs';
import { type ChartProjection, decimal } from 'platejs/database/records';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  toReactPlugin,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  RecordsChartSvg,
  RecordsDataTable,
} from '@/registry/components/editor/records-static';

import * as eng from './sql-notebook-engine';

type SqlCellNode = ElementNode & {
  cellId: string;
  collapsed?: boolean;
  sql: string;
  type: 'sqlQueryCell';
};
const INIT_UI = {
  filters: eng.DEFAULT_NOTEBOOK_FILTERS,
  notice: null as [boolean, string] | null,
  preset: 'saas-revenue' as eng.PresetDatasetId | 'custom',
  results: {} as Record<string, eng.SqlQueryResult>,
  status: 'booting' as 'booting' | 'offline' | 'ready',
  summary: eng.EMPTY_SUMMARY,
  table: eng.createPresetTableMeta('saas-revenue'),
  viewMode: 'notebook' as 'markdown' | 'notebook',
};
type Ui = typeof INIT_UI;
const Ctx = React.createContext<{
  ctrl: ReturnType<typeof createCtrl>;
  ui: Ui;
} | null>(null);
const useNb = () => {
  const c = React.useContext(Ctx);
  if (!c) throw new Error('Missing NotebookContext');
  return c;
};
const FilterBarPlugin = toReactPlugin(
  definePlugin('sqlFilterBar', { schema: { element: { void: 'block' } } })
);
const ChartPlugin = toReactPlugin(
  definePlugin('sqlChart', { schema: { element: { void: 'block' } } })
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
const BTN =
  'rounded-md border border-border/70 bg-background px-2 py-0.5 text-xs font-medium hover:bg-muted';
const PILL =
  'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium';
const PILL_ON = `${PILL} border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300`;
const PILL_OFF = `${PILL} border-border/70 bg-background text-muted-foreground hover:text-foreground`;
const CARD =
  'overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs';
const EMPTY =
  'flex h-[156px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground';
const SVG_BASE = {
  className: 'h-[156px] w-full',
  format: 'currency' as const,
  height: 156,
};
const STATUS = {
  booting: ['bg-amber-500', 'Booting DuckDB-WASM'],
  offline: ['bg-rose-500', 'DuckDB-WASM offline'],
  ready: ['bg-emerald-500', 'DuckDB-WASM'],
} as const;
const PRESETS = [
  ['saas-revenue', '50k Parquet', 'sql-preset-parquet'],
  ['usage-billing', '50k CSV', 'sql-preset-csv'],
] as const;
const nFmt = (n: number) => n.toLocaleString('en-US');
const cFmt = eng.formatCurrencyCompact;
const signC = (n: number) => `${n >= 0 ? '+' : ''}${cFmt(n)}`;
const dec = (n: number) => decimal((Number.isFinite(n) ? n : 0).toFixed(4));
const readDocCells = (children: readonly unknown[]) =>
  (children as SqlCellNode[])
    .filter((n) => n?.type === 'sqlQueryCell')
    .map((n) => ({ id: n.cellId, sql: n.sql }));

export function toChartData(
  res: eng.SqlQueryResult | undefined,
  chartType: 'bar' | 'line',
  horizontal = false
) {
  const xField = res?.columns[0] ?? 'month';
  const yField =
    res?.columns.find((c) => /^(?:revenue|mrr|sum_mrr|total)$/.test(c)) ??
    res?.columns[1] ??
    xField;
  const rows = !res || res.error ? [] : [...res.rows];
  const mi = (r: Record<string, number | string>) =>
    eng.MONTHS.indexOf(String(r[xField]));
  if (xField === 'month' && rows.length > 1 && rows.every((r) => mi(r) >= 0)) {
    rows.sort((a, b) => mi(a) - mi(b));
  }
  const vals = rows.map((r) => Number(r[yField] ?? 0));
  const total = vals.reduce((s, v) => s + v, 0);
  const has = rows.length > 0;
  const projection: ChartProjection = {
    agg: 'sum',
    budgetExceeded: false,
    chartType,
    cumulative: false,
    diagnostics: [],
    horizontal,
    xField,
    yField,
    buckets: rows.map((r, i) => ({
      count: Number(r.accounts ?? r.count_rows ?? 1) || 1,
      display: cFmt(vals[i]),
      key: `${i}:${String(r[xField] ?? '')}`,
      label: String(r[xField] ?? ''),
      numericCount: 1,
      sharePercent:
        total > 0 ? Math.round((vals[i] / total) * 1000) / 10 : null,
      value: dec(vals[i]),
    })),
    maxValue: has ? dec(Math.max(0, ...vals)) : null,
    minValue: has ? dec(Math.min(0, ...vals)) : null,
    totalValue: has ? dec(total) : null,
  };
  return { projection, rows, xField, yField };
}

const buildTable = (
  caption: string,
  res: eng.SqlQueryResult,
  p?: ReturnType<typeof toChartData>
) => ({
  caption,
  footer: null,
  header: p ? ['Period', 'Revenue', 'Expansion', 'Rows'] : res.columns,
  numeric: p
    ? [false, true, true, true]
    : res.columns.map((c) => typeof res.rows[0]?.[c] === 'number'),
  rowHeaderCount: p ? 1 : 0,
  rows: p
    ? p.rows.map((r) => [
        String(r[p.xField] ?? ''),
        cFmt(Number(r[p.yField] ?? 0)),
        signC(Number(r.expansion ?? r.expansion_mrr ?? 0)),
        nFmt(Number(r.accounts ?? r.count_rows ?? 0)),
      ])
    : res.rows
        .slice(0, 100)
        .map((r) =>
          res.columns.map((c) =>
            typeof r[c] === 'number' ? nFmt(r[c]) : String(r[c] ?? '')
          )
        ),
});

function Choices(p: {
  items: Record<string, string>;
  label?: string;
  onPick: (v: string) => void;
  pfx: string;
  pill?: boolean;
  val: string;
}) {
  const box = p.pill
    ? 'inline-flex items-center gap-1 rounded-full border border-border/80 bg-background px-1.5 py-0.5'
    : 'inline-flex shrink-0 rounded-lg border border-border/70 bg-muted/40 p-0.5';
  const on = p.pill
    ? 'rounded-full bg-foreground px-2 py-0.5 font-medium text-background'
    : 'h-6 rounded-md bg-background px-2 text-xs font-medium text-foreground shadow-xs';
  const off = p.pill
    ? 'rounded-full px-2 py-0.5 font-medium text-muted-foreground hover:bg-muted'
    : 'h-6 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground';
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

function FilterBarBlock(props: EditorElementProps<typeof FilterBarPlugin>) {
  const { ctrl, ui } = useNb();
  const { filters, table } = ui;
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
          <Choices
            key={k}
            items={Object.fromEntries(
              ['All', ...(table.distinctFilters[k] ?? [])].map((o) => [o, o])
            )}
            label={k}
            pfx={`filter-${k}-`}
            pill
            val={filters[k]}
            onPick={(v) => ctrl.setFilters({ [k]: v })}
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
                ctrl.setFilters({ minMrr: Number(e.target.value) })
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

function ChartBlock(props: EditorElementProps<typeof ChartPlugin>) {
  const { results, status, summary: s } = useNb().ui;
  const [mode, setMode] = React.useState('bar');
  const [idx, setIdx] = React.useState<Array<number | null>>([null, null]);
  const boot = status === 'booting';
  const [pRes, sRes] = [results.revenue_by_month, results.segment_breakdown];
  const primary = toChartData(pRes, mode === 'area' ? 'line' : 'bar');
  const segments = toChartData(sRes, 'bar', true);
  const subArr = boot ? 'booting DuckDB-WASM' : `${cFmt(s.totalMrr)}/mo MRR`;
  const subAcc = pRes ? `of ${nFmt(pRes.scannedRows)} scanned` : 'mounting';
  const exp = signC(s.expansionMrr);
  const kpis = [
    ['sql-kpi-arr', 'Annual run-rate', cFmt(s.totalArr), subArr],
    ['sql-kpi-accounts', 'Matched rows', nFmt(s.accounts), subAcc],
    ['sql-kpi-avg-mrr', 'Average MRR', cFmt(s.avgMrr), 'per active account'],
    ['sql-kpi-expansion', 'Net expansion', exp, 'monthly upsell'],
  ] as const;
  const segMs =
    !sRes || sRes.error
      ? boot
        ? 'booting'
        : 'live'
      : `${sRes.elapsedMs.toFixed(1)} ms`;
  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(CARD, 'select-none')}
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
                    className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono font-medium text-emerald-700 tabular-nums dark:text-emerald-300"
                    data-slot="sql-query-latency"
                    suppressHydrationWarning
                  >
                    {pRes.elapsedMs.toFixed(1)} ms
                  </span>
                )}
              </div>
              <Choices
                items={{ bar: 'Bar', area: 'Area', table: 'Table' }}
                pfx="sql-chart-mode-"
                val={mode}
                onPick={setMode}
              />
            </div>
            {mode === 'table' && pRes && primary.rows.length > 0 ? (
              <RecordsDataTable
                className="max-h-[156px] overflow-auto rounded-lg border border-border/70"
                table={buildTable('Revenue by period', pRes, primary)}
              />
            ) : primary.projection.buckets.length ? (
              <div data-slot="sql-revenue-svg">
                <RecordsChartSvg
                  {...SVG_BASE}
                  activeIndex={idx[0]}
                  projection={primary.projection}
                  width={540}
                  onSelectIndex={(i) => setIdx([i, idx[1]])}
                />
              </div>
            ) : (
              <div className={EMPTY}>
                {boot ? 'Booting DuckDB-WASM…' : 'No rows matched.'}
              </div>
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
            {segments.projection.buckets.length ? (
              <div data-slot="sql-segment-bars">
                <RecordsChartSvg
                  {...SVG_BASE}
                  activeIndex={idx[1]}
                  projection={segments.projection}
                  width={320}
                  onSelectIndex={(i) => setIdx([idx[0], i])}
                />
              </div>
            ) : (
              <div className={EMPTY}>
                {boot ? 'Waiting for DuckDB-WASM…' : 'No segments matched.'}
              </div>
            )}
          </div>
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

function QueryCellBlock(props: EditorElementProps<typeof QueryCellPlugin>) {
  const { ctrl, ui } = useNb();
  const { cellId, collapsed, sql } = props.element;
  const res = ui.results[cellId];
  const [draft, setDraft] = React.useState<[string, string] | null>(null);
  const [open, setOpen] = React.useState(!collapsed);
  const [showRows, setShowRows] = React.useState(false);
  const draftSql = draft?.[0] === sql ? draft[1] : sql;
  const err = res?.error;
  const hasRows = Boolean(res && !err && res.rows.length > 0);
  const run = () => ctrl.runCell(cellId, draftSql);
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
      ? `${BTN} border-blue-600 bg-blue-600 text-white hover:bg-blue-700`
      : BTN;
  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(CARD, err && 'border-rose-500/50 bg-rose-500/5')}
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
                className={BTN}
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
                table={buildTable(`${cellId} rows`, res)}
              />
            )}
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

const Kit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  FilterBarPlugin.configure({ component: FilterBarBlock }),
  ChartPlugin.configure({ component: ChartBlock }),
  QueryCellPlugin.configure({ component: QueryCellBlock }),
] as const;
const blk = (type: string, text = '', extra?: Record<string, unknown>) => ({
  children: [{ text }],
  type,
  ...extra,
});
const [C0, C1] = eng.DEFAULT_SQL_CELLS;
const INITIAL_DOC = [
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

function createCtrl(
  editor: ReturnType<typeof useCreateEditor>,
  setUi: React.Dispatch<React.SetStateAction<Ui>>
) {
  const dag = eng.createNotebookCalcDag(
    1,
    eng.DEFAULT_NOTEBOOK_FILTERS,
    eng.DEFAULT_SQL_CELLS
  );
  let cells = eng.DEFAULT_SQL_CELLS;
  let filters = eng.DEFAULT_NOTEBOOK_FILTERS;
  let client: eng.DuckDbWasmClient | null = null;
  type Src = eng.DatasetSource;
  let desired: Src = { kind: 'preset', presetId: 'saas-revenue', version: 1 };
  let [mounted, seq, ver] = [0, 0, 1];
  const patch = (p: Partial<Ui>) => setUi((s) => ({ ...s, ...p }));
  const note = (text: string, err = false, extra?: Partial<Ui>) =>
    patch({ notice: [err, text], ...extra });
  const errOf = (e: unknown, fb: string) =>
    e instanceof Error ? e.message : fb;
  async function run(runSeq: number, force?: readonly string[] | true) {
    const { changedCellIds } = dag.sync(cells, filters, mounted || 1);
    const byId = new Map(cells.map((c) => [c.id, c]));
    const ids = force === true ? [...byId.keys()] : (force ?? changedCellIds);
    for (const id of ids) {
      if (seq !== runSeq) return;
      const cell = byId.get(id);
      if (!cell) continue;
      const v = client ? null : eng.validateNotebookSql(cell.sql);
      const res = client
        ? await client.query(cell.sql, filters)
        : v && !v.ok
          ? eng.createSqlError(v.message, v.code)
          : null;
      if (!res || seq !== runSeq) continue;
      const summary = dag.setCellResult(id, res);
      setUi((s) => ({ ...s, results: { ...s.results, [id]: res }, summary }));
    }
  }
  async function mount(source: eng.DatasetSource) {
    desired = source;
    const preset = source.kind === 'preset' ? source.presetId : 'custom';
    if (!client) {
      if (source.kind === 'preset') {
        patch({ preset, table: eng.createPresetTableMeta(source.presetId) });
      } else note(`Queued ${source.fileName}`, false, { preset });
      return;
    }
    patch({ preset });
    seq += 1;
    const [t0, runSeq] = [performance.now(), seq];
    try {
      const meta = await client.mount(source);
      if (seq !== runSeq) return;
      mounted = source.version;
      cells = eng.buildCellsForSchema(meta.columns);
      if (source.version > 1) filters = eng.DEFAULT_NOTEBOOK_FILTERS;
      const byId = new Map(cells.map((c) => [c.id, c]));
      editor.update((tx) => {
        editor.read.children().forEach((raw, i) => {
          const n = raw as SqlCellNode;
          const u = n.type === 'sqlQueryCell' ? byId.get(n.cellId) : undefined;
          if (u && n.sql !== u.sql) tx.nodes.set({ sql: u.sql }, { at: [i] });
        });
      });
      patch({ filters, table: meta });
      await run(runSeq, true);
      if (seq !== runSeq) return;
      const ms = Math.max(0.5, Number((performance.now() - t0).toFixed(1)));
      if (source.version > 1) {
        note(
          `Mounted ${meta.fileName} · ${nFmt(meta.rowCount)} rows in ${ms} ms`,
          false,
          { status: 'ready' }
        );
      } else patch({ status: 'ready' });
    } catch (error) {
      if (seq === runSeq) note(errOf(error, 'Could not mount dataset.'), true);
    }
  }
  return {
    ingestFile: async (file: File) => {
      try {
        const bytes = file.name.toLowerCase().endsWith('.parquet')
          ? new Uint8Array(await file.arrayBuffer())
          : null;
        if (bytes && !eng.isParquetHeader(bytes)) {
          note(`${file.name} needs a valid PAR1 Parquet header.`, true);
          return;
        }
        ver += 1;
        void mount(
          bytes
            ? { bytes, fileName: file.name, kind: 'parquet', version: ver }
            : {
                fileName: file.name,
                kind: 'csv',
                text: await file.text(),
                version: ver,
              }
        );
      } catch (error) {
        note(errOf(error, `Could not read ${file.name}.`), true);
      }
    },
    loadPreset: (presetId: eng.PresetDatasetId) => {
      ver += 1;
      void mount({ kind: 'preset', presetId, version: ver });
    },
    patch,
    runCell: (cellId: string, sql: string) => {
      const i = editor.read
        .children()
        .findIndex((n) => (n as SqlCellNode).cellId === cellId);
      if (i !== -1 && (editor.read.children()[i] as SqlCellNode).sql !== sql) {
        editor.update((tx) => tx.nodes.set({ sql }, { at: [i] }));
      } else {
        seq += 1;
        void run(seq, [cellId]);
      }
    },
    setFilters: (p: Partial<eng.NotebookFilters>) => {
      filters = { ...filters, ...p };
      patch({ filters });
      seq += 1;
      void run(seq);
    },
    start: () => {
      let dead = false;
      const unsub = editor.subscribeCommit(() => {
        const next = readDocCells(editor.read.children());
        if (
          next.length !== cells.length ||
          next.some((c, i) => c.id !== cells[i].id || c.sql !== cells[i].sql)
        ) {
          cells = next;
          seq += 1;
          void run(seq);
        }
      });
      void eng.bootDuckDbWasmClient().then(
        (c) => {
          if (dead) return void c.dispose();
          client = c;
          void mount(desired);
          return undefined;
        },
        (error: unknown) => {
          const msg = `DuckDB-WASM failed: ${errOf(error, 'worker unavailable')}`;
          if (!dead) note(msg, true, { status: 'offline' });
        }
      );
      return () => {
        dead = true;
        unsub();
        void client?.dispose();
        client = null;
      };
    },
  };
}

export function SqlNotebookWorkbench({ className }: { className?: string }) {
  const [ui, setUi] = React.useState(INIT_UI);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const editor = useCreateEditor(
    { initialValue: structuredClone(INITIAL_DOC), plugins: Kit },
    []
  );
  const ctrl = React.useMemo(() => createCtrl(editor, setUi), [editor]);
  React.useEffect(() => ctrl.start(), [ctrl]);
  const { filters, notice, preset, status, summary, table, viewMode } = ui;
  const md =
    viewMode === 'markdown'
      ? eng.serializeNotebookMarkdown(
          editor.read.children(),
          table,
          filters,
          summary
        )
      : '';
  const ctxVal = React.useMemo(() => ({ ctrl, ui }), [ctrl, ui]);
  const [dotCls, engineLabel] = STATUS[status];
  const onFile = (f?: File) => {
    if (f) void ctrl.ingestFile(f);
  };
  return (
    <div
      className={cn(
        'relative flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="sql-notebook"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        onFile(e.dataTransfer.files?.[0]);
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-background/95 px-3 py-2 select-none">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <div
            className={cn(PILL, 'min-w-0 border-border/80 bg-muted/40')}
            data-slot="sql-active-dataset"
          >
            <DatabaseIcon className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <MiddleTruncate className="max-w-[170px] font-mono">
              {table.fileName}
            </MiddleTruncate>
            <span className="shrink-0 font-mono whitespace-nowrap text-muted-foreground tabular-nums">
              {nFmt(table.rowCount)} rows ·{' '}
              {eng.formatBytes(table.fileSizeBytes)}
            </span>
          </div>
          {PRESETS.map(([id, label, slot]) => (
            <button
              key={id}
              className={preset === id ? PILL_ON : PILL_OFF}
              data-slot={slot}
              type="button"
              onClick={() => ctrl.loadPreset(id)}
            >
              {label}
            </button>
          ))}
          <button
            className={`${PILL} border-dashed border-border text-muted-foreground hover:text-foreground`}
            data-slot="sql-upload-trigger"
            type="button"
            onClick={() => fileRef.current?.click()}
          >
            <UploadIcon className="size-3" />
            Drop file
          </button>
          <input
            ref={fileRef}
            accept=".csv,.tsv,.parquet"
            aria-label="Upload CSV or Parquet file"
            className="hidden"
            data-slot="sql-file-input"
            type="file"
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div
            className={cn(PILL, 'border-border/70 bg-muted/35')}
            data-slot="sql-engine-badge"
          >
            <span className={cn('size-1.5 rounded-full', dotCls)} />
            <span>{engineLabel}</span>
            <span className="text-muted-foreground">· 0 server</span>
          </div>
          <Choices
            items={{ notebook: 'Notebook', markdown: 'Raw .md' }}
            pfx="sql-view-"
            val={viewMode}
            onPick={(v) => ctrl.patch({ viewMode: v as Ui['viewMode'] })}
          />
        </div>
      </header>
      {notice && (
        <div
          className={cn(
            'flex shrink-0 items-center justify-between border-b px-3 py-1.5 text-xs',
            notice[0]
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
          )}
          data-slot="sql-drop-notice"
        >
          <span className="truncate font-mono">{notice[1]}</span>
          <button
            className="ml-3 shrink-0 underline opacity-75 hover:opacity-100"
            type="button"
            onClick={() => ctrl.patch({ notice: null })}
          >
            Dismiss
          </button>
        </div>
      )}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div
          className={cn(
            'mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col',
            CARD
          )}
        >
          {viewMode === 'markdown' && (
            <div
              className="flex min-h-0 flex-1 flex-col"
              data-slot="sql-markdown-pane"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-4 py-2 text-xs">
                <span className="font-mono text-muted-foreground">
                  q4-revenue-notebook.md
                </span>
                <button
                  className={BTN}
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(md);
                    ctrl.patch({ notice: [false, 'Copied Markdown.'] });
                  }}
                >
                  Copy .md
                </button>
              </div>
              <pre
                className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed"
                data-slot="sql-markdown-source"
              >
                {md}
              </pre>
            </div>
          )}
          <Ctx.Provider value={ctxVal}>
            <EditorRoot editor={editor}>
              <EditorFrame
                className={cn(
                  'min-h-0 flex-1 overflow-y-auto',
                  viewMode !== 'notebook' && 'hidden'
                )}
              >
                <EditorContainer className="h-auto min-h-full">
                  <Editor
                    aria-label="SQL in Markdown BI Notebook"
                    className="px-5 py-3 text-sm leading-relaxed sm:px-6 sm:py-3.5 [&_h1:first-child]:mt-0"
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </Ctx.Provider>
        </div>
      </main>
    </div>
  );
}
