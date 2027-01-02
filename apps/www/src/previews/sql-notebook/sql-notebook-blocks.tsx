'use client';

import { cn } from 'cn';
import { ChevronRightIcon, SlidersHorizontalIcon } from 'lucide-react';
import {
  definePlugin,
  type ElementNode,
  pluginStoreFacet,
  provide,
  schemaContribution,
} from 'platejs';
import { EditorElement, nodeView, usePluginStore } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import * as records from '@/registry/components/editor/records-shell';
import { useIsMobile } from '@/registry/hooks/use-mobile';

import * as data from './sql-notebook-datasets';
import { highlightSql } from './sql-notebook-highlight';
import * as model from './sql-notebook-model';

const { INITIAL_STATE: initialState } = model;
export const SqlNotebookPlugin = definePlugin({
  key: 'sqlNotebook',
  build: () => [
    provide(pluginStoreFacet, { initialState, key: 'sqlNotebook' }),
  ],
});
export const allState = (state: model.NotebookState) => state;
const useNotebook = () => usePluginStore(SqlNotebookPlugin, allState);

export const BTN_CLS =
  'rounded-md border border-input bg-background px-2 py-0.5 font-sans text-xs font-medium text-foreground hover:bg-muted';
export const CARD_CLS =
  'overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs';
export const NO_LIGATURES_CLS =
  '[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]';
/** The highlighted mirror and the textarea over it need identical metrics, or the caret drifts. */
const SQL_CODE_CLS = `min-w-0 px-3.5 py-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap [grid-area:1/1] pointer-coarse:text-base pointer-coarse:leading-6 ${NO_LIGATURES_CLS}`;
const SQL_INPUT_CLS = `${SQL_CODE_CLS} resize-none overflow-hidden bg-transparent text-transparent caret-foreground outline-none`;
const SLIDER_CLS =
  'h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-24 sm:flex-none [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-foreground/30 [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-foreground/30 [&::-webkit-slider-thumb]:bg-background [&::-webkit-slider-thumb]:shadow-sm';
const MAX_MIN_MRR = 12_000;

const engineText = (state: model.NotebookState['status'], ready: string) =>
  ({ booting: 'Booting DuckDB…', offline: 'DuckDB is offline.', ready })[state];

export function SegmentedChoices<T extends string>(p: {
  items: readonly T[];
  label: string;
  slot: string;
  text?: Readonly<Record<string, string>>;
  value: string;
  onPick: (id: T) => void;
}) {
  return (
    <div
      aria-label={p.label}
      className="inline-flex w-fit shrink-0 items-center rounded-lg bg-muted/60 p-0.5"
      role="group"
    >
      {p.items.map((id) => (
        <button
          key={id}
          aria-pressed={p.value === id}
          className={cn(
            'h-6 rounded-md px-2 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            p.value === id
              ? 'bg-background text-foreground shadow-xs dark:bg-input'
              : 'text-muted-foreground hover:text-foreground'
          )}
          data-slot={`${p.slot}-${id.toLowerCase()}`}
          type="button"
          onClick={() => p.onPick(id)}
        >
          {p.text?.[id] ?? id}
        </button>
      ))}
    </div>
  );
}

function Insight() {
  const state = useNotebook();
  return (
    <p
      className="-mt-1 text-sm text-muted-foreground select-none max-sm:min-h-10"
      data-slot="sql-takeaway"
    >
      {model.describeTakeaway(state) ?? engineText(state.status, 'Running…')}
    </p>
  );
}

