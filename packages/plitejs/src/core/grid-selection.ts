import type { EditorDocumentValue, RootKey } from '../interfaces/editor';
import { PathApi, type Path } from '../interfaces/path';
import type {
  GridCellSelection,
  GridSelectionBounds,
  ResolvedGridSelection,
} from '../interfaces/selection';
import { readDocumentRootChildren } from '../internal/root-location';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from './change/tokens';
import { gridSchemaSpecOf, type GridSchemaSpec } from './change/v4/grid';
import { isStructurallyImmutable } from './clone';
import type { CompiledEditorSchema } from './schema-compiler';

type GridSelectionCellEntry = Readonly<{
  cellAstIndex: number;
  col: number;
  colSpan: number;
  path: Path;
  row: number;
  rowAstIndex: number;
  rowSpan: number;
}>;

type CompiledGridSelectionLayout = Readonly<{
  byCellPathKey: ReadonlyMap<string, GridSelectionCellEntry>;
  cells: readonly GridSelectionCellEntry[];
  colCount: number;
  gridPath: Path;
  hasCollision: boolean;
  rowCount: number;
  slotAt: (row: number, col: number) => GridSelectionCellEntry | null;
}>;

const GRID_LAYOUT_CACHE = new WeakMap<
  CompiledEditorSchema,
  WeakMap<object, CompiledGridSelectionLayout | null>
>();

const GRID_SPEC_CACHE = new WeakMap<
  CompiledEditorSchema,
  GridSchemaSpec | null
>();

const getGridSchemaSpec = (
  schema: CompiledEditorSchema
): GridSchemaSpec | null => {
  if (GRID_SPEC_CACHE.has(schema)) {
    return GRID_SPEC_CACHE.get(schema) ?? null;
  }

  const spec = gridSchemaSpecOf(schema);

  GRID_SPEC_CACHE.set(schema, spec);

  return spec;
};

const readPositiveSpan = (
  node: JsonElementNode,
  key: string | null
): number => {
  if (!key) return 1;

  const raw = node[key];

  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
    ? raw
    : 1;
};

const pathKey = (path: Path) => path.join(',');

const readElementAtPath = (
  children: readonly JsonNode[],
  path: Path
): JsonElementNode | null => {
  if (path.length === 0) return null;

  let current: JsonNode | undefined = children[path[0]];

  for (let index = 1; index < path.length; index += 1) {
    if (!current || !isElementNode(current)) return null;
    current = current.children[path[index]];
  }

  return current && isElementNode(current) ? current : null;
};

/**
 * Compiles a collision-tolerant, AST-index-preserving 2D occupancy grid for
 * one schema-declared grid element (`structure: { kind: 'grid' }`).
 *
 * Non-row children (such as captions or colgroups) and non-cell children are
 * skipped without shifting true AST child indices. Overlapping spans mark
 * `hasCollision = true` without aborting layout, matching Plate table safety.
 */
