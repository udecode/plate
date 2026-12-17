import {
  type EditorSelection,
  type EditorStateView,
  type Element,
  ElementApi,
  type ElementEntry,
  type GridCellSelection,
  type Location,
  type Node,
  type NodeKey,
  type NodeSelection,
  type NodeTarget,
  type Path,
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
} from '../../../../core';
import type {
  EditorCoreStateView,
  EditorTransactionSpecBuilder,
} from '../../../../facade';
import { failInvariant } from '../../../../internal/failInvariant';
import type { TableCellElement } from '../BaseTablePlugin';
import {
  createDetachedTableContext,
  createTableContext,
  type TableContext,
} from './context';
import type { TableGrid, TableGridAnchor } from './grid';

export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

type TableSelectionExpansion = 'endpoint-union' | 'span-closure';

export type TableSelectionView = Readonly<{
  anchor: TableGridAnchor;
  anchors: readonly TableGridAnchor[];
  bounds: TableSelectionBounds;
  cellKeys: readonly NodeKey[];
  cellEntries: ReadonlyArray<ElementEntry<TableCellElement>>;
  complete: boolean;
  context: TableContext;
  focus: TableGridAnchor;
  grid: TableGrid;
  hasCellKey: (key: NodeKey) => boolean;
  root?: string;
  selection: GridCellSelection | NodeSelection | Range;
  selectsCells: boolean;
  table: Element;
  tableKey: NodeKey;
  tablePath: Path;
  version: number;
}>;

type ReadTableSelectionOptions = Readonly<{
  at?: EditorSelection | NodeTarget;
  cellTypes: readonly string[];
  expansion?: TableSelectionExpansion;
  tableType: string;
}>;

type TableSelectionState =
  | EditorCoreStateView<any>
  | EditorStateView<any, any>
  | EditorTransactionSpecBuilder<any, any>;

type TableSelectionViewMetrics = Readonly<{
  cacheHitCount: number;
  compileCount: number;
  projectionSlotCount: number;
}>;

type SelectionViewCacheEntry = Readonly<{
  cellTypes: readonly string[];
  expansion: TableSelectionExpansion;
  root: string;
  selection: EditorSelection | null;
  tableType: string;
  version: number;
  view: TableSelectionView | null;
}>;

const sameCellTypes = (a: readonly string[], b: readonly string[]) => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const selectionViewCache = new WeakMap<
  ReturnType<TableSelectionState['runtime']['snapshot']>,
  SelectionViewCacheEntry
>();
let cacheHitCount = 0;
let compileCount = 0;
let projectionSlotCount = 0;

const isTransactionState = (state: object) =>
  'anchor' in state && 'changes' in state && 'refs' in state;

const getTableSelectionBounds = (
  anchors: readonly TableGridAnchor[]
): TableSelectionBounds | null => {
  if (anchors.length === 0) return null;

  return anchors.reduce<TableSelectionBounds>(
    (bounds, anchor) => ({
      maxCol: Math.max(bounds.maxCol, anchor.col + anchor.colSpan - 1),
      maxRow: Math.max(bounds.maxRow, anchor.row + anchor.rowSpan - 1),
      minCol: Math.min(bounds.minCol, anchor.col),
      minRow: Math.min(bounds.minRow, anchor.row),
    }),
    {
      maxCol: Number.NEGATIVE_INFINITY,
      maxRow: Number.NEGATIVE_INFINITY,
      minCol: Number.POSITIVE_INFINITY,
      minRow: Number.POSITIVE_INFINITY,
    }
  );
};

