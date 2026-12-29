import {
  AuthoredPolicyPort,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  pointsEnd,
  pointsStart,
  selectionGet,
  type Transaction,
} from '../../core';
import {
  denseCowTablePilotBoundary,
  planColumnDelete,
  planColumnInsert,
} from './axis-plan.internal';
import { isDeletedTableRow } from './presentation.internal';
import {
  buildRowsFromSlots,
  buildTableWidthPatch,
  createEmptyCell,
  inferTableRowAndCellTypes,
  readPositiveTableWidths,
  readStoredTableWidths,
  removeTableCellInTx,
  replaceTableRowsInTx,
  TableMap,
} from './table-map';
import type { TableAxisCommandOptions } from './types';
import {
  resolveGridCellOrdinal,
  resolveTablePathForTx,
  resolveTxGridContext,
  type TableUpdateCtx,
} from './update-context';

const setTextSelection = (
  tx: Transaction,
  anchor: { readonly offset: number; readonly path: Path },
  focus: { readonly offset: number; readonly path: Path },
  root?: string
) =>
  tx.setSelection({
    anchor: { offset: anchor.offset, path: anchor.path },
    focus: { offset: focus.offset, path: focus.path },
    kind: 'text',
    ...(root ? { root } : {}),
  });

const isPathInTable = (tablePath: Path, p: Path): boolean =>
  p.length >= tablePath.length && tablePath.every((seg, i) => p[i] === seg);

const isSelectionInTable = (
  tablePath: Path,
  sel: ReturnType<Transaction['selection']>
): boolean =>
  Boolean(
    sel &&
    (sel.kind === 'grid'
      ? isPathInTable(tablePath, sel.tablePath)
      : sel.kind === 'text'
        ? isPathInTable(tablePath, sel.anchor.path) ||
          isPathInTable(tablePath, sel.focus.path)
        : sel.kind === 'node' &&
          sel.paths.some((p) => isPathInTable(tablePath, p)))
  );

function isGridSelectionStale(
  tx: Transaction,
  tablePath: Path,
  root: string | undefined,
  sel: ReturnType<Transaction['selection']>,
  remaining: TableMap
): boolean {
  if (!sel || sel.kind !== 'grid' || !isPathInTable(tablePath, sel.tablePath)) {
    return false;
  }
  const [ar, ac] = sel.anchorCell;
  const [fr, fc] = sel.focusCell;
  if (
    ar < 0 ||
    ar >= remaining.height ||
    ac < 0 ||
    ac >= remaining.width ||
    fr < 0 ||
    fr >= remaining.height ||
    fc < 0 ||
    fc >= remaining.width
  ) {
    return true;
  }
  const doc = tx.getValue();
  return Boolean(
    (sel.anchorCellPath && !getNodeAtDoc(doc, sel.anchorCellPath, root)) ||
    (sel.focusCellPath && !getNodeAtDoc(doc, sel.focusCellPath, root))
  );
}

function resolveSurvivingCellPoint(
  tx: Transaction,
  tablePath: Path,
  root: string | undefined,
  remaining: TableMap,
  targetRow: number,
  targetCol: number,
  edge: 'start' | 'end'
) {
  if (!remaining.height || !remaining.width) return null;
  let ord = remaining.ordinalAt(
    Math.max(0, Math.min(targetRow, remaining.height - 1)),
    Math.max(0, Math.min(targetCol, remaining.width - 1))
  );
  if (ord < 0) ord = remaining.cellCount > 0 ? 0 : -1;
  if (ord < 0) return null;
  const target = [
    ...tablePath,
    remaining.cellRows[ord],
    remaining.cellPhysCols[ord],
  ];
  return edge === 'end'
    ? pointsEnd(tx, target, root)
    : pointsStart(tx, target, root);
}

const mapHasHoles = (map: TableMap): boolean =>
  (map.hasSpans || map.cellCount !== map.height * map.width) &&
  map.grid.includes(-1);

