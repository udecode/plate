import {
  AuthoredPolicyPort,
  blocksInsert,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  LockPolicyPort,
  nodesBlock,
  nodesInsert,
  nodesMove,
  nodesSet,
  type Path,
  pathEquals,
  pointsStart,
  selectionSet,
  selectionSetNodes,
  type Transaction,
} from '../../core';
import { getEditorViewAuthored } from '../../core/scope';
import { eachPhysicalBorderTarget, resolveBorderTargetScope } from './borders';
import { copyTableTile } from './clipboard-paste';
import { computeEqualTableColumnWidths } from './measure';
import { isTableGridLocked } from './presentation.internal';
import {
  checkIndex,
  checkSize,
  findTableAndCellInEditor,
  isCellBorderEdgeVisible,
  readTableCellInfo,
  resolveTableEntryForTarget,
  resolveTableTarget,
  sortableRows,
  sortTableRows,
} from './queries-cell';
import { headerTarget, readTableSelectionInfo } from './queries-selection';
import {
  buildTableWidthPatch,
  clampDim,
  createEmptyRow,
  getColSpan,
  getRowSpan,
  isCellElement,
  readStoredTableWidths,
  resolveSchemaTableTypes,
  TableMap,
} from './table-map';
import type {
  BorderDirection,
  BorderOptions,
  HeaderOptions,
  TableAxisCommandOptions,
  TableBorderStyle,
  TableBorderTarget,
  TableCellBorder,
  TableCellElement,
  TableCellVerticalAlign,
  TableDensity,
  TableElement,
  TableLayout,
  TableMoveOptions,
  TableResize,
  TableSortOptions,
} from './types';
import type { InsertTableInput, InsertTableOptions } from './update-axis';
import {
  getSelectionRoot,
  resolveTablePathForTx,
  resolveTxGridContext,
  type TableUpdateCtx,
} from './update-context';

function resolveCellStyleTargets(u: TableUpdateCtx, at?: unknown) {
  const { tx, ed } = u;
  if (Array.isArray(at)) {
    const root = ed.state.root ?? getSelectionRoot(u);
    const value = tx.getValue();
    for (let depth = at.length; depth >= 3; depth -= 1) {
      const path = at.slice(0, depth);
      const cell = getNodeAtDoc(value, path, root);
      if (isCellElement(cell)) return { cells: [{ cell, path }], root };
    }
  }
  return resolveBorderTargetScope(ed, at, tx.selection());
}

function duplicateTableNodes(
  editor: Editor,
  tx: Transaction,
  children: readonly Descendant[]
) {
  const projected =
    editor.getPort(AuthoredPolicyPort)?.project({ children }, 'proposed')
      .children ?? children;
  const copies = copyTableTile(tx, projected, tx.getValue().roots);
  const unlock = (node: Descendant) => {
    if (!isElementNode(node)) return;
    delete (node as Record<string, unknown>).locked;
    node.children.forEach(unlock);
  };
  copies.forEach(unlock);
  return copies;
}

function bandHasCrossingSpan(
  starts: Int32Array,
  spans: Int32Array,
  count: number,
  lo: number,
  hi: number
): boolean {
  for (let ord = 0; ord < count; ord += 1) {
    const s = starts[ord];
    const e = s + spans[ord] - 1;
    if ((s < lo && e >= lo) || (s <= hi && e > hi)) return true;
  }
  return false;
}

export function duplicateRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean {
  const { tx, ed } = u;
  const ctx = resolveTxGridContext(u, tablePathOrOptions);
  if (!ctx || isTableGridLocked(ctx.table as TableElement)) return false;
  const { table, tablePath, map, root, opts } = ctx;
  const rowFromAt =
    Array.isArray(opts?.at) && opts.at.length === tablePath.length + 1
      ? opts.at[tablePath.length]
      : ctx.explicitIndex;
  const anchorOrd =
    rowFromAt === undefined
      ? ctx.anchorOrd
      : map.ordinalAtPhysical(rowFromAt, 0);
  if (anchorOrd < 0) return false;
  const r0 = map.cellRows[anchorOrd];
  const r1 = r0 + map.cellRowSpans[anchorOrd] - 1;
  if (
    bandHasCrossingSpan(map.cellRows, map.cellRowSpans, map.cellCount, r0, r1)
  ) {
    return false;
  }
  const copies = duplicateTableNodes(ed, tx, table.children.slice(r0, r1 + 1));
  if (!copies.length) return false;
  nodesInsert(tx, copies, { at: [...tablePath, r1 + 1], root });
  if (opts?.select) {
    const pt = pointsStart(tx, [...tablePath, r1 + 1, 0], root);
    if (pt) selectionSet(tx, pt);
  }
  return true;
}

