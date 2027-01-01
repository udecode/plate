'use client';

import { cn } from 'cn';
import {
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  DownloadIcon,
  Grid3x3Icon,
  LayoutGridIcon,
  Radical,
  TableIcon,
} from 'lucide-react';
import type { Editor, NodeKey } from 'platejs';
import {
  blocksIn,
  byId,
  caretInto,
  chainAt,
  domElementSpecFacet,
  elementOf,
  hasPlugin,
  isElementNode,
  nodeOf,
  point,
  provide,
  select,
  span,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredView as plateAuthoredView,
} from 'platejs/authored';
import {
  type BasesEvaluatedRow,
  evaluateLedgerTable,
  exportLedgerCsv,
  formatRoundedDecimal,
  type LedgerCellResult,
  type LedgerEvaluation,
  ledgerEvaluationToRecords,
  type LedgerTableNodeLike,
} from 'platejs/database/records';
import { focusEditor } from 'platejs/dom';
import {
  nodeView,
  slotView,
  type EditorElementProps,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  useForeignSurface,
  useNodeKey,
  useSelected,
} from 'platejs/react';
import {
  tableCell,
  type TableCellElement as TableCellElementNode,
  type TableElement as TableElementNode,
} from 'platejs/table';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

import {
  RecordsCalendarView,
  RecordsChartView,
  RecordsGalleryView,
  RecordsPivotView,
  RecordsTimelineView,
} from './records-dataviz';
import {
  formatLedgerDisplayValue,
  formatShortIsoDate,
  isCurrencyLedgerColumn,
  readDocumentWorkbook,
} from './records-workbook';
import {
  TableActiveOverlay,
  TableCellElement,
  TableDataToolsContext,
  TableElement,
} from './table';
import { tableRowDomSpec } from './table-spec';

export {
  type DocumentWorkbook,
  type LedgerCellWriteResult,
  type LedgerCellWriteTarget,
  readDocumentWorkbook,
  writeLedgerTableCell,
} from './records-workbook';

const LedgerTableContext = React.createContext<LedgerEvaluation | null>(null);
// Sorting would rewrite rows under cell references like =B2, and the ledger
// ships its own formula-safe CSV export.
const LEDGER_DATA_TOOLS = { csv: false, sort: false };

const RATE_COLUMN_RE =
  /(?:\/|%|\bper\b|\brate\b|\bprice\b|\bmargin\b|\bpct\b|\bpercent\b)/iu;
const FORMULA_IDENT_RE = /\b[a-z_][a-z0-9_]*\b/giu;
const FORMULA_IDENT_NORMALIZE_RE = /[^a-z0-9]+/gu;
const FORMULA_EDGE_UNDERSCORES_RE = /^_+|_+$/gu;

const normalizeLedgerColumnIdent = (header: string) =>
  header
    .toLowerCase()
    .replace(FORMULA_IDENT_NORMALIZE_RE, '_')
    .replace(FORMULA_EDGE_UNDERSCORES_RE, '');

const isEvaluatedCurrencyColumn = (
  evaluation: LedgerEvaluation | null | undefined,
  col: number | undefined
): boolean => {
  if (!evaluation || col === undefined) return false;
  if (isCurrencyLedgerColumn(evaluation.columnHeaders[col])) return true;

  const currencyIdents = new Set(
    evaluation.columnHeaders
      .filter((header) => isCurrencyLedgerColumn(header))
      .map(normalizeLedgerColumnIdent)
      .filter(Boolean)
  );
  if (currencyIdents.size === 0) return false;

  for (const cell of evaluation.cellByCoord.values()) {
    if (cell.col !== col || !cell.isFormula || !cell.formula) continue;
    if (evaluation.footerRowIndices?.has(cell.row)) continue;
    const refs = cell.formula.match(FORMULA_IDENT_RE) ?? [];
    const matched = refs.filter((ref) => currencyIdents.has(ref.toLowerCase()));
    if (matched.length === 1 && !/\/\s*[a-z_]/iu.test(cell.formula)) {
      return true;
    }
  }
  return false;
};