function rebuildFromSlots(
  tx: Transaction,
  tablePath: Path,
  table: ElementNode,
  map: TableMap,
  nextSlots: ReadonlyArray<readonly number[]>,
  root: string | undefined,
  widths?: ReadonlyArray<number | null> | null,
  newCells?: readonly ElementNode[]
) {
  const { cellType } = inferTableRowAndCellTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0
      ? (map.cellNode(table, id) ?? createEmptyCell('', cellType))
      : (newCells?.[-id - 1] ?? createEmptyCell('', cellType))
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, widths);
}

function restoreInsertedSelection(
  tx: Transaction,
  tablePath: Path,
  root: string | undefined,
  row: number,
  col: number
) {
  const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
  const nextMap = isElementNode(updated)
    ? (denseCowTablePilotBoundary.mapOf(updated) as TableMap)
    : null;
  const point =
    nextMap && nextMap.width > 0
      ? resolveSurvivingCellPoint(
          tx,
          tablePath,
          root,
          nextMap,
          row,
          col,
          'start'
        )
      : pointsStart(tx, [...tablePath, row, col], root);
  if (point) setTextSelection(tx, point, point, root);
}

export function removeTx(
  u: TableUpdateCtx,
  options?: Path | Readonly<{ at?: ElementNode | Path }>
): boolean {
  const { tx, ed } = u;
  const atArg = Array.isArray(options)
    ? options
    : options && typeof options === 'object' && 'at' in options
      ? (options as Readonly<{ at?: ElementNode | Path }>).at
      : undefined;
  const resolved = resolveTablePathForTx(u, atArg);
  if (!resolved || !resolved.path.length) return false;
  const { path: tablePath, root } = resolved;
  const parentPath = tablePath.slice(0, -1);
  const idx = tablePath.at(-1);
  if (idx === undefined) return false;
  const prevSel = tx.selection() ?? selectionGet(ed);
  const prevSelInTable =
    prevSel === null || isSelectionInTable(tablePath, prevSel);

  const countChildren = (doc: ReturnType<Transaction['getValue']>): number => {
    if (!parentPath.length) {
      return root && root !== 'main'
        ? doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root].length
          : 0
        : doc.children.length;
    }
    const parent = getNodeAtDoc(doc, parentPath, root);
    return isElementNode(parent) ? parent.children.length : 0;
  };
  const beforeLen = countChildren(tx.getValue());
  nodesReplaceChildren(tx, [], { at: parentPath, count: 1, index: idx, root });
  if (!parentPath.length && countChildren(tx.getValue()) === 0) {
    nodesReplaceChildren(
      tx,
      [{ children: [{ text: '' }], type: 'paragraph' }],
      {
        at: [],
        count: 0,
        index: 0,
        root,
      }
    );
  }
  const afterLen = countChildren(tx.getValue());
  if (afterLen < beforeLen && (prevSelInTable || tx.selection() === null)) {
    const nextPt =
      idx < afterLen
        ? pointsStart(tx, [...parentPath, idx], root)
        : idx > 0
          ? pointsEnd(tx, [...parentPath, idx - 1], root)
          : null;
    if (nextPt) setTextSelection(tx, nextPt, nextPt, root);
  }
  return true;
}