export function duplicateColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean {
  const { tx, ed } = u;
  const ctx = resolveTxGridContext(u, tablePathOrOptions);
  if (
    !ctx ||
    ctx.anchorOrd < 0 ||
    isTableGridLocked(ctx.table as TableElement)
  ) {
    return false;
  }
  const { table, tablePath, map, root, anchorOrd } = ctx;
  const c0 = map.cellCols[anchorOrd];
  const c1 = c0 + map.cellColSpans[anchorOrd] - 1;
  if (
    bandHasCrossingSpan(map.cellCols, map.cellColSpans, map.cellCount, c0, c1)
  ) {
    return false;
  }
  const sourceOrds: number[] = [];
  const sourceNodes: ElementNode[] = [];
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellCols[ord] < c0 || map.cellCols[ord] > c1) continue;
    const node = map.cellNode(table, ord);
    if (!node) return false;
    sourceOrds.push(ord);
    sourceNodes.push(node);
  }
  const copies = duplicateTableNodes(ed, tx, sourceNodes);
  if (copies.length !== sourceOrds.length) return false;
  for (let start = 0; start < sourceOrds.length;) {
    const row = map.cellRows[sourceOrds[start]];
    let end = start + 1;
    while (end < sourceOrds.length && map.cellRows[sourceOrds[end]] === row) {
      end += 1;
    }
    nodesInsert(tx, copies.slice(start, end), {
      at: [...tablePath, row, map.cellPhysCols[sourceOrds[end - 1]] + 1],
      root,
    });
    start = end;
  }
  const stored = readStoredTableWidths(table);
  if (stored) {
    const next = Array.from({ length: map.width }, (_, i) => stored[i] ?? null);
    next.splice(c1 + 1, 0, ...next.slice(c0, c1 + 1));
    nodesSet(tx, buildTableWidthPatch(table, next), { at: tablePath, root });
  }
  return true;
}

export function moveAxisTx(
  u: TableUpdateCtx,
  axis: 'column' | 'row',
  options: TableMoveOptions
): boolean {
  const { tx, ed } = u;
  const valid = (i: number) => Number.isSafeInteger(i) && i >= 0;
  if (
    (options.from !== undefined && !valid(options.from)) ||
    (options.to !== 'previous' && options.to !== 'next' && !valid(options.to))
  ) {
    throw new TypeError('Invalid table move index or direction.');
  }
  const ctx = resolveTxGridContext(u, options);
  const viewAuthored = getEditorViewAuthored(ed);
  const vm = (
    ed.getPort(AuthoredPolicyPort) as
      | { readonly getViewMode?: () => string }
      | undefined
  )?.getViewMode?.();
  const inPreview = Boolean(
    (viewAuthored && 'preview' in viewAuthored && viewAuthored.preview) ||
    (!viewAuthored && (vm === 'accepted' || vm === 'proposed'))
  );
  if (
    !ctx ||
    ed.state.readOnly ||
    inPreview ||
    isTableGridLocked(ctx.table as TableElement) ||
    ed.getPort(LockPolicyPort)?.isPathLocked(ctx.tablePath, ctx.root)
  ) {
    return false;
  }
  const { anchorOrd, map, rect, table, tablePath, root } = ctx;
  const isRow = axis === 'row';
  if (
    options.from === undefined &&
    rect &&
    (isRow ? rect.endRow - rect.startRow : rect.endCol - rect.startCol) > 1
  ) {
    return false;
  }
  const direct = isRow
    ? resolveTableTarget(ed, options.at, root)?.path
    : undefined;
  const from =
    options.from ??
    (anchorOrd >= 0
      ? isRow
        ? map.cellRows[anchorOrd]
        : map.cellCols[anchorOrd]
      : direct?.length === tablePath.length + 1
        ? direct.at(-1)
        : undefined);
  if (from === undefined) return false;
  const to =
    typeof options.to === 'number'
      ? options.to
      : from + (options.to === 'next' ? 1 : -1);
  const limit = isRow ? map.height : map.width;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from === to ||
    from < 0 ||
    from >= limit ||
    to < 0 ||
    to >= limit
  ) {
    return false;
  }

  const starts = isRow ? map.cellRows : map.cellCols;
  const spans = isRow ? map.cellRowSpans : map.cellColSpans;
  const otherLimit = isRow ? map.width : map.height;
  for (let i = 0; i < otherLimit; i += 1) {
    const ord = isRow ? map.ordinalAt(from, i) : map.ordinalAt(i, from);
    if (ord >= 0 && spans[ord] > 1) return false;
  }
  const gap = to > from ? to + 1 : to;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (starts[ord] < gap && starts[ord] + spans[ord] > gap) return false;
  }

  if (isRow) {
    nodesMove(tx, { at: [...tablePath, from], root, to: [...tablePath, to] });
    return true;
  }
  const positions = new Int32Array(map.height);
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellCols[ord] < gap && map.cellCols[ord] !== from) {
      positions[map.cellRows[ord]] += 1;
    }
  }
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellCols[ord] !== from) continue;
    const r = map.cellRows[ord];
    const phys = map.cellPhysCols[ord];
    if (positions[r] === phys) continue;
    nodesMove(tx, {
      at: [...tablePath, r, phys],
      root,
      to: [...tablePath, r, positions[r]],
    });
  }
  const stored = readStoredTableWidths(table);
  if (stored) {
    const widths = Array.from(
      { length: map.width },
      (_, i) => stored[i] ?? null
    );
    widths.splice(to, 0, widths.splice(from, 1)[0]);
    const rec = table as Readonly<Record<string, unknown>>;
    const patch: Record<string, unknown> = {};
    if (Array.isArray(rec.columnWidths)) patch.columnWidths = widths;
    if (Array.isArray(rec.colSizes)) patch.colSizes = widths;
    nodesSet(tx, patch, { at: tablePath, root });
  }
  return true;
}

