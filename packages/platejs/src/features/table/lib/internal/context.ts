import type {
  EditorStateView,
  Element,
  NodeEntry,
  Path,
} from '../../../../core';
import { ElementApi } from '../../../../core';
import type {
  EditorCoreStateView,
  EditorTransactionSpecBuilder,
} from '../../../../facade';
import type { TableCellElement } from '../BaseTablePlugin';
import {
  compileTableGrid,
  getTableGridAnchorAt,
  isSpanFreeTableGrid,
  type TableGrid,
  type TableGridAnchor,
} from './grid';

export type TableContext = Readonly<{
  anchorAt: (row: number, col: number) => TableGridAnchor | null;
  anchorAtPath: (path: Path) => TableGridAnchor | undefined;
  anchorOf: (cell: TableCellElement) => TableGridAnchor | undefined;
  entryAt: (
    row: number,
    col: number
  ) => NodeEntry<TableCellElement> | undefined;
  grid: TableGrid;
  table: Element;
  tablePath: Path;
}>;

type CachedTableContext = Readonly<{
  context: TableContext;
  table: Element;
}>;

const liveContextCache = new WeakMap<object, Map<string, CachedTableContext>>();
const txContextCache = new WeakMap<object, Map<string, CachedTableContext>>();

const isTransactionState = (state: object) =>
  'anchor' in state && 'changes' in state && 'refs' in state;

const createContext = (
  table: Element,
  tablePath: Path,
  grid: TableGrid
): TableContext => {
  const anchorAt = (row: number, col: number) =>
    getTableGridAnchorAt(grid, row, col);
  const spanFree = isSpanFreeTableGrid(grid);
  const tablePathLen = tablePath.length;

  return Object.freeze({
    anchorAt,
    anchorAtPath: (path: Path) => {
      let row: number;
      let col: number;

      if (path.length === 2) {
        row = path[0];
        col = path[1];
      } else if (path.length === tablePathLen + 2) {
        for (let offset = 0; offset < tablePathLen; offset += 1) {
          if (path[offset] !== tablePath[offset]) return undefined;
        }
        row = path[tablePathLen];
        col = path[tablePathLen + 1];
      } else {
        return undefined;
      }

      return spanFree
        ? (anchorAt(row, col) ?? undefined)
        : grid.anchorsByRow[row]?.[col];
    },
    anchorOf: (cell: TableCellElement) => {
      const direct = grid.byCell.get(cell);

      if (direct) return direct;

      return undefined;
    },
    entryAt: (row: number, col: number) => {
      const anchor = anchorAt(row, col);

      if (!anchor) return undefined;

      return [
        anchor.cell,
        tablePath.concat(anchor.path),
      ] as NodeEntry<TableCellElement>;
    },
    grid,
    table,
    tablePath,
  });
};

export const createDetachedTableContext = (
  table: Element,
  tablePath: Path = []
): TableContext => createContext(table, tablePath, compileTableGrid(table));

export const createTableContext = (
  state:
    | EditorCoreStateView<any>
    | EditorStateView<any, any>
    | EditorTransactionSpecBuilder<any, any>,
  tablePath: Path,
  root?: string
): TableContext | null => {
  const table = state.nodes.get(
    root ? { offset: 0, path: tablePath, root } : tablePath,
    { match: ElementApi.isElement }
  )?.[0];

  if (!table) return null;

  const cacheKey = `${root ?? ''}\u0000${tablePath.join(',')}`;
  const inTx = isTransactionState(state);

  if (inTx) {
    const txCached = txContextCache.get(state)?.get(cacheKey);

    if (txCached?.table === table) return txCached.context;
  }

  const liveCached = liveContextCache.get(state.runtime)?.get(cacheKey);

  if (liveCached?.table === table) return liveCached.context;

  const context = createContext(
    table,
    tablePath,
    compileTableGrid(state, tablePath, root)
  );
  const entry = Object.freeze({ context, table });

  if (inTx) {
    const perTx =
      txContextCache.get(state) ?? new Map<string, CachedTableContext>();

    perTx.set(cacheKey, entry);
    txContextCache.set(state, perTx);
  } else {
    const runtimeCache =
      liveContextCache.get(state.runtime) ??
      new Map<string, CachedTableContext>();

    runtimeCache.set(cacheKey, entry);
    liveContextCache.set(state.runtime, runtimeCache);
  }

  return context;
};
