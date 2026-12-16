'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DatabaseIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  UploadIcon,
} from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import {
  buildPresetDataset,
  formatBytes,
  isParquetHeader,
  type NotebookTable,
  parseCsvToNotebookTable,
  type PresetDatasetId,
} from './sql-notebook-dataset';
import {
  bootDuckDbWasmClient,
  type DuckDbRuntimeState,
  type DuckDbWasmClient,
} from './sql-notebook-duckdb';
import {
  buildAutoSqlForCustomTable,
  createNotebookCalcDag,
  DEFAULT_NOTEBOOK_FILTERS,
  DEFAULT_SQL_CELLS,
  type NotebookCellSpec,
  type NotebookFilters,
  type NotebookSummaryMetrics,
  serializeNotebookMarkdown,
  type SqlQueryResult,
} from './sql-notebook-engine';
import {
  SQL_CHART_TYPE,
  SQL_FILTER_BAR_TYPE,
  SQL_QUERY_CELL_TYPE,
  SqlNotebookContext,
  SqlNotebookKit,
} from './sql-notebook-plugin';

const INITIAL_DOC_VALUE = [
  {
    children: [{ text: 'Q4 SaaS Revenue Notebook' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Drop any CSV or Parquet file onto this Markdown document and scrub a filter pill to re-query 50,000 rows locally in the browser.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    type: SQL_FILTER_BAR_TYPE,
  },
  {
    children: [{ text: '' }],
    type: SQL_CHART_TYPE,
  },
  {
    cellId: 'revenue_by_month',
    children: [{ text: '' }],
    collapsed: false,
    type: SQL_QUERY_CELL_TYPE,
  },
  {
    children: [
      {
        text: 'Enterprise expansion drives the Q4 inflection. Edit prose directly or inspect the segment query below.',
      },
    ],
    type: 'paragraph',
  },
  {
    cellId: 'segment_breakdown',
    children: [{ text: '' }],
    collapsed: true,
    type: SQL_QUERY_CELL_TYPE,
  },
];

type ViewMode = 'markdown' | 'notebook';

type DropNotice = Readonly<{
  kind: 'error' | 'ok';
  text: string;
}>;

function computeSummaryFromPrimary(
  primary: SqlQueryResult | undefined
): NotebookSummaryMetrics {
  if (!primary || primary.error || primary.rows.length === 0) {
    return {
      accounts: 0,
      avgMrr: 0,
      expansionMrr: 0,
      totalArr: 0,
      totalMrr: 0,
    };
  }

  let totalMrr = 0;
  let expansionMrr = 0;
  let accounts = 0;

  for (const row of primary.rows) {
    const rev = Number(row.revenue ?? row.mrr ?? row.sum_mrr ?? 0);
    const exp = Number(row.expansion ?? row.expansion_mrr ?? 0);
    const cnt = Number(row.accounts ?? row.count_rows ?? 0);

    if (Number.isFinite(rev)) totalMrr += rev;
    if (Number.isFinite(exp)) expansionMrr += exp;
    if (Number.isFinite(cnt)) accounts += cnt;
  }

  return {
    accounts,
    avgMrr: accounts > 0 ? Math.round(totalMrr / accounts) : 0,
    expansionMrr,
    totalArr: totalMrr * 12,
    totalMrr,
  };
}

export function SqlNotebookWorkbench({
  className,
}: Readonly<{
  className?: string;
}>) {
  const [table, setTable] = React.useState<NotebookTable>(() =>
    buildPresetDataset('saas-revenue')
  );
  const [activePreset, setActivePreset] = React.useState<
    PresetDatasetId | 'custom'
  >('saas-revenue');
  const [filters, setFilters] = React.useState<NotebookFilters>(
    DEFAULT_NOTEBOOK_FILTERS
  );
  const [cells, setCells] =
    React.useState<readonly NotebookCellSpec[]>(DEFAULT_SQL_CELLS);
  const [viewMode, setViewMode] = React.useState<ViewMode>('notebook');
  const [isDragOver, setIsDragOver] = React.useState(false);
  const [dropNotice, setDropNotice] = React.useState<DropNotice | null>(null);
  const [copiedMd, setCopiedMd] = React.useState(false);

  const [duckDbState, setDuckDbState] = React.useState<DuckDbRuntimeState>({
    kind: 'loading',
  });
  const duckDbRef = React.useRef<DuckDbWasmClient | null>(null);
  const querySeqRef = React.useRef(0);
  const versionSeqRef = React.useRef(2);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [calcDag] = React.useState(() =>
    createNotebookCalcDag(table, filters, DEFAULT_SQL_CELLS)
  );

  const [results, setResults] = React.useState<
    Readonly<Record<string, SqlQueryResult>>
  >(() => calcDag.getResults());
  const [summary, setSummary] = React.useState<NotebookSummaryMetrics>(() =>
    calcDag.getSummary()
  );

  const editor = useCreateEditor(
    {
      initialValue: structuredClone(INITIAL_DOC_VALUE),
      plugins: SqlNotebookKit,
    },
    []
  );

  const runAsyncDuckDbPass = React.useCallback(
    async (
      nextCells: readonly NotebookCellSpec[],
      nextFilters: NotebookFilters,
      seq: number
    ) => {
      const client = duckDbRef.current;

      if (!client) return;

      const entries = await Promise.all(
        nextCells.map(
          async (cell) =>
            [cell.id, await client.query(cell.sql, nextFilters)] as const
        )
      );

      if (querySeqRef.current !== seq) return;

      const nextResults: Record<string, SqlQueryResult> = {};

      for (const [id, result] of entries) {
        nextResults[id] = result;
      }

      setResults(nextResults);
      setSummary(computeSummaryFromPrimary(nextResults.revenue_by_month));
    },
    []
  );

  const executeNotebook = React.useCallback(
    (
      nextTable: NotebookTable,
      nextFilters: NotebookFilters,
      nextCells: readonly NotebookCellSpec[],
      syncDuckDbTable: boolean
    ) => {
      querySeqRef.current += 1;
      const seq = querySeqRef.current;

      calcDag.updateDataset(nextTable);
      calcDag.updateCells(nextCells);
      calcDag.updateFilters(nextFilters);
      setResults(calcDag.getResults());
      setSummary(calcDag.getSummary());

      const client = duckDbRef.current;

      if (client) {
        const work = syncDuckDbTable
          ? client
              .registerTable(nextTable)
              .then(() => runAsyncDuckDbPass(nextCells, nextFilters, seq))
          : runAsyncDuckDbPass(nextCells, nextFilters, seq);

        void work.catch(() => {
          // Local columnar engine already painted deterministic results
        });
      }
    },
    [calcDag, runAsyncDuckDbPass]
  );

  React.useEffect(() => {
    let cancelled = false;

    void bootDuckDbWasmClient(buildPresetDataset('saas-revenue'))
      .then(({ client, version }) => {
        if (cancelled) {
          void client.dispose();

          return;
        }
        duckDbRef.current = client;
        setDuckDbState({ kind: 'ready', version });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setDuckDbState({
          kind: 'unavailable',
          reason:
            error instanceof Error
              ? error.message
              : 'DuckDB-WASM CDN unavailable',
        });
      });

    return () => {
      cancelled = true;
      const client = duckDbRef.current;
      duckDbRef.current = null;
      if (client) {
        void client.dispose();
      }
    };
  }, []);

  const handleUpdateFilters = React.useCallback(
    (patch: Partial<NotebookFilters>) => {
      const next = { ...filters, ...patch };
      setFilters(next);
      executeNotebook(table, next, cells, false);
    },
    [cells, executeNotebook, filters, table]
  );

  const handleRunCell = React.useCallback(
    (cellId: string, sql: string) => {
      const next = cells.map((cell) =>
        cell.id === cellId ? { ...cell, sql } : cell
      );
      setCells(next);
      executeNotebook(table, filters, next, false);
    },
    [cells, executeNotebook, filters, table]
  );

  const handleSelectPreset = React.useCallback(
    (presetId: PresetDatasetId) => {
      const started = performance.now();
      const nextTable = buildPresetDataset(presetId);
      const nextFilters = DEFAULT_NOTEBOOK_FILTERS;
      const nextCells = DEFAULT_SQL_CELLS;

      setActivePreset(presetId);
      setTable(nextTable);
      setFilters(nextFilters);
      setCells(nextCells);
      executeNotebook(nextTable, nextFilters, nextCells, true);

      const elapsed = Math.max(
        0.5,
        Number((performance.now() - started).toFixed(1))
      );
      setDropNotice({
        kind: 'ok',
        text: `Mounted ${nextTable.fileName} · ${nextTable.rowCount.toLocaleString('en-US')} rows in ${elapsed} ms`,
      });
    },
    [executeNotebook]
  );

  const handleIngestFile = React.useCallback(
    async (file: File) => {
      const started = performance.now();
      const lower = file.name.toLowerCase();

      try {
        if (lower.endsWith('.parquet')) {
          const bytes = new Uint8Array(await file.arrayBuffer());

          if (!isParquetHeader(bytes)) {
            setDropNotice({
              kind: 'error',
              text: `${file.name} does not start with a valid PAR1 Parquet header.`,
            });

            return;
          }

          const client = duckDbRef.current;

          if (!client) {
            setDropNotice({
              kind: 'error',
              text: 'DuckDB-WASM worker is still initializing. Retry the Parquet drop in a moment.',
            });

            return;
          }

          const { rowCount } = await client.registerParquetBuffer(
            file.name,
            bytes
          );
          const elapsed = Math.max(
            1,
            Number((performance.now() - started).toFixed(1))
          );

          versionSeqRef.current += 1;
          const nextTable: NotebookTable = {
            ...table,
            description: `${rowCount.toLocaleString('en-US')} rows mounted from ${file.name} via DuckDB-WASM`,
            fileName: file.name,
            fileSizeBytes: bytes.byteLength,
            format: 'parquet',
            label: file.name,
            rowCount,
            version: versionSeqRef.current,
          };

          setActivePreset('custom');
          setTable(nextTable);
          querySeqRef.current += 1;
          await runAsyncDuckDbPass(cells, filters, querySeqRef.current);
          setDropNotice({
            kind: 'ok',
            text: `Mounted ${file.name} · ${rowCount.toLocaleString('en-US')} rows via DuckDB-WASM in ${elapsed} ms`,
          });

          return;
        }

        const text = await file.text();
        versionSeqRef.current += 1;
        const parsed = parseCsvToNotebookTable(
          text,
          file.name,
          versionSeqRef.current
        );
        const hasSalesSchema =
          'month' in parsed.columnMap && 'mrr' in parsed.columnMap;
        const nextCells = hasSalesSchema
          ? DEFAULT_SQL_CELLS
          : [
              {
                id: 'revenue_by_month',
                sql: buildAutoSqlForCustomTable(parsed),
                title: 'revenue_by_month',
              },
              DEFAULT_SQL_CELLS[1],
            ];
        const nextFilters = DEFAULT_NOTEBOOK_FILTERS;

        setActivePreset('custom');
        setTable(parsed);
        setFilters(nextFilters);
        setCells(nextCells);
        executeNotebook(parsed, nextFilters, nextCells, true);

        const elapsed = Math.max(
          0.5,
          Number((performance.now() - started).toFixed(1))
        );
        setDropNotice({
          kind: 'ok',
          text: `Mounted ${parsed.fileName} · ${parsed.rowCount.toLocaleString('en-US')} rows in ${elapsed} ms`,
        });
      } catch (error) {
        setDropNotice({
          kind: 'error',
          text:
            error instanceof Error
              ? error.message
              : `Could not read ${file.name}.`,
        });
      }
    },
    [cells, executeNotebook, filters, runAsyncDuckDbPass, table]
  );

  const primaryResult = results.revenue_by_month;
  const activeEngineLabel =
    primaryResult?.engine === 'duckdb-wasm' || duckDbState.kind === 'ready'
      ? 'DuckDB-WASM'
      : 'Columnar SQL';

  const markdownSource = serializeNotebookMarkdown({
    cells,
    filters,
    summary,
    table,
    title: 'Q4 SaaS Revenue Notebook',
  });

  const contextValue = React.useMemo(
    () => ({
      cells,
      filters,
      onRunCell: handleRunCell,
      onUpdateFilters: handleUpdateFilters,
      results,
      summary,
      table,
    }),
    [
      cells,
      filters,
      handleRunCell,
      handleUpdateFilters,
      results,
      summary,
      table,
    ]
  );

  const handleCopyMarkdown = () => {
    void navigator.clipboard?.writeText(markdownSource);
    setCopiedMd(true);
    window.setTimeout(() => setCopiedMd(false), 1600);
  };

  return (
    <div
      className={cn(
        'relative flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="sql-notebook"
      onDragEnter={(event) => {
        event.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return;
        }
        setIsDragOver(false);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragOver(true);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setIsDragOver(false);
        const file = event.dataTransfer.files?.[0];
        if (file) {
          void handleIngestFile(file);
        }
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-background/95 px-3 py-2 select-none">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 py-1 text-xs font-medium"
            data-slot="sql-active-dataset"
          >
            <DatabaseIcon className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <MiddleTruncate className="max-w-[170px] font-mono text-xs">
              {table.fileName}
            </MiddleTruncate>
            <span className="shrink-0 font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {table.rowCount.toLocaleString('en-US')} rows ·{' '}
              {formatBytes(table.fileSizeBytes)}
            </span>
          </div>

          <div className="inline-flex items-center gap-1">
            <button
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                activePreset === 'saas-revenue'
                  ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
              )}
              data-slot="sql-preset-parquet"
              type="button"
              onClick={() => handleSelectPreset('saas-revenue')}
            >
              50k Parquet
            </button>
            <button
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                activePreset === 'usage-billing'
                  ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
              )}
              data-slot="sql-preset-csv"
              type="button"
              onClick={() => handleSelectPreset('usage-billing')}
            >
              <FileSpreadsheetIcon className="size-3" />
              50k CSV
            </button>
            <button
              className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
              data-slot="sql-upload-trigger"
              type="button"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadIcon className="size-3" />
              Drop file
            </button>
            <input
              ref={fileInputRef}
              accept=".csv,.tsv,.parquet"
              aria-label="Upload CSV or Parquet file"
              className="hidden"
              data-slot="sql-file-input"
              type="file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void handleIngestFile(file);
                }
                event.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/35 px-2.5 py-1 text-xs font-medium"
            data-slot="sql-engine-badge"
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                duckDbState.kind === 'ready' ? 'bg-emerald-500' : 'bg-blue-500'
              )}
            />
            <span>{activeEngineLabel}</span>
            <span className="text-muted-foreground">· 0 server</span>
          </div>

          <div
            className="inline-flex items-center rounded-lg border border-border/70 bg-muted/40 p-0.5"
            role="group"
          >
            <button
              aria-pressed={viewMode === 'notebook'}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                viewMode === 'notebook'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              data-slot="sql-view-notebook"
              type="button"
              onClick={() => setViewMode('notebook')}
            >
              <FileTextIcon className="size-3" />
              Notebook
            </button>
            <button
              aria-pressed={viewMode === 'markdown'}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                viewMode === 'markdown'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              data-slot="sql-view-markdown"
              type="button"
              onClick={() => setViewMode('markdown')}
            >
              <Code2Icon className="size-3" />
              Raw .md
            </button>
          </div>
        </div>
      </header>

      {dropNotice && (
        <div
          className={cn(
            'flex shrink-0 items-center justify-between border-b px-3 py-1.5 text-xs',
            dropNotice.kind === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
          )}
          data-slot="sql-drop-notice"
        >
          <span className="truncate font-mono text-xs">{dropNotice.text}</span>
          <button
            className="ml-3 shrink-0 text-xs underline opacity-75 hover:opacity-100"
            type="button"
            onClick={() => setDropNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-hidden rounded-xl border border-border/80 bg-background shadow-xs">
          {viewMode === 'markdown' ? (
            <div
              className="flex min-h-0 flex-1 flex-col"
              data-slot="sql-markdown-pane"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-4 py-2 text-xs">
                <span className="font-mono text-muted-foreground">
                  q4-revenue-notebook.md
                </span>
                <button
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-0.5 text-xs font-medium hover:bg-muted"
                  type="button"
                  onClick={handleCopyMarkdown}
                >
                  {copiedMd ? (
                    <>
                      <CheckIcon className="size-3 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3" />
                      Copy .md
                    </>
                  )}
                </button>
              </div>
              <pre
                className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-foreground"
                data-slot="sql-markdown-source"
              >
                {markdownSource}
              </pre>
            </div>
          ) : (
            <SqlNotebookContext.Provider value={contextValue}>
              <EditorRoot editor={editor}>
                <EditorFrame className="min-h-0 flex-1 overflow-y-auto">
                  <EditorContainer className="h-auto min-h-full">
                    <Editor
                      aria-label="SQL in Markdown BI Notebook"
                      className="px-5 py-3 text-sm leading-relaxed sm:px-6 sm:py-3.5 [&_h1:first-child]:mt-0"
                      variant="none"
                    />
                  </EditorContainer>
                </EditorFrame>
              </EditorRoot>
            </SqlNotebookContext.Provider>
          )}
        </div>

        {isDragOver && (
          <div
            className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-blue-500 bg-background/90 backdrop-blur-xs"
            data-slot="sql-drop-overlay"
          >
            <UploadIcon className="mb-2 size-7 text-blue-600 dark:text-blue-400" />
            <p className="text-sm font-semibold text-foreground">
              Drop CSV or Parquet into DuckDB-WASM
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Queries run 100% locally in your browser with zero server upload
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
