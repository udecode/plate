'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlayIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import { definePlugin, type Element, property } from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';

import { SqlNotebookChartCard } from './sql-notebook-charts';
import { getDistinctValues, type NotebookTable } from './sql-notebook-dataset';
import type {
  NotebookCellSpec,
  NotebookFilters,
  NotebookSummaryMetrics,
  SqlQueryResult,
} from './sql-notebook-engine';

export type SqlNotebookRuntimeContextValue = Readonly<{
  cells: readonly NotebookCellSpec[];
  filters: NotebookFilters;
  onRunCell: (cellId: string, sql: string) => void;
  onUpdateFilters: (patch: Partial<NotebookFilters>) => void;
  results: Readonly<Record<string, SqlQueryResult>>;
  summary: NotebookSummaryMetrics;
  table: NotebookTable;
}>;

export const SqlNotebookContext =
  React.createContext<SqlNotebookRuntimeContextValue | null>(null);

function useSqlNotebookContext() {
  const ctx = React.useContext(SqlNotebookContext);

  if (!ctx) {
    throw new Error('SqlNotebook blocks must render inside SqlNotebookContext');
  }

  return ctx;
}

export const SQL_FILTER_BAR_TYPE = 'sqlFilterBar' as const;
export const SQL_CHART_TYPE = 'sqlChart' as const;
export const SQL_QUERY_CELL_TYPE = 'sqlQueryCell' as const;

export type SqlFilterBarNode = Element &
  Readonly<{
    type: typeof SQL_FILTER_BAR_TYPE;
  }>;

export type SqlChartNode = Element &
  Readonly<{
    type: typeof SQL_CHART_TYPE;
  }>;

export type SqlQueryCellNode = Element &
  Readonly<{
    cellId: string;
    collapsed?: boolean;
    type: typeof SQL_QUERY_CELL_TYPE;
  }>;

const BaseSqlFilterBarPlugin = definePlugin(SQL_FILTER_BAR_TYPE, {
  schema: {
    element: {
      void: 'block',
    },
  },
});

const BaseSqlChartPlugin = definePlugin(SQL_CHART_TYPE, {
  schema: {
    element: {
      void: 'block',
    },
  },
});

const BaseSqlQueryCellPlugin = definePlugin(SQL_QUERY_CELL_TYPE, {
  schema: {
    element: {
      properties: {
        cellId: property.string({ required: true }),
        collapsed: property.boolean(),
      },
      void: 'block',
    },
  },
});

const SqlFilterBarPlugin = toReactPlugin(BaseSqlFilterBarPlugin);
const SqlChartPlugin = toReactPlugin(BaseSqlChartPlugin);
const SqlQueryCellPlugin = toReactPlugin(BaseSqlQueryCellPlugin);

