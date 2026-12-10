import type {
  Descendant,
  EditorCoreUpdateTransaction,
  Element,
  NamedRootKey,
  Path,
  NodeInsertOptions,
  Range,
  Text,
} from '../../../../core';
import { ElementApi } from '../../../../core';
import { failInvariant } from '../../../../internal/failInvariant';
import { cloneValue } from '../../../../internal/utils/cloneValue';
import type { TableCellElement, TableRowElement } from '../BaseTablePlugin';
import { createDetachedTableContext, type TableContext } from './context';
import {
  compileTableGrid,
  getTableColumnSizes,
  type TableGridAnchor,
  type TableGridProblem,
} from './grid';
import { setSpan } from './tableCellHtml';

type MutableDescendant = MutableElement | Text;
export type TableMutationTransaction = Pick<
  EditorCoreUpdateTransaction,
  'nodes' | 'selection'
>;
type MutableElement = {
  children: MutableDescendant[];
  type: string;
  [key: string]: unknown;
};
type DeepMutable<T> = T extends (...args: any[]) => unknown
  ? T
  : T extends ReadonlyArray<infer TValue>
    ? Array<DeepMutable<TValue>>
    : T extends object
      ? { -readonly [TKey in keyof T]: DeepMutable<T[TKey]> }
      : T;
type RuntimeTableCellElement = Omit<TableCellElement, 'type'> & {
  children: TableCellElement['children'];
  type: string;
};
type MutableCell = DeepMutable<RuntimeTableCellElement>;
type MutableTable = DeepMutable<Element>;

const cloneJsonValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = new Array(value.length);

    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneJsonValue(value[i]);
    }

    return out as unknown as T;
  }

  const proto = Object.getPrototypeOf(value);

  if (proto !== Object.prototype && proto !== null) {
    return cloneValue(value);
  }

  const out: Record<PropertyKey, unknown> =
    proto === null ? Object.create(null) : {};
  const record = value as Record<PropertyKey, unknown>;

  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const cloned = cloneJsonValue(record[key]);

    if (key === '__proto__') {
      Object.defineProperty(out, key, {
        configurable: true,
        enumerable: true,
        value: cloned,
        writable: true,
      });
    } else {
      out[key] = cloned;
    }
  }

  for (const sym of Object.getOwnPropertySymbols(record)) {
    out[sym] = cloneJsonValue(record[sym]);
  }

  return out as T;
};

const cloneMutableDescendant = (node: Descendant): MutableDescendant =>
  ElementApi.isElement(node) ? cloneMutableElement(node) : cloneJsonValue(node);

const cloneMutableElement = (element: Element): MutableElement =>
  cloneJsonValue(element) as MutableElement;

const cloneMutableCell = (cell: RuntimeTableCellElement): MutableCell =>
  cloneJsonValue(cell) as MutableCell;

const cloneMutableTable = (table: Element): MutableTable =>
  cloneJsonValue(table) as MutableTable;

const isMutableElement = (node: MutableDescendant): node is MutableElement =>
  ElementApi.isElement(node);

export type TableCellFactory = (options: {
  children?: TableCellElement['children'];
  col: number;
  header: boolean;
  row: number;
  sourceRow?: TableRowElement;
}) => RuntimeTableCellElement;

export type TableOperation =
  | Readonly<{
      kind: 'insert-node';
      node: Element;
      options?: Omit<NodeInsertOptions, 'at' | 'select' | 'split'>;
      path: Path;
    }>
  | Readonly<{
      kind: 'move-node';
      path: Path;
      to: Path;
    }>
  | Readonly<{
      kind: 'remove-node';
      path: Path;
    }>
  | Readonly<{
      kind: 'remove-table';
      path: Path;
    }>
  | Readonly<{
      children: readonly Descendant[];
      kind: 'replace-children';
      path: Path;
    }>
  | Readonly<{
      kind: 'set-node';
      path: Path;
      properties: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      keys: readonly string[];
      kind: 'unset-node';
      path: Path;
    }>;

type TableSelectionTarget = Readonly<{
  col?: number;
  edge?: 'end' | 'start';
  key?: string;
  row?: number;
}>;

type TableSelectionRequest = Readonly<{
  expectedWidth?: number;
  tablePath: Path;
  target:
    | TableSelectionTarget
    | Readonly<{
        anchor: TableSelectionTarget;
        focus: TableSelectionTarget;
      }>;
  unmerged?: boolean;
}>;

export type TableMutationPlan = Readonly<{
  kind: 'plan';
  operations: readonly TableOperation[];
  selection?: TableSelectionRequest;
}>;

export type TableMutationDiagnostic =
  | Readonly<{
      anchorKey?: string;
      anchorPath?: Path;
      kind: 'missing-anchor';
    }>
  | Readonly<{
      kind: 'invalid-table';
      problems: readonly TableGridProblem[];
      reason: 'repair-stalled';
    }>;

type TableTarget = Readonly<{
  anchorKey?: string;
  anchorPath?: Path;
}>;

type InsertColumnIntent = TableTarget &
  Readonly<{
    atColumn?: number;
    before?: boolean;
    createCell: TableCellFactory;
    header?: boolean;
    initialTableWidth?: number;
    kind: 'insert-column';
    minColumnWidth?: number;
    select?: boolean;
  }>;

type InsertRowIntent = TableTarget &
  Readonly<{
    before?: boolean;
    createCell: TableCellFactory;
    header?: boolean;
    kind: 'insert-row';
    rowType: string;
    select?: boolean;
  }>;