export function deleteColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const {
    anchorOrd,
    explicitIndex,
    isMultiCell,
    map,
    rect,
    root,
    table,
    tablePath,
  } = ctxInfo;

  let c0 = 0;
  let c1 = 1;
  if (explicitIndex !== undefined) {
    if (
      !Number.isSafeInteger(explicitIndex) ||
      explicitIndex < 0 ||
      explicitIndex >= map.width
    ) {
      return false;
    }
    c0 = explicitIndex;
    c1 = explicitIndex + 1;
  } else if (isMultiCell && rect) {
    if (rect.startRow !== 0 || rect.endRow !== map.height) return false;
    c0 = rect.startCol;
    c1 = rect.endCol;
  } else if (anchorOrd >= 0) {
    c0 = map.cellCols[anchorOrd];
    c1 = c0 + map.cellColSpans[anchorOrd];
  }
  if (c0 === 0 && c1 === map.width) return removeTx(u, tablePath);

  const selection = tx.selection();
  const hadSelectionInTable = isSelectionInTable(tablePath, selection);
  const plan = planColumnDelete(map, table, c0, c1);
  const posWidths = readPositiveTableWidths(table, map.width);
  const nextWidths = posWidths
    ? posWidths.filter((_, c) => c < c0 || c >= c1)
    : null;

  if (!plan.surgical) {
    const nextSlots = Array.from({ length: map.height }, (_, r) => {
      const row: number[] = [];
      for (let c = 0; c < map.width; c += 1) {
        if (c < c0 || c >= c1) row.push(map.grid[r * map.width + c]);
      }
      return row;
    });
    rebuildFromSlots(tx, tablePath, table, map, nextSlots, root, nextWidths);
  } else {
    for (const op of plan.ops) {
      const rowPath = [...tablePath, op.row];
      if (op.kind === 'remove') {
        removeTableCellInTx(tx, rowPath, op.physCol, root);
      } else {
        nodesSet(
          tx,
          { colSpan: op.colSpan },
          { at: [...rowPath, op.physCol], root }
        );
      }
    }
    if (nextWidths) {
      nodesSet(tx, buildTableWidthPatch(table, nextWidths), {
        at: tablePath,
        root,
      });
    }
  }

  if (c1 - c0 < map.width && hadSelectionInTable) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const remaining = isElementNode(updated) ? TableMap.get(updated) : null;
    if (remaining && remaining.width > 0) {
      const nextSel = tx.selection();
      const gridBandHit = (() => {
        if (
          selection?.kind !== 'grid' ||
          !isPathInTable(tablePath, selection.tablePath)
        ) {
          return false;
        }
        const aOrd = resolveGridCellOrdinal(
          map,
          tablePath,
          selection.anchorCell,
          selection.anchorCellPath
        );
        const fOrd = resolveGridCellOrdinal(
          map,
          tablePath,
          selection.focusCell,
          selection.focusCellPath
        );
        const minCol =
          aOrd >= 0 && fOrd >= 0
            ? Math.min(map.cellCols[aOrd], map.cellCols[fOrd])
            : Math.min(selection.anchorCell[1], selection.focusCell[1]);
        const maxCol =
          aOrd >= 0 && fOrd >= 0
            ? Math.max(
                map.cellCols[aOrd] + map.cellColSpans[aOrd] - 1,
                map.cellCols[fOrd] + map.cellColSpans[fOrd] - 1
              )
            : Math.max(selection.anchorCell[1], selection.focusCell[1]);
        return minCol < c1 && maxCol >= c0;
      })();
      const keepMultiCellText =
        !ctxInfo.opts?.at &&
        explicitIndex === undefined &&
        isMultiCell &&
        selection?.kind === 'text';
      if (
        !nextSel ||
        gridBandHit ||
        isGridSelectionStale(tx, tablePath, root, nextSel, remaining) ||
        keepMultiCellText
      ) {
        const targetCol = Math.min(c0, remaining.width - 1);
        const edge = c0 >= remaining.width ? 'end' : 'start';
        if (keepMultiCellText) {
          const anchor = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            selection.anchor.path[tablePath.length] ?? 0,
            targetCol,
            edge
          );
          const focus = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            selection.focus.path[tablePath.length] ?? 0,
            targetCol,
            edge
          );
          if (anchor && focus) setTextSelection(tx, anchor, focus, root);
        } else {
          const targetRow =
            anchorOrd >= 0
              ? map.cellRows[anchorOrd]
              : selection?.kind === 'grid'
                ? selection.anchorCell[0]
                : selection?.kind === 'text'
                  ? (selection.anchor.path[tablePath.length] ?? 0)
                  : 0;
          const pt = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            targetRow,
            targetCol,
            edge
          );
          if (pt) setTextSelection(tx, pt, pt, root);
        }
      }
    }
  }
  return true;
}