function FilterBar() {
  const { controls, filters, table } = useNotebook();
  const [moreOpen, setMoreOpen] = React.useState(false);
  const { dimensions, hasMinMrr } = data.filterControlsOf(table);
  const setFilter = (f: Partial<typeof filters>) =>
    controls?.patch({ filters: { ...filters, ...f } });
  const [primaryDim, ...extraDims] = dimensions;
  const hasMore = extraDims.length > 0 || hasMinMrr;
  const extraCount =
    extraDims.filter((k) => filters[k] !== 'All').length +
    Number(hasMinMrr && filters.minMrr > 0);
  const fill = (filters.minMrr / MAX_MIN_MRR) * 100;
  const renderDim = (name: (typeof dimensions)[number]) => (
    <div key={name} className="flex shrink-0 items-center gap-x-2">
      <span className="capitalize">{name}</span>
      <SegmentedChoices
        items={['All', ...table.distinctFilters[name]]}
        label={name}
        slot={`filter-${name}`}
        value={filters[name]}
        onPick={(value) => setFilter({ [name]: value })}
      />
    </div>
  );
  return (
    <div
      className="flex flex-col gap-y-2 rounded-xl border border-border/80 px-3 py-1.5 text-xs text-muted-foreground select-none sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5"
      data-slot="sql-filter-bar"
    >
      <span className="font-medium text-foreground max-sm:hidden">Filters</span>
      {primaryDim && (
        <div className="flex items-center justify-between gap-2 sm:contents">
          {renderDim(primaryDim)}
          {hasMore && (
            <button
              aria-expanded={moreOpen}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-input bg-background px-2 font-medium text-foreground shadow-xs hover:bg-muted sm:hidden',
                (moreOpen || extraCount > 0) && 'bg-muted/70'
              )}
              data-slot="sql-more-filters"
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
            >
              <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" />
              Filters
              {extraCount > 0 && (
                <span className="rounded-full bg-foreground px-1.5 text-xs text-background tabular-nums">
                  {extraCount}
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
            <label className="flex h-7 shrink-0 items-center gap-x-2 sm:ml-auto">
              Min MRR
              <input
                aria-label="Minimum MRR filter"
                className={SLIDER_CLS}
                data-slot="filter-min-mrr-slider"
                max={MAX_MIN_MRR}
                min={0}
                step={250}
                style={{
                  background: `linear-gradient(to right, var(--foreground) ${fill}%, var(--border) ${fill}%)`,
                }}
                type="range"
                value={filters.minMrr}
                onChange={(e) => setFilter({ minMrr: Number(e.target.value) })}
              />
              <span
                className="min-w-[7ch] text-right font-mono font-medium text-foreground tabular-nums"
                data-slot="filter-min-mrr-value"
              >
                ${model.formatCount(filters.minMrr)}
              </span>
            </label>
          )}
        </div>
      )}
      {!dimensions.length &&
        !hasMinMrr &&
        `Custom schema (${table.columns.map((c) => c.name).join(', ')}). Edit the SQL below to filter it.`}
    </div>
  );
}

function ChartPanel(p: {
  aside: React.ReactNode;
  children: React.ReactNode;
  empty: string | false;
  title: string;
}) {
  return (
    <div className="px-3 py-2 sm:px-3.5 sm:py-2.5">
      <div className="mb-2 flex min-h-7 items-center justify-between gap-2 text-xs whitespace-nowrap text-muted-foreground">
        <b className="font-medium text-foreground">{p.title}</b>
        {p.aside}
      </div>
      {p.empty ? (
        <div className="flex h-[126px] items-center justify-center rounded-lg border border-dashed border-border/70 text-xs text-muted-foreground sm:h-[156px]">
          {p.empty}
        </div>
      ) : (
        p.children
      )}
    </div>
  );
}

const usd = (n: number) => model.formatMeasure(n);
function Kpis() {
  const { results, summary: s } = useNotebook();
  const hasRun = !!results.revenue_by_month;
  const m = s.latestMonth;
  const [rate, matched, average, added] = m
    ? [`/mo (${m})`, `in ${m}`, `per row (${m})`, `added in ${m}`]
    : ['/mo MRR', 'across query', 'per row', 'monthly total'];
  const expansion = (s.expansionMrr < 0 ? '' : '+') + usd(s.expansionMrr);
  const kpis = [
    ['arr', 'Annual run-rate', usd(s.totalArr), usd(s.totalMrr) + rate],
    ['accounts', 'Matched rows', model.formatCount(s.accounts), matched],
    ['avg-mrr', 'Average MRR', usd(s.avgMrr), average],
    ['expansion', 'Expansion MRR', expansion, added],
  ];
  return (
    <div className="grid grid-cols-2 gap-px border-b border-border/60 bg-border/60 sm:grid-cols-4">
      {kpis.map(([id, label, value, detail]) => (
        <div
          key={id}
          className="group bg-background px-3 py-1.5 text-xs text-muted-foreground sm:px-3.5 sm:py-2"
          data-slot={`sql-kpi-${id}`}
        >
          <div className="font-medium">{label}</div>
          <div className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums group-last:text-emerald-700 dark:group-last:text-emerald-300">
            {hasRun ? value : '…'}
          </div>
          <div className="truncate">{hasRun ? detail : '…'}</div>
        </div>
      ))}
    </div>
  );
}