const closeBoundsOverSpans = (
  context: TableContext,
  initialBounds: TableSelectionBounds
): TableSelectionBounds => {
  if (!context.grid.hasSpans) return initialBounds;

  let bounds = initialBounds;
  const queue: Array<{ col: number; row: number }> = [];
  const enqueueAddedSlots = (
    previous: TableSelectionBounds | null,
    next: TableSelectionBounds
  ) => {
    const enqueueRows = (minRow: number, maxRow: number) => {
      for (let row = minRow; row <= maxRow; row++) {
        for (let col = next.minCol; col <= next.maxCol; col++) {
          queue.push({ col, row });
        }
      }
    };
    const enqueueColumns = (minCol: number, maxCol: number) => {
      const minRow = Math.max(next.minRow, previous?.minRow ?? next.minRow);
      const maxRow = Math.min(next.maxRow, previous?.maxRow ?? next.maxRow);

      for (let row = minRow; row <= maxRow; row++) {
        for (let col = minCol; col <= maxCol; col++) {
          queue.push({ col, row });
        }
      }
    };

    if (!previous) {
      enqueueRows(next.minRow, next.maxRow);
    } else {
      enqueueRows(next.minRow, previous.minRow - 1);
      enqueueRows(previous.maxRow + 1, next.maxRow);
      if (next.minCol < previous.minCol) {
        enqueueColumns(next.minCol, previous.minCol - 1);
      }
      if (next.maxCol > previous.maxCol) {
        enqueueColumns(previous.maxCol + 1, next.maxCol);
      }
    }
  };

  enqueueAddedSlots(null, bounds);

  for (const { col, row } of queue) {
    projectionSlotCount += 1;

    const cell = context.anchorAt(row, col);

    if (!cell) continue;

    const next = {
      maxCol: Math.max(bounds.maxCol, cell.col + cell.colSpan - 1),
      maxRow: Math.max(bounds.maxRow, cell.row + cell.rowSpan - 1),
      minCol: Math.min(bounds.minCol, cell.col),
      minRow: Math.min(bounds.minRow, cell.row),
    };

    if (
      next.minRow !== bounds.minRow ||
      next.maxRow !== bounds.maxRow ||
      next.minCol !== bounds.minCol ||
      next.maxCol !== bounds.maxCol
    ) {
      enqueueAddedSlots(bounds, next);
      bounds = next;
    }
  }

  return bounds;
};

const getAnchorsWithinBounds = (
  context: TableContext,
  bounds: TableSelectionBounds
) => {
  if (!context.grid.hasSpans && context.grid.problems.length === 0) {
    const rowSpan = bounds.maxRow - bounds.minRow + 1;
    const colSpan = bounds.maxCol - bounds.minCol + 1;
    const anchors: TableGridAnchor[] = [];
    let complete = true;

    if (rowSpan > 0 && colSpan > 0) {
      for (let row = bounds.minRow; row <= bounds.maxRow; row += 1) {
        for (let col = bounds.minCol; col <= bounds.maxCol; col += 1) {
          projectionSlotCount += 1;

          const anchor = context.anchorAt(row, col);

          if (!anchor) {
            complete = false;
          } else {
            anchors.push(anchor);
          }
        }
      }
    }

    return { anchors, complete };
  }

  const anchors: TableGridAnchor[] = [];
  const seen = new Set<TableGridAnchor>();
  let complete = true;

  for (let row = bounds.minRow; row <= bounds.maxRow; row++) {
    for (let col = bounds.minCol; col <= bounds.maxCol; col++) {
      projectionSlotCount += 1;

      const anchor = context.anchorAt(row, col);

      if (!anchor) {
        complete = false;
      } else if (!seen.has(anchor)) {
        seen.add(anchor);
        anchors.push(anchor);
      }
    }
  }

  return { anchors, complete };
};

const createSelectionView = ({
  anchor,
  anchors,
  bounds,
  cellEntries,
  complete,
  context,
  focus,
  lazyIndex,
  resolveKey,
  root,
  selection,
  selectsCells,
  table,
  tableKey,
  tablePath,
  version,
}: Readonly<{
  anchor: TableGridAnchor;
  anchors: readonly TableGridAnchor[];
  bounds: TableSelectionBounds;
  cellEntries: ReadonlyArray<ElementEntry<TableCellElement>>;
  complete: boolean;
  context: TableContext;
  focus: TableGridAnchor;
  lazyIndex:
    | ReturnType<TableSelectionState['runtime']['snapshot']>['index']
    | null;
  resolveKey: (cell: TableCellElement, path: Path) => NodeKey;
  root?: string;
  selection: GridCellSelection | NodeSelection | Range;
  selectsCells: boolean;
  table: Element;
  tableKey: NodeKey;
  tablePath: Path;
  version: number;
}>): TableSelectionView => {
  let cachedKeys: readonly NodeKey[] | null = lazyIndex
    ? null
    : Object.freeze(cellEntries.map(([cell, path]) => resolveKey(cell, path)));
  let cachedKeySet: Set<NodeKey> | null = null;

  const getCellKeys = (): readonly NodeKey[] => {
    if (cachedKeys) return cachedKeys;
    const keys = new Array<NodeKey>(cellEntries.length);

    for (let i = 0; i < cellEntries.length; i += 1) {
      const path = cellEntries[i][1];

      keys[i] =
        lazyIndex?.keyAt(path) ??
        failInvariant('Expected node key to be defined');
    }
    cachedKeys = Object.freeze(keys);

    return cachedKeys;
  };

  return Object.freeze({
    anchor,
    anchors: Object.freeze(anchors),
    bounds: Object.freeze(bounds),
    get cellKeys() {
      return getCellKeys();
    },
    cellEntries: Object.freeze(cellEntries),
    complete,
    context,
    focus,
    grid: context.grid,
    hasCellKey: (key: NodeKey) => {
      cachedKeySet ??= new Set(getCellKeys());

      return cachedKeySet.has(key);
    },
    ...(root === undefined ? {} : { root }),
    selection,
    selectsCells,
    table,
    tableKey,
    tablePath,
    version,
  });
};