type RemoveColumnIntent = TableTarget &
  Readonly<{
    columnCount?: number;
    kind: 'remove-column';
    selectionRow?: number;
    selectionRows?: readonly [number, number];
    startCol?: number;
  }>;

type RemoveRowIntent = TableTarget &
  Readonly<{
    kind: 'remove-row';
    rowCount?: number;
    selectionCol?: number;
    startRow?: number;
  }>;

type RemoveTableIntent = Readonly<{
  kind: 'remove-table';
}>;

type RepairIntent = Readonly<{
  createCell: TableCellFactory;
  createRow?: (row: number) => TableRowElement;
  extendRowSpans?: boolean;
  kind: 'repair';
}>;

export type TableIntent =
  | InsertColumnIntent
  | InsertRowIntent
  | RemoveColumnIntent
  | RemoveRowIntent
  | RemoveTableIntent
  | RepairIntent;

type MutableOperation =
  | {
      kind: 'insert-node';
      node: Element;
      options?: Omit<NodeInsertOptions, 'at' | 'select' | 'split'>;
      path: Path;
    }
  | {
      kind: 'move-node';
      path: Path;
      to: Path;
    }
  | {
      kind: 'remove-node';
      path: Path;
    }
  | {
      kind: 'remove-table';
      path: Path;
    }
  | {
      children: readonly Descendant[];
      kind: 'replace-children';
      path: Path;
    }
  | {
      kind: 'set-node';
      path: Path;
      properties: Record<string, unknown>;
    }
  | {
      keys: string[];
      kind: 'unset-node';
      path: Path;
    };

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const deepFreeze = <T>(value: T): T => {
  if (
    IS_PRODUCTION ||
    typeof value !== 'object' ||
    value === null ||
    Object.isFrozen(value)
  ) {
    return value;
  }

  Object.freeze(value);

  for (const child of Object.values(value)) deepFreeze(child);

  return value;
};

const freezePath = (path: readonly number[]): Path =>
  IS_PRODUCTION ? [...path] : Object.freeze([...path]);

const freezeOperation = (operation: MutableOperation): TableOperation => {
  if ('path' in operation) operation.path = freezePath(operation.path);
  if ('to' in operation) operation.to = freezePath(operation.to);

  return deepFreeze(operation);
};

const freezePlan = (
  operations: readonly MutableOperation[],
  selection?: TableSelectionRequest
): TableMutationPlan =>
  IS_PRODUCTION
    ? {
        kind: 'plan' as const,
        operations: operations.map(freezeOperation),
        ...(selection ? { selection } : {}),
      }
    : Object.freeze({
        kind: 'plan' as const,
        operations: Object.freeze(operations.map(freezeOperation)),
        ...(selection
          ? { selection: deepFreeze(cloneJsonValue(selection)) }
          : {}),
      });

const missingAnchor = (target: TableTarget): TableMutationDiagnostic =>
  deepFreeze({
    ...(target.anchorKey ? { anchorKey: target.anchorKey } : {}),
    ...(target.anchorPath ? { anchorPath: freezePath(target.anchorPath) } : {}),
    kind: 'missing-anchor' as const,
  });

const targetAnchor = (
  context: TableContext,
  target: TableTarget
): TableGridAnchor | undefined => {
  if (target.anchorKey) return context.grid.byKey.get(target.anchorKey);
  if (!target.anchorPath) return undefined;

  const relative =
    target.anchorPath.length === 2
      ? target.anchorPath
      : target.anchorPath.slice(context.tablePath.length);

  return context.grid.byPath.get(relative.join(','));
};

const absolutePath = (
  context: TableContext,
  relativePath: readonly number[]
): Path => freezePath(context.tablePath.concat(relativePath));

const comparePaths = (left: readonly number[], right: readonly number[]) => {
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? -1) - (right[index] ?? -1);

    if (difference !== 0) return difference;
  }

  return 0;
};

const spanOperations = (
  context: TableContext,
  anchor: TableGridAnchor,
  key: 'colSpan' | 'rowSpan',
  span: number
): MutableOperation[] => {
  const path = absolutePath(context, anchor.path);

  return span > 1
    ? [{ kind: 'set-node', path, properties: { [key]: span } }]
    : [{ keys: [key], kind: 'unset-node', path }];
};

const cellIsHeader = (cell: RuntimeTableCellElement) => cell.header === true;

const rowIsHeader = (row: TableRowElement) =>
  row.children.length > 0 &&
  (row.children as readonly TableCellElement[]).every(cellIsHeader);

