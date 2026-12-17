import {
  type Editor,
  type EditorStateView,
  type Element,
  ElementApi,
  type ElementEntry,
  type Path,
  SelectionApi,
} from '../../../../core';
import {
  type EditorTransactionSpecBuilder,
  isEditorDraftView,
  isProposeOnlyView,
} from '../../../../facade';
import { getOptionalAuthoredRead } from '../../../../internal/authored/optionalAuthored.internal';
import type {
  TableAxisMoveOptions,
  TableNodeTarget,
  TableSortColumnOptions,
  TableSortColumnTargetOptions,
} from '../types';
import { createDetachedTableContext } from './context';
import { getTableColumnSizes, getTableSpanIndex } from './grid';
import { readTableSelection } from './selection';
import { extractTableCellText } from './tabularText';

const TABLE_SORT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

export type TableSchemaTypes = Readonly<{
  cellType: string;
  rowType: string;
  tableType: string;
}>;

export type TableReadState =
  | EditorStateView<any, any>
  | EditorTransactionSpecBuilder<any, any>;

export const isAuthoredPreviewView = (editor: Editor): boolean => {
  const authored = getOptionalAuthoredRead(editor);

  if (!authored) return false;
  const authoredView = authored.view();

  return authoredView !== null && 'preview' in authoredView;
};

export const isAuthoredProposeActive = (editor: Editor): boolean => {
  if (isProposeOnlyView(editor) || isEditorDraftView(editor)) return true;
  const authored = getOptionalAuthoredRead(editor);

  if (!authored) return false;
  const authoredView = authored.view();

  return (
    authoredView !== null &&
    'intent' in authoredView &&
    authoredView.intent === 'propose'
  );
};

export const canMutateTableStructure = (
  editor: Editor,
  state: Pick<TableReadState, 'view'>,
  table?: Element,
  options?: Readonly<{ allowPropose?: boolean }>
): boolean => {
  if (
    state.view.isReadOnly() ||
    isAuthoredPreviewView(editor) ||
    (!options?.allowPropose && isAuthoredProposeActive(editor))
  ) {
    return false;
  }
  if (!table) return true;
  const authored = getOptionalAuthoredRead(editor);

  return !(authored && authored.gridLocked(table));
};

export const resolveDirectTableTarget = (
  state: TableReadState,
  types: TableSchemaTypes,
  at: TableNodeTarget | undefined
): Readonly<{
  selectionCol: number | null;
  selectionRow: number | null;
  tableEntry: ElementEntry;
}> | null => {
  const { cellType, rowType, tableType } = types;
  let tableEntry: ElementEntry | null = null;
  let selectionCol: number | null = null;
  let selectionRow: number | null = null;

  if (
    at !== undefined &&
    !SelectionApi.isNode(at) &&
    !SelectionApi.isGrid(at)
  ) {
    const direct = state.nodes.get(at, { match: ElementApi.isElement });

    if (direct?.[0].type === tableType) {
      tableEntry = direct;
    } else if (direct?.[0].type === rowType || direct?.[0].type === cellType) {
      const aboveTable = state.nodes.above({
        at: direct[0],
        match: (node): node is Element =>
          ElementApi.isElement(node) && node.type === tableType,
      });

      if (!aboveTable) return null;
      tableEntry = aboveTable;
      if (direct[0].type === rowType) {
        const rowIndex = direct[1].at(-1);

        if (rowIndex !== undefined) selectionRow = rowIndex;
      } else {
        const cellAnchor = createDetachedTableContext(
          aboveTable[0],
          aboveTable[1]
        ).anchorAtPath(direct[1]);

        if (cellAnchor) {
          if (cellAnchor.colSpan === 1) selectionCol = cellAnchor.col;
          if (cellAnchor.rowSpan === 1) selectionRow = cellAnchor.row;
        }
      }
    }
  }

  if (!tableEntry) {
    const view = readTableSelection(state, {
      at,
      cellTypes: [cellType],
      tableType,
    });

    if (!view) return null;
    tableEntry = [view.table, view.tablePath];
    if (view.bounds.minCol === view.bounds.maxCol) {
      selectionCol = view.bounds.minCol;
    }
    if (view.bounds.minRow === view.bounds.maxRow) {
      selectionRow = view.bounds.minRow;
    }
  }

  return { selectionCol, selectionRow, tableEntry };
};

const validateAxisMoveOptions = (
  axis: 'column' | 'row',
  options: TableAxisMoveOptions
) => {
  const { from, to } = options;

  if (from !== undefined && (!Number.isSafeInteger(from) || from < 0)) {
    throw new TypeError(
      `Table ${axis} index must be a non-negative safe integer.`
    );
  }
  if (
    to !== 'previous' &&
    to !== 'next' &&
    (typeof to !== 'number' || !Number.isSafeInteger(to) || to < 0)
  ) {
    throw new TypeError(
      `Table target ${axis} must be "previous", "next", or a non-negative safe integer.`
    );
  }
};

