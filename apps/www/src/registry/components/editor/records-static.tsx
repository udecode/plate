import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

import {
  type DocumentWorkbookExtraction,
  type FormulaScalar,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  type RelationalWorkspaceInput,
  type WorkbookEvaluation,
  evaluateBasesQuery,
  evaluateLedgerTable,
  evaluateRelationalWorkspace,
  evaluateWorkbook,
  extractDocumentWorkbook,
  formatFormulaScalar,
  formatRoundedDecimal,
  isDecimalValue,
  parseBasesQuerySpec,
} from './records-engine';
import { BaseRecordsQueryPlugin } from './records-plugin';
import {
  TableCellElementStatic,
  TableElementStatic,
  TableRowElementStatic,
} from './table-static';

type StaticDocumentWorkbook = Readonly<{
  evaluation: WorkbookEvaluation;
  extraction: DocumentWorkbookExtraction;
}>;

const STATIC_WORKBOOK_CACHE = new WeakMap<
  readonly unknown[],
  StaticDocumentWorkbook | null
>();

function readStaticWorkbook(
  children: readonly unknown[]
): StaticDocumentWorkbook | null {
  const cached = STATIC_WORKBOOK_CACHE.get(children);
  if (cached !== undefined) return cached;
  const extraction = extractDocumentWorkbook(children);
  const workbook =
    extraction.sheets.length > 1
      ? {
          evaluation: evaluateWorkbook({ sheets: extraction.sheets }),
          extraction,
        }
      : null;
  STATIC_WORKBOOK_CACHE.set(children, workbook);
  return workbook;
}

function readStaticLedger(
  children: readonly unknown[],
  table: LedgerTableNodeLike
): Readonly<{ evaluation: LedgerEvaluation; sheetName: string | null }> {
  const workbook = readStaticWorkbook(children);
  const sheetId = workbook?.extraction.sheetIdByTableNode.get(table);
  const sheetEvaluation = sheetId
    ? workbook?.evaluation.sheets[sheetId]
    : undefined;
  if (workbook && sheetId && sheetEvaluation) {
    return {
      evaluation: sheetEvaluation,
      sheetName: workbook.extraction.sheetNameById[sheetId] ?? sheetId,
    };
  }
  return { evaluation: evaluateLedgerTable(table), sheetName: null };
}

export function LedgerTableStatic(
  props: EditorElementProps<typeof BaseTablePlugin>
) {
  const { evaluation, sheetName } = readStaticLedger(
    props.editor.read.children(),
    props.element
  );
  const hasSummaries =
    evaluation.formulaCount > 0 ||
    evaluation.summaries.some((s) => s.sum !== null);

  return (
    <TableElementStatic {...props}>
      {props.children}
      {(hasSummaries || sheetName) && evaluation.colCount > 0 && (
        <tr
          className="border-t border-border bg-muted/40 text-xs text-muted-foreground"
          data-ledger-summary-row="true"
        >
          {evaluation.summaries.map((summary, idx) => (
            <td
              key={summary.col}
              className="border-e border-border px-3 py-1.5 font-mono last:border-e-0"
            >
              {idx === 0 && sheetName && (
                <span
                  className="me-2 rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  data-ledger-sheet={sheetName}
                >
                  {sheetName}
                </span>
              )}
              {summary.sum
                ? `SUM ${formatRoundedDecimal(summary.sum.value, 2)}`
                : idx === 0
                  ? 'Total'
                  : ''}
            </td>
          ))}
        </tr>
      )}
    </TableElementStatic>
  );
}

export function LedgerTableCellStatic(
  props: EditorElementProps<typeof BaseTableCellPlugin>
) {
  const { editor, path } = props;
  const info = editor.plugin(BaseTablePlugin).read.cell({ at: path });
  const tableEntry = editor.read.nodes.above({
    at: path,
    type: BaseTablePlugin,
  });
  const evaluation = tableEntry
    ? readStaticLedger(editor.read.children(), tableEntry[0]).evaluation
    : null;
  const cellResult =
    evaluation && info
      ? evaluation.cellByCoord.get(`${info.row}:${info.col}`)
      : undefined;

  if (!cellResult?.isFormula) {
    return <TableCellElementStatic {...props} />;
  }

  return (
    <TableCellElementStatic {...props}>
      <span
        className="font-mono font-medium"
        data-ledger-error={cellResult.error ?? undefined}
        data-ledger-result={cellResult.display}
        title={cellResult.formula}
      >
        {cellResult.display}
      </span>
    </TableCellElementStatic>
  );
}

function formatStaticSummaryLabel(summaryRef: string): string {
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'AVERAGE' || upper === 'MEAN') return 'AVG';
  if (
    upper === 'SUM' ||
    upper === 'AVG' ||
    upper === 'MIN' ||
    upper === 'MAX' ||
    upper === 'COUNT'
  ) {
    return upper;
  }
  return summaryRef.trim();
}