export const resizeTableColumnSizes = (
  columnWidths: ReadonlyArray<number | null>,
  index: number,
  columnCount: number,
  initialTableWidth?: number,
  minColumnWidth?: number
) => {
  const currentColumnWidths: Array<number | null> = Array.from(
    { length: columnCount },
    (_, columnIndex): number | null => columnWidths[columnIndex] ?? null
  );
  let sizes: Array<number | null> = Array.from(
    { length: columnCount + 1 },
    (_, outputIndex): number | null => {
      if (outputIndex === index) return null;

      return (
        currentColumnWidths[
          outputIndex > index ? outputIndex - 1 : outputIndex
        ] ?? null
      );
    }
  );

  const adjacentWidth =
    currentColumnWidths[index] ?? currentColumnWidths[index - 1];

  if (
    initialTableWidth === undefined ||
    !Number.isFinite(initialTableWidth) ||
    initialTableWidth <= 0
  ) {
    if (
      currentColumnWidths.some((size) => size !== null) &&
      adjacentWidth !== null &&
      adjacentWidth !== undefined
    ) {
      sizes[index] = adjacentWidth;
    }

    return sizes;
  }

  if (adjacentWidth !== null && adjacentWidth !== undefined) {
    sizes[index] = adjacentWidth;
  }

  const oldFallbackWidth =
    initialTableWidth / Math.max(currentColumnWidths.length, 1);
  const oldTotal = currentColumnWidths.reduce<number>(
    (total, size) => total + (size ?? oldFallbackWidth),
    0
  );
  const newFallbackWidth = initialTableWidth / sizes.length;
  const newTotal = sizes.reduce<number>(
    (total, size) => total + (size ?? newFallbackWidth),
    0
  );
  const maxTotal = Math.max(oldTotal, initialTableWidth);

  if (newTotal > maxTotal) {
    const unresolvedTotal = sizes.reduce<number>(
      (total, size) => total + (size === null ? newFallbackWidth : 0),
      0
    );
    const knownTotal = sizes.reduce<number>(
      (total, size) => total + (size ?? 0),
      0
    );
    const factor =
      knownTotal === 0
        ? 1
        : Math.max(0, maxTotal - unresolvedTotal) / knownTotal;
    const minimumWidth =
      minColumnWidth === undefined || !Number.isFinite(minColumnWidth)
        ? 1
        : Math.max(1, minColumnWidth);

    sizes = sizes.map((size) =>
      size === null ? null : Math.max(minimumWidth, Math.floor(size * factor))
    );
  }

  return sizes;
};

const firstTextPoint = (
  cell: TableCellElement,
  cellPath: Path,
  edge: 'end' | 'start'
) => {
  const visit = (
    nodes: readonly Descendant[],
    path: number[]
  ): { offset: number; path: Path } | undefined => {
    const indexes =
      edge === 'start'
        ? nodes.map((_, index) => index)
        : nodes.map((_, index) => index).reverse();

    for (const index of indexes) {
      const node = nodes[index];

      if (typeof node.text === 'string') {
        return {
          offset: edge === 'start' ? 0 : node.text.length,
          path: freezePath(path.concat(index)),
        };
      }

      if (!Array.isArray(node.children)) continue;

      const point = visit(
        node.children as readonly Descendant[],
        path.concat(index)
      );

      if (point) return point;
    }

    return undefined;
  };

  return visit(cell.children, [...cellPath]);
};

const selectionForTable = (
  table: Element,
  tablePath: Path,
  target: TableSelectionTarget,
  unmerged = false,
  expectedWidth?: number
): Range | undefined => {
  if (unmerged && !target.key) {
    const rowIndex = target.row ?? 0;
    const colIndex = target.col ?? 0;
    const row = table.children[rowIndex];
    const widthMatches =
      expectedWidth === undefined ||
      (ElementApi.isElement(row) && row.children.length === expectedWidth);
    const cell =
      widthMatches && ElementApi.isElement(row)
        ? row.children[colIndex]
        : undefined;

    if (
      ElementApi.isElement(cell) &&
      (cell as RuntimeTableCellElement).colSpan === undefined &&
      (cell as RuntimeTableCellElement).rowSpan === undefined
    ) {
      const point = firstTextPoint(
        cell as TableCellElement,
        freezePath(tablePath.concat([rowIndex, colIndex])),
        target.edge ?? 'start'
      );

      if (point) {
        return deepFreeze({
          anchor: point,
          focus: point,
          kind: 'text' as const,
        });
      }
    }
  }

  const grid = compileTableGrid(table);
  const anchor =
    (target.key ? grid.byKey.get(target.key) : undefined) ??
    grid.slots[target.row ?? 0]?.[target.col ?? 0] ??
    grid.anchors[0];

  if (!anchor) return undefined;

  const point = firstTextPoint(
    anchor.cell,
    freezePath(tablePath.concat(anchor.path)),
    target.edge ?? 'start'
  );

  if (!point) return undefined;

  return deepFreeze({
    anchor: point,
    focus: point,
    kind: 'text' as const,
  });
};

const selectionForTableTargets = (
  table: Element,
  tablePath: Path,
  target:
    | TableSelectionTarget
    | Readonly<{
        anchor: TableSelectionTarget;
        focus: TableSelectionTarget;
      }>,
  unmerged = false,
  expectedWidth?: number
): Range | undefined => {
  if (!('anchor' in target)) {
    return selectionForTable(table, tablePath, target, unmerged, expectedWidth);
  }

  const anchor = selectionForTable(
    table,
    tablePath,
    target.anchor,
    unmerged,
    expectedWidth
  )?.anchor;
  const focus = selectionForTable(
    table,
    tablePath,
    target.focus,
    unmerged,
    expectedWidth
  )?.focus;

  if (!anchor || !focus) return undefined;

  return deepFreeze({
    anchor,
    focus,
    kind: 'text' as const,
  });
};

const planWithSelection = (
  context: TableContext,
  operations: MutableOperation[],
  target?:
    | TableSelectionTarget
    | Readonly<{
        anchor: TableSelectionTarget;
        focus: TableSelectionTarget;
      }>,
  expectedWidth?: number,
  insertedHasSpans = false
): TableMutationPlan =>
  freezePlan(
    operations,
    target
      ? {
          tablePath: freezePath(context.tablePath),
          target,
          ...(!insertedHasSpans &&
          !context.grid.hasSpans &&
          context.grid.problems.length === 0
            ? {
                ...(expectedWidth !== undefined ? { expectedWidth } : {}),
                unmerged: true,
              }
            : {}),
        }
      : undefined
  );

