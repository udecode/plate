import { ElementApi, type Element, type Path } from '../../../../core';
import type { TableCellElement, TableRowElement } from '../BaseTablePlugin';
import type { TableGrid, TableGridAnchor, TableGridProblem } from './grid';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const EMPTY_PROBLEMS: readonly TableGridProblem[] = Object.freeze([]);
const SPAN_FREE_ANCHOR_AT = Symbol('spanFreeAnchorAt');

type SpanFreeTableGrid = TableGrid & {
  readonly [SPAN_FREE_ANCHOR_AT]?: (
    row: number,
    col: number
  ) => TableGridAnchor | null;
};

export const freezeGridMap = <K, V>(map: Map<K, V>): ReadonlyMap<K, V> => {
  if (IS_PRODUCTION) return map;
  const view: ReadonlyMap<K, V> = {
    [Symbol.iterator]: () => map[Symbol.iterator](),
    entries: () => map.entries(),
    forEach: (callback, thisArg) => {
      map.forEach((value, key) => {
        callback.call(thisArg, value, key, view);
      });
    },
    get: (key) => map.get(key),
    has: (key) => map.has(key),
    keys: () => map.keys(),
    get size() {
      return map.size;
    },
    values: () => map.values(),
  };

  return Object.freeze(view);
};

export const getSpanFreeRectangularDimensions = (
  table: Element,
  cellOperationKey: symbol
): { height: number; width: number } | null => {
  const rows = table.children;
  const height = rows.length;

  if (height === 0) return null;

  const firstRow = rows[0];

  if (!ElementApi.isElement(firstRow)) return null;

  const width = firstRow.children.length;

  if (width === 0) return null;

  for (let r = 0; r < height; r += 1) {
    const row = rows[r];

    if (!ElementApi.isElement(row) || row.children.length !== width) {
      return null;
    }

    const cells = row.children as readonly TableCellElement[];

    for (let c = 0; c < width; c += 1) {
      const cell = cells[c];

      if (
        cell.colSpan !== undefined ||
        cell.rowSpan !== undefined ||
        (cell as TableCellElement & Record<symbol, string | undefined>)[
          cellOperationKey
        ] !== undefined
      ) {
        return null;
      }
    }
  }

  return { height, width };
};

export const isSpanFreeTableGrid = (grid: TableGrid): boolean =>
  (grid as SpanFreeTableGrid)[SPAN_FREE_ANCHOR_AT] !== undefined;

export const getTableGridAnchorAt = (
  grid: TableGrid,
  row: number,
  col: number
): TableGridAnchor | null => {
  const fast = (grid as SpanFreeTableGrid)[SPAN_FREE_ANCHOR_AT];

  return fast ? fast(row, col) : (grid.slots[row]?.[col] ?? null);
};

export const createGridPathMap = (
  anchorAt: (row: number, col: number) => TableGridAnchor | null | undefined,
  rowCount: number,
  rowLengthAt: (row: number) => number,
  size: number
): ReadonlyMap<string, TableGridAnchor> => {
  const lookup = (pathStr: string): TableGridAnchor | undefined => {
    if (typeof pathStr !== 'string') return undefined;
    const comma = pathStr.indexOf(',');

    if (comma <= 0 || comma >= pathStr.length - 1) return undefined;
    const row = Number(pathStr.slice(0, comma));
    const col = Number(pathStr.slice(comma + 1));

    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      col < 0 ||
      `${row},${col}` !== pathStr
    ) {
      return undefined;
    }

    return anchorAt(row, col) ?? undefined;
  };
  const view: ReadonlyMap<string, TableGridAnchor> = {
    [Symbol.iterator]: () => view.entries(),
    *entries(): MapIterator<[string, TableGridAnchor]> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          const anchor = anchorAt(r, c);

          if (anchor) yield [`${r},${c}`, anchor];
        }
      }
    },
    forEach(callback, thisArg) {
      for (const [k, v] of view.entries()) {
        callback.call(thisArg, v, k, view);
      }
    },
    get: lookup,
    has: (key) => lookup(key) !== undefined,
    *keys(): MapIterator<string> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          yield `${r},${c}`;
        }
      }
    },
    get size() {
      return size;
    },
    *values(): MapIterator<TableGridAnchor> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          const anchor = anchorAt(r, c);

          if (anchor) yield anchor;
        }
      }
    },
  };

  return IS_PRODUCTION ? view : Object.freeze(view);
};