export function insertColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx, config } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const { anchorOrd, explicitIndex, map, opts, root, table, tablePath } =
    ctxInfo;
  const targetCol =
    explicitIndex !== undefined
      ? explicitIndex
      : anchorOrd >= 0
        ? map.cellCols[anchorOrd] +
          (opts?.before ? 0 : map.cellColSpans[anchorOrd])
        : 0;
  if (!Number.isSafeInteger(targetCol) || targetCol < 0) return false;

  const clamped = Math.max(0, Math.min(targetCol, map.width));
  const { cellType } = inferTableRowAndCellTypes(table);
  const stored = readStoredTableWidths(table);
  let nextWidths: Array<number | null> | null = null;
  if (stored) {
    nextWidths = Array.from({ length: map.width }, (_, i) => {
      const w = stored[i];
      return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : null;
    });
    nextWidths.splice(
      clamped,
      0,
      nextWidths[Math.min(clamped, map.width - 1)] ?? null
    );
    const total = config.defaultTableWidth;
    if (total && total > 0 && nextWidths.some((w) => w !== null)) {
      const min = config.minColumnWidth ?? 48;
      const resolved = nextWidths.map((w) => w ?? total / (map.width + 1));
      const sum = resolved.reduce((a, b) => a + b, 0);
      if (sum > total) {
        nextWidths = resolved.map((w) =>
          Math.max(min, Math.floor((w * total) / sum))
        );
      }
    }
  }

  if (mapHasHoles(map)) {
    const nextSlots = Array.from({ length: map.height }, (_, r) => {
      const left =
        clamped > 0 && clamped < map.width
          ? map.grid[r * map.width + clamped - 1]
          : -1;
      const inserted =
        left >= 0 && left === map.grid[r * map.width + clamped] ? left : -1 - r;
      const row = new Array<number>(map.width + 1);
      for (let c = 0; c < clamped; c += 1) row[c] = map.grid[r * map.width + c];
      row[clamped] = inserted;
      for (let c = clamped; c < map.width; c += 1) {
        row[c + 1] = map.grid[r * map.width + c];
      }
      return row;
    });
    rebuildFromSlots(tx, tablePath, table, map, nextSlots, root, nextWidths);
  } else {
    for (const op of planColumnInsert(map, clamped)) {
      if (op.kind === 'insert') {
        nodesReplaceChildren(tx, [createEmptyCell('', cellType)], {
          at: [...tablePath, op.row],
          count: 0,
          index: op.physCol,
          root,
        });
      } else {
        nodesSet(
          tx,
          { colSpan: op.colSpan },
          { at: [...tablePath, op.row, op.physCol], root }
        );
      }
    }
    if (nextWidths) {
      nodesSet(tx, buildTableWidthPatch(table, nextWidths), {
        at: tablePath,
        root,
      });
    }
  }

  if (
    opts?.select ||
    (anchorOrd >= 0 &&
      (!tx.selection() ||
        (map.hasSpans && !opts?.at && explicitIndex === undefined)))
  ) {
    restoreInsertedSelection(
      tx,
      tablePath,
      root,
      anchorOrd >= 0 ? map.cellRows[anchorOrd] : 0,
      clamped
    );
  }
  return true;
}