const planInsertColumn = (
  context: TableContext,
  intent: InsertColumnIntent
): TableMutationPlan | TableMutationDiagnostic => {
  const selected = targetAnchor(context, intent);

  if (!selected) return missingAnchor(intent);

  const insertCol =
    intent.atColumn ??
    (intent.before ? selected.col : selected.col + selected.colSpan);
  const firstColumn = insertCol === 0;
  const checkingCol =
    intent.atColumn === undefined
      ? firstColumn
        ? 0
        : intent.before
          ? selected.col
          : selected.col + selected.colSpan - 1
      : Math.max(0, insertCol - 1);
  const affected = new Set<TableGridAnchor>();

  for (let row = 0; row < context.grid.height; row++) {
    const anchor = context.anchorAt(row, checkingCol);

    if (anchor) affected.add(anchor);
  }

  const spanOps: MutableOperation[] = [];
  const insertOps: Array<Extract<MutableOperation, { kind: 'insert-node' }>> =
    [];

  for (const anchor of affected) {
    const crossesBoundary =
      anchor.col < insertCol && anchor.col + anchor.colSpan > insertCol;

    if (crossesBoundary) {
      spanOps.push(
        ...spanOperations(context, anchor, 'colSpan', anchor.colSpan + 1)
      );
      continue;
    }

    const sourceRow = context.table.children[anchor.row] as TableRowElement;
    const header = intent.header ?? rowIsHeader(sourceRow);
    const cell = intent.createCell({
      col: insertCol,
      header,
      row: anchor.row,
      sourceRow,
    });
    const nextCell = cloneMutableCell(cell);

    setSpan(nextCell, 'rowSpan', anchor.rowSpan);

    insertOps.push({
      kind: 'insert-node',
      node: nextCell,
      path: absolutePath(context, [
        anchor.row,
        anchor.cellIndex +
          (firstColumn || (intent.atColumn === undefined && intent.before)
            ? 0
            : 1),
      ]),
    });
  }

  insertOps.sort((left, right) => comparePaths(left.path, right.path));

  const operations: MutableOperation[] = [...spanOps, ...insertOps];

  const currentColSizes = getTableColumnSizes(context.table);

  if (currentColSizes) {
    operations.push({
      kind: 'set-node',
      path: freezePath(context.tablePath),
      properties: {
        columnWidths: resizeTableColumnSizes(
          currentColSizes,
          insertCol,
          context.grid.width,
          intent.initialTableWidth,
          intent.minColumnWidth
        ),
      },
    });
  }

  return planWithSelection(
    context,
    operations,
    intent.select ? { col: insertCol, row: selected.row } : undefined,
    context.grid.width + 1,
    insertOps.some(
      (op) =>
        (op.node as RuntimeTableCellElement).colSpan !== undefined ||
        (op.node as RuntimeTableCellElement).rowSpan !== undefined
    )
  );
};

const planInsertRow = (
  context: TableContext,
  intent: InsertRowIntent
): TableMutationPlan | TableMutationDiagnostic => {
  const selected = targetAnchor(context, intent);

  if (!selected) return missingAnchor(intent);

  const insertRow = intent.before
    ? selected.row
    : selected.row + selected.rowSpan;
  const firstRow = insertRow === 0;
  const checkingRow = firstRow
    ? 0
    : intent.before
      ? selected.row - 1
      : selected.row + selected.rowSpan - 1;
  const affected = new Set<TableGridAnchor>();

  for (let col = 0; col < context.grid.width; col++) {
    const anchor = context.anchorAt(checkingRow, col);

    if (anchor) affected.add(anchor);
  }
  const operations: MutableOperation[] = [];
  const newCells: Array<{ cell: RuntimeTableCellElement; col: number }> = [];

  const isColumnHeaderInBody = (col: number, excludeRow: number) => {
    let sawOtherRow = false;

    for (let rowIndex = 0; rowIndex < context.grid.height; rowIndex++) {
      if (rowIndex === excludeRow) continue;
      const slot = context.anchorAt(rowIndex, col);

      if (!slot) continue;
      sawOtherRow = true;
      if (!cellIsHeader(slot.cell)) return false;
    }

    return sawOtherRow;
  };

  for (const anchor of affected) {
    if (anchor.row + anchor.rowSpan - 1 >= insertRow && !firstRow) {
      operations.push(
        ...spanOperations(context, anchor, 'rowSpan', anchor.rowSpan + 1)
      );
      continue;
    }

    const sourceRow = context.table.children[anchor.row] as TableRowElement;
    const sourceRowIsFullHeader = rowIsHeader(sourceRow);
    const header =
      intent.header ??
      (sourceRowIsFullHeader && !firstRow
        ? isColumnHeaderInBody(anchor.col, anchor.row)
        : cellIsHeader(anchor.cell));
    const cell = cloneMutableCell(
      intent.createCell({
        col: anchor.col,
        header,
        row: insertRow,
        sourceRow,
      })
    );

    setSpan(cell, 'colSpan', anchor.colSpan);
    newCells.push({ cell, col: anchor.col });
  }

  operations.push({
    kind: 'insert-node',
    node: {
      children: newCells
        .sort((left, right) => left.col - right.col)
        .map(({ cell }) => cell),
      type: intent.rowType,
    },
    path: absolutePath(context, [insertRow]),
  });

  return planWithSelection(
    context,
    operations,
    intent.select ? { col: 0, row: insertRow } : undefined,
    context.grid.width,
    newCells.some(
      ({ cell }) => cell.colSpan !== undefined || cell.rowSpan !== undefined
    )
  );
};