export function insertTableTx(
  u: TableUpdateCtx,
  input?: InsertTableInput,
  opts?: InsertTableOptions
): boolean {
  const { tx, ed } = u;
  const rows = clampDim(input?.rowCount ?? input?.rows ?? 2, 2);
  const cols = clampDim(
    input?.colCount ?? input?.cols ?? input?.columns ?? 2,
    2
  );
  const types = resolveSchemaTableTypes(tx.schema ?? ed.state?.schema);
  const tableNode: ElementNode = {
    children: Array.from({ length: rows }, (_, r) =>
      createEmptyRow(
        cols,
        r === 0 && input?.header
          ? {
              cellType: types.headerCellType,
              header: true,
              rowType: types.rowType,
            }
          : { cellType: types.cellType, rowType: types.rowType }
      )
    ),
    type: 'table',
  };
  const currentBlock =
    !opts?.after && !opts?.before && !opts?.at
      ? (resolveTablePathForTx(u)?.path ?? nodesBlock(tx)?.[1])
      : undefined;
  const inserted = blocksInsert(tx, tableNode, {
    ...(currentBlock ? { after: currentBlock } : {}),
    replaceEmpty: true,
    ...opts,
  });
  if (inserted === false || inserted === undefined) return false;
  if (opts?.select !== false && Array.isArray(inserted)) {
    const pt = pointsStart(tx, [...inserted, 0, 0], opts?.root);
    if (pt) selectionSet(tx, pt);
  }
  return true;
}

export function resizeTableTx(
  u: TableUpdateCtx,
  input: TableResize & { at?: unknown }
): boolean {
  const { tx, ed } = u;
  const resolved = resolveTablePathForTx(u, input.at);
  if (
    !resolved ||
    (isTableGridLocked(resolved.table) && !ed.getPort(AuthoredPolicyPort))
  ) {
    return false;
  }
  const { table, path, root } = resolved;
  if (input.rowIndex !== undefined) {
    checkIndex('row', input.rowIndex, table.children.length);
    checkSize('row height', input.height);
    nodesSet(
      tx,
      { height: input.height },
      { at: [...path, input.rowIndex], root }
    );
  } else {
    const count = TableMap.get(table).width;
    const widths = Array.from(
      { length: count },
      (_, i) => table.columnWidths?.[i] ?? null
    );
    for (const { colIndex, width } of input.columns) {
      checkIndex('column', colIndex, count);
      checkSize('column width', width);
      widths[colIndex] = width;
    }
    nodesSet(tx, { columnWidths: widths }, { at: path, root });
  }
  return true;
}