export function RecordsQueryStatic(
  props: EditorElementProps<typeof BaseRecordsQueryPlugin>
) {
  const { store } = props.editor.plugin(BaseRecordsQueryPlugin);
  const records = store.get('records') ?? [];
  const currentRecord = store.get('currentRecord') ?? null;
  const parsed = parseBasesQuerySpec(props.element.source ?? '');
  const result = evaluateBasesQuery(parsed.spec, records, {
    currentRecord,
  });
  const hasVisibleSummary = result.columns.some((col) =>
    Object.hasOwn(result.summaries, col)
  );

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-editor-html-records-query-source': props.element.source ?? '',
        'data-editor-records-query': 'true',
      }}
      className="my-4 overflow-x-auto rounded-lg border border-border bg-card"
    >
      <div className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs font-medium">
        {result.view.name} ({result.rows.length})
      </div>
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/20">
            {result.columns.map((col) => (
              <th key={col} className="px-3 py-2 font-medium">
                {Object.hasOwn(result.columnLabels, col)
                  ? result.columnLabels[col]
                  : col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => (
            <tr key={row.id} className="border-b border-border last:border-b-0">
              {result.columns.map((col) => (
                <td key={col} className="px-3 py-2 font-mono">
                  {formatFormulaScalar(
                    Object.hasOwn(row.values, col)
                      ? (row.values[col] ?? null)
                      : null
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {hasVisibleSummary && (
          <tfoot>
            <tr
              className="border-t border-border bg-muted/40 font-mono font-medium"
              data-records-summary-row="true"
            >
              {result.columns.map((col, idx) => {
                const summaryVal = Object.hasOwn(result.summaries, col)
                  ? result.summaries[col]
                  : undefined;
                const summaryRef =
                  result.view.summaries &&
                  Object.hasOwn(result.view.summaries, col)
                    ? result.view.summaries[col]
                    : undefined;
                const formatted =
                  summaryVal !== undefined
                    ? (isDecimalValue(summaryVal)
                        ? formatRoundedDecimal(summaryVal.value, 2)
                        : formatFormulaScalar(summaryVal)) || '-'
                    : '';
                return (
                  <td key={col} className="px-3 py-1.5">
                    {summaryVal !== undefined
                      ? `${summaryRef ? `${formatStaticSummaryLabel(summaryRef)} ` : ''}${formatted}`
                      : idx === 0
                        ? 'Summary'
                        : ''}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
      {props.children}
    </EditorElement>
  );
}

function formatStaticRelationalValue(value: FormulaScalar): string {
  if (isDecimalValue(value) && value.value.includes('.')) {
    return formatRoundedDecimal(value.value, 2);
  }
  return formatFormulaScalar(value);
}

export function RelationalWorkspaceStatic({
  activeTableId,
  className,
  workspace,
}: {
  activeTableId?: string;
  className?: string;
  workspace: RelationalWorkspaceInput;
}) {
  const evaluation = evaluateRelationalWorkspace(workspace);
  const labels = new Map(
    Object.values(evaluation.tables).map((table) => {
      const primary = table.primaryColumn ?? table.columns[0]?.id ?? '';
      return [
        table.id,
        new Map(
          table.rows.map((row) => [
            row.id,
            formatFormulaScalar(
              Object.hasOwn(row.values, primary)
                ? (row.values[primary] ?? null)
                : null
            ) || row.id,
          ])
        ),
      ] as const;
    })
  );
  const readLabels = (tableId: string, ids: readonly string[]) =>
    ids.map((id) => labels.get(tableId)?.get(id) ?? id).join(', ');
  const tables = Object.values(evaluation.tables).filter(
    (table) => !activeTableId || table.id === activeTableId
  );

  return (
    <div
      className={className}
      data-relational-issues={
        evaluation.cycles.length + evaluation.orphanLinks.length || undefined
      }
      data-relational-workspace-static="true"
    >
      {tables.map((table) => {
        const backlinkColumns = table.backlinkColumns.filter(
          (backlink) =>
            !table.columns.some((col) => col.id === backlink.columnId)
        );
        return (
          <table
            key={table.id}
            className="my-4 w-full border-collapse text-left text-xs"
            data-relational-table={table.id}
          >
            <caption className="px-3 py-1.5 text-left font-medium">
              {table.name} ({table.rows.length})
            </caption>
            <thead>
              <tr className="border-b border-border bg-muted/40">
                {table.columns.map((col) => (
                  <th key={col.id} className="px-3 py-2 font-medium">
                    {col.name}
                  </th>
                ))}
                {backlinkColumns.map((backlink) => (
                  <th key={backlink.columnId} className="px-3 py-2 font-medium">
                    {evaluation.tables[backlink.sourceTableId]?.name ??
                      backlink.columnId}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={row.id} className="border-b border-border">
                  {table.columns.map((col) => (
                    <td
                      key={col.id}
                      className="px-3 py-2"
                      data-relational-cell={col.id}
                    >
                      {col.kind === 'relation'
                        ? readLabels(col.targetTable, row.links[col.id] ?? [])
                        : formatStaticRelationalValue(
                            Object.hasOwn(row.values, col.id)
                              ? (row.values[col.id] ?? null)
                              : null
                          )}
                      {col.kind === 'rollup' && (
                        <span className="ms-1.5 text-[9px] text-muted-foreground uppercase">
                          {col.agg}
                        </span>
                      )}
                    </td>
                  ))}
                  {backlinkColumns.map((backlink) => (
                    <td
                      key={backlink.columnId}
                      className="px-3 py-2"
                      data-relational-cell={backlink.columnId}
                    >
                      {readLabels(
                        backlink.sourceTableId,
                        row.backlinks[backlink.columnId] ?? []
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}

export const RecordsStaticKit = [
  BaseTablePlugin.configure({ component: LedgerTableStatic }),
  BaseTableRowPlugin.configure({ component: TableRowElementStatic }),
  BaseTableCellPlugin.configure({ component: LedgerTableCellStatic }),
  BaseRecordsQueryPlugin.configure({ component: RecordsQueryStatic }),
];