const planRemoveColumn = (
  context: TableContext,
  intent: RemoveColumnIntent
): TableMutationPlan | TableMutationDiagnostic => {
  const selected =
    intent.startCol === undefined ? targetAnchor(context, intent) : undefined;

  if (intent.startCol === undefined && !selected) return missingAnchor(intent);

  const start =
    intent.startCol ??
    (selected ?? failInvariant('Expected value to be defined')).col;
  const count =
    intent.columnCount ??
    (selected ?? failInvariant('Expected value to be defined')).colSpan;
  const end = start + count - 1;

  if (count >= context.grid.width) {
    return freezePlan([
      { kind: 'remove-table', path: freezePath(context.tablePath) },
    ]);
  }

  const operations: MutableOperation[] = [];
  const removals: MutableOperation[] = [];

  if (!context.grid.hasSpans && context.grid.problems.length === 0) {
    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.min(end, context.grid.width - 1);

    for (let row = context.grid.height - 1; row >= 0; row -= 1) {
      for (let col = clampedEnd; col >= clampedStart; col -= 1) {
        removals.push({
          kind: 'remove-node',
          path: absolutePath(context, [row, col]),
        });
      }
    }
  } else {
    for (const anchor of context.grid.anchors) {
      const anchorEnd = anchor.col + anchor.colSpan - 1;
      const overlap =
        Math.min(anchorEnd, end) - Math.max(anchor.col, start) + 1;

      if (overlap <= 0) continue;

      if (anchor.col < start || anchorEnd > end) {
        operations.push(
          ...spanOperations(
            context,
            anchor,
            'colSpan',
            anchor.colSpan - overlap
          )
        );
      } else {
        removals.push({
          kind: 'remove-node',
          path: absolutePath(context, anchor.path),
        });
      }
    }

    removals.sort((left, right) => {
      if (left.kind !== 'remove-node' || right.kind !== 'remove-node') return 0;

      return comparePaths(right.path, left.path);
    });
  }
  operations.push(...removals);

  const currentColSizes = getTableColumnSizes(context.table);

  if (currentColSizes) {
    const columnWidths = Array.from(
      { length: context.grid.width },
      (_, index) => currentColSizes[index] ?? null
    );

    columnWidths.splice(start, count);
    operations.push({
      kind: 'set-node',
      path: freezePath(context.tablePath),
      properties: { columnWidths },
    });
  }

  const targetCol = Math.min(start, context.grid.width - count - 1);

  return planWithSelection(
    context,
    operations,
    intent.selectionRows
      ? {
          anchor: {
            col: targetCol,
            edge: 'end',
            row: intent.selectionRows[0],
          },
          focus: {
            col: targetCol,
            edge: 'end',
            row: intent.selectionRows[1],
          },
        }
      : {
          col: targetCol,
          row: intent.selectionRow ?? selected?.row ?? 0,
        },
    context.grid.width - count
  );
};

const planRemoveRow = (
  context: TableContext,
  intent: RemoveRowIntent
): TableMutationPlan | TableMutationDiagnostic => {
  const selected =
    intent.startRow === undefined ? targetAnchor(context, intent) : undefined;

  if (intent.startRow === undefined && !selected) return missingAnchor(intent);

  const start =
    intent.startRow ??
    (selected ?? failInvariant('Expected value to be defined')).row;
  const count =
    intent.rowCount ??
    (selected ?? failInvariant('Expected value to be defined')).rowSpan;
  const end = start + count - 1;

  if (count >= context.grid.height) {
    return freezePlan([]);
  }

  const operations: MutableOperation[] = [];
  const moved: TableGridAnchor[] = [];

  if (context.grid.hasSpans || context.grid.problems.length > 0) {
    for (const anchor of context.grid.anchors) {
      const anchorEnd = anchor.row + anchor.rowSpan - 1;
      const overlap =
        Math.min(anchorEnd, end) - Math.max(anchor.row, start) + 1;

      if (overlap <= 0) continue;

      if (anchor.row < start) {
        operations.push(
          ...spanOperations(
            context,
            anchor,
            'rowSpan',
            anchor.rowSpan - overlap
          )
        );
      } else if (anchorEnd > end) {
        operations.push(
          ...spanOperations(
            context,
            anchor,
            'rowSpan',
            anchor.rowSpan - overlap
          )
        );
        moved.push(anchor);
      }
    }
  }

  const targetRowIndex = end + 1;

  if (moved.length > 0) {
    const targetRow = context.table.children[targetRowIndex] as
      | TableRowElement
      | undefined;

    if (targetRow) {
      const targetCols = (
        targetRow.children as readonly TableCellElement[]
      ).map(
        (cell, index) =>
          context.grid.byCell.get(cell)?.col ??
          context.grid.byPath.get(`${targetRowIndex},${index}`)?.col ??
          Number.MAX_SAFE_INTEGER
      );

      for (const anchor of moved.toSorted((left, right) =>
        comparePaths(right.path, left.path)
      )) {
        const nextIndex = targetCols.findIndex((col) => col > anchor.col);
        const insertIndex = nextIndex === -1 ? targetCols.length : nextIndex;

        operations.push({
          kind: 'move-node',
          path: absolutePath(context, anchor.path),
          to: absolutePath(context, [targetRowIndex, insertIndex]),
        });
        targetCols.splice(insertIndex, 0, anchor.col);
      }
    }
  }

  for (let row = end; row >= start; row--) {
    operations.push({
      kind: 'remove-node',
      path: absolutePath(context, [row]),
    });
  }

  return planWithSelection(
    context,
    operations,
    {
      col: intent.selectionCol ?? selected?.col ?? 0,
      row: Math.min(start, context.grid.height - count - 1),
    },
    context.grid.width
  );
};