export function writeBordersTx(
  u: TableUpdateCtx,
  options: BorderOptions,
  preserveStyle: boolean
): boolean {
  const { tx, ed } = u;
  const { width } = options.value;
  if (width !== undefined && (!Number.isFinite(width) || width < 0)) {
    throw new TypeError('Border width must be a non-negative finite number');
  }
  const scope = resolveBorderTargetScope(ed, options.at, tx.selection());
  if (!scope?.cells.length) return false;
  const updates = new Map<
    string,
    { borders: Record<string, TableCellBorder>; path: Path }
  >();
  eachPhysicalBorderTarget(scope, options.border, (physical) => {
    const key = physical.path.join(',');
    let entry = updates.get(key);
    if (!entry) {
      const liveCell = getNodeAtDoc(tx.getValue(), physical.path, scope.root);
      const existing = isElementNode(liveCell)
        ? ((liveCell as TableCellElement).borders ?? {})
        : (physical.cell.borders ?? {});
      entry = { borders: { ...existing }, path: physical.path };
      updates.set(key, entry);
    }
    entry.borders[physical.direction] = {
      ...(preserveStyle ? entry.borders[physical.direction] : {}),
      ...options.value,
    };
  });
  if (!updates.size) return false;
  for (const entry of updates.values()) {
    nodesSet(
      tx,
      { borders: entry.borders },
      { at: entry.path, root: scope.root }
    );
  }
  return true;
}

export function toggleBordersTx(
  u: TableUpdateCtx,
  options: Readonly<{
    at?: unknown;
    border: BorderDirection | 'none' | 'outer';
  }>
): boolean {
  const scope = resolveBorderTargetScope(u.ed, options.at, u.tx.selection());
  if (!scope?.cells.length) return false;
  const target: TableBorderTarget =
    options.border === 'none' ? 'all' : options.border;
  const visible: boolean[] = [];
  eachPhysicalBorderTarget(scope, target, (p) =>
    visible.push(
      isCellBorderEdgeVisible(p.cell, p.direction, scope.table.borderStyle)
    )
  );
  if (!visible.length) return false;
  const width =
    options.border === 'none'
      ? visible.every((v) => !v)
        ? 1
        : 0
      : visible.every(Boolean)
        ? 0
        : 1;
  return writeBordersTx(
    u,
    { at: options.at, border: target, value: { width } },
    true
  );
}

/** Styling properties accepted when updating table visual presets. */
export type TableSetStyleOptions = Readonly<{
  at?: unknown;
  borderStyle?: TableBorderStyle;
  density?: TableDensity;
  layout?: TableLayout;
  stickyColumn?: boolean;
  stickyHeader?: boolean;
  striped?: boolean;
}>;

const ALLOWED_TABLE_STYLES = {
  borderStyle: ['grid', 'horizontal', 'none'],
  density: ['comfortable', 'compact'],
  layout: ['default', 'full', 'wide'],
  stickyColumn: [false, true],
  stickyHeader: [false, true],
  striped: [false, true],
} as const;

export function setStyleTx(
  u: TableUpdateCtx,
  options: TableSetStyleOptions
): boolean {
  const resolved = resolveTablePathForTx(u, options.at);
  if (!resolved || isTableGridLocked(resolved.table)) return false;
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(ALLOWED_TABLE_STYLES) as Array<
    keyof typeof ALLOWED_TABLE_STYLES
  >) {
    const value = options[key];
    if (value === undefined) continue;
    const values: readonly unknown[] = ALLOWED_TABLE_STYLES[key];
    if (!values.includes(value)) throw new TypeError(`Invalid table ${key}.`);
    const next = value === values[0] ? undefined : value;
    if (resolved.table[key] !== next) patch[key] = next;
  }
  if (!Object.keys(patch).length) return false;
  nodesSet(u.tx, patch, { at: resolved.path, root: resolved.root });
  return true;
}