const compileGridSelectionLayout = (
  schema: CompiledEditorSchema,
  gridNode: JsonElementNode,
  gridPath: Path
): CompiledGridSelectionLayout | null => {
  const spec = getGridSchemaSpec(schema);

  if (
    !spec ||
    typeof gridNode.type !== 'string' ||
    !spec.grids.has(gridNode.type)
  ) {
    return null;
  }

  let schemaCache = GRID_LAYOUT_CACHE.get(schema);

  if (!schemaCache) {
    schemaCache = new WeakMap();
    GRID_LAYOUT_CACHE.set(schema, schemaCache);
  }

  const cached = schemaCache.get(gridNode);

  if (cached && PathApi.equals(cached.gridPath, gridPath)) {
    return cached;
  }

  const rowEntries: Array<
    Readonly<{ astIndex: number; node: JsonElementNode }>
  > = [];

  for (let astIndex = 0; astIndex < gridNode.children.length; astIndex += 1) {
    const child = gridNode.children[astIndex];

    if (
      child &&
      isElementNode(child) &&
      typeof child.type === 'string' &&
      spec.rows.has(child.type)
    ) {
      rowEntries.push({ astIndex, node: child });
    }
  }

  const rowCount = rowEntries.length;
  const cells: GridSelectionCellEntry[] = [];
  const byCellPathKey = new Map<string, GridSelectionCellEntry>();
  // Sparse span-occupancy map: populated ONLY for cells with rowSpan > 1 or
  // colSpan > 1 so span-free 50k x 50 grids avoid allocating 2.5M map entries.
  const spanSlots = new Map<string, GridSelectionCellEntry>();
  const rowCells: GridSelectionCellEntry[][] = new Array(rowCount);
  const rowIsUniform: boolean[] = new Array(rowCount);
  const rowHasSpan: boolean[] = new Array(rowCount).fill(false);
  let colCount = 0;
  let hasCollision = false;

  for (let row = 0; row < rowCount; row += 1) {
    const rowEntry = rowEntries[row];
    const currentRowCells: GridSelectionCellEntry[] = [];
    let col = 0;
    let uniform = true;

    for (
      let cellAstIndex = 0;
      cellAstIndex < rowEntry.node.children.length;
      cellAstIndex += 1
    ) {
      const child = rowEntry.node.children[cellAstIndex];

      if (!child || !isElementNode(child) || typeof child.type !== 'string') {
        continue;
      }

      const cellSpec = spec.cells.get(child.type);

      if (!cellSpec) {
        continue;
      }

      while (spanSlots.size > 0 && spanSlots.has(`${row},${col}`)) {
        uniform = false;
        col += 1;
      }

      const colSpan = readPositiveSpan(child, cellSpec.columnSpanKey);
      const rawRowSpan = readPositiveSpan(child, cellSpec.rowSpanKey);
      const rowSpan = Math.min(rawRowSpan, rowCount - row);
      const cellPath = Object.freeze([
        ...gridPath,
        rowEntry.astIndex,
        cellAstIndex,
      ]);
      const entry: GridSelectionCellEntry = Object.freeze({
        cellAstIndex,
        col,
        colSpan,
        path: cellPath,
        row,
        rowAstIndex: rowEntry.astIndex,
        rowSpan,
      });

      cells.push(entry);
      currentRowCells.push(entry);
      byCellPathKey.set(pathKey(cellPath), entry);

      if (rowSpan > 1 || colSpan > 1) {
        uniform = false;
        for (let r = row; r < row + rowSpan; r += 1) {
          rowHasSpan[r] = true;
          for (let c = col; c < col + colSpan; c += 1) {
            const slotKey = `${r},${c}`;

            if (spanSlots.has(slotKey)) {
              hasCollision = true;
            } else {
              spanSlots.set(slotKey, entry);
            }
          }
        }
      } else if (col !== currentRowCells.length - 1) {
        uniform = false;
      }

      col += colSpan;
      if (col > colCount) colCount = col;
    }

    while (spanSlots.size > 0 && spanSlots.has(`${row},${col}`)) {
      uniform = false;
      col += 1;
    }
    if (col > colCount) colCount = col;
    rowCells[row] = currentRowCells;
    rowIsUniform[row] = uniform && !rowHasSpan[row];
  }

  const slotAt = (row: number, col: number): GridSelectionCellEntry | null => {
    if (row < 0 || row >= rowCount || col < 0) return null;
    if (rowIsUniform[row]) {
      return rowCells[row]?.[col] ?? null;
    }
    const spanned = spanSlots.get(`${row},${col}`);

    if (spanned) return spanned;
    const list = rowCells[row];

    if (!list || list.length === 0) return null;

    // Binary search by `entry.col` (monotone ascending within a row).
    let lo = 0;
    let hi = list.length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const entry = list[mid];

      if (col < entry.col) {
        hi = mid - 1;
      } else if (col >= entry.col + entry.colSpan) {
        lo = mid + 1;
      } else {
        return entry;
      }
    }

    return null;
  };

  const layout: CompiledGridSelectionLayout = Object.freeze({
    byCellPathKey,
    cells: Object.freeze(cells),
    colCount,
    gridPath: Object.freeze([...gridPath]),
    hasCollision,
    rowCount,
    slotAt,
  });

  if (isStructurallyImmutable(gridNode)) {
    schemaCache.set(gridNode, layout);
  }

  return layout;
};