export const planTableColumnMove = (
  editor: Editor,
  types: TableSchemaTypes,
  state: TableReadState,
  options: TableAxisMoveOptions
) => {
  validateAxisMoveOptions('column', options);
  if (
    !canMutateTableStructure(editor, state, undefined, { allowPropose: true })
  ) {
    return null;
  }

  const resolved = resolveDirectTableTarget(state, types, options.at);

  if (!resolved) return null;
  const [table, tablePath] = resolved.tableEntry;

  if (!canMutateTableStructure(editor, state, table, { allowPropose: true })) {
    return null;
  }

  const tableContext = createDetachedTableContext(table, tablePath);

  if (tableContext.grid.problems.length > 0) return null;

  const { grid } = tableContext;
  const sourceCol = options.from ?? resolved.selectionCol;

  if (sourceCol === null || sourceCol >= grid.width) return null;

  const targetCol =
    options.to === 'previous'
      ? sourceCol - 1
      : options.to === 'next'
        ? sourceCol + 1
        : options.to;

  if (targetCol < 0 || targetCol >= grid.width || targetCol === sourceCol) {
    return null;
  }

  for (let row = 0; row < grid.height; row++) {
    const anchor = grid.slots[row]?.[sourceCol];

    if (!anchor || anchor.colSpan > 1) return null;
  }

  const gap = targetCol > sourceCol ? targetCol + 1 : targetCol;

  if (
    grid.anchors.some(
      (anchor) => anchor.col < gap && anchor.col + anchor.colSpan > gap
    )
  ) {
    return null;
  }

  const moves: Array<{
    dstIndex: number;
    rowPath: Path;
    srcIndex: number;
  }> = [];

  for (let row = 0; row < grid.height; row++) {
    const anchor = grid.slots[row]?.[sourceCol];

    if (!anchor || anchor.row !== row) continue;

    const rowNode = table.children[row];

    if (!ElementApi.isElement(rowNode)) return null;

    const rowAnchors = grid.anchorsByRow[row] ?? [];
    const dstBeforeRemoval =
      rowAnchors.find((entry) => entry.col >= gap)?.cellIndex ??
      rowNode.children.length;
    const srcIndex = anchor.cellIndex;
    const dstIndex =
      srcIndex < dstBeforeRemoval ? dstBeforeRemoval - 1 : dstBeforeRemoval;

    moves.push({
      dstIndex,
      rowPath: [...tablePath, row],
      srcIndex,
    });
  }

  const currentWidths = getTableColumnSizes(table);
  let nextWidths: Array<number | null> | null = null;

  if (currentWidths) {
    nextWidths = Array.from(
      { length: grid.width },
      (_, index): number | null => currentWidths[index] ?? null
    );
    const [moved] = nextWidths.splice(sourceCol, 1);

    nextWidths.splice(targetCol, 0, moved ?? null);
  }

  return {
    moves,
    nextWidths,
    sourceCol,
    tablePath,
    targetCol,
  };
};

export const planTableRowMove = (
  editor: Editor,
  types: TableSchemaTypes,
  state: TableReadState,
  options: TableAxisMoveOptions
) => {
  validateAxisMoveOptions('row', options);
  if (
    !canMutateTableStructure(editor, state, undefined, { allowPropose: true })
  ) {
    return null;
  }

  const resolved = resolveDirectTableTarget(state, types, options.at);

  if (!resolved) return null;
  const [table, tablePath] = resolved.tableEntry;

  if (!canMutateTableStructure(editor, state, table, { allowPropose: true })) {
    return null;
  }

  const tableContext = createDetachedTableContext(table, tablePath);

  if (tableContext.grid.problems.length > 0) return null;

  const { grid } = tableContext;
  const sourceRow = options.from ?? resolved.selectionRow;

  if (sourceRow === null || sourceRow >= grid.height) return null;

  const targetRow =
    options.to === 'previous'
      ? sourceRow - 1
      : options.to === 'next'
        ? sourceRow + 1
        : options.to;

  if (targetRow < 0 || targetRow >= grid.height || targetRow === sourceRow) {
    return null;
  }

  const spans = getTableSpanIndex(table);
  const gap = targetRow > sourceRow ? targetRow + 1 : targetRow;

  if (spans.spannedRows.has(sourceRow) || spans.spannedGaps.has(gap)) {
    return null;
  }

  return {
    fromPath: [...tablePath, sourceRow],
    sourceRow,
    tablePath,
    targetRow,
    toPath: [...tablePath, targetRow],
  };
};

const sortableNumberPattern =
  /^([$€£¥]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|ms|s|kb|mb|gb|tb|px|x)?$/i;

const parseSortableNumber = (
  text: string
): Readonly<{ unit: string; value: number }> | null => {
  const match = sortableNumberPattern.exec(text);

  if (!match) return null;
  const [, prefix = '', rawNumber = '', suffix = ''] = match;
  const value = Number(rawNumber.replaceAll(',', ''));

  if (!Number.isFinite(value)) return null;

  return {
    unit: `${prefix}|${suffix.toLowerCase()}`,
    value,
  };
};