const isRateLedgerColumn = (header?: string) =>
  typeof header === 'string' && RATE_COLUMN_RE.test(header);

const LEDGER_VIEWS = [
  { icon: <TableIcon className="size-3.5" />, label: 'Table', value: 'table' },
  {
    icon: <ChartGanttIcon className="size-3.5" />,
    label: 'Timeline',
    value: 'timeline',
  },
  {
    icon: <CalendarDaysIcon className="size-3.5" />,
    label: 'Calendar',
    value: 'calendar',
  },
  {
    icon: <LayoutGridIcon className="size-3.5" />,
    label: 'Gallery',
    value: 'gallery',
  },
  {
    icon: <Grid3x3Icon className="size-3.5" />,
    label: 'Pivot',
    value: 'pivot',
  },
  {
    icon: <ChartColumnIcon className="size-3.5" />,
    label: 'Chart',
    value: 'chart',
  },
] as const;
type LedgerView = (typeof LEDGER_VIEWS)[number]['value'];

/**
 * Live views over an inline ledger. Switching away from Table hides the
 * editable table frame in place while keeping its Slate nodes mounted.
 */
function LedgerViewsPanel({
  copiedCsv,
  element: _element,
  evaluation,
  onExportCsv,
  onViewChange,
  readOnly,
  sheetName,
  showToolbarMeta,
  view,
}: {
  copiedCsv?: boolean;
  element: EditorElementProps['element'];
  evaluation: LedgerEvaluation;
  onExportCsv?: (event: React.MouseEvent) => void;
  onViewChange: (view: LedgerView) => void;
  readOnly: boolean;
  sheetName?: string | null;
  showToolbarMeta?: boolean;
  view: LedgerView;
}) {
  const { attach: attachViewsSurface, surfaceProps: viewsSurfaceProps } =
    useForeignSurface({
      exitOnEscape: readOnly ? false : 'block',
      undo: readOnly ? undefined : 'host',
    });
  const projected = React.useMemo(
    () => ledgerEvaluationToRecords(evaluation),
    [evaluation]
  );
  const rows = React.useMemo<readonly BasesEvaluatedRow[]>(
    () =>
      projected.records.map((record) => ({
        file: record.file,
        formulas: {},
        id: record.id,
        values: record.properties,
      })),
    [projected]
  );
  const hasDateColumn = React.useMemo(() => {
    const dateHeaderRe = /\b(?:date|due|deadline|start|end|scheduled)\b/iu;
    if (evaluation.columnHeaders.some((h) => dateHeaderRe.test(h))) return true;
    const isoDateRe = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/u;
    for (const cell of evaluation.cellByCoord.values()) {
      if (isoDateRe.test(cell.display.trim())) return true;
    }
    return false;
  }, [evaluation]);
  const availableViews = React.useMemo(
    () =>
      hasDateColumn
        ? LEDGER_VIEWS
        : LEDGER_VIEWS.filter(
            ({ value }) => value !== 'calendar' && value !== 'timeline'
          ),
    [hasDateColumn]
  );
  const currencyFields = React.useMemo(() => {
    const fields = new Set<string>();
    for (const [key, header] of Object.entries(projected.columnLabels)) {
      const col = evaluation.columnHeaders.indexOf(header);
      if (
        col !== -1
          ? isEvaluatedCurrencyColumn(evaluation, col)
          : isCurrencyLedgerColumn(header)
      ) {
        fields.add(key);
      }
    }
    return fields;
  }, [evaluation, projected.columnLabels]);
  if (rows.length === 0) return null;

  return (
    <div
      {...viewsSurfaceProps}
      ref={attachViewsSurface}
      className="@container select-none"
      data-ledger-sheet={sheetName ?? undefined}
      data-ledger-views={view}
    >
      <div
        aria-label="Ledger views"
        className={cn(
          'flex flex-nowrap items-center justify-between gap-2 px-3',
          view === 'table'
            ? 'pt-2 pb-1.5 md:pb-0.5'
            : 'border-b border-border py-2'
        )}
        role="group"
      >
        <div className="flex min-w-0 flex-1 [scrollbar-width:none] flex-nowrap items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden">
          {availableViews.map(({ icon, label, value }) => {
            const selected = view === value;
            return (
              <Button
                key={value}
                aria-label={label}
                aria-pressed={selected}
                className={cn(
                  'h-7 shrink-0 gap-1.5 px-2 text-xs has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5',
                  !selected && 'text-muted-foreground hover:text-foreground'
                )}
                data-ledger-view-option={value}
                size="sm"
                title={label}
                type="button"
                variant={selected ? 'secondary' : 'ghost'}
                onClick={() => onViewChange(value)}
              >
                {icon}
                <span className={cn(!selected && 'hidden sm:inline')}>
                  {label}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums @[520px]:inline">
            {rows.length} {rows.length === 1 ? 'row' : 'rows'} · live
          </span>
          {showToolbarMeta && onExportCsv && (
            <Button
              aria-label="Copy formula-safe CSV"
              className="h-7 gap-1 px-2 text-xs"
              data-ledger-export-csv="true"
              size="sm"
              type="button"
              variant="outline"
              onClick={onExportCsv}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <DownloadIcon className="size-3" />
              <span className="hidden @[460px]:inline">
                {copiedCsv ? 'Copied CSV' : 'CSV'}
              </span>
            </Button>
          )}
        </div>
      </div>
      {view !== 'table' && (
        <div className="overflow-hidden bg-card text-card-foreground">
          {view === 'timeline' && (
            <RecordsTimelineView readOnly={readOnly} rows={rows} />
          )}
          {view === 'calendar' && <RecordsCalendarView rows={rows} />}
          {view === 'gallery' && (
            <RecordsGalleryView
              columnLabels={projected.columnLabels}
              currencyFields={currencyFields}
              rows={rows}
            />
          )}
          {view === 'pivot' && (
            <RecordsPivotView
              columnLabels={projected.columnLabels}
              currencyFields={currencyFields}
              rows={rows}
            />
          )}
          {view === 'chart' && (
            <RecordsChartView
              columnLabels={projected.columnLabels}
              currencyFields={currencyFields}
              rows={rows}
            />
          )}
        </div>
      )}
    </div>
  );
}

function resolveLedgerTableSheet(
  ed: Editor,
  tableKey: NodeKey | null,
  fallbackElement: LedgerTableNodeLike,
  authoredMode: 'accepted' | 'original'
): Readonly<{
  evaluation: LedgerEvaluation;
  sheetName: string | null;
}> {
  const liveTable =
    (tableKey
      ? (nodeOf(ed, tableKey) as LedgerTableNodeLike | undefined)
      : undefined) ?? fallbackElement;
  const workbook = readDocumentWorkbook(ed, authoredMode);
  if (workbook) {
    const id = typeof liveTable.id === 'string' ? liveTable.id : undefined;
    const tableKeys: NodeKey[] = [];
    for (const [key, , node] of ed.doc.nodes(span(0, ed.doc.size()))) {
      if (isElementNode(node) && node.type === 'table') {
        tableKeys.push(key);
      }
    }
    const tableIdx = tableKey ? tableKeys.indexOf(tableKey) : -1;
    const sheetInput =
      (id
        ? workbook.extraction.sheets.find((s) => s.table.id === id)
        : undefined) ??
      (tableIdx >= 0 ? workbook.extraction.sheets[tableIdx] : undefined);
    const sheetEvaluation = sheetInput
      ? workbook.evaluation.sheets[sheetInput.id]
      : undefined;
    if (sheetInput && sheetEvaluation) {
      return {
        evaluation: sheetEvaluation,
        sheetName:
          workbook.extraction.sheets.length > 1
            ? (workbook.extraction.sheetNameById[sheetInput.id] ??
              sheetInput.id)
            : null,
      };
    }
  }
  return {
    evaluation: evaluateLedgerTable(
      liveTable,
      authoredMode === 'original' ? { authoredMode } : undefined
    ),
    sheetName: null,
  };
}

export function LedgerTableElement(
  props: EditorElementProps<TableElementNode>
) {
  const readOnly = useEditorReadOnly();
  const tableKey = useNodeKey();
  const authoredView = useEditorSelector(
    (innerEditor) =>
      hasPlugin(innerEditor, AuthoredPlugin)
        ? plateAuthoredView(innerEditor)
        : null,
    {}
  );
  const authoredPreview =
    authoredView !== null &&
    (authoredView.mode === 'accepted' || authoredView.mode === 'original');
  const authoredMode: 'accepted' | 'original' =
    authoredView?.mode === 'original' ? 'original' : 'accepted';
  const hasControls = !readOnly && !authoredPreview;
  const {
    attach: attachSummaryRowSurface,
    surfaceProps: summaryRowSurfaceProps,
  } = useForeignSurface({
    exitOnEscape: hasControls ? 'block' : false,
    undo: hasControls ? 'host' : undefined,
  });

  // Subscribe to live table content changes because Plate's element memo equality
  // ignores descendant text mutations on ancestor elements.
  const { evaluation, sheetName } = useEditorSelector(
    (ed) => {
      const { id } = props.element;
      const liveKey =
        tableKey ?? (typeof id === 'string' ? byId(ed, id) : null);
      return resolveLedgerTableSheet(ed, liveKey, props.element, authoredMode);
    },
    {
      dependsOn: tableKey ? [tableKey, 'document'] : ['document'],
      equalityFn: (next, previous) =>
        next.evaluation === previous.evaluation &&
        next.sheetName === previous.sheetName,
    }
  );

  const [view, setView] = React.useState<LedgerView>('table');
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
      <TableElement
        {...props}
        className={cn(
          'mt-3 mb-6 ms-0 overflow-hidden rounded-lg border border-border bg-card pt-0 pb-0 shadow-xs md:me-0 [&>[data-editor-root-chrome-ignore]]:ps-0 md:[&>[data-editor-root-chrome-ignore]]:pe-0 [&_[data-table-scroll-frame]]:before:top-0 [&_[data-table-scroll-frame]]:before:bottom-0 [&_[data-table-scroll-frame]]:before:from-card [&_[data-table-scroll-frame]]:before:via-card/85 [&_[data-table-scroll-frame]]:before:shadow-none [&_[data-table-scroll-frame]]:after:top-0 [&_[data-table-scroll-frame]]:after:bottom-0 [&_[data-table-scroll-frame]]:after:from-card [&_[data-table-scroll-frame]]:after:via-card/85 [&_[data-table-scroll-frame]]:after:shadow-none max-md:[&_[data-table-scroll]]:pt-1.5 max-md:[&_[data-table-scroll]]:pb-3 md:[&_[data-table-scroll]]:pt-4 md:[&_[data-table-scroll]]:pb-4 md:[&_[data-table-scroll]]:pe-0 [&_[data-table-wrapper]]:w-fit [&_[data-table-wrapper]]:min-w-full max-md:[&_[data-table-wrapper]]:px-3 md:[&_[data-table-wrapper]]:px-5 [&_[data-table-row-handle-slot]]:start-1 [&_[data-table-extend-bar]]:hidden [&_colgroup_col]:max-w-none! [&_colgroup_col]:min-w-0! [&_table]:w-full! [&_table]:min-w-[max(100%,var(--table-min-width,0px))] [&_table]:table-auto [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:border-0 [&_:is(td,th)]:px-2 [&_:is(td,th)]:py-1.5 sm:[&_:is(td,th)]:px-2.5 [&_td]:align-middle [&_td]:text-sm [&_td_p]:py-1 [&_td_p]:leading-5 [&_th]:bg-muted/40 [&_th]:text-xs [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-muted-foreground',
          evaluation.colCount <= 4 && 'max-sm:[&_:is(td,th)]:px-1.5',
          view !== 'table' && '[&_[data-table-scroll-frame]]:hidden'
        )}
        tableMinWidth={
          evaluation.colCount > 4
            ? Math.max(480, evaluation.colCount * 68)
            : undefined
        }
        beforeTable={
          evaluation.colCount > 0 ? (
            <LedgerViewsPanel
              copiedCsv={copiedCsv}
              element={props.element}
              evaluation={evaluation}
              readOnly={!hasControls}
              sheetName={sheetName}
              showToolbarMeta
              view={view}
              onExportCsv={handleExportCsv}
              onViewChange={setView}
            />
          ) : null
        }
        footer={
          hasSummaries &&
          evaluation.colCount > 0 && (
            // Table row measurement and pagination filter non-content <tr> via chrome-ignore.
            <tr
              {...summaryRowSurfaceProps}
              ref={attachSummaryRowSurface}
              className="text-xs text-muted-foreground select-none"
              data-editor-foreign-surface="true"
              data-editor-root-chrome-ignore="true"
              data-ledger-summary-row="true"
            >
              {evaluation.summaries.map((summary, idx) => {
                const header = evaluation.columnHeaders[summary.col];
                const footerRows = evaluation.footerRowIndices;
                const hasExplicitFooterFormula =
                  Boolean(footerRows && footerRows.size > 0) &&
                  [...(footerRows ?? [])].some((rowIdx) => {
                    const footerCell = evaluation.cellByCoord.get(
                      `${rowIdx}:${summary.col}`
                    );
                    return Boolean(footerCell?.isFormula);
                  });
                const skipSum =
                  isRateLedgerColumn(header) ||
                  hasExplicitFooterFormula ||
                  (Boolean(footerRows && footerRows.size > 0) &&
                    [...(footerRows ?? [])].every((rowIdx) => {
                      const footerCell = evaluation.cellByCoord.get(
                        `${rowIdx}:${summary.col}`
                      );
                      return (
                        !footerCell ||
                        (!footerCell.isFormula &&
                          (footerCell.value === null ||
                            footerCell.value === ''))
                      );
                    }));
                const currencyCol = isEvaluatedCurrencyColumn(
                  evaluation,
                  summary.col
                );
                const avgLabel = summary.avg
                  ? formatLedgerDisplayValue(
                      formatRoundedDecimal(summary.avg.value, 2),
                      currencyCol
                    )
                  : '-';
                const sumLabel = summary.sum
                  ? formatLedgerDisplayValue(
                      formatRoundedDecimal(summary.sum.value, 2),
                      currencyCol
                    )
                  : null;

                const isNumericSummary = summary.sum !== null;

                return (
                  <td
                    key={summary.col}
                    className={cn(
                      'overflow-hidden border-e border-b border-border bg-muted/40 py-2 pe-[7px]! ps-2! align-middle first:border-s first:ps-[7px]! sm:pe-[9px]! sm:ps-2.5! sm:first:ps-[9px]!',
                      isNumericSummary &&
                        'text-right whitespace-nowrap sm:min-w-22'
                    )}
                  >
                    <div
                      className={cn(
                        'flex min-w-0 flex-col gap-0.5',
                        isNumericSummary && 'items-end'
                      )}
                    >
                      {sumLabel && (
                        <div
                          className="flex w-full min-w-0 flex-col items-end gap-0.5"
                          title={`AVG ${avgLabel} · N=${summary.count}`}
                        >
                          {skipSum ? (
                            <span className="max-w-full truncate text-xs font-medium text-foreground tabular-nums">
                              AVG {avgLabel}
                            </span>
                          ) : (
                            <>
                              <span className="max-w-full truncate text-xs font-medium text-foreground tabular-nums">
                                SUM {sumLabel}
                              </span>
                              <span className="hidden max-w-full truncate text-xs text-muted-foreground tabular-nums sm:inline">
                                AVG {avgLabel}
                              </span>
                            </>
                          )}
                        </div>
                      )}
                      {idx === 0 && (
                        <span className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-foreground">
                          {evaluation.formulaCount > 0 ? (
                            <>
                              <Radical className="size-3 shrink-0 sm:size-3.5" />
                              <span className="truncate">
                                <span className="hidden sm:inline">
                                  Ledger (
                                </span>
                                {evaluation.formulaCount} fx
                                <span className="hidden sm:inline">)</span>
                              </span>
                            </>
                          ) : (
                            <span className="truncate text-muted-foreground">
                              Summary
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          )
        }
      >
        {props.children}
      </TableElement>
    </LedgerTableContext>
  );
}

const LEDGER_STATUS_COLUMN_RE = /\bstatus\b/iu;

const LEDGER_STATUS_CHIP_STYLES: Readonly<
  Record<string, { badge: string; dot: string }>
> = {
  degraded: {
    badge:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  down: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  error: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  healthy: {
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  ok: {
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  outage: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  warning: {
    badge:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
};

function selectLedgerCell(
  editor: Editor,
  cellKey: NodeKey | null,
  readOnly: boolean,
  options?: { selectAll?: boolean }
) {
  if (readOnly || !cellKey) return;
  const found = elementOf(editor, cellKey);
  if (!found) return;
  const blocks = blocksIn(editor, span(found.start, found.end, found.root));
  editor.update((tx) => {
    const last = blocks.at(-1);
    if (options?.selectAll && blocks.length > 0 && last) {
      const first = blocks[0];
      select(tx, {
        anchor: point(first.start, first.root, 1),
        focus: point(last.end, last.root, -1),
      });
    } else if (last) {
      caretInto(tx, last.end, last.root, -1);
    } else {
      caretInto(tx, found.end, found.root, -1);
    }
  });
  focusEditor(editor);
}

function LedgerStatusChipDisplay({
  cellKey,
  display,
  isEditing,
  style,
}: {
  cellKey: NodeKey | null;
  display: string;
  isEditing: boolean;
  style: { badge: string; dot: string };
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    exitOnEscape: false,
  });

  const handleMouseDown = (event: React.MouseEvent) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectLedgerCell(editor, cellKey, readOnly, { selectAll: true });
  };

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        'inline-flex items-center py-0.5 select-none',
        isEditing && 'hidden',
        !readOnly && 'cursor-text'
      )}
      data-ledger-status="true"
      role="presentation"
      onMouseDown={handleMouseDown}
    >
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
          style.badge
        )}
      >
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', style.dot)}
        />
        {display}
      </span>
    </div>
  );
}

function LedgerCurrencyDisplay({
  cellKey,
  display,
  isEditing,
}: {
  cellKey: NodeKey | null;
  display: string;
  isEditing: boolean;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    exitOnEscape: false,
  });

  const handleMouseDown = (event: React.MouseEvent) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectLedgerCell(editor, cellKey, readOnly, { selectAll: true });
  };

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 flex w-[calc(100%+0.5rem)] items-center justify-end rounded px-1 py-1 text-sm leading-5 whitespace-nowrap tabular-nums select-none',
        isEditing && 'hidden',
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-ledger-currency="true"
      role="presentation"
      onMouseDown={handleMouseDown}
    >
      {display}
    </div>
  );
}

function LedgerDateDisplay({
  cellKey,
  display,
  isEditing,
}: {
  cellKey: NodeKey | null;
  display: string;
  isEditing: boolean;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    exitOnEscape: false,
  });

  const handleMouseDown = (event: React.MouseEvent) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectLedgerCell(editor, cellKey, readOnly, { selectAll: true });
  };

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 flex w-[calc(100%+0.5rem)] items-center rounded px-1 py-1 text-sm leading-5 whitespace-nowrap tabular-nums select-none',
        isEditing && 'hidden',
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-ledger-date="true"
      role="presentation"
      onMouseDown={handleMouseDown}
    >
      {display}
    </div>
  );
}

function LedgerFormulaResultBadge({
  cellKey,
  cellResult,
  currency,
  isEditing,
}: {
  cellKey: NodeKey | null;
  cellResult: LedgerCellResult;
  currency?: boolean;
  isEditing: boolean;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    exitOnEscape: false,
  });

  const display = cellResult.error
    ? cellResult.display
    : formatLedgerDisplayValue(cellResult.display, Boolean(currency));

  const handleMouseDown = (event: React.MouseEvent) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectLedgerCell(editor, cellKey, readOnly);
  };

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 inline-flex items-center rounded px-1 py-1 whitespace-nowrap tabular-nums select-none',
        'text-sm leading-5 font-medium',
        isEditing && 'mt-1 rounded px-1.5 py-0.5 font-mono text-xs',
        cellResult.error
          ? cn('text-destructive', isEditing && 'bg-destructive/15')
          : cn('text-foreground', isEditing && 'bg-primary/15'),
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-editor-foreign-surface="true"
      data-ledger-error={cellResult.error ?? undefined}
      data-ledger-result={cellResult.display}
      role="presentation"
      title={cellResult.formula}
      onMouseDown={handleMouseDown}
    >
      {isEditing && <span>= </span>}
      <span>{display}</span>
    </div>
  );
}

