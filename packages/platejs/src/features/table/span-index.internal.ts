import { type ElementNode, isElementNode } from '../../core';
import { countWork } from '../../core/ports';

type SpanIndex = {
  rowIndex: ReadonlyMap<unknown, number>;
  spannedGaps: ReadonlySet<number>;
  spannedRows: ReadonlySet<number>;
};

const indexes = new WeakMap<
  ElementNode,
  { revision: number; index: SpanIndex }
>();

export function getTableSpanIndex(
  table: ElementNode,
  revision?: number
): SpanIndex {
  const cached = indexes.get(table);
  if (cached && revision === cached.revision) {
    countWork('table.span.cacheHitCount');
    return cached.index;
  }
  countWork('table.span.buildCount');
  const rowIndex = new Map<unknown, number>();
  const spannedRows = new Set<number>();
  const spannedGaps = new Set<number>();
  let end = 0;
  for (const [index, row] of table.children.entries()) {
    rowIndex.set(row, index);
    if (index < end) spannedGaps.add(index);
    if (isElementNode(row)) {
      for (const cell of row.children) {
        const span = cell.rowSpan;
        if (
          typeof span === 'number' &&
          Number.isSafeInteger(span) &&
          span > 1
        ) {
          end = Math.max(end, Math.min(table.children.length, index + span));
        }
      }
    }
    if (end > index + 1 || spannedGaps.has(index)) spannedRows.add(index);
  }
  const result = { rowIndex, spannedGaps, spannedRows };
  if (revision !== undefined) indexes.set(table, { index: result, revision });
  return result;
}