const validateSortTargetOptions = (
  options: TableSortColumnTargetOptions & { direction?: unknown }
) => {
  if (
    options.colIndex !== undefined &&
    (!Number.isSafeInteger(options.colIndex) || options.colIndex < 0)
  ) {
    throw new TypeError(
      'Table column sort index must be a non-negative safe integer.'
    );
  }
  if (
    options.direction !== undefined &&
    options.direction !== 'asc' &&
    options.direction !== 'desc'
  ) {
    throw new TypeError("Table sort direction must be 'asc' or 'desc'.");
  }
};

export type TableColumnSortPlan = Readonly<{
  changed: boolean;
  colIndex: number;
  desiredKeys: readonly string[];
  slots: readonly number[];
  tablePath: Path;
}>;

export const planTableColumnSort = (
  editor: Editor,
  types: TableSchemaTypes,
  state: TableReadState,
  options: TableSortColumnOptions = {}
): TableColumnSortPlan | null => {
  validateSortTargetOptions(options);
  if (!canMutateTableStructure(editor, state)) return null;

  const resolved = resolveDirectTableTarget(state, types, options.at);

  if (!resolved) return null;
  const [table, tablePath] = resolved.tableEntry;

  if (!canMutateTableStructure(editor, state, table)) return null;

  const tableContext = createDetachedTableContext(table, tablePath);

  if (tableContext.grid.problems.length > 0) return null;

  const { grid } = tableContext;
  const colIndex = options.colIndex ?? resolved.selectionCol;

  if (colIndex === null || colIndex >= grid.width) return null;

  let firstBodyRowIndex = table.children.length;

  for (let rowIndex = 0; rowIndex < table.children.length; rowIndex++) {
    const row = table.children[rowIndex];

    if (!ElementApi.isElement(row) || !state.nodes.isContent(row)) continue;
    const contentCells = row.children.filter(
      (cell): cell is Element =>
        ElementApi.isElement(cell) && state.nodes.isContent(cell)
    );

    if (
      contentCells.length > 0 &&
      contentCells.every((cell) => cell.header === true)
    ) {
      continue;
    }
    firstBodyRowIndex = rowIndex;
    break;
  }

  const sortableSlots: number[] = [];

  for (
    let rowIndex = firstBodyRowIndex;
    rowIndex < table.children.length;
    rowIndex++
  ) {
    const row = table.children[rowIndex];

    if (!ElementApi.isElement(row) || !state.nodes.isContent(row)) continue;
    sortableSlots.push(rowIndex);
  }

  if (sortableSlots.length < 2) return null;

  const spans = getTableSpanIndex(table);

  for (const rowIndex of sortableSlots) {
    if (spans.spannedRows.has(rowIndex)) return null;
    const anchor = tableContext.anchorAt(rowIndex, colIndex);

    if (
      !anchor ||
      anchor.row !== rowIndex ||
      anchor.col !== colIndex ||
      anchor.colSpan > 1 ||
      anchor.rowSpan > 1
    ) {
      return null;
    }
    const { cell } = anchor;

    if (!state.nodes.isContent(cell)) {
      return null;
    }
  }

  const direction = options.direction ?? 'asc';
  const entries = sortableSlots.map((rowIndex, order) => {
    const row = table.children[rowIndex] as Element;
    const anchor = tableContext.anchorAt(rowIndex, colIndex);
    const text = anchor
      ? extractTableCellText(anchor.cell, state.nodes.isContent).trim()
      : '';
    const parsed = text.length > 0 ? parseSortableNumber(text) : null;

    return {
      blank: text.length === 0,
      key: state.key(row),
      order,
      parsed,
      rowIndex,
      text,
    };
  });

  const nonEmpty = entries.filter((entry) => !entry.blank);
  const firstUnit = nonEmpty[0]?.parsed?.unit;
  const numericMode =
    nonEmpty.length > 0 &&
    firstUnit !== undefined &&
    nonEmpty.every(
      (entry) => entry.parsed !== null && entry.parsed.unit === firstUnit
    );
  const sign = direction === 'desc' ? -1 : 1;

  const sorted = [...entries].sort((left, right) => {
    if (left.blank && right.blank) return left.order - right.order;
    if (left.blank) return 1;
    if (right.blank) return -1;

    const comparison =
      numericMode && left.parsed !== null && right.parsed !== null
        ? left.parsed.value - right.parsed.value
        : TABLE_SORT_COLLATOR.compare(left.text, right.text);

    if (comparison !== 0) return comparison * sign;

    return left.order - right.order;
  });

  const changed = sorted.some((entry, index) => entry.order !== index);

  return {
    changed,
    colIndex,
    desiredKeys: sorted.map((entry) => entry.key),
    slots: sortableSlots,
    tablePath,
  };
};