export function distributeColumnsTx(
  u: TableUpdateCtx,
  options?: Readonly<{ at?: unknown; width?: number | null }>
): boolean {
  const { tx, config } = u;
  const resolved = resolveTablePathForTx(u, options?.at);
  if (!resolved) return false;
  const width =
    options?.width === undefined ? config.defaultTableWidth : options.width;
  const stored = readStoredTableWidths(resolved.table);
  if (width == null) {
    if (!stored) return false;
    nodesSet(tx, buildTableWidthPatch(resolved.table, undefined), {
      at: resolved.path,
      root: resolved.root,
    });
    return true;
  }
  checkSize('table width', width);
  const map = TableMap.get(resolved.table);
  if (map.width <= 0) return false;
  const widths = computeEqualTableColumnWidths(
    map.width,
    width,
    config.minColumnWidth ?? 48
  );
  if (
    stored?.length === widths.length &&
    widths.every((size, i) => size === stored[i])
  ) {
    return false;
  }
  nodesSet(tx, buildTableWidthPatch(resolved.table, widths), {
    at: resolved.path,
    root: resolved.root,
  });
  return true;
}

export function setCellBackgroundTx(
  u: TableUpdateCtx,
  options: Readonly<{ at?: unknown; color: string | null }>
): boolean {
  const scope = resolveCellStyleTargets(u, options.at);
  if (!scope?.cells.length) return false;
  const color = options.color ?? undefined;
  for (const item of scope.cells) {
    nodesSet(
      u.tx,
      { background: color, backgroundColor: color },
      { at: item.path, root: scope.root }
    );
  }
  return true;
}

export function setCellVerticalAlignTx(
  u: TableUpdateCtx,
  options: Readonly<{
    at?: unknown;
    verticalAlign: TableCellVerticalAlign | null;
  }>
): boolean {
  const scope = resolveCellStyleTargets(u, options.at);
  if (!scope?.cells.length) return false;
  const table = resolveTablePathForTx(u, options.at)?.table;
  if (table && isTableGridLocked(table)) return false;
  if (
    options.verticalAlign !== null &&
    !['top', 'middle', 'bottom'].includes(options.verticalAlign)
  ) {
    throw new TypeError('Invalid cell vertical alignment.');
  }
  const verticalAlign =
    options.verticalAlign === 'top'
      ? undefined
      : (options.verticalAlign ?? undefined);
  let changed = false;
  for (const item of scope.cells) {
    if (item.cell.verticalAlign === verticalAlign) continue;
    nodesSet(u.tx, { verticalAlign }, { at: item.path, root: scope.root });
    changed = true;
  }
  return changed;
}

/** Target descriptor for programmatic table cell/row/column/table selection. */
export type TableSelectOptions = Readonly<
  | { anchor: unknown; focus: unknown }
  | { at?: unknown; colIndex: number }
  | { at?: unknown; rowIndex: number }
  | { at?: unknown; scope: 'cell' | 'column' | 'row' | 'table' }
>;