export function LedgerTableCellElement(
  props: EditorElementProps<TableCellElementNode>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const editorFocused = useEditorFocused();
  const cellSelected = useSelected() === 'text';
  const cellKey = useNodeKey();
  const isEditingCell = !readOnly && editorFocused && cellSelected;
  const contextEvaluation = React.useContext(LedgerTableContext);
  const resolvedEvaluation = useEditorSelector(
    (ed) => {
      if (contextEvaluation || !cellKey) return null;
      const cellEl = elementOf(ed, cellKey);
      if (!cellEl) return null;
      const tableBlock = chainAt(ed, point(cellEl.at, cellEl.root)).find(
        (b) => b.node.type === 'table'
      );
      if (!tableBlock) return null;
      const authored = hasPlugin(ed, AuthoredPlugin)
        ? plateAuthoredView(ed)
        : null;
      const mode: 'accepted' | 'original' =
        authored?.mode === 'original' ? 'original' : 'accepted';
      return resolveLedgerTableSheet(ed, tableBlock.key, tableBlock.node, mode)
        .evaluation;
    },
    {
      dependsOn: cellKey ? [cellKey, 'document'] : ['document'],
    }
  );
  const evaluation = contextEvaluation ?? resolvedEvaluation;
  const { element } = props;

  const cellCoords = useEditorSelector(
    (ed) => (cellKey ? tableCell(ed, cellKey) : null),
    {
      dependsOn: cellKey ? [cellKey, 'document'] : ['document'],
      equalityFn: (next, previous) =>
        next?.col === previous?.col && next?.row === previous?.row,
    }
  );

  const cellResult =
    evaluation && cellCoords
      ? evaluation.cellByCoord.get(`${cellCoords.row}:${cellCoords.col}`)
      : undefined;

  const isNumericCol = Boolean(
    evaluation &&
    cellCoords &&
    evaluation.summaries[cellCoords.col]?.sum !== null &&
    evaluation.summaries[cellCoords.col]?.sum !== undefined
  );
  const header =
    evaluation && cellCoords
      ? evaluation.columnHeaders[cellCoords.col]
      : undefined;
  const currencyCol = isEvaluatedCurrencyColumn(evaluation, cellCoords?.col);
  const statusStyle =
    !element.header &&
    !cellResult?.isFormula &&
    header &&
    LEDGER_STATUS_COLUMN_RE.test(header) &&
    cellResult?.display
      ? LEDGER_STATUS_CHIP_STYLES[cellResult.display.trim().toLowerCase()]
      : undefined;
  const isCurrencyPlainNumber =
    Boolean(cellResult) &&
    !cellResult?.isFormula &&
    !element.header &&
    currencyCol &&
    /^-?\d+(?:\.\d+)?$/u.test(cellResult?.display.trim() ?? '');
  const formattedShortDate =
    Boolean(cellResult) && !cellResult?.isFormula && !element.header
      ? formatShortIsoDate(cellResult?.display ?? '')
      : null;

  const editingDataAttr = isEditingCell
    ? { 'data-ledger-editing': 'true' }
    : {};

  if (statusStyle && cellResult) {
    return (
      <TableCellElement
        {...props}
        {...editingDataAttr}
        className={cn(
          'overflow-hidden',
          !isEditingCell && '[&>div:not([data-ledger-status])]:sr-only'
        )}
      >
        {props.children}
        <LedgerStatusChipDisplay
          cellKey={cellKey}
          display={cellResult.display.trim()}
          isEditing={isEditingCell}
          style={statusStyle}
        />
      </TableCellElement>
    );
  }

  if (isCurrencyPlainNumber && cellResult) {
    return (
      <TableCellElement
        {...props}
        {...editingDataAttr}
        className={cn(
          'overflow-hidden text-right tabular-nums',
          !isEditingCell && '[&>div:not([data-ledger-currency])]:sr-only'
        )}
      >
        {props.children}
        <LedgerCurrencyDisplay
          cellKey={cellKey}
          display={formatLedgerDisplayValue(cellResult.display, true)}
          isEditing={isEditingCell}
        />
      </TableCellElement>
    );
  }

  if (formattedShortDate && cellResult) {
    return (
      <TableCellElement
        {...props}
        {...editingDataAttr}
        className={cn(
          'overflow-hidden whitespace-nowrap tabular-nums',
          !isEditingCell && '[&>div:not([data-ledger-date])]:sr-only'
        )}
      >
        {props.children}
        <LedgerDateDisplay
          cellKey={cellKey}
          display={formattedShortDate}
          isEditing={isEditingCell}
        />
      </TableCellElement>
    );
  }

  if (!cellResult?.isFormula) {
    const isEditableNumericCell = !readOnly && !element.header && isNumericCol;
    return (
      <TableCellElement
        {...props}
        {...editingDataAttr}
        className={isNumericCol ? 'text-right tabular-nums' : undefined}
        onMouseDown={
          isEditableNumericCell && !isEditingCell
            ? (event: React.MouseEvent) => {
                if (event.button !== 0 || event.shiftKey) return;
                event.preventDefault();
                event.stopPropagation();
                selectLedgerCell(editor, cellKey, readOnly, {
                  selectAll: true,
                });
              }
            : undefined
        }
      />
    );
  }

  return (
    <TableCellElement
      {...props}
      {...editingDataAttr}
      className={cn(
        'overflow-hidden [&>div:not([data-ledger-result])]:truncate [&>div:not([data-ledger-result])]:font-mono [&>div:not([data-ledger-result])]:text-[11px] [&>div:not([data-ledger-result])]:text-muted-foreground sm:[&>div:not([data-ledger-result])]:text-xs',
        !isEditingCell && '[&>div:not([data-ledger-result])]:sr-only',
        isNumericCol && 'text-right'
      )}
      title={cellResult.formula}
    >
      {props.children}
      <LedgerFormulaResultBadge
        cellKey={cellKey}
        cellResult={cellResult}
        currency={currencyCol}
        isEditing={isEditingCell}
      />
    </TableCellElement>
  );
}

export function LedgerTableActiveOverlay() {
  return (
    <TableDataToolsContext value={LEDGER_DATA_TOOLS}>
      <TableActiveOverlay />
    </TableDataToolsContext>
  );
}

export const LedgerTableKit = [
  TablePlugin,
  nodeView({
    component: LedgerTableElement,
    type: TablePlugin.key,
  }),
  slotView('afterEditable', LedgerTableActiveOverlay),
  TableRowPlugin,
  provide(domElementSpecFacet, {
    renderer: tableRowDomSpec,
    type: TableRowPlugin.key,
  }),
  TableCellPlugin,
  nodeView({
    component: LedgerTableCellElement,
    type: TableCellPlugin.key,
  }),
];
