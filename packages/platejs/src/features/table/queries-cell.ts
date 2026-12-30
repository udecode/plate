import {
  AuthoredPolicyPort,
  type Editor,
  isElementNode,
  LockPolicyPort,
  nodeGet,
  nodesMove,
  nodeText,
  type Path,
  selectionGet,
  type Transaction,
} from '../../core';
import { computeEqualTableColumnWidths } from './measure';
import {
  getPendingColumnWidthsBefore,
  isTableGridLocked,
} from './presentation.internal';
import {
  getColSpan,
  getRowSpan,
  isCellElement,
  isHeaderRowNode,
  isTableRowNode,
  readStoredTableWidths,
  TableMap,
} from './table-map';
import type {
  BorderDirection,
  TableBorderStyle,
  TableCellElement,
  TableCellInfo,
  TableElement,
  TableSortDirection,
} from './types';
import {
  resolveTableEntryForTarget,
  resolveTableTarget,
} from './update-context';

export { resolveTableEntryForTarget, resolveTableTarget };

export function isCellBorderEdgeVisible(
  cell: TableCellElement,
  direction: BorderDirection,
  borderStyle: TableBorderStyle | undefined
): boolean {
  const explicit = cell.borders?.[direction];
  if (explicit && typeof explicit.width === 'number') return explicit.width > 0;
  if (borderStyle === 'none') return false;
  return borderStyle === 'horizontal'
    ? direction === 'top' || direction === 'bottom'
    : true;
}

export function checkIndex(
  axis: 'column' | 'row',
  index: number,
  count: number
) {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError(`${axis} index must be a non-negative safe integer`);
  }
  if (index >= count) {
    throw new RangeError(`${axis} index exceeds table dimensions`);
  }
}

