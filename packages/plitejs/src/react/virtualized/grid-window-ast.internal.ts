import type { Path } from '../..';
import {
  gridSchemaSpecOf,
  type GridSchemaSpec,
} from '../../core/change/v4/grid';
import {
  getCompiledEditorSchemaFromApi,
  getEditorSchema,
} from '../../core/editor-runtime';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import type { AnyEditor } from '../../interfaces/editor';
import type { GridCellSpan } from '../../layout/grid-window-map';

const readPositiveSpanProp = (
  node: unknown,
  keys: readonly string[]
): number => {
  if (!node || typeof node !== 'object') return 1;
  const record = node as Record<string, unknown>;

  for (const key of keys) {
    const val = record[key];

    if (typeof val === 'number' && Number.isInteger(val) && val > 1) {
      return val;
    }
  }

  return 1;
};

const isOccupiedByAboveSpan = (
  activeSpans: readonly GridCellSpan[],
  row: number,
  col: number
): boolean => {
  for (const s of activeSpans) {
    if (
      s.row < row &&
      row < s.row + s.rowSpan &&
      col >= s.col &&
      col < s.col + s.colSpan
    ) {
      return true;
    }
  }

  return false;
};

const isTypedElementNode = (
  node: unknown
): node is Readonly<{ children: readonly unknown[]; type: string }> =>
  typeof node === 'object' &&
  node !== null &&
  'children' in node &&
  Array.isArray((node as { children?: unknown }).children) &&
  typeof (node as { type?: unknown }).type === 'string';

type GridRowIndexMap = Readonly<{
  astToLogical: ReadonlyMap<number, number>;
  logicalToAst: readonly number[];
}>;

export type GridRowLayout = Readonly<{
  gridNode: Readonly<{ children: readonly unknown[]; type: string }>;
  rowIndexMap: GridRowIndexMap | null;
  schemaAllowsOnlyRows: boolean;
  spec: GridSchemaSpec;
}>;

const GRID_SCHEMA_CACHE = new WeakMap<
  CompiledEditorSchema,
  Readonly<{
    onlyRowsByType: Map<string, boolean>;
    rowIndexByGrid: WeakMap<object, GridRowIndexMap>;
    spec: GridSchemaSpec | null;
  }>
>();

const getCachedGridSchemaEntry = (compiled: CompiledEditorSchema) => {
  const existing = GRID_SCHEMA_CACHE.get(compiled);

  if (existing) return existing;

  const entry = Object.freeze({
    onlyRowsByType: new Map<string, boolean>(),
    rowIndexByGrid: new WeakMap<object, GridRowIndexMap>(),
    spec: gridSchemaSpecOf(compiled),
  });

  GRID_SCHEMA_CACHE.set(compiled, entry);

  return entry;
};

const getGridRowIndexMap = (
  entry: ReturnType<typeof getCachedGridSchemaEntry>,
  spec: GridSchemaSpec,
  gridNode: Readonly<{ children: readonly unknown[]; type: string }>
): GridRowIndexMap => {
  const cached = entry.rowIndexByGrid.get(gridNode);

  if (cached) return cached;

  const logicalToAst: number[] = [];
  const astToLogical = new Map<number, number>();

  for (let index = 0; index < gridNode.children.length; index += 1) {
    const child = gridNode.children[index];

    if (isTypedElementNode(child) && spec.rows.has(child.type)) {
      astToLogical.set(index, logicalToAst.length);
      logicalToAst.push(index);
    }
  }

  const map: GridRowIndexMap = Object.freeze({
    astToLogical,
    logicalToAst: Object.freeze(logicalToAst),
  });

  entry.rowIndexByGrid.set(gridNode, map);

  return map;
};

export const resolveGridRowLayout = (
  editor: AnyEditor,
  gridPath: Path
): GridRowLayout | null => {
  const compiled = getCompiledEditorSchemaFromApi(getEditorSchema(editor));

  if (!compiled) return null;

  const entry = getCachedGridSchemaEntry(compiled);
  const { spec } = entry;

  if (!spec) return null;

  const gridNode = editor.read((state) => state.nodes.get(gridPath)?.[0]);

  if (!isTypedElementNode(gridNode) || !spec.grids.has(gridNode.type)) {
    return null;
  }

  let schemaAllowsOnlyRows = entry.onlyRowsByType.get(gridNode.type);

  if (schemaAllowsOnlyRows === undefined) {
    const gridProgram = compiled.elements.byType.get(gridNode.type)?.content;

    schemaAllowsOnlyRows =
      gridProgram !== null &&
      gridProgram !== undefined &&
      !gridProgram.allowsText &&
      !gridProgram.allowsUnknownElements &&
      gridProgram.allowedElementTypes.size > 0 &&
      Array.from(gridProgram.allowedElementTypes).every((childType) =>
        spec.rows.has(childType)
      );
    entry.onlyRowsByType.set(gridNode.type, schemaAllowsOnlyRows);
  }

  return {
    gridNode,
    rowIndexMap: schemaAllowsOnlyRows
      ? null
      : getGridRowIndexMap(entry, spec, gridNode),
    schemaAllowsOnlyRows,
    spec,
  };
};