const closeBoundsOverSpans = (
  layout: CompiledGridSelectionLayout,
  initial: GridSelectionBounds
): GridSelectionBounds => {
  let bounds = initial;
  const visited = new Set<string>();
  const queue: Array<readonly [row: number, col: number]> = [];

  const enqueueRect = (
    minRow: number,
    maxRow: number,
    minCol: number,
    maxCol: number
  ) => {
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let col = minCol; col <= maxCol; col += 1) {
        const key = `${row},${col}`;

        if (visited.has(key)) continue;
        visited.add(key);
        queue.push([row, col]);
      }
    }
  };

  enqueueRect(bounds.minRow, bounds.maxRow, bounds.minCol, bounds.maxCol);

  for (const [row, col] of queue) {
    const cell = layout.slotAt(row, col);

    if (!cell) continue;

    const nextMinRow = Math.min(bounds.minRow, cell.row);
    const nextMaxRow = Math.max(bounds.maxRow, cell.row + cell.rowSpan - 1);
    const nextMinCol = Math.min(bounds.minCol, cell.col);
    const nextMaxCol = Math.max(bounds.maxCol, cell.col + cell.colSpan - 1);

    if (
      nextMinRow !== bounds.minRow ||
      nextMaxRow !== bounds.maxRow ||
      nextMinCol !== bounds.minCol ||
      nextMaxCol !== bounds.maxCol
    ) {
      if (nextMinRow < bounds.minRow) {
        enqueueRect(nextMinRow, bounds.minRow - 1, nextMinCol, nextMaxCol);
      }
      if (nextMaxRow > bounds.maxRow) {
        enqueueRect(bounds.maxRow + 1, nextMaxRow, nextMinCol, nextMaxCol);
      }
      if (nextMinCol < bounds.minCol) {
        enqueueRect(
          bounds.minRow,
          bounds.maxRow,
          nextMinCol,
          bounds.minCol - 1
        );
      }
      if (nextMaxCol > bounds.maxCol) {
        enqueueRect(
          bounds.minRow,
          bounds.maxRow,
          bounds.maxCol + 1,
          nextMaxCol
        );
      }

      bounds = {
        maxCol: nextMaxCol,
        maxRow: nextMaxRow,
        minCol: nextMinCol,
        minRow: nextMinRow,
      };
    }
  }

  return Object.freeze(bounds);
};

/**
 * Resolves a `GridCellSelection` against a compiled schema and document value
 * into its span-closed 2D rectangle of cell paths in row-major order.
 */