export const selectTableBounds = (
  context: TableContext,
  initialBounds: TableSelectionBounds
) => {
  const bounds = closeBoundsOverSpans(context, initialBounds);
  const { anchors, complete } = getAnchorsWithinBounds(context, bounds);

  return { anchors, bounds, complete };
};

export const readTableSelection = (
  state: TableSelectionState,
  {
    at,
    cellTypes,
    expansion = 'span-closure',
    tableType,
  }: ReadTableSelectionOptions
): TableSelectionView | null => {
  const snapshot = state.runtime.snapshot();
  const currentSelection = state.selection.value();
  const cacheable = !isTransactionState(state) && at === undefined;
  const rootKey = cacheable ? (state.view.root() ?? '') : '';
  const cached = cacheable ? selectionViewCache.get(snapshot) : undefined;

  if (
    cached &&
    cached.version === snapshot.version &&
    (cached.selection === currentSelection ||
      SelectionApi.equals(cached.selection, currentSelection)) &&
    cached.tableType === tableType &&
    cached.expansion === expansion &&
    cached.root === rootKey &&
    sameCellTypes(cached.cellTypes, cellTypes)
  ) {
    cacheHitCount += 1;

    return cached.view;
  }

  compileCount += 1;

  const isCell = (node: Node): node is TableCellElement =>
    ElementApi.isElement(node) &&
    cellTypes.some((cellType) => cellType === node.type);

  const publish = (view: TableSelectionView | null) => {
    if (cacheable) {
      selectionViewCache.set(
        snapshot,
        Object.freeze({
          cellTypes,
          expansion,
          root: rootKey,
          selection: currentSelection,
          tableType,
          version: snapshot.version,
          view,
        })
      );
    }

    return view;
  };
  const requested = at ?? currentSelection;

  if (
    SelectionApi.isMultiRange(requested) ||
    SelectionApi.isRecord(requested)
  ) {
    return publish(null);
  }

  const location =
    requested === undefined ||
    requested === null ||
    SelectionApi.isNode(requested) ||
    SelectionApi.isGrid(requested) ||
    RangeApi.isRange(requested) ||
    PointApi.isPoint(requested) ||
    PathApi.isPath(requested)
      ? requested
      : (state.ranges.get(requested) ?? state.nodes.path(requested));

  if (!location) return publish(null);

  if (SelectionApi.isGrid(location)) {
    const { root } = location;
    const tablePath = location.anchorCellPath.slice(0, -2);

    if (
      tablePath.length === 0 ||
      !PathApi.equals(tablePath, location.focusCellPath.slice(0, -2))
    ) {
      return publish(null);
    }

    const tableAt: Location =
      root === undefined ? tablePath : { offset: 0, path: tablePath, root };
    const tableEntry = state.nodes.get(tableAt, {
      match: ElementApi.isElement,
    });

    if (!tableEntry || tableEntry[0].type !== tableType) {
      return publish(null);
    }

    const [table] = tableEntry;
    const context =
      createTableContext(state, tablePath, root) ??
      failInvariant('Expected value to be defined');
    const anchor = context.anchorAtPath(location.anchorCellPath);
    const focus = context.anchorAtPath(location.focusCellPath);

    if (!anchor || !focus) return publish(null);

    const endpointBounds =
      getTableSelectionBounds([anchor, focus]) ??
      failInvariant('Expected value to be defined');
    const bounds =
      expansion === 'span-closure' && context.grid.hasSpans
        ? closeBoundsOverSpans(context, endpointBounds)
        : endpointBounds;
    const { anchors, complete } = getAnchorsWithinBounds(context, bounds);

    if (anchors.length === 0) return publish(null);

    const cellEntries = anchors.map((cell): ElementEntry<TableCellElement> => [
      cell.cell,
      tablePath.concat(cell.path),
    ]);
    const keyAt = (path: Path) =>
      state.key(root === undefined ? path : { offset: 0, path, root }) ??
      failInvariant('Expected node key to be defined');

    return publish(
      createSelectionView({
        anchor,
        anchors,
        bounds,
        cellEntries,
        complete,
        context,
        focus,
        lazyIndex:
          root === undefined && !isTransactionState(state)
            ? snapshot.index
            : null,
        resolveKey: (_cell, path) => keyAt(path),
        root,
        selection: location,
        selectsCells: true,
        table,
        tableKey: keyAt(tablePath),
        tablePath,
        version: snapshot.version,
      })
    );
  }

  if (SelectionApi.isNode(location)) {
    const { root } = location;
    const targetAt = (path: Path): Location =>
      root === undefined ? path : { offset: 0, path, root };
    const resolveTableForPath = (path: Path) => {
      const exact = state.nodes.get(targetAt(path), {
        match: ElementApi.isElement,
      });

      if (exact?.[0].type === tableType) return exact;

      return state.nodes.above({ at: targetAt(path), type: tableType });
    };
    const firstPath = location.paths[0];
    const firstTable = firstPath ? resolveTableForPath(firstPath) : undefined;

    if (!firstTable) {
      return publish(null);
    }

    const [table, tablePath] = firstTable;
    const tablePathLen = tablePath.length;

    for (let i = 1; i < location.paths.length; i += 1) {
      const path = location.paths[i];

      if (path.length < tablePathLen) return publish(null);

      let matchesPrefix = true;

      for (let depth = 0; depth < tablePathLen; depth += 1) {
        if (path[depth] !== tablePath[depth]) {
          matchesPrefix = false;
          break;
        }
      }
      if (!matchesPrefix) return publish(null);

      if (path.length > tablePathLen + 2) {
        const entry = resolveTableForPath(path);

        if (!entry || !PathApi.equals(entry[1], tablePath)) {
          return publish(null);
        }
      }
    }

    const context =
      createTableContext(state, tablePath, root) ??
      failInvariant('Expected value to be defined');
    const isSpanFree =
      !context.grid.hasSpans && context.grid.problems.length === 0;
    const totalCellCount = isSpanFree
      ? context.grid.height * context.grid.width
      : context.grid.anchors.length;
    const anchorsForPath = (path: Path): readonly TableGridAnchor[] => {
      if (path.length === tablePathLen) return context.grid.anchors;
      const relativeLen = path.length - tablePathLen;

      if (relativeLen === 1) {
        if (!isSpanFree) {
          return context.grid.anchorsByRow[path[tablePathLen]] ?? [];
        }
        const row = path[tablePathLen];
        const list: TableGridAnchor[] = [];
        for (let col = 0; col < context.grid.width; col += 1) {
          const cellAnchor = context.anchorAt(row, col);
          if (cellAnchor) list.push(cellAnchor);
        }
        return list;
      }
      const anchor = isSpanFree
        ? context.anchorAt(path[tablePathLen], path[tablePathLen + 1])
        : context.anchorAtPath(
            relativeLen === 2 ? path : path.slice(0, tablePathLen + 2)
          );

      return anchor ? [anchor] : [];
    };
    const allDirectCellPaths =
      isSpanFree &&
      location.paths.every((path) => path.length === tablePathLen + 2);
    let anchors: TableGridAnchor[];
    let selected: Set<TableGridAnchor> | null = null;

    if (allDirectCellPaths) {
      anchors = new Array<TableGridAnchor>(location.paths.length);
      for (let i = 0; i < location.paths.length; i += 1) {
        const path = location.paths[i];
        const cellAnchor = context.anchorAt(
          path[tablePathLen],
          path[tablePathLen + 1]
        );

        if (!cellAnchor) return publish(null);
        anchors[i] = cellAnchor;
      }
    } else {
      selected = new Set<TableGridAnchor>();
      for (const path of location.paths) {
        const pathAnchors = anchorsForPath(path);

        if (pathAnchors.length === 0) return publish(null);
        pathAnchors.forEach((cellAnchor) => selected?.add(cellAnchor));
      }
      anchors =
        selected.size === totalCellCount
          ? [...context.grid.anchors]
          : Array.from(selected).sort(
              (left, right) => left.order - right.order
            );
    }

    const anchorCandidates = anchorsForPath(location.anchorPath);
    const focusCandidates = anchorsForPath(location.focusPath);
    const anchor = anchorCandidates[0];
    const focus = focusCandidates.at(-1);

    if (!anchor || !focus || anchors.length === 0) return publish(null);
    const bounds =
      getTableSelectionBounds(anchors) ??
      failInvariant('Expected value to be defined');
    const complete = isSpanFree
      ? anchors.length ===
        (bounds.maxRow - bounds.minRow + 1) *
          (bounds.maxCol - bounds.minCol + 1)
      : (() => {
          const c = getAnchorsWithinBounds(context, bounds);
          return (
            c.complete &&
            c.anchors.length === anchors.length &&
            c.anchors.every((x) => selected?.has(x) ?? false)
          );
        })();
    const cellEntries = anchors.map((cell): ElementEntry<TableCellElement> => [
      cell.cell,
      tablePath.concat(cell.path),
    ]);
    const keyAt = (path: Path) =>
      state.key(root === undefined ? path : { offset: 0, path, root }) ??
      failInvariant('Expected node key to be defined');

    return publish(
      createSelectionView({
        anchor,
        anchors,
        bounds,
        cellEntries,
        complete,
        context,
        focus,
        lazyIndex:
          root === undefined && !isTransactionState(state)
            ? snapshot.index
            : null,
        resolveKey: (_cell, path) => keyAt(path),
        root,
        selection: location,
        selectsCells:
          anchors.length > 1 ||
          location.paths.every((path) => path.length <= tablePath.length + 2),
        table,
        tableKey: keyAt(tablePath),
        tablePath,
        version: snapshot.version,
      })
    );
  }

  const directTarget =
    requested !== undefined &&
    requested !== null &&
    !SelectionApi.isNode(requested) &&
    !SelectionApi.isGrid(requested) &&
    !RangeApi.isRange(requested) &&
    !PointApi.isPoint(requested)
      ? requested
      : null;
  const directElement = directTarget
    ? state.nodes.get(directTarget, { match: ElementApi.isElement })
    : null;
  const directCell: ElementEntry<TableCellElement> | null =
    directElement && isCell(directElement[0])
      ? [directElement[0], directElement[1]]
      : null;

  if (directCell && directTarget) {
    const anchorTableEntry = state.nodes.above({
      at: directTarget,
      type: tableType,
    });

    if (!anchorTableEntry) return publish(null);
    const [table, tablePath] = anchorTableEntry;
    const selection = state.ranges.get(directTarget);
    const root = selection
      ? SelectionApi.root(selection)
      : state.nodes.get(tablePath)?.[0] === table
        ? state.view.root()
        : undefined;
    const crossMainRoot = root === undefined && state.view.root() !== undefined;
    const context = crossMainRoot
      ? createDetachedTableContext(table, tablePath)
      : (createTableContext(state, tablePath, root) ??
        failInvariant('Expected value to be defined'));
    const anchor =
      context.anchorAtPath(directCell[1]) ?? context.anchorOf(directCell[0]);

    if (!anchor) return publish(null);

    const bounds =
      getTableSelectionBounds([anchor]) ??
      failInvariant('Expected value to be defined');
    const { anchors, complete } = getAnchorsWithinBounds(context, bounds);
    const cellEntries = anchors.map((cell): ElementEntry<TableCellElement> => [
      cell.cell,
      tablePath.concat(cell.path),
    ]);
    const keyAt = (node: Element, path: Path) =>
      (crossMainRoot
        ? state.key(node)
        : state.key(root === undefined ? path : { offset: 0, path, root })) ??
      failInvariant('Expected node key to be defined');
    const cellKeys = Object.freeze(
      cellEntries.map(([cell, path]) => keyAt(cell, path))
    );
    const cellKeySet = new Set(cellKeys);

    return publish(
      Object.freeze({
        anchor,
        anchors: Object.freeze(anchors),
        bounds: Object.freeze(bounds),
        cellKeys,
        cellEntries: Object.freeze(cellEntries),
        complete,
        context,
        focus: anchor,
        grid: context.grid,
        hasCellKey: (key: NodeKey) => cellKeySet.has(key),
        ...(root === undefined ? {} : { root }),
        selection:
          selection ??
          SelectionApi.nodes([directCell[1]], {
            mode: 'object',
            ...(root === undefined ? {} : { root }),
          }),
        selectsCells: anchors.length > 1,
        table,
        tableKey: keyAt(table, tablePath),
        tablePath,
        version: snapshot.version,
      })
    );
  }

  if (directElement && directTarget && directElement[0].type !== tableType) {
    const anchorTableEntry = state.nodes.above({
      at: directTarget,
      type: tableType,
    });

    if (
      anchorTableEntry &&
      directElement[1].length === anchorTableEntry[1].length + 1
    ) {
      const [table, tablePath] = anchorTableEntry;
      const rowIndex = directElement[1].at(-1);
      const selection = state.ranges.get(directTarget);
      const root = selection
        ? SelectionApi.root(selection)
        : state.nodes.get(tablePath)?.[0] === table
          ? state.view.root()
          : undefined;
      const crossMainRoot =
        root === undefined && state.view.root() !== undefined;
      const context = crossMainRoot
        ? createDetachedTableContext(table, tablePath)
        : (createTableContext(state, tablePath, root) ??
          failInvariant('Expected value to be defined'));
      const ownRowAnchors =
        rowIndex === undefined
          ? []
          : (context.grid.anchorsByRow[rowIndex] ?? []);
      const rowAnchors =
        ownRowAnchors.length > 0
          ? ownRowAnchors
          : rowIndex === undefined
            ? []
            : Array.from(
                new Set(
                  (context.grid.slots[rowIndex] ?? []).filter(
                    (candidate): candidate is TableGridAnchor => !!candidate
                  )
                )
              );

      if (rowAnchors.length === 0) return publish(null);

      const bounds =
        getTableSelectionBounds(rowAnchors) ??
        failInvariant('Expected value to be defined');
      const covered = getAnchorsWithinBounds(context, bounds);
      const anchors =
        expansion === 'span-closure' ? covered.anchors : rowAnchors;
      const complete =
        covered.complete && covered.anchors.length === anchors.length;
      const cellEntries = anchors.map(
        (cell): ElementEntry<TableCellElement> => [
          cell.cell,
          tablePath.concat(cell.path),
        ]
      );
      const keyAt = (node: Element, path: Path) =>
        (crossMainRoot
          ? state.key(node)
          : state.key(root === undefined ? path : { offset: 0, path, root })) ??
        failInvariant('Expected node key to be defined');
      const cellKeys = Object.freeze(
        cellEntries.map(([cell, path]) => keyAt(cell, path))
      );
      const cellKeySet = new Set(cellKeys);
      const anchor = anchors[0];
      const focus = anchors.at(-1) ?? anchor;

      return publish(
        Object.freeze({
          anchor,
          anchors: Object.freeze(anchors),
          bounds: Object.freeze(bounds),
          cellKeys,
          cellEntries: Object.freeze(cellEntries),
          complete,
          context,
          focus,
          grid: context.grid,
          hasCellKey: (key: NodeKey) => cellKeySet.has(key),
          ...(root === undefined ? {} : { root }),
          selection:
            selection ??
            SelectionApi.nodes([directElement[1]], {
              mode: 'object',
              ...(root === undefined ? {} : { root }),
            }),
          selectsCells: anchors.length > 1,
          table,
          tableKey: keyAt(table, tablePath),
          tablePath,
          version: snapshot.version,
        })
      );
    }
  }

  const selection = RangeApi.isRange(location)
    ? location
    : PointApi.isPoint(location)
      ? Object.freeze({ anchor: location, focus: location })
      : state.ranges.get(location);

  if (!selection || selection.anchor.root !== selection.focus.root) {
    return publish(null);
  }

  const root =
    selection.anchor.root ??
    (at === undefined
      ? SelectionApi.root(state.selection())
      : state.view.root());
  const inRoot = (point: Range['anchor']) =>
    root === undefined ? point : { ...point, root };

  const isSamePath = PathApi.equals(
    selection.anchor.path,
    selection.focus.path
  );
  const readCell = (point: Range['anchor']) =>
    state.nodes.above({
      at: inRoot(point),
      match: isCell,
    });
  const anchorEntry = readCell(selection.anchor);
  const focusEntry = isSamePath ? anchorEntry : readCell(selection.focus);

  if (!anchorEntry || !focusEntry) return publish(null);

  const readTable = (point: Range['anchor']) =>
    state.nodes.above({
      at: inRoot(point),
      type: tableType,
    });
  const anchorTableEntry = readTable(selection.anchor);
  const focusTableEntry = isSamePath
    ? anchorTableEntry
    : readTable(selection.focus);

  if (
    !anchorTableEntry ||
    !focusTableEntry ||
    (!isSamePath && !PathApi.equals(anchorTableEntry[1], focusTableEntry[1]))
  ) {
    return publish(null);
  }

  const [table, tablePath] = anchorTableEntry;
  const context =
    createTableContext(state, tablePath, root) ??
    failInvariant('Expected value to be defined');
  const anchor =
    context.anchorAtPath(anchorEntry[1]) ?? context.anchorOf(anchorEntry[0]);
  const focus = isSamePath
    ? anchor
    : (context.anchorAtPath(focusEntry[1]) ?? context.anchorOf(focusEntry[0]));

  if (!anchor || !focus) return publish(null);

  const endpointBounds =
    getTableSelectionBounds([anchor, focus]) ??
    failInvariant('Expected value to be defined');
  const bounds =
    expansion === 'span-closure'
      ? closeBoundsOverSpans(context, endpointBounds)
      : endpointBounds;
  const { anchors, complete } = getAnchorsWithinBounds(context, bounds);
  const cellEntries = anchors.map((cell): ElementEntry<TableCellElement> => [
    cell.cell,
    tablePath.concat(cell.path),
  ]);
  const keyAt = (path: Path) =>
    state.key(root === undefined ? path : { offset: 0, path, root }) ??
    failInvariant('Expected node key to be defined');

  return publish(
    createSelectionView({
      anchor,
      anchors,
      bounds,
      cellEntries,
      complete,
      context,
      focus,
      lazyIndex:
        root === undefined && !isTransactionState(state)
          ? snapshot.index
          : null,
      resolveKey: (_cell, path) => keyAt(path),
      root,
      selection,
      selectsCells: anchors.length > 1,
      table,
      tableKey: keyAt(tablePath),
      tablePath,
      version: snapshot.version,
    })
  );
};