export function deleteRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx, ed } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const {
    anchorOrd,
    explicitIndex,
    isMultiCell,
    map,
    rect,
    root,
    table,
    tablePath,
  } = ctxInfo;

  let r0 = 0;
  let r1 = 1;
  if (explicitIndex !== undefined) {
    if (
      !Number.isSafeInteger(explicitIndex) ||
      explicitIndex < 0 ||
      explicitIndex >= map.height
    ) {
      return false;
    }
    r0 = explicitIndex;
    r1 = explicitIndex + 1;
  } else if (isMultiCell && rect) {
    const at = ctxInfo.opts?.at;
    const textRange =
      at && typeof at === 'object' && 'anchor' in at && 'focus' in at;
    if (!textRange && (rect.startCol !== 0 || rect.endCol !== map.width)) {
      return false;
    }
    r0 = rect.startRow;
    r1 = rect.endRow;
    if (
      textRange &&
      r0 === 0 &&
      r1 === map.height &&
      table.children.some(isDeletedTableRow)
    ) {
      nodesReplaceChildren(tx, [], {
        at: tablePath,
        count: r1 - r0,
        index: r0,
        root,
      });
      return true;
    }
  } else if (anchorOrd >= 0) {
    r0 = map.cellRows[anchorOrd];
    r1 = r0 + map.cellRowSpans[anchorOrd];
  }
  if (r0 < 0 || r1 > map.height || r0 >= r1) return false;
  if (r0 === 0 && r1 === map.height) return removeTx(u, tablePath);

  const selection = tx.selection();
  const hadSelectionInTable = isSelectionInTable(tablePath, selection);
  const collapse =
    !ctxInfo.opts?.at &&
    explicitIndex === undefined &&
    isMultiCell &&
    selection?.kind === 'text';
  const suggesting =
    ed.getPort(AuthoredPolicyPort)?.getView().intent === 'propose';

  if (!suggesting || !map.hasSpans) {
    if (map.hasSpans) {
      const shifted: number[] = [];
      const nextRowOrds: number[] = [];
      for (let ord = 0; ord < map.cellCount; ord += 1) {
        const cr = map.cellRows[ord];
        const rs = map.cellRowSpans[ord];
        if (cr === r1) nextRowOrds.push(ord);
        const overlap = Math.min(cr + rs, r1) - Math.max(cr, r0);
        if (overlap <= 0 || overlap === rs) continue;
        const span = rs - overlap;
        nodesSet(
          tx,
          { rowSpan: span > 1 ? span : undefined },
          { at: [...tablePath, cr, map.cellPhysCols[ord]], root }
        );
        if (cr >= r0) shifted.push(ord);
      }
      shifted.sort((a, b) => map.cellCols[b] - map.cellCols[a]);
      let insert = nextRowOrds.length;
      for (const ord of shifted) {
        const col = map.cellCols[ord];
        while (insert > 0 && map.cellCols[nextRowOrds[insert - 1]] > col) {
          insert -= 1;
        }
        nodesMove(tx, {
          at: [...tablePath, map.cellRows[ord], map.cellPhysCols[ord]],
          to: [...tablePath, r1, insert],
          root,
        });
      }
    }
    nodesReplaceChildren(tx, [], {
      at: tablePath,
      count: r1 - r0,
      index: r0,
      root,
    });
  } else {
    const nextSlots: number[][] = [];
    for (let r = 0; r < map.height; r += 1) {
      if (r < r0 || r >= r1) {
        nextSlots.push(
          Array.from(map.grid.subarray(r * map.width, (r + 1) * map.width))
        );
      }
    }
    rebuildFromSlots(tx, tablePath, table, map, nextSlots, root);
  }

  if (hadSelectionInTable && r1 - r0 < map.height) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const remaining = isElementNode(updated) ? TableMap.get(updated) : null;
    if (remaining && remaining.width > 0) {
      const nextSel = tx.selection();
      const gridBandHit =
        selection?.kind === 'grid' &&
        isPathInTable(tablePath, selection.tablePath) &&
        Math.min(selection.anchorCell[0], selection.focusCell[0]) < r1 &&
        Math.max(selection.anchorCell[0], selection.focusCell[0]) >= r0;
      if (
        collapse ||
        !nextSel ||
        gridBandHit ||
        isGridSelectionStale(tx, tablePath, root, nextSel, remaining)
      ) {
        const pt = resolveSurvivingCellPoint(
          tx,
          tablePath,
          root,
          remaining,
          r1 === map.height ? r0 - 1 : r0,
          anchorOrd >= 0
            ? map.cellCols[anchorOrd]
            : selection?.kind === 'grid'
              ? selection.anchorCell[1]
              : 0,
          r1 === map.height ? 'end' : 'start'
        );
        if (pt) setTextSelection(tx, pt, pt, root);
      }
    }
  }
  return true;
}