function Charts() {
  const notebook = useNotebook();
  const { chartMode, controls, results, status, summary, table } = notebook;
  const isMobile = useIsMobile();
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);
  const { revenue_by_month: trend, segment_breakdown: split } = results;
  const format = data.measureFormatOf(table.columns);
  const segments = model.pointsOf(split);
  const segmentMax = Math.max(1, ...segments.map((s) => Math.abs(s.value)));
  const noTrend = trend?.error ? 'The query did not run.' : 'No rows matched.';
  const alignedBreakdown = model.hasAlignedBreakdownScope(notebook);
  return (
    <div
      className={cn(CARD_CLS, 'select-none')}
      data-slot="sql-notebook-chart-card"
    >
      <Kpis />
      <div className="grid grid-cols-1 divide-y divide-border/60 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
        <ChartPanel
          aside={
            <SegmentedChoices
              items={['bar', 'line', 'table']}
              label="Chart type"
              slot="sql-chart-mode"
              text={{ bar: 'Bar', line: 'Line', table: 'Table' }}
              value={chartMode}
              onPick={(mode) => controls?.patch({ chartMode: mode })}
            />
          }
          empty={!trend?.rows.length && engineText(status, noTrend)}
          title="Revenue by month"
        >
          {chartMode === 'table' && trend ? (
            <records.RecordsDataTable
              className="h-[156px] overflow-auto [&_td]:py-[3px] [&_td]:text-xs [&_th]:py-[3px] [&_th]:text-xs"
              table={model.toDataTable(trend, format)}
            />
          ) : (
            <div className="overflow-hidden" data-slot="sql-revenue-svg">
              <records.RecordsChartSvg
                activeIndex={activeIndex}
                className="-ml-3 block h-[126px] w-[calc(100%+28px)] max-w-none sm:h-[156px]"
                format={format}
                height={isMobile ? 126 : 156}
                projection={model.toChartProjection(trend, chartMode, format)}
                width={isMobile ? 362 : 604}
                onSelectIndex={setActiveIndex}
              />
            </div>
          )}
        </ChartPanel>
        <ChartPanel
          aside={
            alignedBreakdown &&
            summary.monthCount > 0 &&
            `${summary.monthCount}-month total`
          }
          empty={!segments.length && engineText(status, 'No segments matched.')}
          title="Revenue by segment"
        >
          <div
            className="flex min-h-[126px] flex-col gap-2.5 py-px text-xs sm:min-h-[156px] sm:gap-3.5 sm:py-2.5"
            data-slot="sql-segment-bars"
          >
            {segments.map(({ label, value }) => (
              <div
                key={label}
                className="grid grid-cols-[72px_minmax(0,1fr)_52px] items-center gap-2.5"
              >
                <span className="truncate text-muted-foreground">{label}</span>
                <div className="h-2.5 overflow-hidden rounded-[3px] bg-muted/60">
                  <div
                    className="h-full min-w-[2%] rounded-[3px] bg-(--records-chart-accent,#3b82f6) transition-[width] duration-150"
                    style={{
                      width: `${(Math.abs(value) / segmentMax) * 100}%`,
                    }}
                  />
                </div>
                <span
                  className="text-right font-mono font-medium text-foreground tabular-nums"
                  data-slot="sql-segment-value"
                >
                  {model.formatMeasure(value, format)}
                </span>
              </div>
            ))}
          </div>
        </ChartPanel>
      </div>
    </div>
  );
}