export const resolveLogicalRowFromLayout = (
  layout: GridRowLayout | null,
  rowAstIndex: number
): number | null => {
  if (!layout) {
    return rowAstIndex;
  }

  if (layout.schemaAllowsOnlyRows) {
    const targetRow = layout.gridNode.children[rowAstIndex];

    return isTypedElementNode(targetRow) && layout.spec.rows.has(targetRow.type)
      ? rowAstIndex
      : null;
  }

  return layout.rowIndexMap?.astToLogical.get(rowAstIndex) ?? null;
};

export const resolveAstRowFromLayout = (
  layout: GridRowLayout | null,
  logicalRow: number
): number | null => {
  if (logicalRow < 0) return null;

  if (!layout) {
    return logicalRow;
  }

  if (layout.schemaAllowsOnlyRows) {
    return logicalRow < layout.gridNode.children.length ? logicalRow : null;
  }

  return layout.rowIndexMap?.logicalToAst[logicalRow] ?? null;
};

export const resolveLogicalColForAstCell = (
  editor: AnyEditor,
  gridPath: Path,
  rowAstIndex: number,
  logicalRow: number,
  cellAstIndex: number,
  spans: readonly GridCellSpan[] | undefined
): number => {
  const activeSpans = spans ?? [];
  const rowNode = editor.read((state) => {
    const node = state.nodes.get([...gridPath, rowAstIndex])?.[0];

    return node && 'children' in node ? node : null;
  });

  if (!rowNode || !Array.isArray(rowNode.children)) {
    return cellAstIndex;
  }

  let logicalCol = 0;

  for (let i = 0; i <= cellAstIndex && i < rowNode.children.length; i += 1) {
    while (isOccupiedByAboveSpan(activeSpans, logicalRow, logicalCol)) {
      logicalCol += 1;
    }
    if (i === cellAstIndex) {
      return logicalCol;
    }
    const cellNode = rowNode.children[i];
    let cellColSpan = readPositiveSpanProp(cellNode, ['colSpan', 'colspan']);

    if (cellColSpan === 1 && activeSpans.length > 0) {
      for (const s of activeSpans) {
        if (s.row === logicalRow && s.col === logicalCol && s.colSpan > 1) {
          cellColSpan = s.colSpan;
          break;
        }
      }
    }
    logicalCol += cellColSpan;
  }

  return logicalCol;
};

export const resolveAstCellRangeForLogicalCols = (
  editor: AnyEditor | null | undefined,
  gridPath: Path,
  rowAstIndex: number,
  logicalRow: number,
  colStart: number,
  colEnd: number,
  spans: readonly GridCellSpan[] | undefined
): Readonly<{ endAstCol: number; startAstCol: number }> | null => {
  if (!editor) {
    return { endAstCol: colEnd, startAstCol: colStart };
  }
  const activeSpans = spans ?? [];
  const rowNode = editor.read((state) => {
    const node = state.nodes.get([...gridPath, rowAstIndex])?.[0];

    return node && 'children' in node ? node : null;
  });

  if (!rowNode || !Array.isArray(rowNode.children)) {
    return { endAstCol: colEnd, startAstCol: colStart };
  }

  let logicalCol = 0;
  let startAstCol = -1;
  let endAstCol = -1;

  for (let i = 0; i < rowNode.children.length; i += 1) {
    while (isOccupiedByAboveSpan(activeSpans, logicalRow, logicalCol)) {
      logicalCol += 1;
    }
    const cellNode = rowNode.children[i];
    let cellColSpan = readPositiveSpanProp(cellNode, ['colSpan', 'colspan']);

    if (cellColSpan === 1 && activeSpans.length > 0) {
      for (const s of activeSpans) {
        if (s.row === logicalRow && s.col === logicalCol && s.colSpan > 1) {
          cellColSpan = s.colSpan;
          break;
        }
      }
    }

    const cellEnd = logicalCol + cellColSpan - 1;

    if (cellEnd >= colStart && logicalCol <= colEnd) {
      if (startAstCol === -1) startAstCol = i;
      endAstCol = i;
    }
    logicalCol += cellColSpan;
  }

  return startAstCol >= 0 && endAstCol >= startAstCol
    ? { endAstCol, startAstCol }
    : null;
};