const matchesExactAnchors = (
  expected: readonly TableGridAnchor[],
  actual: readonly TableGridAnchor[]
): boolean =>
  expected.length === actual.length &&
  expected.every((anchor, index) => actual[index] === anchor);

const tryGridSelectionForAnchors = (
  context: TableContext,
  tablePath: Path,
  anchors: readonly TableGridAnchor[],
  preferredAnchor: TableGridAnchor,
  preferredFocus: TableGridAnchor,
  root?: string
): GridCellSelection | null => {
  if (anchors.length === 0) return null;

  const tryPair = (
    first: TableGridAnchor | null | undefined,
    second: TableGridAnchor | null | undefined
  ): GridCellSelection | null => {
    if (!first || !second) return null;
    const endpointBounds = getTableSelectionBounds([first, second]);

    if (!endpointBounds) return null;
    const closed = selectTableBounds(context, endpointBounds);

    if (!matchesExactAnchors(anchors, closed.anchors)) return null;

    return SelectionApi.grid({
      anchorCellPath: tablePath.concat(first.path),
      focusCellPath: tablePath.concat(second.path),
      ...(root === undefined ? {} : { root }),
    });
  };

  const direct = tryPair(preferredAnchor, preferredFocus);

  if (direct) return direct;

  const bounds = getTableSelectionBounds(anchors);

  if (!bounds) return null;

  return (
    tryPair(
      context.anchorAt(bounds.minRow, bounds.minCol),
      context.anchorAt(bounds.maxRow, bounds.maxCol)
    ) ??
    tryPair(
      context.anchorAt(bounds.minRow, bounds.maxCol),
      context.anchorAt(bounds.maxRow, bounds.minCol)
    )
  );
};