function FilterPillGroup({
  label,
  onSelect,
  options,
  slotPrefix,
  value,
}: Readonly<{
  label: string;
  onSelect: (next: string) => void;
  options: readonly string[];
  slotPrefix: string;
  value: string;
}>) {
  return (
    <div className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-background px-1.5 py-0.5">
      <span className="pl-1 text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <div className="inline-flex items-center gap-0.5" role="group">
        {options.map((option) => {
          const active = value === option;

          return (
            <button
              key={option}
              aria-pressed={active}
              className={cn(
                'rounded-full px-2 py-0.5 text-xs font-medium transition-colors',
                active
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
              data-slot={`${slotPrefix}-${option.toLowerCase()}`}
              type="button"
              onClick={() => onSelect(option)}
            >
              {option}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SqlFilterBarElement(
  props: EditorElementProps<typeof SqlFilterBarPlugin>
) {
  const { filters, onUpdateFilters, table } = useSqlNotebookContext();
  const regions = ['All', ...getDistinctValues(table, 'region', 4)];
  const plans = ['All', ...getDistinctValues(table, 'plan', 4)];
  const quarters = ['All', ...getDistinctValues(table, 'quarter', 4)];
  const hasStandardFilters =
    regions.length > 1 || plans.length > 1 || 'mrr' in table.columnMap;

  return (
    <EditorElement {...props} className="my-2">
      <div
        className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-muted/35 px-3 py-1.5 select-none"
        contentEditable={false}
        data-slot="sql-filter-bar"
      >
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <SlidersHorizontalIcon className="size-3.5" />
          <span>Filters</span>
        </div>

        {hasStandardFilters ? (
          <>
            {regions.length > 1 && (
              <FilterPillGroup
                label="Region"
                options={regions}
                slotPrefix="filter-region"
                value={filters.region}
                onSelect={(region) => onUpdateFilters({ region })}
              />
            )}

            {plans.length > 1 && (
              <FilterPillGroup
                label="Plan"
                options={plans}
                slotPrefix="filter-plan"
                value={filters.plan}
                onSelect={(plan) => onUpdateFilters({ plan })}
              />
            )}

            {quarters.length > 1 && (
              <FilterPillGroup
                label="Quarter"
                options={quarters}
                slotPrefix="filter-quarter"
                value={filters.quarter}
                onSelect={(quarter) => onUpdateFilters({ quarter })}
              />
            )}

            {'mrr' in table.columnMap && (
              <label
                className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-background px-2.5 py-0.5 text-xs"
                data-slot="filter-min-mrr-pill"
              >
                <span className="font-medium text-muted-foreground">
                  Min MRR
                </span>
                <input
                  aria-label="Minimum MRR filter"
                  className="h-5 w-24 cursor-pointer accent-blue-600 sm:w-28"
                  data-slot="filter-min-mrr-slider"
                  max={12_000}
                  min={0}
                  step={250}
                  type="range"
                  value={filters.minMrr}
                  onChange={(event) =>
                    onUpdateFilters({ minMrr: Number(event.target.value) })
                  }
                  onPointerDown={(event) => {
                    const input = event.currentTarget;
                    const rect = input.getBoundingClientRect();
                    if (rect.width <= 0) return;
                    const ratio = Math.min(
                      1,
                      Math.max(0, (event.clientX - rect.left) / rect.width)
                    );
                    const snapped = Math.round((ratio * 12_000) / 250) * 250;
                    onUpdateFilters({ minMrr: snapped });
                    input.setPointerCapture?.(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    if (event.buttons !== 1) return;
                    const input = event.currentTarget;
                    const rect = input.getBoundingClientRect();
                    if (rect.width <= 0) return;
                    const ratio = Math.min(
                      1,
                      Math.max(0, (event.clientX - rect.left) / rect.width)
                    );
                    const snapped = Math.round((ratio * 12_000) / 250) * 250;
                    if (snapped !== filters.minMrr) {
                      onUpdateFilters({ minMrr: snapped });
                    }
                  }}
                />
                <span
                  className="min-w-[46px] text-right font-mono font-semibold text-foreground tabular-nums"
                  data-slot="filter-min-mrr-value"
                >
                  ${filters.minMrr.toLocaleString('en-US')}
                </span>
              </label>
            )}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">
            Custom schema ({table.columns.map((c) => c.name).join(', ')}) — edit
            the SQL cell below to slice live.
          </span>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

function SqlChartElement(props: EditorElementProps<typeof SqlChartPlugin>) {
  const { results, summary } = useSqlNotebookContext();

  return (
    <EditorElement {...props} className="my-2">
      <div contentEditable={false}>
        <SqlNotebookChartCard
          primaryResult={results.revenue_by_month}
          segmentResult={results.segment_breakdown}
          summary={summary}
        />
      </div>
      {props.children}
    </EditorElement>
  );
}

function SqlQueryCellElement(
  props: EditorElementProps<typeof SqlQueryCellPlugin>
) {
  const { cells, onRunCell, results } = useSqlNotebookContext();
  const { cellId } = props.element;
  const cell = cells.find((item) => item.id === cellId);
  const result = results[cellId];

  const [draftOverride, setDraftOverride] = React.useState<Readonly<{
    baseSql: string;
    text: string;
  }> | null>(null);
  const [expandedOverride, setExpandedOverride] = React.useState<
    boolean | null
  >(null);
  const [showRows, setShowRows] = React.useState(false);

  if (!cell) {
    return <EditorElement {...props}>{props.children}</EditorElement>;
  }

  const draftSql =
    draftOverride?.baseSql === cell.sql ? draftOverride.text : cell.sql;
  const expanded = expandedOverride ?? !props.element.collapsed;
  const isDirty = draftSql.trim() !== cell.sql.trim();
  const isBlocked = Boolean(result?.error);

  return (
    <EditorElement {...props} className="my-2">
      <div
        className={cn(
          'overflow-hidden rounded-xl border bg-background shadow-xs transition-colors',
          isBlocked ? 'border-rose-500/50 bg-rose-500/5' : 'border-border/80'
        )}
        contentEditable={false}
        data-slot={`sql-cell-${cell.id}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-1.5 select-none">
          <button
            className="inline-flex items-center gap-1.5 text-left text-xs font-medium text-foreground"
            type="button"
            onClick={() => setExpandedOverride(!expanded)}
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            )}
            <span className="rounded bg-blue-500/12 px-1.5 py-0.5 font-mono text-xs font-semibold text-blue-700 uppercase dark:text-blue-300">
              SQL
            </span>
            <span className="font-mono text-xs">{cell.title}</span>
          </button>

          <div className="flex items-center gap-2">
            {isBlocked ? (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                data-slot={`sql-cell-policy-blocked-${cell.id}`}
              >
                <ShieldAlertIcon className="size-3" />
                Blocked
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground tabular-nums"
                suppressHydrationWarning
              >
                <ShieldCheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                {result
                  ? `${result.elapsedMs.toFixed(1)} ms · ${result.rows.length} rows`
                  : 'ready'}
              </span>
            )}

            {result && !result.error && result.rows.length > 0 && (
              <button
                className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                type="button"
                onClick={() => setShowRows((prev) => !prev)}
              >
                {showRows ? 'Hide rows' : 'Rows'}
              </button>
            )}

            <button
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium transition-colors',
                isDirty
                  ? 'bg-blue-600 text-white hover:bg-blue-700'
                  : 'border border-border/70 bg-background text-foreground hover:bg-muted'
              )}
              data-slot={`sql-cell-run-${cell.id}`}
              type="button"
              onClick={() => onRunCell(cell.id, draftSql)}
            >
              <PlayIcon className="size-2.5 fill-current" />
              Run
            </button>
          </div>
        </div>

        {expanded && (
          <div className="p-2.5">
            <textarea
              aria-label={`SQL query for ${cell.title}`}
              className="min-h-[88px] w-full resize-y rounded-lg border border-border/60 bg-muted/25 px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-blue-500/60"
              data-slot={`sql-cell-input-${cell.id}`}
              spellCheck={false}
              value={draftSql}
              onChange={(event) =>
                setDraftOverride({
                  baseSql: cell.sql,
                  text: event.target.value,
                })
              }
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault();
                  onRunCell(cell.id, draftSql);
                }
              }}
            />

            {result?.error && (
              <div
                className="mt-2 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
                data-slot={`sql-cell-error-${cell.id}`}
                role="alert"
              >
                <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>{result.error}</span>
              </div>
            )}

            {showRows && result && !result.error && result.rows.length > 0 && (
              <div className="mt-2 max-h-40 overflow-auto rounded-lg border border-border/70">
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 bg-muted/60 text-muted-foreground">
                    <tr>
                      {result.columns.map((col) => (
                        <th key={col} className="px-2.5 py-1 font-medium">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {result.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="hover:bg-muted/30">
                        {result.columns.map((col) => {
                          const val = row[col];

                          return (
                            <td key={col} className="px-2.5 py-1">
                              {typeof val === 'number'
                                ? val.toLocaleString('en-US')
                                : String(val ?? '')}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const SqlNotebookKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  SqlFilterBarPlugin.configure({ component: SqlFilterBarElement }),
  SqlChartPlugin.configure({ component: SqlChartElement }),
  SqlQueryCellPlugin.configure({ component: SqlQueryCellElement }),
] as const;