type PreparedTableRepair = Readonly<{
  context: TableContext;
  kind: 'prepared-repair';
  operations: readonly MutableOperation[];
  table: Element;
}>;

const MAX_EXTENDED_ROW_SPAN_OVERFLOW = 32;

const canExtendRowSpanOverflow = (
  problem: Extract<TableGridProblem, { kind: 'row-span-overflow' }>,
  currentHeight: number
) =>
  problem.cellPath[0] + problem.requested - currentHeight <=
  MAX_EXTENDED_ROW_SPAN_OVERFLOW;

const isRepairableGridProblem = (problem: TableGridProblem) =>
  problem.kind === 'collision' ||
  problem.kind === 'invalid-col-span' ||
  problem.kind === 'invalid-row-span' ||
  problem.kind === 'row-span-overflow' ||
  problem.kind === 'uncovered-slot';

const prepareTableRepair = (
  initialContext: TableContext,
  intent: RepairIntent
): PreparedTableRepair | TableMutationDiagnostic => {
  const operations: MutableOperation[] = [];
  let context = initialContext;
  let { table } = initialContext;
  const maxPasses = Math.max(
    4,
    context.grid.anchors.length + context.grid.problems.length + 2
  );

  for (let pass = 0; pass < maxPasses; pass++) {
    const repairableProblems = context.grid.problems.filter(
      isRepairableGridProblem
    );

    if (repairableProblems.length === 0) {
      return {
        context,
        kind: 'prepared-repair',
        operations,
        table,
      };
    }

    const step: MutableOperation[] = [];

    if (intent.extendRowSpans) {
      const requiredHeight = repairableProblems.reduce(
        (height, problem) =>
          problem.kind === 'row-span-overflow' &&
          canExtendRowSpanOverflow(problem, initialContext.grid.height)
            ? Math.max(height, problem.cellPath[0] + problem.requested)
            : height,
        context.grid.height
      );
      const fallbackRowType = (
        context.table.children.at(-1) as TableRowElement | undefined
      )?.type;

      for (let row = context.grid.height; row < requiredHeight; row++) {
        step.push({
          kind: 'insert-node',
          node: intent.createRow
            ? cloneJsonValue(intent.createRow(row))
            : {
                children: [],
                type: fallbackRowType ?? 'tableRow',
              },
          path: absolutePath(context, [row]),
        });
      }
    }

    if (step.length === 0) {
      const spanUpdates = new Map<
        string,
        {
          anchor: TableGridAnchor;
          colSpan?: number;
          rowSpan?: number;
        }
      >();
      const updateSpan = (
        problem: Extract<
          TableGridProblem,
          {
            cellPath: Path;
          }
        >,
        key: 'colSpan' | 'rowSpan',
        value: number
      ) => {
        const pathKey = problem.cellPath.join(',');
        const anchor = context.grid.byPath.get(pathKey);

        if (!anchor) return;

        const update = spanUpdates.get(pathKey) ?? { anchor };

        update[key] = value;
        spanUpdates.set(pathKey, update);
      };
      const firstCollision = repairableProblems.find(
        (problem) => problem.kind === 'collision'
      );
      const spanProblems = firstCollision
        ? [firstCollision]
        : repairableProblems;

      for (const problem of spanProblems) {
        switch (problem.kind) {
          case 'collision': {
            updateSpan(problem, 'colSpan', 1);
            updateSpan(problem, 'rowSpan', 1);
            break;
          }
          case 'invalid-col-span': {
            updateSpan(problem, 'colSpan', 1);
            break;
          }
          case 'invalid-row-span': {
            updateSpan(problem, 'rowSpan', 1);
            break;
          }
          case 'row-span-overflow': {
            if (
              !intent.extendRowSpans ||
              !canExtendRowSpanOverflow(problem, initialContext.grid.height)
            ) {
              updateSpan(problem, 'rowSpan', problem.actual);
            }
            break;
          }
          case 'uncovered-slot': {
            break;
          }
        }
      }

      for (const { anchor, colSpan, rowSpan } of [...spanUpdates.values()].sort(
        (left, right) => comparePaths(left.anchor.path, right.anchor.path)
      )) {
        if (
          colSpan !== undefined &&
          anchor.cell.colSpan !== (colSpan > 1 ? colSpan : undefined)
        ) {
          step.push(...spanOperations(context, anchor, 'colSpan', colSpan));
        }
        if (
          rowSpan !== undefined &&
          anchor.cell.rowSpan !== (rowSpan > 1 ? rowSpan : undefined)
        ) {
          step.push(...spanOperations(context, anchor, 'rowSpan', rowSpan));
        }
      }
    }

    if (step.length === 0) {
      const uncoveredByRow = new Map<number, number[]>();

      for (const problem of repairableProblems) {
        if (problem.kind !== 'uncovered-slot') continue;

        const columns = uncoveredByRow.get(problem.slot.row) ?? [];

        columns.push(problem.slot.col);
        uncoveredByRow.set(problem.slot.row, columns);
      }

      for (const [row, columns] of [...uncoveredByRow].sort(
        ([left], [right]) => left - right
      )) {
        const sourceRow = context.table.children[row] as TableRowElement;
        const anchors = context.grid.anchorsByRow[row] ?? [];

        columns.sort((left, right) => left - right);
        columns.forEach((col, offset) => {
          const cellIndex =
            anchors.filter((anchor) => anchor.col < col).length + offset;

          step.push({
            kind: 'insert-node',
            node: cloneMutableCell(
              intent.createCell({
                col,
                header: rowIsHeader(sourceRow),
                row,
                sourceRow,
              })
            ),
            path: absolutePath(context, [row, cellIndex]),
          });
        });
      }
    }

    if (step.length === 0) {
      return deepFreeze({
        kind: 'invalid-table' as const,
        problems: cloneJsonValue(repairableProblems),
        reason: 'repair-stalled' as const,
      });
    }

    const next = applyOperations(table, context.tablePath, step);

    if (!next) {
      return deepFreeze({
        kind: 'invalid-table' as const,
        problems: cloneJsonValue(repairableProblems),
        reason: 'repair-stalled' as const,
      });
    }

    operations.push(...step);
    table = next;
    context = createDetachedTableContext(table, context.tablePath);
  }

  return deepFreeze({
    kind: 'invalid-table' as const,
    problems: cloneJsonValue(
      context.grid.problems.filter(isRepairableGridProblem)
    ),
    reason: 'repair-stalled' as const,
  });
};