export const createTableCellSelection = (
  context: TableContext,
  tablePath: Path,
  anchors: readonly TableGridAnchor[],
  anchorCell: TableGridAnchor,
  focusCell: TableGridAnchor,
  root?: string
): GridCellSelection | NodeSelection | null => {
  if (anchors.length === 0) return null;

  const gridSelection = tryGridSelectionForAnchors(
    context,
    tablePath,
    anchors,
    anchorCell,
    focusCell,
    root
  );

  if (gridSelection) return gridSelection;

  const paths = anchors.map((entry) => tablePath.concat(entry.path));
  const first = paths[0];

  if (!first) return null;

  return SelectionApi.nodes([first, ...paths.slice(1)], {
    anchorPath: tablePath.concat(anchorCell.path),
    focusPath: tablePath.concat(focusCell.path),
    mode: 'block',
    ...(root === undefined ? {} : { root }),
  });
};

export const createTableNodeSelection = (
  view: TableSelectionView
): GridCellSelection | NodeSelection | null =>
  view.cellEntries.length <= 1
    ? null
    : createTableCellSelection(
        view.context,
        view.tablePath,
        view.anchors,
        view.anchor,
        view.focus,
        view.root
      );

export const readTableSelectionViewMetrics = (): TableSelectionViewMetrics => ({
  cacheHitCount,
  compileCount,
  projectionSlotCount,
});

