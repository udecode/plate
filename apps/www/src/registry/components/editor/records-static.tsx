import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

import {
  evaluateBasesQuery,
  evaluateLedgerTable,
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

export function LedgerTableStatic(
  props: EditorElementProps<typeof BaseTablePlugin>
) {
  const evaluation = evaluateLedgerTable(props.element);
  const hasSummaries =
    evaluation.formulaCount > 0 ||
    evaluation.summaries.some((s) => s.sum !== null);

  return (
    <TableElementStatic {...props}>
      {props.children}
      {hasSummaries && evaluation.colCount > 0 && (
        <tr
          className="border-t border-border bg-muted/40 text-xs text-muted-foreground"
          data-ledger-summary-row="true"
        >
          {evaluation.summaries.map((summary, idx) => (
            <td
              key={summary.col}
              className="border-e border-border px-3 py-1.5 font-mono last:border-e-0"
            >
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
  const evaluation = tableEntry ? evaluateLedgerTable(tableEntry[0]) : null;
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

export const RecordsStaticKit = [
  BaseTablePlugin.configure({ component: LedgerTableStatic }),
  BaseTableRowPlugin.configure({ component: TableRowElementStatic }),
  BaseTableCellPlugin.configure({ component: LedgerTableCellStatic }),
  BaseRecordsQueryPlugin.configure({ component: RecordsQueryStatic }),
];