function QueryCell({ element }: { element: ElementNode }) {
  const { controls, results, table } = useNotebook();
  const cellId = typeof element.cellId === 'string' ? element.cellId : '';
  const sql = typeof element.sql === 'string' ? element.sql : '';
  const [draft, setDraft] = React.useState({ base: sql, text: sql });
  const [toggled, setToggled] = React.useState<boolean | null>(null);
  const open = toggled ?? !element.collapsed;
  const text = draft.base === sql ? draft.text : sql;
  const result = results[cellId];
  const error = result?.error;
  const run = () => controls?.runCell(cellId, text);
  const stats = result
    ? `${result.elapsedMs.toFixed(1)} ms · ${result.rows.length} rows · ${model.formatCount(table.rowCount)} scanned`
    : 'ready';
  return (
    <div
      className={cn(CARD_CLS, error && 'border-rose-500/50 bg-rose-500/5')}
      data-slot={`sql-cell-${cellId}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-muted/35 px-3 py-1.5 text-xs select-none">
        <button
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 font-mono font-medium"
          type="button"
          onClick={() => setToggled(!open)}
        >
          <ChevronRightIcon
            className={cn('size-4 text-muted-foreground', open && 'rotate-90')}
          />
          <span className="rounded bg-blue-500/12 px-1.5 py-0.5 font-semibold text-blue-700 dark:text-blue-300">
            SQL
          </span>
          {cellId}
        </button>
        <span
          className={cn(
            'font-mono text-muted-foreground tabular-nums max-sm:order-1 max-sm:w-full sm:ml-auto',
            error &&
              'rounded-full bg-rose-500/15 px-2 py-0.5 font-sans font-medium text-rose-700 dark:text-rose-300'
          )}
          data-slot={cellId === 'revenue_by_month' ? 'sql-query-latency' : null}
        >
          {error ? 'Did not run' : stats}
        </span>
        <button
          className={cn(
            BTN_CLS,
            'max-sm:ml-auto',
            text.trim() !== sql.trim() &&
              'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
          )}
          data-slot={`sql-cell-run-${cellId}`}
          type="button"
          onClick={run}
        >
          ▶ Run
        </button>
      </div>
      {open && (
        <div className="relative grid grid-cols-1 border-t border-border/60 focus-within:bg-muted/25">
          <pre aria-hidden="true" className={SQL_CODE_CLS}>
            {highlightSql(`${text}\n`)}
          </pre>
          <textarea
            aria-label={`SQL query for ${cellId}`}
            className={SQL_INPUT_CLS}
            data-slot={`sql-cell-input-${cellId}`}
            rows={1}
            spellCheck={false}
            value={text}
            onChange={(e) => setDraft({ base: sql, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                run();
              }
            }}
          />
        </div>
      )}
      {open && error && (
        <div
          className="border-t border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200"
          data-slot={`sql-cell-error-${cellId}`}
          role="alert"
        >
          {error}
        </div>
      )}
    </div>
  );
}

const voidBlock = (
  key: string,
  Body: React.ComponentType<{ element: ElementNode }>,
  properties = {}
) =>
  definePlugin({
    key,
    build: () => [
      schemaContribution(
        { element: { properties, group: 'block', void: true } },
        key
      ),
      nodeView({
        component: (p: React.ComponentProps<typeof EditorElement>) => (
          <EditorElement {...p} className="my-2">
            <div contentEditable={false}>
              <Body element={p.element as ElementNode} />
            </div>
            {p.children}
          </EditorElement>
        ),
        type: key,
      }),
    ],
  });

const blk = (type: string, text = '', p = {}) => ({
  children: [{ text }],
  type,
  ...p,
});
export const NOTEBOOK_EDITOR = {
  initialValue: [
    blk('heading', data.PRESETS.parquet.title, { level: 1 }),
    blk('sqlInsight'),
    blk('sqlFilterBar'),
    blk('sqlChart'),
    ...data.SALES_CELLS.map(({ id, sql }, i) =>
      blk('sqlQueryCell', '', { cellId: id, collapsed: i > 0, sql })
    ),
    blk('paragraph', data.PRESETS.parquet.note),
  ],
  plugins: [
    ...BasicBlocksKit,
    ...BasicMarksKit,
    SqlNotebookPlugin,
    voidBlock('sqlInsight', Insight),
    voidBlock('sqlFilterBar', FilterBar),
    voidBlock('sqlChart', Charts),
    voidBlock('sqlQueryCell', QueryCell, {
      cellId: { kind: 'string', required: true },
      collapsed: { kind: 'boolean' },
      sql: { kind: 'string', required: true },
    }),
  ],
};