export type TableSelectionNeighborDirection =
  | 'above'
  | 'below'
  | 'left'
  | 'next'
  | 'previous'
  | 'right';

export const getTableSelectionNeighbor = (
  context: TableContext,
  anchor: TableGridAnchor,
  direction: TableSelectionNeighborDirection
): TableGridAnchor | null => {
  if (direction === 'next' || direction === 'previous') {
    const nextOrder = anchor.order + (direction === 'next' ? 1 : -1);

    if (!context.grid.hasSpans && context.grid.problems.length === 0) {
      const total = context.grid.height * context.grid.width;

      if (nextOrder < 0 || nextOrder >= total) return null;

      return context.anchorAt(
        Math.floor(nextOrder / context.grid.width),
        nextOrder % context.grid.width
      );
    }

    return context.grid.anchors[nextOrder] ?? null;
  }
  const row =
    direction === 'above'
      ? anchor.row - 1
      : direction === 'below'
        ? anchor.row + anchor.rowSpan
        : anchor.row;
  const col =
    direction === 'left'
      ? anchor.col - 1
      : direction === 'right'
        ? anchor.col + anchor.colSpan
        : anchor.col;

  return context.anchorAt(row, col);
};

export type TableSelectionEdge = 'bottom' | 'left' | 'right' | 'top';

export const getTableSelectionExpansion = (
  view: TableSelectionView,
  edge: TableSelectionEdge
): Readonly<{ anchor: TableGridAnchor; focus: TableGridAnchor }> | null => {
  const target = getTableSelectionNeighbor(
    view.context,
    view.focus,
    edge === 'top' ? 'above' : edge === 'bottom' ? 'below' : edge
  );

  return target ? Object.freeze({ anchor: view.anchor, focus: target }) : null;
};

export const isRectangularTableSelection = (view: TableSelectionView) =>
  view.complete &&
  view.anchors.reduce((a, x) => a + x.colSpan * x.rowSpan, 0) ===
    (view.bounds.maxCol - view.bounds.minCol + 1) *
      (view.bounds.maxRow - view.bounds.minRow + 1);

export const projectTableSelection = (view: TableSelectionView): Element => {
  const rows = view.table.children
    .slice(view.bounds.minRow, view.bounds.maxRow + 1)
    .map((row) => ({ children: [] as TableCellElement[], row }));

  for (const anchor of view.anchors) {
    rows[anchor.row - view.bounds.minRow]?.children.push(anchor.cell);
  }

  return {
    ...view.table,
    children: rows.map(({ children, row }) => ({ ...row, children })),
  };
};