export const resolveGridSelectionInValue = (
  schema: CompiledEditorSchema,
  selection: GridCellSelection,
  documentValue: EditorDocumentValue,
  fallbackRoot: RootKey = 'main'
): ResolvedGridSelection | null => {
  const root = selection.root ?? fallbackRoot;
  const rootChildren = readDocumentRootChildren(
    documentValue as JsonEditorValue,
    root
  );

  if (!rootChildren) return null;

  const gridPath = selection.anchorCellPath.slice(0, -2);

  if (
    gridPath.length === 0 ||
    !PathApi.equals(gridPath, selection.focusCellPath.slice(0, -2))
  ) {
    return null;
  }

  const gridNode = readElementAtPath(rootChildren, gridPath);

  if (!gridNode) return null;

  const layout = compileGridSelectionLayout(schema, gridNode, gridPath);

  if (!layout) return null;

  const anchorCell = layout.byCellPathKey.get(
    pathKey(selection.anchorCellPath)
  );
  const focusCell = layout.byCellPathKey.get(pathKey(selection.focusCellPath));

  if (!anchorCell || !focusCell) return null;

  const initialBounds: GridSelectionBounds = {
    maxCol: Math.max(
      anchorCell.col + anchorCell.colSpan - 1,
      focusCell.col + focusCell.colSpan - 1
    ),
    maxRow: Math.max(
      anchorCell.row + anchorCell.rowSpan - 1,
      focusCell.row + focusCell.rowSpan - 1
    ),
    minCol: Math.min(anchorCell.col, focusCell.col),
    minRow: Math.min(anchorCell.row, focusCell.row),
  };
  const bounds = closeBoundsOverSpans(layout, initialBounds);
  const cellPaths: Path[] = [];
  const seen = new Set<GridSelectionCellEntry>();
  let complete = !layout.hasCollision;

  for (let row = bounds.minRow; row <= bounds.maxRow; row += 1) {
    for (let col = bounds.minCol; col <= bounds.maxCol; col += 1) {
      const cell = layout.slotAt(row, col);

      if (!cell) {
        complete = false;
      } else if (!seen.has(cell)) {
        seen.add(cell);
        cellPaths.push(cell.path);
      }
    }
  }

  const first = cellPaths[0];

  if (!first) return null;

  const frozenCellPaths: readonly [Path, ...Path[]] = Object.freeze([
    first,
    ...cellPaths.slice(1),
  ]);

  return Object.freeze({
    anchorCellPath: anchorCell.path,
    bounds,
    cellPaths: frozenCellPaths,
    complete,
    focusCellPath: focusCell.path,
    gridPath: layout.gridPath,
    ...(selection.root === undefined ? {} : { root: selection.root }),
  });
};

/**
 * Window-scoped resolution for painting grid selection decorations on large
 * virtualized grids (`50,000 x 50`+). When the caller's `VirtualizedGridHost`
 * reports zero spans (`hasSpans === false`) and both endpoints plus mounted
 * window cells are direct span-free schema cells, resolves in O(mounted) with
 * zero O(R * C) compilation or 2.5M-element `cellPaths` allocation. Falls back
 * to full `resolveGridSelectionInValue` whenever any span or non-uniform row is
 * encountered.
 */