const planRepair = (
  context: TableContext,
  intent: RepairIntent
): TableMutationDiagnostic | TableMutationPlan => {
  const repair = prepareTableRepair(context, intent);

  return repair.kind === 'prepared-repair'
    ? freezePlan(repair.operations)
    : repair;
};

export const planTableMutation = (
  context: TableContext,
  intent: TableIntent
): TableMutationDiagnostic | TableMutationPlan => {
  switch (intent.kind) {
    case 'insert-column': {
      return planInsertColumn(context, intent);
    }
    case 'insert-row': {
      return planInsertRow(context, intent);
    }
    case 'remove-column': {
      return planRemoveColumn(context, intent);
    }
    case 'remove-row': {
      return planRemoveRow(context, intent);
    }
    case 'remove-table': {
      return freezePlan([
        { kind: 'remove-table', path: freezePath(context.tablePath) },
      ]);
    }
    case 'repair': {
      return planRepair(context, intent);
    }
  }

  return failInvariant('Unexpected table mutation intent');
};

const mutableNodeAt = (
  table: MutableTable,
  path: readonly number[]
): MutableElement | undefined => {
  let node: MutableElement = table;

  for (const index of path) {
    const next = node.children[index];

    if (!next || !isMutableElement(next)) return undefined;
    node = next;
  }

  return node;
};

const applyOperations = (
  table: Element,
  tablePath: readonly number[],
  operations: ReadonlyArray<MutableOperation | TableOperation>
): Element | null => {
  const next = cloneMutableTable(table);

  for (const operation of operations) {
    if (
      operation.kind === 'remove-table' &&
      comparePaths(operation.path, tablePath) === 0
    ) {
      return null;
    }
    const relative = operation.path.slice(tablePath.length);

    if (operation.kind === 'insert-node') {
      const parent = mutableNodeAt(next, relative.slice(0, -1));
      const index = relative.at(-1);

      if (!parent || index === undefined) {
        throw new Error(`Invalid table insert path ${operation.path}`);
      }

      parent.children.splice(index, 0, cloneMutableElement(operation.node));
      continue;
    }
    if (operation.kind === 'move-node') {
      const fromParent = mutableNodeAt(next, relative.slice(0, -1));
      const fromIndex = relative.at(-1);
      const toRelative = operation.to.slice(tablePath.length);
      const toParent = mutableNodeAt(next, toRelative.slice(0, -1));
      const toIndex = toRelative.at(-1);

      if (
        !fromParent ||
        fromIndex === undefined ||
        !fromParent.children[fromIndex] ||
        !toParent ||
        toIndex === undefined
      ) {
        throw new Error(
          `Invalid table move path ${operation.path} -> ${operation.to}`
        );
      }

      const [movedNode] = fromParent.children.splice(fromIndex, 1);

      toParent.children.splice(toIndex, 0, movedNode);
      continue;
    }
    if (operation.kind === 'remove-node') {
      const parent = mutableNodeAt(next, relative.slice(0, -1));
      const index = relative.at(-1);

      if (!parent || index === undefined || !parent.children[index]) {
        throw new Error(`Invalid table remove path ${operation.path}`);
      }

      parent.children.splice(index, 1);
      continue;
    }

    const node = mutableNodeAt(next, relative);

    if (!node) {
      throw new Error(`Invalid table operation path ${operation.path}`);
    }

    if (operation.kind === 'replace-children') {
      node.children = operation.children.map(cloneMutableDescendant);
    } else if (operation.kind === 'set-node') {
      Object.assign(node, cloneJsonValue(operation.properties));
    } else if (operation.kind === 'unset-node') {
      for (const key of operation.keys) {
        delete node[key];
      }
    }
  }

  return next;
};

export const applyTableMutationPlanToTable = (
  table: Element,
  tablePath: readonly number[],
  plan: TableMutationPlan
): Element | null => applyOperations(table, tablePath, plan.operations);