export function selectTx(
  u: TableUpdateCtx,
  options: TableSelectOptions
): boolean {
  const { tx, ed } = u;
  if (
    'scope' in options &&
    !['table', 'row', 'column', 'cell'].includes(options.scope)
  ) {
    throw new TypeError('Invalid table selection scope.');
  }
  let root = ed.state.root ?? getSelectionRoot(u);
  if ('at' in options && options.at !== undefined) {
    const target = resolveTableTarget(ed, options.at, root);
    if (!target) return false;
    ({ root } = target);
  }
  const selectRect = (
    table: TableElement,
    tablePath: Path,
    minRow: number,
    maxRow: number,
    minCol: number,
    maxCol: number
  ): boolean => {
    const map = TableMap.get(table);
    if (!map.height || !map.width) return false;
    const rect = map.expandRect(
      Math.max(0, Math.min(minRow, map.height - 1)),
      Math.max(0, Math.min(minCol, map.width - 1)),
      Math.max(0, Math.min(maxRow, map.height - 1)) + 1,
      Math.max(0, Math.min(maxCol, map.width - 1)) + 1
    );
    const cellPaths: Path[] = [];
    map.forEachCellInRect(rect, (_, r, physCol) =>
      cellPaths.push([...tablePath, r, physCol])
    );
    if (!cellPaths.length) return false;
    selectionSetNodes(tx, cellPaths, {
      anchor: cellPaths[0],
      focus: cellPaths.at(-1) ?? cellPaths[0],
      root: root ?? 'main',
    });
    return true;
  };

  if ('anchor' in options && 'focus' in options) {
    const a = resolveTableTarget(ed, options.anchor, root);
    const f = resolveTableTarget(ed, options.focus, root);
    if (!a || !f || a.root !== f.root) return false;
    ({ root } = a);
    const ai = findTableAndCellInEditor(ed, a.path, root);
    const fi = findTableAndCellInEditor(ed, f.path, root);
    if (!ai || !fi || !pathEquals(ai.tablePath, fi.tablePath)) return false;
    return selectRect(
      ai.table,
      ai.tablePath,
      Math.min(ai.rowIdx, fi.rowIdx),
      Math.max(
        ai.rowIdx + getRowSpan(ai.cell) - 1,
        fi.rowIdx + getRowSpan(fi.cell) - 1
      ),
      Math.min(ai.colIdx, fi.colIdx),
      Math.max(
        ai.colIdx + getColSpan(ai.cell) - 1,
        fi.colIdx + getColSpan(fi.cell) - 1
      )
    );
  }

  const at = 'at' in options ? options.at : undefined;
  const cur = tx.selection();
  const resolved =
    at !== undefined
      ? resolveTableEntryForTarget(ed, at, root)
      : cur?.kind === 'node' && cur.paths.length === 1
        ? resolveTableEntryForTarget(ed, cur.paths[0], root)
        : null;
  const tableSel = !resolved ? readTableSelectionInfo(ed) : null;
  const fallbackCell = !resolved && !tableSel ? readTableCellInfo(ed) : null;
  const fallbackResolved = fallbackCell
    ? resolveTableEntryForTarget(ed, fallbackCell.entry[1], fallbackCell.root)
    : null;
  const found = resolved
    ? ([resolved[0], resolved[1]] as const)
    : tableSel
      ? tableSel.table
      : fallbackResolved
        ? ([fallbackResolved[0], fallbackResolved[1]] as const)
        : null;
  if (!found) return false;
  const [table, tablePath] = found;
  const map = TableMap.get(table);

  if ('colIndex' in options && options.colIndex !== undefined) {
    if (!Number.isSafeInteger(options.colIndex) || options.colIndex < 0) {
      throw new TypeError(
        'Table column index must be a non-negative safe integer.'
      );
    }
    return (
      options.colIndex < map.width &&
      selectRect(
        table,
        tablePath,
        0,
        map.height - 1,
        options.colIndex,
        options.colIndex
      )
    );
  }
  if ('rowIndex' in options && options.rowIndex !== undefined) {
    if (!Number.isSafeInteger(options.rowIndex) || options.rowIndex < 0) {
      throw new TypeError(
        'Table row index must be a non-negative safe integer.'
      );
    }
    return (
      options.rowIndex < map.height &&
      selectRect(
        table,
        tablePath,
        options.rowIndex,
        options.rowIndex,
        0,
        map.width - 1
      )
    );
  }
  if ('scope' in options) {
    if (options.scope === 'table') {
      return selectRect(table, tablePath, 0, map.height - 1, 0, map.width - 1);
    }
    const ci = readTableCellInfo(ed, at);
    if (!ci) return false;
    return selectRect(
      table,
      tablePath,
      options.scope === 'column' ? 0 : ci.row,
      options.scope === 'column' ? map.height - 1 : ci.row + ci.rowSpan - 1,
      options.scope === 'row' ? 0 : ci.col,
      options.scope === 'row' ? map.width - 1 : ci.col + ci.colSpan - 1
    );
  }
  return false;
}

export function toggleHeaderTx(
  u: TableUpdateCtx,
  options: HeaderOptions & { header?: boolean } = {}
): boolean {
  const { tx, ed } = u;
  if (ed.state.readOnly) return false;
  const target = headerTarget(ed, options);
  if (!target || isTableGridLocked(target.table)) return false;
  const next =
    options.header ?? !target.cells.every(([cell]) => cell.header === true);
  let changed = false;
  for (const [cell, path] of target.cells) {
    if ((cell.header === true) === next) continue;
    nodesSet(
      tx,
      { header: next ? true : undefined },
      { at: path, root: target.root }
    );
    changed = true;
  }
  return changed;
}

export function sortColumnTx(
  u: TableUpdateCtx,
  { at, colIndex, direction = 'asc' }: TableSortOptions
): boolean {
  if (direction !== 'asc' && direction !== 'desc') {
    throw new TypeError('Invalid table sort direction.');
  }
  const resolved = resolveTablePathForTx(u, at);
  if (!resolved) return false;
  const rows = sortableRows(
    u.ed,
    resolved.table,
    resolved.path,
    resolved.root,
    colIndex
  );
  return (
    !!rows && sortTableRows(u.tx, rows, resolved.path, resolved.root, direction)
  );
}