export const resolveGridSelectionInWindow = (
  schema: CompiledEditorSchema,
  selection: GridCellSelection,
  documentValue: EditorDocumentValue,
  window: Readonly<{
    hasSpans: boolean;
    mountedCols: readonly number[];
    mountedRows: readonly number[];
  }>,
  fallbackRoot: RootKey = 'main'
): ResolvedGridSelection | null => {
  if (!window.hasSpans) {
    const spec = getGridSchemaSpec(schema);
    const root = selection.root ?? fallbackRoot;
    const rootChildren = readDocumentRootChildren(
      documentValue as JsonEditorValue,
      root
    );
    const gridPath = selection.anchorCellPath.slice(0, -2);

    if (
      spec &&
      rootChildren &&
      gridPath.length > 0 &&
      PathApi.equals(gridPath, selection.focusCellPath.slice(0, -2))
    ) {
      const gridNode = readElementAtPath(rootChildren, gridPath);

      if (
        gridNode &&
        typeof gridNode.type === 'string' &&
        spec.grids.has(gridNode.type)
      ) {
        const anchorRowIdx = selection.anchorCellPath.at(-2) ?? -1;
        const anchorColIdx = selection.anchorCellPath.at(-1) ?? -1;
        const focusRowIdx = selection.focusCellPath.at(-2) ?? -1;
        const focusColIdx = selection.focusCellPath.at(-1) ?? -1;
        const anchorRow = gridNode.children[anchorRowIdx];
        const focusRow = gridNode.children[focusRowIdx];
        const isSchemaRow = (
          node: JsonNode | undefined
        ): node is JsonElementNode =>
          Boolean(
            node &&
            isElementNode(node) &&
            typeof node.type === 'string' &&
            spec.rows.has(node.type)
          );
        const isUnspannedSchemaCell = (
          node: JsonNode | undefined
        ): node is JsonElementNode => {
          if (!node || !isElementNode(node) || typeof node.type !== 'string') {
            return false;
          }
          const cellSpec = spec.cells.get(node.type);

          if (!cellSpec) return false;

          return (
            readPositiveSpan(node, cellSpec.rowSpanKey) === 1 &&
            readPositiveSpan(node, cellSpec.columnSpanKey) === 1
          );
        };

        const gridProgram = schema.elements.byType.get(gridNode.type)?.content;
        const schemaAllowsOnlyRows =
          gridProgram !== null &&
          gridProgram !== undefined &&
          !gridProgram.allowsText &&
          !gridProgram.allowsUnknownElements &&
          gridProgram.allowedElementTypes.size > 0 &&
          Array.from(gridProgram.allowedElementTypes).every((childType) =>
            spec.rows.has(childType)
          );

        if (
          schemaAllowsOnlyRows &&
          isSchemaRow(gridNode.children[0]) &&
          isSchemaRow(anchorRow) &&
          isSchemaRow(focusRow) &&
          isUnspannedSchemaCell(anchorRow.children[anchorColIdx]) &&
          isUnspannedSchemaCell(focusRow.children[focusColIdx])
        ) {
          const minRow = Math.min(anchorRowIdx, focusRowIdx);
          const maxRow = Math.max(anchorRowIdx, focusRowIdx);
          const minCol = Math.min(anchorColIdx, focusColIdx);
          const maxCol = Math.max(anchorColIdx, focusColIdx);
          const bounds: GridSelectionBounds = Object.freeze({
            maxCol,
            maxRow,
            minCol,
            minRow,
          });

          const cellPaths: Path[] = [];
          const seen = new Set<string>();
          let uniformWindow = true;

          const pushIfValid = (r: number, c: number) => {
            const rowNode = gridNode.children[r];

            if (!isSchemaRow(rowNode)) {
              uniformWindow = false;
              return;
            }
            const cellNode = rowNode.children[c];

            if (!isUnspannedSchemaCell(cellNode)) {
              uniformWindow = false;
              return;
            }
            const key = `${r},${c}`;

            if (!seen.has(key)) {
              seen.add(key);
              cellPaths.push(Object.freeze([...gridPath, r, c]));
            }
          };

          for (const r of window.mountedRows) {
            if (r < minRow || r > maxRow) continue;
            for (const c of window.mountedCols) {
              if (c < minCol || c > maxCol) continue;
              pushIfValid(r, c);
              if (!uniformWindow) break;
            }
            if (!uniformWindow) break;
          }

          if (uniformWindow) {
            pushIfValid(anchorRowIdx, anchorColIdx);
            pushIfValid(focusRowIdx, focusColIdx);
          }

          if (uniformWindow && cellPaths.length > 0) {
            cellPaths.sort(PathApi.compare);
            const first = cellPaths[0];
            const frozenCellPaths: readonly [Path, ...Path[]] = Object.freeze([
              first,
              ...cellPaths.slice(1),
            ]);

            return Object.freeze({
              anchorCellPath: Object.freeze([...selection.anchorCellPath]),
              bounds,
              cellPaths: frozenCellPaths,
              complete: true,
              focusCellPath: Object.freeze([...selection.focusCellPath]),
              gridPath: Object.freeze([...gridPath]),
              ...(selection.root === undefined ? {} : { root: selection.root }),
            });
          }
        }
      }
    }
  }

  return resolveGridSelectionInValue(
    schema,
    selection,
    documentValue,
    fallbackRoot
  );
};
