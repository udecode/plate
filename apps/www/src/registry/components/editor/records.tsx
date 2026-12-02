'use client';

import { cn } from 'cn';
import {
  ChevronsUpDown,
  Code2Icon,
  Columns3Icon,
  DownloadIcon,
  Grid2X2,
  ListIcon,
  Radical,
  SearchIcon,
  TableIcon,
} from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelector,
  usePluginStore,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import {
  type BasesViewType,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  type WorkspaceRecord,
  evaluateBasesQuery,
  evaluateLedgerTable,
  exportLedgerCsv,
  formatFormulaScalar,
  formatRoundedDecimal,
  parseBasesQuerySpec,
} from './records-engine';
import { BaseRecordsQueryPlugin } from './records-plugin';
import { TableCellElement, TableElement, TableRowElement } from './table';

const LedgerTableContext = React.createContext<LedgerEvaluation | null>(null);
const EMPTY_RECORDS: readonly WorkspaceRecord[] = [];

export function LedgerTableElement(
  props: EditorElementProps<typeof TablePlugin>
) {
  const readOnly = useEditorReadOnly();
  const authoredView = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      return authored.installed ? authored.read.view() : null;
    },
    { dependsOn: 'authored' }
  );
  const authoredPreview = authoredView !== null && 'preview' in authoredView;
  // Plite's 'accepted' preview rejects pending suggestions (original document).
  const authoredMode: 'accepted' | 'original' =
    authoredPreview && authoredView.preview === 'accepted'
      ? 'original'
      : 'accepted';
  const hasControls = !readOnly && !authoredPreview;

  // Subscribe to live table content changes because Plite's element memo equality
  // ignores descendant text mutations on ancestor elements.
  const evaluation = useEditorSelector(
    (ed) => {
      const { id } = props.element;
      const liveTable =
        (id
          ? (ed.read.nodes.byId(id)?.node as LedgerTableNodeLike | undefined)
          : undefined) ?? props.element;
      return evaluateLedgerTable(
        liveTable,
        authoredMode === 'original' ? { authoredMode } : undefined
      );
    },
    { dependsOn: ['text', 'structure', 'properties', 'authored'] }
  );

  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const hasSummaries =
    evaluation.formulaCount > 0 ||
    evaluation.summaries.some((s) => s.sum !== null);

  const handleExportCsv = React.useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const csv = exportLedgerCsv(evaluation, { includeSummaries: true });
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(csv).catch(() => {});
      }
      setCopiedCsv(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedCsv(false);
      }, 1800);
    },
    [evaluation]
  );

  return (
    <LedgerTableContext value={evaluation}>
      <TableElement {...props}>
        {props.children}
        {hasSummaries && evaluation.colCount > 0 && (
          <tr
            className="border-t border-border bg-muted/40 text-xs text-muted-foreground select-none"
            contentEditable={false}
            data-editor-root-chrome-ignore="true"
            data-ledger-summary-row="true"
          >
            {hasControls && <td aria-hidden="true" data-table-control-col="" />}
            {evaluation.summaries.map((summary, idx) => (
              <td
                key={summary.col}
                className="border-e border-border px-3 py-1.5 align-middle last:border-e-0"
              >
                <div className="flex flex-col gap-1">
                  {summary.sum && (
                    <div className="flex flex-col gap-0.5">
                      <span className="font-mono font-medium text-foreground">
                        SUM {formatRoundedDecimal(summary.sum.value, 2)}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        AVG{' '}
                        {summary.avg
                          ? formatRoundedDecimal(summary.avg.value, 2)
                          : '-'}{' '}
                        · N={summary.count}
                      </span>
                    </div>
                  )}
                  {idx === 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 font-medium whitespace-nowrap text-foreground">
                        <Radical className="size-3.5 shrink-0" />
                        Ledger ({evaluation.formulaCount} fx)
                      </span>
                      <button
                        aria-label="Copy formula-safe CSV"
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
                        data-ledger-export-csv="true"
                        type="button"
                        onClick={handleExportCsv}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                      >
                        <DownloadIcon className="size-3" />
                        {copiedCsv ? 'Copied CSV' : 'CSV'}
                      </button>
                    </div>
                  )}
                </div>
              </td>
            ))}
          </tr>
        )}
      </TableElement>
    </LedgerTableContext>
  );
}

export function LedgerTableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const editor = useEditor();
  const evaluation = React.useContext(LedgerTableContext);
  const { element } = props;

  const cellCoords = useElementSelector(
    TablePlugin,
    () => editor.plugin(TablePlugin).read.cell({ at: element }),
    {
      equalityFn: (next, previous) =>
        next?.col === previous?.col && next?.row === previous?.row,
    }
  );

  const cellResult =
    evaluation && cellCoords
      ? evaluation.cellByCoord.get(`${cellCoords.row}:${cellCoords.col}`)
      : undefined;

  if (!cellResult?.isFormula) {
    return <TableCellElement {...props} />;
  }

  return (
    <TableCellElement {...props}>
      {props.children}
      <div
        className={cn(
          'mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-xs font-medium select-none',
          cellResult.error
            ? 'bg-destructive/15 text-destructive'
            : 'bg-primary/10 text-primary'
        )}
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
        data-ledger-error={cellResult.error ?? undefined}
        data-ledger-result={cellResult.display}
        title={cellResult.formula}
      >
        <span>= {cellResult.display}</span>
      </div>
    </TableCellElement>
  );
}

