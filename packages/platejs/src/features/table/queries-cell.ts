import {
  AuthoredPolicyPort,
  type Editor,
  isElementNode,
  LockPolicyPort,
  type Path,
  type Transaction,
  nodeText,
  nodeGet,
  nodesGet,
  selectionGet,
  valueGet,
  nodesMove,
} from '../../core';
import { compileTableGrid } from './grid-cache.internal';
import { buildTableSlotGrid } from './grid-layout.internal';
import { computeEqualTableColumnWidths } from './measure';
import {
  getPendingColumnWidthsBefore,
  isTableGridLocked,
} from './presentation.internal';
import {
  getColSpan,
  getRowSpan,
  getTableRows,
  isCellElement,
  isHeaderRowNode,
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

function defaultBorderVisible(
  borderStyle: TableBorderStyle | undefined,
  direction: BorderDirection
): boolean {
  if (borderStyle === 'none') return false;
  if (borderStyle === 'horizontal') {
    return direction === 'top' || direction === 'bottom';
  }
  return true;
}

export function isCellBorderEdgeVisible(
  cell: TableCellElement,
  direction: BorderDirection,
  borderStyle: TableBorderStyle | undefined
): boolean {
  const explicit = cell.borders?.[direction];
  if (explicit && typeof explicit.width === 'number') {
    return explicit.width > 0;
  }
  return defaultBorderVisible(borderStyle, direction);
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
    pending?.length === count
      ? pending
      : (table.columnWidths ?? table.colSizes);
  const fallback =
    total && count
      ? computeEqualTableColumnWidths(count, total, minimum)
      : null;
  return Array.from({ length: count }, (_, i) => {
    const width = widths?.[i];
    return typeof width === 'number' && Number.isFinite(width) && width > 0
      ? width
      : (fallback?.[i] ?? minimum);
  });
}

export function findTableAndCellInEditor(
  editor: Editor,
  path: Path,
  root?: string
): {
  readonly cell: TableCellElement;
  readonly cellPath: Path;
  readonly colIdx: number;
  readonly rowIdx: number;
  readonly table: TableElement;
  readonly tablePath: Path;
} | null {
  for (let depth = path.length; depth >= 1; depth -= 1) {
    const prefix = path.slice(0, depth);
    const node = nodeGet(editor, prefix, root);
    if (node && isElementNode(node) && isCellElement(node)) {
      if (depth < 3) return null;
      const tablePath = prefix.slice(0, depth - 2);
      const tableNode = nodeGet(editor, tablePath, root);
      if (
        !tableNode ||
        !isElementNode(tableNode) ||
        tableNode.type !== 'table'
      ) {
        return null;
      }
      return {
        cell: node as TableCellElement,
        cellPath: prefix,
        colIdx: prefix[depth - 1],
        rowIdx: prefix[depth - 2],
        table: tableNode as TableElement,
        tablePath,
      };
    }
  }
  return null;
}

export function resolveTableTarget(
  editor: Editor,
  at: unknown,
  fallback?: string
) {
  if (Array.isArray(at)) return { path: at as Path, root: fallback };
  if (!at) return null;
  const target =
    typeof at === 'object' && 'id' in at && !('children' in at) ? at.id : at;
  if (typeof target !== 'string' && !isElementNode(target)) return null;
  const current = fallback ?? editor.state.root ?? 'main';
  const find = (root: string) => {
    const entry = nodesGet(editor, target, root);
    return entry
      ? {
          path: entry[1],
          root: root === 'main' && !editor.state.root ? undefined : root,
        }
      : null;
  };
  const direct = find(current);
  if (direct) return direct;
  for (const root of ['main', ...Object.keys(valueGet(editor).roots ?? {})]) {
    if (root === current) continue;
    const match = find(root);
    if (match) return match;
  }
  return null;
}

export function resolveTableEntryForTarget(
  editor: Editor,
  at: unknown,
  fallback?: string
): readonly [TableElement, Path, string | undefined] | null {
  const target = resolveTableTarget(editor, at, fallback);
  if (!target) return null;
  const { path: candidatePath, root } = target;
  for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
    const prefix = candidatePath.slice(0, depth);
    const node = nodeGet(editor, prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return [node as TableElement, prefix, root];
    }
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
    editor.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting' ||
    editor
      .getPort(LockPolicyPort)
      ?.isPathLocked(path, root, { includeDescendants: true }) ||
    isTableGridLocked(table)
  ) {
    return null;
  }
  const grid = buildTableSlotGrid(table);
  if (
    !grid ||
    typeof colIndex !== 'number' ||
    !Number.isSafeInteger(colIndex) ||
    colIndex < 0 ||
    colIndex >= grid.w
  ) {
    return null;
  }
  let first = 0;
  while (first < grid.h && isHeaderRowNode(table.children[first])) first += 1;
  if (
    grid.h - first < 2 ||
    grid.cells.some((cell) => cell.rs > 1 && cell.r + cell.rs > first)
  ) {
    return null;
  }
  const rows = [];
  for (let index = first; index < grid.h; index++) {
    const cell = grid.cells[grid.slots[index][colIndex]];
    if (!cell || cell.cs !== 1) return null;
    rows.push({ index, text: nodeText(cell.node).trim() });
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
  // Choose a comparator for the entire column so mixed units stay transitive.
  const unit = keys.find((row) => row.text)?.numeric?.[2];
  const numeric =
    unit !== undefined &&
    keys.every((row) => !row.text || row.numeric?.[2] === unit);
  keys.sort((a, b) => {
    if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
    const comparison = numeric
      ? Number(a.numeric?.[1]) - Number(b.numeric?.[1])
      : a.text.localeCompare(b.text);
    return direction === 'desc' ? -comparison : comparison;
  });
  const first = order[0];
  let changed = false;
  for (const [to, { index }] of keys.entries()) {
    if (order[to] === index) continue;
    const from = order.indexOf(index, to + 1);
    nodesMove(tx, {
      at: [...path, first + from],
      to: [...path, first + to],
      root,
    });
    order.splice(from, 1);
    order.splice(to, 0, index);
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
  let path: Path | null = null;
  let rawTarget = target;
  if (
    target &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    'at' in target
  ) {
    const obj = target as Readonly<{ at?: unknown; root?: unknown }>;
    rawTarget = obj.at;
    if (typeof obj.root === 'string') {
      ({ root } = obj);
    }
  }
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
  if (!path) return null;
  const found = findTableAndCellInEditor(editor, path, root);
  if (!found) return null;

  const grid = compileTableGrid(found.table, editor.state.version);
  const logicalCol =
    grid?.byPhysical.get(`${found.rowIdx}:${found.colIdx}`)?.c ?? found.colIdx;
  const colSpan = getColSpan(found.cell);
  const rowSpan = getRowSpan(found.cell);
  const { borderStyle } = found.table;
  const resolveBorder = (dir: BorderDirection) => {
    const explicit = found.cell.borders?.[dir];
    const visible = isCellBorderEdgeVisible(found.cell, dir, borderStyle);
    if (!visible) {
      return {
        color: explicit?.color ?? 'currentColor',
        style: explicit?.style ?? 'none',
        width: 0,
      };
    }
    return {
      color: explicit?.color ?? 'currentColor',
      style: explicit?.style ?? 'solid',
      width:
        typeof explicit?.width === 'number' && explicit.width > 0
          ? explicit.width
          : 1,
    };
  };

  const rows = getTableRows(found.table);
  const rowNode = rows[found.rowIdx];
  const rawHeight =
    rowNode &&
    typeof rowNode.height === 'number' &&
    Number.isFinite(rowNode.height) &&
    rowNode.height > 0
      ? rowNode.height
      : undefined;
  const minHeight = rowSpan === 1 ? rawHeight : undefined;

  let width = 0;
  const pending = getPendingColumnWidthsBefore(found.table, grid?.w ?? 0);
  const colWidths =
    pending?.length === grid?.w && pending ? pending : found.table.columnWidths;
  if (Array.isArray(colWidths) && colWidths.length >= logicalCol + colSpan) {
    let total = 0;
    let allFinite = true;
    for (let c = logicalCol; c < logicalCol + colSpan; c += 1) {
      const w = colWidths[c];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
        total += w;
      } else {
        allFinite = false;
        break;
      }
    }
    if (allFinite) width = total;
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
    size: {
      ...(minHeight !== undefined ? { minHeight } : {}),
      width,
    },
  };
}
