import {
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Transaction,
} from '../../core';
import { resolveBorderTargetScope } from './borders';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
  type TableSlotCell,
  type TableSlotGrid,
  type TableSlotRect,
} from './grid-layout.internal';
import { resolveTableTarget } from './queries-cell';
import { isCellElement } from './table-map';
import type {
  TableAxisCommandOptions,
  TableElement,
  TablePluginOptions,
} from './types';

export interface TableUpdateCtx {
  readonly config: TablePluginOptions;
  readonly ed: Editor;
  readonly tx: Transaction;
}

interface TableGridCtx {
  readonly anchorCell: TableSlotCell | null;
  readonly explicitIndex?: number;
  readonly grid: TableSlotGrid;
  readonly isMultiCell: boolean;
  readonly opts?: TableAxisCommandOptions & Readonly<Record<string, unknown>>;
  readonly rect: TableSlotRect | null;
  readonly root?: string;
  readonly table: ElementNode;
  readonly tablePath: Path;
}

export function resolvePathOrNode(
  ed: Editor,
  at: unknown,
  root?: string
): Path | null {
  if (Array.isArray(at)) return at as Path;
  if (at && typeof at === 'object') {
    const found = ed.read.nodes.find({
      match: (node) => node === at,
      root,
    });
    if (found) return found[1];
  }
  return null;
}

export function getSelectionRoot(u: TableUpdateCtx): string | undefined {
  const sel = u.tx.selection() ?? u.ed.read.selection();
  return sel && 'root' in sel && typeof sel.root === 'string'
    ? sel.root
    : undefined;
}

export function resolveTxGridContext(
  u: TableUpdateCtx,
  tablePathOrOptions?:
    | Path
    | TableAxisCommandOptions
    | Readonly<Record<string, unknown>>,
  explicitIndex?: number
): TableGridCtx | null {
  const { tx, ed } = u;
  const sel = tx.selection() ?? ed.read.selection();
  let root =
    ed.read.view.root() ?? (sel && 'root' in sel ? sel.root : undefined);
  const docVal = tx.getValue();

  let tablePath: Path | null = null;
  let opts:
    | (TableAxisCommandOptions & Readonly<Record<string, unknown>>)
    | undefined;
  let resolvedExplicitIndex = explicitIndex;

  if (Array.isArray(tablePathOrOptions)) {
    tablePath = tablePathOrOptions;
  } else if (tablePathOrOptions && typeof tablePathOrOptions === 'object') {
    opts = tablePathOrOptions as TableAxisCommandOptions &
      Readonly<Record<string, unknown>>;
    if (typeof opts.index === 'number') {
      resolvedExplicitIndex = opts.index;
    }
  }

  const findTableAncestor = (
    p: Path | null
  ): { cellPath: Path | null; tablePath: Path } | null => {
    if (!p || p.length === 0) return null;
    for (let depth = p.length; depth >= 1; depth -= 1) {
      const prefix = p.slice(0, depth);
      const node = getNodeAtDoc(docVal, prefix, root);
      if (node && isElementNode(node) && node.type === 'table') {
        return {
          cellPath: p.length >= depth + 2 ? p.slice(0, depth + 2) : null,
          tablePath: prefix,
        };
      }
    }
    return null;
  };

  const range =
    opts?.at &&
    typeof opts.at === 'object' &&
    'anchor' in opts.at &&
    'focus' in opts.at
      ? (opts.at as { anchor: { path: Path }; focus: { path: Path } })
      : null;
  const target = resolveTableTarget(ed, range?.anchor.path ?? opts?.at, root);
  if (opts?.at !== undefined && !target) return null;
  if (target) ({ root } = target);
  const atPath = target?.path ?? null;
  const atHit = findTableAncestor(atPath);
  if (!tablePath && atHit) {
    ({ tablePath } = atHit);
  }

  let anchorCellPath: Path | null = atHit?.cellPath ?? null;
  let focusCellPath: Path | null = range
    ? (findTableAncestor(range.focus.path)?.cellPath ?? null)
    : null;
  let gridCoords: {
    anchor: readonly [number, number];
    focus: readonly [number, number];
  } | null = null;

  if (!atHit && sel) {
    if (sel.kind === 'grid') {
      if (!tablePath) ({ tablePath } = sel);
      gridCoords = { anchor: sel.anchorCell, focus: sel.focusCell };
    } else if (sel.kind === 'text') {
      const aHit = findTableAncestor(sel.anchor.path);
      const fHit = findTableAncestor(sel.focus.path);
      if (!tablePath && aHit) ({ tablePath } = aHit);
      const resolvedTablePath = tablePath;
      if (
        aHit &&
        resolvedTablePath &&
        aHit.tablePath.length === resolvedTablePath.length &&
        aHit.tablePath.every((v, i) => v === resolvedTablePath[i])
      ) {
        anchorCellPath = aHit.cellPath;
      }
      if (
        fHit &&
        resolvedTablePath &&
        fHit.tablePath.length === resolvedTablePath.length &&
        fHit.tablePath.every((v, i) => v === resolvedTablePath[i])
      ) {
        focusCellPath = fHit.cellPath;
      }
    } else if (sel.kind === 'node' && sel.paths.length > 0) {
      const firstHit = findTableAncestor(sel.paths[0]);
      const lastHit = findTableAncestor(sel.paths.at(-1) ?? null);
      if (!tablePath && firstHit) ({ tablePath } = firstHit);
      if (firstHit?.cellPath) anchorCellPath = firstHit.cellPath;
      if (lastHit?.cellPath) focusCellPath = lastHit.cellPath;
    }
  }

  if (!tablePath && resolvedExplicitIndex !== undefined) {
    tablePath = [0];
  }
  if (!tablePath) return null;
  const finalTablePath = tablePath;

  const table = getNodeAtDoc(docVal, finalTablePath, root);
  if (!table || !isElementNode(table) || table.type !== 'table') {
    return null;
  }
  const grid = buildTableSlotGrid(table);
  if (!grid) return null;

  const cellAtPhysical = (cellPath: Path | null): TableSlotCell | null => {
    if (!cellPath || cellPath.length < finalTablePath.length + 2) {
      return null;
    }
    const r = cellPath[finalTablePath.length];
    const c = cellPath[finalTablePath.length + 1];
    return grid.byPhysical.get(`${r}:${c}`) ?? null;
  };

  let anchorCell = cellAtPhysical(anchorCellPath);
  let focusCell = cellAtPhysical(focusCellPath);

  if (gridCoords) {
    const aId = grid.slots[gridCoords.anchor[0]]?.[gridCoords.anchor[1]];
    const fId = grid.slots[gridCoords.focus[0]]?.[gridCoords.focus[1]];
    if (aId !== undefined && aId >= 0) {
      anchorCell = grid.cells[aId] ?? anchorCell;
    }
    if (fId !== undefined && fId >= 0) {
      focusCell = grid.cells[fId] ?? focusCell;
    }
  }

  if (!atHit && sel?.kind === 'node' && sel.paths.length > 1) {
    const selected = new Set(sel.paths.map((path) => cellAtPhysical(path)?.id));
    if (selected.has(undefined) || !anchorCell || !focusCell) return null;
    const bounds = expandUncrossedTableRect(grid, anchorCell, focusCell);
    for (let r = bounds.r0; r < bounds.r1; r++) {
      for (let c = bounds.c0; c < bounds.c1; c++) {
        if (!selected.has(grid.slots[r][c])) return null;
      }
    }
  }
  if (!focusCell) focusCell = anchorCell;
  const rect =
    anchorCell && focusCell
      ? expandUncrossedTableRect(grid, anchorCell, focusCell)
      : null;
  const isMultiCell = Boolean(
    anchorCell && focusCell && anchorCell.id !== focusCell.id
  );

  return {
    anchorCell,
    ...(resolvedExplicitIndex !== undefined
      ? { explicitIndex: resolvedExplicitIndex }
      : {}),
    grid,
    isMultiCell,
    ...(opts ? { opts } : {}),
    rect,
    ...(root ? { root } : {}),
    table,
    tablePath,
  };
}