export function insertRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const { anchorOrd, explicitIndex, map, opts, root, table, tablePath } =
    ctxInfo;
  const at = opts?.at;
  const rowFromAt =
    Array.isArray(at) && at.length === tablePath.length + 1
      ? at[tablePath.length]
      : undefined;
  const targetRow =
    rowFromAt !== undefined && explicitIndex === undefined
      ? rowFromAt + (opts?.before ? 0 : 1)
      : explicitIndex !== undefined
        ? explicitIndex
        : anchorOrd >= 0
          ? map.cellRows[anchorOrd] +
            (opts?.before ? 0 : map.cellRowSpans[anchorOrd])
          : 0;
  if (!Number.isSafeInteger(targetRow) || targetRow < 0) return false;

  const clamped = Math.max(0, Math.min(targetRow, map.height));
  const { cellType, rowType } = inferTableRowAndCellTypes(table);
  const isHeaderCol = (col: number): boolean => {
    if (clamped === 0) {
      const ord = map.ordinalAt(0, col);
      return ord >= 0 && map.cellNode(table, ord)?.header === true;
    }
    if (map.height <= 1) return false;
    for (let r = 0; r < map.height; r += 1) {
      const ord = map.ordinalAt(r, col);
      if (ord < 0 || map.cellNode(table, ord)?.header !== true) return false;
    }
    return true;
  };

  if (mapHasHoles(map)) {
    const newCells: ElementNode[] = [];
    const insertedRow = Array.from({ length: map.width }, (_, c) => {
      const above = clamped > 0 ? map.ordinalAt(clamped - 1, c) : -1;
      const below = clamped < map.height ? map.ordinalAt(clamped, c) : -1;
      return above >= 0 && above === below
        ? above
        : -newCells.push(createEmptyCell('', cellType, isHeaderCol(c)));
    });
    const nextSlots: number[][] = [];
    for (let r = 0; r < map.height; r += 1) {
      if (r === clamped) nextSlots.push(insertedRow);
      nextSlots.push(
        Array.from(map.grid.subarray(r * map.width, (r + 1) * map.width))
      );
    }
    if (clamped === map.height) nextSlots.push(insertedRow);
    rebuildFromSlots(
      tx,
      tablePath,
      table,
      map,
      nextSlots,
      root,
      null,
      newCells
    );
  } else {
    const crossing = new Set<number>();
    const newRowCells: ElementNode[] = [];
    for (let c = 0; c < map.width; c += 1) {
      const above = clamped > 0 ? map.ordinalAt(clamped - 1, c) : -1;
      const below = clamped < map.height ? map.ordinalAt(clamped, c) : -1;
      if (above >= 0 && above === below) crossing.add(above);
      else newRowCells.push(createEmptyCell('', cellType, isHeaderCol(c)));
    }
    for (const ord of crossing) {
      nodesSet(
        tx,
        { rowSpan: map.cellRowSpans[ord] + 1 },
        { at: [...tablePath, map.cellRows[ord], map.cellPhysCols[ord]], root }
      );
    }
    nodesInsert(tx, [{ children: newRowCells, type: rowType }], {
      at: [...tablePath, clamped],
      root,
    });
  }

  if (
    opts?.select ||
    (anchorOrd >= 0 &&
      (!tx.selection() ||
        (map.hasSpans && !opts?.at && explicitIndex === undefined)))
  ) {
    restoreInsertedSelection(tx, tablePath, root, clamped, 0);
  }
  return true;
}

/** Dimensions and header options when inserting a new table block. */
export type InsertTableInput = {
  readonly colCount?: number;
  readonly cols?: number;
  readonly columns?: number;
  readonly header?: boolean;
  readonly rowCount?: number;
  readonly rows?: number;
  readonly [key: string]: unknown;
};

/** Placement options when inserting or upserting a table block. */
export type InsertTableOptions = {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
};
