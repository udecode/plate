import type {
  EditorStateView,
  Element,
  NodeEntry,
  Path,
} from '../../../../core';
import { ElementApi } from '../../../../core';
import type { TableCellElement } from '../BaseTablePlugin';
import {
  compileTableGrid,
  getTableGridAnchorAt,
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

const isTransactionState = (state: object) =>
  'anchor' in state && 'changes' in state && 'refs' in state;

const createContext = (
  table: Element,
  tablePath: Path,
  grid: TableGrid
): TableContext => {
  const anchorAt = (row: number, col: number) =>
    getTableGridAnchorAt(grid, row, col);
  const relativeCellPath = (path: Path) => {
    if (path.length === 2) return path;
    if (path.length !== tablePath.length + 2) return undefined;
    if (!tablePath.every((index, offset) => path[offset] === index)) {
      return undefined;
    }

    return path.slice(tablePath.length);
  };

  return Object.freeze({
    anchorAt,
    anchorAtPath: (path: Path) => {
      const relativePath = relativeCellPath(path);

      return relativePath ? grid.byPath.get(relativePath.join(',')) : undefined;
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
  state: Pick<EditorStateView, 'key' | 'nodes' | 'runtime'>,
  tablePath: Path,
  root?: string
): TableContext | null => {
  const table = state.nodes.get(
    root ? { offset: 0, path: tablePath, root } : tablePath,
    { match: ElementApi.isElement }
  )?.[0];

  if (!table) return null;

  if (!isTransactionState(state)) {
    const cacheKey = `${root ?? ''}\u0000${tablePath.join(',')}`;
    const cached = liveContextCache.get(state.runtime)?.get(cacheKey);

    if (cached?.table === table) return cached.context;
    const context = createContext(
      table,
      tablePath,
      compileTableGrid(state, tablePath, root)
    );
    const runtimeCache =
      liveContextCache.get(state.runtime) ??
      new Map<string, CachedTableContext>();

    runtimeCache.set(cacheKey, Object.freeze({ context, table }));
    liveContextCache.set(state.runtime, runtimeCache);

    return context;
  }

  return createContext(
    table,
    tablePath,
    compileTableGrid(state, tablePath, root)
  );
};