export const createSpanFreeTableGrid = (
  table: Element,
  height: number,
  width: number
): TableGrid => {
  const rows = table.children;
  const total = height * width;
  const rowCache = new Array<Array<TableGridAnchor | undefined> | undefined>(
    height
  );

  const anchorAt = (row: number, col: number): TableGridAnchor | null => {
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      row >= height ||
      col < 0 ||
      col >= width
    ) {
      return null;
    }

    let cachedRow = rowCache[row];

    if (cachedRow) {
      const hit = cachedRow[col];

      if (hit) return hit;
    } else {
      cachedRow = new Array<TableGridAnchor | undefined>(width);
      rowCache[row] = cachedRow;
    }

    const tableRow = rows[row] as TableRowElement;
    const cell = (tableRow.children as readonly TableCellElement[])[col];
    const path: Path = IS_PRODUCTION ? [row, col] : Object.freeze([row, col]);
    const rawAnchor: TableGridAnchor = {
      cell,
      cellIndex: col,
      col,
      colSpan: 1,
      key: `${row},${col}`,
      order: row * width + col,
      path,
      row,
      rowSpan: 1,
    };
    const anchor = IS_PRODUCTION ? rawAnchor : Object.freeze(rawAnchor);

    cachedRow[col] = anchor;

    return anchor;
  };

  let materializedAnchors: readonly TableGridAnchor[] | null = null;
  let materializedRows: ReadonlyArray<readonly TableGridAnchor[]> | null = null;
  let materializedByCell: ReadonlyMap<
    TableCellElement,
    TableGridAnchor
  > | null = null;

  const ensureMaterializedRows = () => {
    if (materializedRows) return materializedRows;

    const allRows: TableGridAnchor[][] = new Array(height);

    for (let r = 0; r < height; r += 1) {
      const rowList: TableGridAnchor[] = new Array(width);

      for (let c = 0; c < width; c += 1) {
        rowList[c] = anchorAt(r, c) as TableGridAnchor;
      }
      allRows[r] = IS_PRODUCTION
        ? rowList
        : (Object.freeze(rowList) as unknown as TableGridAnchor[]);
    }
    materializedRows = IS_PRODUCTION ? allRows : Object.freeze(allRows);

    return materializedRows;
  };

  const ensureMaterializedAnchors = () => {
    if (materializedAnchors) return materializedAnchors;

    const allRows = ensureMaterializedRows();
    const list: TableGridAnchor[] = new Array(total);
    let idx = 0;

    for (let r = 0; r < height; r += 1) {
      const rowList = allRows[r];

      for (let c = 0; c < width; c += 1) {
        list[idx] = rowList[c];
        idx += 1;
      }
    }
    materializedAnchors = IS_PRODUCTION ? list : Object.freeze(list);

    return materializedAnchors;
  };

  const ensureMaterializedByCell = () => {
    if (materializedByCell) return materializedByCell;

    const map = new Map<TableCellElement, TableGridAnchor>();

    for (const anchor of ensureMaterializedAnchors()) {
      map.set(anchor.cell, anchor);
    }
    materializedByCell = freezeGridMap(map);

    return materializedByCell;
  };

  const frozenByPath = createGridPathMap(anchorAt, height, () => width, total);

  const grid: SpanFreeTableGrid = {
    [SPAN_FREE_ANCHOR_AT]: anchorAt,
    get anchors() {
      return ensureMaterializedAnchors();
    },
    get anchorsByRow() {
      return ensureMaterializedRows();
    },
    get byCell() {
      return ensureMaterializedByCell();
    },
    byKey: frozenByPath,
    byPath: frozenByPath,
    hasSpans: false,
    height,
    problems: EMPTY_PROBLEMS,
    get slots() {
      return ensureMaterializedRows();
    },
    width,
  };

  return IS_PRODUCTION ? grid : Object.freeze(grid);
};