const samePathPrefix = (
  left: readonly number[],
  right: readonly number[],
  length: number
): boolean => {
  if (left.length < length || right.length < length) return false;
  for (let i = 0; i < length; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

export type TableMutationApplyOptions = Readonly<{
  batchCellOps?: boolean;
  root?: NamedRootKey;
  tablePath: Path;
}>;

const tryBatchRowCellOperations = (
  tx: TableMutationTransaction,
  operations: readonly TableOperation[],
  startIndex: number,
  tablePath: Path,
  root?: NamedRootKey
): number => {
  const first = operations[startIndex];
  const tablePathLen = tablePath.length;
  const cellPathLen = tablePathLen + 2;

  if (
    !first ||
    ((first.kind !== 'insert-node' || first.options !== undefined) &&
      first.kind !== 'remove-node') ||
    first.path.length !== cellPathLen ||
    !samePathPrefix(first.path, tablePath, tablePathLen)
  ) {
    return 0;
  }

  const { kind } = first;
  let endIndex = startIndex + 1;

  while (endIndex < operations.length) {
    const op = operations[endIndex];

    if (
      op.kind !== kind ||
      (op.kind === 'insert-node' && op.options !== undefined) ||
      op.path.length !== cellPathLen ||
      !samePathPrefix(op.path, tablePath, tablePathLen)
    ) {
      break;
    }
    endIndex += 1;
  }

  const count = endIndex - startIndex;

  if (count < 2) return 0;

  const tableEntry = tx.nodes.get(
    root === undefined ? tablePath : { offset: 0, path: tablePath, root },
    { match: ElementApi.isElement }
  );
  const table = tableEntry?.[0];

  if (!table || !ElementApi.isElement(table)) return 0;

  type RowSpliceState = {
    children: Descendant[];
    count: number;
    index: number;
    kind: 'insert-node' | 'remove-node';
    nextExpectedIndex: number;
  };

  const rowSplices = new Map<number, RowSpliceState>();

  for (let i = startIndex; i < endIndex; i += 1) {
    const op = operations[i];
    const rowIndex = op.path[tablePathLen];
    const cellIndex = op.path[tablePathLen + 1];
    const row = table.children[rowIndex];

    if (!row || !ElementApi.isElement(row)) return 0;

    const existing = rowSplices.get(rowIndex);

    if (op.kind === 'insert-node') {
      if (!existing) {
        if (cellIndex < 0 || cellIndex > row.children.length) return 0;
        rowSplices.set(rowIndex, {
          children: [op.node],
          count: 0,
          index: cellIndex,
          kind: 'insert-node',
          nextExpectedIndex: cellIndex + 1,
        });
      } else if (
        existing.kind === 'insert-node' &&
        cellIndex === existing.nextExpectedIndex
      ) {
        existing.children.push(op.node);
        existing.nextExpectedIndex += 1;
      } else {
        return 0;
      }
    } else if (op.kind === 'remove-node') {
      if (!existing) {
        if (cellIndex < 0 || cellIndex >= row.children.length) return 0;
        rowSplices.set(rowIndex, {
          children: [],
          count: 1,
          index: cellIndex,
          kind: 'remove-node',
          nextExpectedIndex: cellIndex - 1,
        });
      } else if (
        existing.kind === 'remove-node' &&
        cellIndex === existing.nextExpectedIndex &&
        cellIndex >= 0
      ) {
        existing.index = cellIndex;
        existing.count += 1;
        existing.nextExpectedIndex -= 1;
      } else if (
        existing.kind === 'remove-node' &&
        cellIndex === existing.index &&
        existing.index + existing.count < row.children.length
      ) {
        existing.count += 1;
      } else {
        return 0;
      }
    }
  }

  const orderedRows = Array.from(rowSplices.entries()).sort(
    ([left], [right]) => left - right
  );
  const splices = orderedRows.map(([rowIndex, splice]) => ({
    at: [...tablePath, rowIndex],
    children: splice.children,
    count: splice.count,
    index: splice.index,
  }));

  tx.nodes.replaceChildren(splices, root === undefined ? undefined : { root });

  return count;
};

export const applyTableOperations = (
  tx: TableMutationTransaction,
  operations: readonly TableOperation[],
  options: TableMutationApplyOptions
) => {
  const { batchCellOps = true, root, tablePath } = options;
  const withRoot = <T extends Record<string, unknown>>(
    value: T
  ): T & { root?: NamedRootKey } =>
    root === undefined ? value : { ...value, root };

  for (let index = 0; index < operations.length; index += 1) {
    const batched = batchCellOps
      ? tryBatchRowCellOperations(tx, operations, index, tablePath, root)
      : 0;

    if (batched > 0) {
      index += batched - 1;
      continue;
    }

    const operation = operations[index];

    switch (operation.kind) {
      case 'insert-node': {
        tx.nodes.insert(
          operation.node,
          withRoot({
            ...operation.options,
            at: operation.path,
          })
        );
        break;
      }
      case 'move-node': {
        tx.nodes.move(withRoot({ at: operation.path, to: operation.to }));
        break;
      }
      case 'remove-node':
      case 'remove-table': {
        tx.nodes.remove(withRoot({ at: operation.path }));
        break;
      }
      case 'replace-children': {
        tx.nodes.replaceChildren(
          operation.children,
          withRoot({ at: operation.path })
        );
        break;
      }
      case 'set-node': {
        tx.nodes.set(operation.properties, withRoot({ at: operation.path }));
        break;
      }
      case 'unset-node': {
        tx.nodes.unset(operation.keys, withRoot({ at: operation.path }));
        break;
      }
    }
  }
};

export const applyTableMutationPlan = (
  tx: TableMutationTransaction,
  plan: TableMutationPlan,
  options: TableMutationApplyOptions
) => {
  applyTableOperations(tx, plan.operations, options);

  if (plan.selection) {
    const root = options?.root;
    const table = tx.nodes.get(
      root === undefined
        ? plan.selection.tablePath
        : { offset: 0, path: plan.selection.tablePath, root },
      {
        match: ElementApi.isElement,
      }
    )?.[0];
    const selection =
      table && ElementApi.isElement(table)
        ? selectionForTableTargets(
            table,
            plan.selection.tablePath,
            plan.selection.target,
            plan.selection.unmerged === true,
            plan.selection.expectedWidth
          )
        : undefined;

    if (selection) tx.selection.set(selection);
  }
};