export function resolveTablePathForTx(
  u: TableUpdateCtx,
  at?: unknown
): Readonly<{ path: Path; root?: string; table: TableElement }> | null {
  const { tx, ed } = u;
  const root = getSelectionRoot(u);
  let candidatePath =
    at !== undefined ? (resolveTableTarget(ed, at, root)?.path ?? null) : null;
  if (!candidatePath) {
    const sel = tx.selection() ?? ed.read.selection();
    if (sel?.kind === 'grid') {
      candidatePath = sel.tablePath;
    } else if (sel?.kind === 'text') {
      candidatePath = sel.anchor.path;
    } else if (sel?.kind === 'node' && sel.paths.length > 0) {
      candidatePath = sel.paths[0];
    }
  }
  if (!candidatePath || candidatePath.length === 0) return null;
  const docVal = tx.getValue();
  for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
    const prefix = candidatePath.slice(0, depth);
    const node = getNodeAtDoc(docVal, prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return {
        path: prefix,
        ...(root ? { root } : {}),
        table: node as TableElement,
      };
    }
  }
  return null;
}

export function resolveCellStyleTargets(
  u: TableUpdateCtx,
  at?: unknown
): Readonly<{
  cells: ReadonlyArray<Readonly<{ cell: ElementNode; path: Path }>>;
  root?: string;
}> | null {
  const { tx, ed } = u;
  if (Array.isArray(at)) {
    const root = ed.read.view.root() ?? getSelectionRoot(u);
    const value = tx.getValue();
    for (let depth = at.length; depth >= 3; depth -= 1) {
      const path = at.slice(0, depth);
      const cell = getNodeAtDoc(value, path, root);
      if (isCellElement(cell)) return { cells: [{ cell, path }], root };
    }
  }
  return resolveBorderTargetScope(ed, at, tx.selection());
}