export const LedgerTableKit = [
  TablePlugin.configure({
    component: LedgerTableElement,
    initialState: { defaultTableWidth: null },
  }),
  TableRowPlugin.configure({ component: TableRowElement }),
  TableCellPlugin.configure({ component: LedgerTableCellElement }),
];

export const RecordsQueryPlugin = toReactPlugin(BaseRecordsQueryPlugin);

const VIEW_TYPE_ICON: Record<BasesViewType, React.ReactNode> = {
  board: <Columns3Icon className="size-3.5" />,
  cards: <Grid2X2 className="size-3.5" />,
  list: <ListIcon className="size-3.5" />,
  table: <TableIcon className="size-3.5" />,
};

export function RecordsQueryElement(
  props: EditorElementProps<typeof RecordsQueryPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const records =
    usePluginStore(RecordsQueryPlugin, 'records') ?? EMPTY_RECORDS;
  const currentRecord =
    usePluginStore(RecordsQueryPlugin, 'currentRecord') ?? null;

  const parsed = React.useMemo(
    () => parseBasesQuerySpec(props.element.source ?? ''),
    [props.element.source]
  );

  const [activeViewName, setActiveViewName] = React.useState<string>(
    () => parsed.spec.views[0]?.name ?? 'Table'
  );
  const [search, setSearch] = React.useState('');
  const [sortOverride, setSortOverride] = React.useState<{
    direction: 'asc' | 'desc';
    property: string;
  } | null>(null);
  const [editingSource, setEditingSource] = React.useState(false);

  const effectiveViewName = parsed.spec.views.some(
    (v) => v.name === activeViewName
  )
    ? activeViewName
    : (parsed.spec.views[0]?.name ?? 'Table');

  const querySpecWithSort = React.useMemo(() => {
    if (!sortOverride) return parsed.spec;
    return {
      ...parsed.spec,
      views: parsed.spec.views.map((v) =>
        v.name === effectiveViewName ? { ...v, sort: [sortOverride] } : v
      ),
    };
  }, [effectiveViewName, parsed.spec, sortOverride]);

  const result = React.useMemo(
    () =>
      evaluateBasesQuery(querySpecWithSort, records, {
        currentRecord,
        search,
        viewName: effectiveViewName,
      }),
    [currentRecord, effectiveViewName, querySpecWithSort, records, search]
  );

  const toggleSort = React.useCallback((property: string) => {
    setSortOverride((prev) => {
      if (prev?.property === property) {
        return {
          direction: prev.direction === 'asc' ? 'desc' : 'asc',
          property,
        };
      }
      return { direction: 'asc', property };
    });
  }, []);

  const updateSource = React.useCallback(
    (nextSource: string) => {
      if (readOnly) return;
      editor.update((tx) => {
        tx.nodes.set({ source: nextSource }, { at: props.element });
      });
    },
    [editor, props.element, readOnly]
  );

  return (
    <EditorElement
      {...props}
      className="my-4 rounded-lg border border-border bg-card text-card-foreground shadow-xs"
    >
      <div
        className="select-none"
        contentEditable={false}
        data-records-query-view={result.view.type}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div
            aria-label="Query views"
            className="flex flex-wrap items-center gap-1"
            role="tablist"
          >
            {parsed.spec.views.map((view) => {
              const selected = view.name === result.view.name;
              return (
                <Button
                  key={view.name}
                  aria-selected={selected}
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  role="tab"
                  size="sm"
                  type="button"
                  variant={selected ? 'secondary' : 'ghost'}
                  onClick={() => {
                    setActiveViewName(view.name);
                    setSortOverride(null);
                  }}
                >
                  {VIEW_TYPE_ICON[view.type]}
                  {view.name}
                </Button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-0">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Filter records"
                className="h-7 w-32 max-w-full pl-7 text-xs sm:w-36"
                placeholder="Filter rows..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              {result.rows.length} / {result.totalMatched}
            </span>
            {!readOnly && (
              <Button
                aria-expanded={editingSource}
                className="h-7 gap-1 px-2 text-xs"
                size="sm"
                type="button"
                variant={editingSource ? 'secondary' : 'outline'}
                onClick={() => setEditingSource((open) => !open)}
              >
                <Code2Icon className="size-3.5" />
                .base
              </Button>
            )}
          </div>
        </div>

        {editingSource && !readOnly && (
          <div className="border-b border-border bg-muted/30 p-3">
            <Textarea
              aria-label="Base query YAML"
              className="min-h-36 font-mono text-xs"
              value={props.element.source ?? ''}
              onChange={(e) => updateSource(e.target.value)}
            />
          </div>
        )}

        {(parsed.diagnostics.length > 0 || result.diagnostics.length > 0) && (
          <div
            className="border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            role="alert"
          >
            {[...parsed.diagnostics, ...result.diagnostics].join(' · ')}
          </div>
        )}

        {result.view.type === 'board' ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
            {result.groups.map((group) => (
              <div
                key={group.key}
                className="min-w-0 rounded-md border border-border bg-muted/30 p-2.5"
                data-records-board-column={group.label}
              >
                <div className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs font-semibold">
                  <span className="truncate">{group.label}</span>
                  <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                    {group.rows.length}
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  {group.rows.map((row) => (
                    <div
                      key={row.id}
                      className="min-w-0 rounded border border-border bg-background p-2 text-xs shadow-2xs"
                    >
                      <div className="font-medium break-words text-foreground">
                        {formatFormulaScalar(
                          row.values[result.columns[0] ?? 'file.name'] ??
                            row.file.name
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                        {result.columns.slice(1).map((col) => {
                          const display = formatFormulaScalar(
                            row.values[col] ?? null
                          );
                          if (!display) return null;
                          return (
                            <span
                              key={col}
                              className="max-w-full truncate rounded bg-muted px-1.5 py-0.5"
                            >
                              {result.columnLabels[col] ?? col}: {display}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : result.view.type === 'cards' ? (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
            {result.rows.map((row) => (
              <div
                key={row.id}
                className="min-w-0 rounded-md border border-border bg-background p-3 text-xs shadow-2xs"
                data-records-card={row.id}
              >
                <div className="mb-2 text-sm font-semibold break-words text-foreground">
                  {formatFormulaScalar(
                    row.values[result.columns[0] ?? 'file.name'] ??
                      row.file.name
                  )}
                </div>
                <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
                  {result.columns.slice(1).map((col) => (
                    <React.Fragment key={col}>
                      <dt className="truncate text-muted-foreground">
                        {result.columnLabels[col] ?? col}
                      </dt>
                      <dd className="truncate text-right font-mono text-foreground">
                        {formatFormulaScalar(row.values[col] ?? null) || '-'}
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        ) : result.view.type === 'list' ? (
          <ul
            className="divide-y divide-border px-3 py-1 text-xs"
            data-records-list="true"
          >
            {result.rows.length === 0 ? (
              <li className="py-3 text-center text-muted-foreground">
                No matching records
              </li>
            ) : (
              result.rows.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                  data-records-list-item={row.id}
                >
                  <span className="font-medium text-foreground">
                    {formatFormulaScalar(
                      row.values[result.columns[0] ?? 'file.name'] ??
                        row.file.name
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    {result.columns.slice(1).map((col) => {
                      const display = formatFormulaScalar(
                        row.values[col] ?? null
                      );
                      if (!display) return null;
                      return (
                        <span key={col}>
                          {result.columnLabels[col] ?? col}: {display}
                        </span>
                      );
                    })}
                  </div>
                </li>
              ))
            )}
          </ul>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  {result.columns.map((col) => (
                    <th key={col} className="px-3 py-2 font-medium">
                      <button
                        className="inline-flex items-center gap-1 hover:text-foreground"
                        type="button"
                        onClick={() => toggleSort(col)}
                      >
                        {result.columnLabels[col] ?? col}
                        <ChevronsUpDown className="size-3 opacity-60" />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.length === 0 ? (
                  <tr>
                    <td
                      className="px-3 py-4 text-center text-muted-foreground"
                      colSpan={Math.max(1, result.columns.length)}
                    >
                      No matching records
                    </td>
                  </tr>
                ) : (
                  result.rows.map((row) => (
                    <tr
                      key={row.id}
                      className="border-b border-border last:border-b-0 hover:bg-muted/20"
                    >
                      {result.columns.map((col, idx) => {
                        const value = row.values[col] ?? null;
                        return (
                          <td
                            key={col}
                            className={cn(
                              'px-3 py-2',
                              idx === 0 && 'font-medium text-foreground',
                              typeof value === 'number' &&
                                'font-mono tabular-nums'
                            )}
                          >
                            {formatFormulaScalar(value)}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
              {Object.keys(result.summaries).length > 0 && (
                <tfoot>
                  <tr className="border-t border-border bg-muted/40 font-mono font-medium">
                    {result.columns.map((col, idx) => (
                      <td key={col} className="px-3 py-1.5">
                        {Object.hasOwn(result.summaries, col)
                          ? formatFormulaScalar(result.summaries[col] ?? null)
                          : idx === 0
                            ? 'Summary'
                            : ''}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const RecordsQueryKit = [
  RecordsQueryPlugin.configure({ component: RecordsQueryElement }),
];