export function checkSize(label: string, value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${label} must be a positive finite number`);
  }
}

export function tableWidths(
  table: TableElement,
  minimum: number,
  total?: number
) {
  const count =
    TableMap.get(table).width ||
    (isElementNode(table.children[0]) ? table.children[0].children.length : 0);
  const pending = getPendingColumnWidthsBefore(table, count);
  const widths =
    pending?.length === count ? pending : readStoredTableWidths(table);
  const fallback =
    total && count
      ? computeEqualTableColumnWidths(count, total, minimum)
      : null;
  return Array.from({ length: count }, (_, i) => {
    const w = widths?.[i];
    return typeof w === 'number' && Number.isFinite(w) && w > 0
      ? w
      : (fallback?.[i] ?? minimum);
  });
}

export function findTableAndCellInEditor(
  editor: Editor,
  path: Path,
  root?: string
) {
  for (let depth = path.length; depth >= 3; depth -= 1) {
    const prefix = path.slice(0, depth);
    const node = nodeGet(editor, prefix, root);
    if (!isCellElement(node)) continue;
    const tablePath = prefix.slice(0, depth - 2);
    const tableNode = nodeGet(editor, tablePath, root);
    if (!isElementNode(tableNode) || tableNode.type !== 'table') return null;
    return {
      cell: node,
      cellPath: prefix,
      colIdx: prefix[depth - 1],
      rowIdx: prefix[depth - 2],
      table: tableNode as TableElement,
      tablePath,
    };
  }
  return null;
}

export function sortableRows(
  editor: Editor,
  table: TableElement,
  path: Path,
  root: string | undefined,
  colIndex: number | undefined
) {
  if (
    editor.state.readOnly ||
    editor.getPort(AuthoredPolicyPort)?.getView().intent === 'propose' ||
    editor
      .getPort(LockPolicyPort)
      ?.isPathLocked(path, root, { includeDescendants: true }) ||
    isTableGridLocked(table)
  ) {
    return null;
  }
  const map = TableMap.get(table);
  if (
    !map.width ||
    typeof colIndex !== 'number' ||
    !Number.isSafeInteger(colIndex) ||
    colIndex < 0 ||
    colIndex >= map.width
  ) {
    return null;
  }
  let first = 0;
  while (first < map.height && isHeaderRowNode(table.children[first])) {
    first += 1;
  }
  if (map.height - first < 2) return null;
  if (map.hasSpans) {
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      if (
        map.cellRowSpans[ord] > 1 &&
        map.cellRows[ord] + map.cellRowSpans[ord] > first
      ) {
        return null;
      }
    }
  }
  const rows = [];
  for (let index = first; index < map.height; index += 1) {
    const ord = map.ordinalAt(index, colIndex);
    const cellNode =
      ord >= 0 && map.cellColSpans[ord] === 1 ? map.cellNode(table, ord) : null;
    if (!cellNode) return null;
    rows.push({ index, text: nodeText(cellNode).trim() });
  }
  return rows;
}

export function sortTableRows(
  tx: Transaction,
  rows: Array<{ index: number; text: string }>,
  path: Path,
  root: string | undefined,
  direction: TableSortDirection
) {
  const order = rows.map((row) => row.index);
  const keys = rows.map((row) => ({
    ...row,
    numeric: /^([+-]?\d+(?:\.\d+)?)\s*(.*)$/.exec(row.text),
  }));
  const unit = keys.find((row) => row.text)?.numeric?.[2];
  const numeric =
    unit !== undefined &&
    keys.every((row) => !row.text || row.numeric?.[2] === unit);
  keys.sort((a, b) => {
    if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
    const cmp = numeric
      ? Number(a.numeric?.[1]) - Number(b.numeric?.[1])
      : a.text.localeCompare(b.text);
    return direction === 'desc' ? -cmp : cmp;
  });
  const first = order[0];
  let changed = false;
  for (const [to, { index }] of keys.entries()) {
    if (order[to] === index) continue;
    const from = order.indexOf(index, to + 1);
    nodesMove(tx, {
      at: [...path, first + from],
      root,
      to: [...path, first + to],
    });
    order.splice(to, 0, order.splice(from, 1)[0]);
    changed = true;
  }
  return changed;
}

export function readTableCellInfo(
  editor: Editor,
  target?: unknown
): TableCellInfo | null {
  const sel = selectionGet(editor);
  let root: string | undefined =
    sel && 'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;
  let rawTarget = target;
  if (
    target &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    'at' in target
  ) {
    const obj = target as Readonly<{ at?: unknown; root?: unknown }>;
    rawTarget = obj.at;
    if (typeof obj.root === 'string') ({ root } = obj);
  }
  let path: Path | null = null;
  if (rawTarget !== undefined) {
    const match = resolveTableTarget(editor, rawTarget, root);
    if (!match) return null;
    ({ path, root } = match);
  } else if (sel?.kind === 'text') {
    ({ path } = sel.anchor);
  } else if (sel?.kind === 'node' && sel.paths.length > 0) {
    path = sel.paths[0];
  } else if (sel?.kind === 'grid') {
    path = [...sel.tablePath, sel.anchorCell[0], sel.anchorCell[1]];
  }
  const found = path ? findTableAndCellInEditor(editor, path, root) : null;
  if (!found) return null;

  const map = TableMap.get(found.table);
  const ord = map.ordinalAtPhysical(found.rowIdx, found.colIdx);
  const logicalCol = ord >= 0 ? map.cellCols[ord] : found.colIdx;
  const colSpan = getColSpan(found.cell);
  const rowSpan = getRowSpan(found.cell);
  const resolveBorder = (dir: BorderDirection) => {
    const explicit = found.cell.borders?.[dir];
    const visible = isCellBorderEdgeVisible(
      found.cell,
      dir,
      found.table.borderStyle
    );
    return {
      color: explicit?.color ?? 'currentColor',
      style: explicit?.style ?? (visible ? 'solid' : 'none'),
      width: visible
        ? typeof explicit?.width === 'number' && explicit.width > 0
          ? explicit.width
          : 1
        : 0,
    };
  };

  const candidateRow = found.table.children[found.rowIdx];
  const rowNode = isTableRowNode(candidateRow) ? candidateRow : undefined;
  const minHeight =
    rowSpan === 1 &&
    rowNode &&
    typeof rowNode.height === 'number' &&
    Number.isFinite(rowNode.height) &&
    rowNode.height > 0
      ? rowNode.height
      : undefined;

  let width = 0;
  const pending = getPendingColumnWidthsBefore(found.table, map.width);
  const colWidths =
    pending?.length === map.width ? pending : found.table.columnWidths;
  if (Array.isArray(colWidths) && colWidths.length >= logicalCol + colSpan) {
    let total = 0;
    let ok = true;
    for (let c = logicalCol; c < logicalCol + colSpan; c += 1) {
      const w = colWidths[c];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) total += w;
      else {
        ok = false;
        break;
      }
    }
    if (ok) width = total;
  }

  return {
    borders: {
      bottom: resolveBorder('bottom'),
      ...(logicalCol === 0 ? { left: resolveBorder('left') } : {}),
      right: resolveBorder('right'),
      ...(found.rowIdx === 0 ? { top: resolveBorder('top') } : {}),
    },
    col: logicalCol,
    colSpan,
    entry: [found.cell, found.cellPath],
    ...(root && root !== 'main' ? { root } : {}),
    row: found.rowIdx,
    rowSpan,
    size: { ...(minHeight !== undefined ? { minHeight } : {}), width },
  };
}
