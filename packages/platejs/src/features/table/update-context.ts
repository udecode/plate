import {
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  nodeGet,
  nodesGet,
  type Path,
  pathEquals,
  type Selection,
  selectionGet,
  type Transaction,
  valueGet,
} from '../../core';
import { TableMap } from './table-map';
import type {
  TableAxisCommandOptions,
  TableElement,
  TablePluginOptions,
  TableRect,
} from './types';

export function resolveTableTarget(
  editor: Editor,
  at: unknown,
  fallback?: string
) {
  if (Array.isArray(at)) return { path: at as Path, root: fallback };
  if (!at) return null;
  const target =
    typeof at === 'object' && 'id' in at && !('children' in at) ? at.id : at;
  if (typeof target !== 'string' && !isElementNode(target)) return null;
  const current = fallback ?? editor.state.root ?? 'main';
  const find = (root: string) => {
    const entry = nodesGet(editor, target, root);
    return entry
      ? {
          path: entry[1],
          root: root === 'main' && !editor.state.root ? undefined : root,
        }
      : null;
  };
  const direct = find(current);
  if (direct) return direct;
  for (const root of ['main', ...Object.keys(valueGet(editor).roots ?? {})]) {
    if (root !== current) {
      const match = find(root);
      if (match) return match;
    }
  }
  return null;
}

export function resolveTableEntryForTarget(
  editor: Editor,
  at: unknown,
  fallback?: string
): readonly [TableElement, Path, string | undefined] | null {
  const target = resolveTableTarget(editor, at, fallback);
  if (!target) return null;
  for (let depth = target.path.length; depth >= 1; depth -= 1) {
    const prefix = target.path.slice(0, depth);
    const node = nodeGet(editor, prefix, target.root);
    if (isElementNode(node) && node.type === 'table') {
      return [node as TableElement, prefix, target.root];
    }
  }
  return null;
}

export interface TableUpdateCtx {
  readonly config: TablePluginOptions;
  readonly ed: Editor;
  readonly tx: Transaction;
}

export interface TableGridCtx {
  readonly anchorOrd: number;
  readonly explicitIndex?: number;
  readonly isMultiCell: boolean;
  readonly map: TableMap;
  readonly opts?: TableAxisCommandOptions & Readonly<Record<string, unknown>>;
  readonly rect: TableRect | null;
  readonly root?: string;
  readonly table: ElementNode;
  readonly tablePath: Path;
}

export const getSelectionRoot = (u: TableUpdateCtx): string | undefined => {
  const sel = u.tx.selection() ?? selectionGet(u.ed);
  return sel && 'root' in sel && typeof sel.root === 'string'
    ? sel.root
    : undefined;
};

const selectionFirstPath = (sel: Selection | null): Path | null =>
  !sel
    ? null
    : sel.kind === 'grid'
      ? sel.tablePath
      : sel.kind === 'text'
        ? sel.anchor.path
        : sel.kind === 'node' && sel.paths.length > 0
          ? sel.paths[0]
          : null;

function findTableAncestor(
  docVal: ReturnType<Transaction['getValue']>,
  p: Path | null,
  root: string | undefined
): { cellPath: Path | null; table: TableElement; tablePath: Path } | null {
  if (!p?.length) return null;
  for (let depth = p.length; depth >= 1; depth -= 1) {
    const prefix = p.slice(0, depth);
    const node = getNodeAtDoc(docVal, prefix, root);
    if (isElementNode(node) && node.type === 'table') {
      return {
        cellPath: p.length >= depth + 2 ? p.slice(0, depth + 2) : null,
        table: node as TableElement,
        tablePath: prefix,
      };
    }
  }
  return null;
}

export function resolveGridCellOrdinal(
  map: TableMap,
  tablePath: Path,
  coord: readonly [number, number],
  cellPath?: Path | null
): number {
  if (
    cellPath &&
    cellPath.length >= tablePath.length + 2 &&
    pathEquals(cellPath.slice(0, tablePath.length), tablePath)
  ) {
    const physOrd = map.ordinalAtPhysical(
      cellPath[tablePath.length],
      cellPath[tablePath.length + 1]
    );
    if (physOrd >= 0) return physOrd;
  }
  return map.ordinalAt(coord[0], coord[1]);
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
  const sel = tx.selection() ?? selectionGet(ed);
  let root = ed.state.root ?? (sel && 'root' in sel ? sel.root : undefined);
  const docVal = tx.getValue();

  let tablePath: Path | null = Array.isArray(tablePathOrOptions)
    ? tablePathOrOptions
    : null;
  const opts =
    tablePathOrOptions &&
    !Array.isArray(tablePathOrOptions) &&
    typeof tablePathOrOptions === 'object'
      ? (tablePathOrOptions as TableAxisCommandOptions &
          Readonly<Record<string, unknown>>)
      : undefined;
  const resolvedExplicitIndex =
    typeof opts?.index === 'number' ? opts.index : explicitIndex;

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
  const atHit = findTableAncestor(docVal, target?.path ?? null, root);
  if (!tablePath && atHit) ({ tablePath } = atHit);

  let anchorCellPath = atHit?.cellPath ?? null;
  let focusCellPath = range
    ? (findTableAncestor(docVal, range.focus.path, root)?.cellPath ?? null)
    : null;
  let gridCoords: {
    anchor: readonly [number, number];
    focus: readonly [number, number];
  } | null = null;

  if (!atHit && sel) {
    if (sel.kind === 'grid') {
      tablePath ??= sel.tablePath;
      gridCoords = { anchor: sel.anchorCell, focus: sel.focusCell };
      if (sel.anchorCellPath) ({ anchorCellPath } = sel);
      if (sel.focusCellPath) ({ focusCellPath } = sel);
    } else if (sel.kind === 'text') {
      const aHit = findTableAncestor(docVal, sel.anchor.path, root);
      const fHit = findTableAncestor(docVal, sel.focus.path, root);
      tablePath ??= aHit?.tablePath ?? null;
      if (aHit && tablePath && pathEquals(aHit.tablePath, tablePath)) {
        anchorCellPath = aHit.cellPath;
      }
      if (fHit && tablePath && pathEquals(fHit.tablePath, tablePath)) {
        focusCellPath = fHit.cellPath;
      }
    } else if (sel.kind === 'node' && sel.paths.length > 0) {
      const firstHit = findTableAncestor(docVal, sel.paths[0], root);
      const lastHit = findTableAncestor(docVal, sel.paths.at(-1) ?? null, root);
      tablePath ??= firstHit?.tablePath ?? null;
      if (firstHit?.cellPath) anchorCellPath = firstHit.cellPath;
      if (lastHit?.cellPath) focusCellPath = lastHit.cellPath;
    }
  }

  tablePath ??= resolvedExplicitIndex !== undefined ? [0] : null;
  if (!tablePath) return null;
  const table = getNodeAtDoc(docVal, tablePath, root);
  if (!isElementNode(table) || table.type !== 'table') return null;
  const map = TableMap.get(table);
  if (!map.height || !map.width) return null;

  const ordAtPath = (cellPath: Path | null): number =>
    cellPath &&
    cellPath.length >= tablePath.length + 2 &&
    pathEquals(cellPath.slice(0, tablePath.length), tablePath)
      ? map.ordinalAtPhysical(
          cellPath[tablePath.length],
          cellPath[tablePath.length + 1]
        )
      : -1;

  const anchorOrd = gridCoords
    ? resolveGridCellOrdinal(map, tablePath, gridCoords.anchor, anchorCellPath)
    : ordAtPath(anchorCellPath);
  let focusOrd = gridCoords
    ? resolveGridCellOrdinal(map, tablePath, gridCoords.focus, focusCellPath)
    : ordAtPath(focusCellPath);

  if (!atHit && sel?.kind === 'node' && sel.paths.length > 1) {
    const selected = new Set(sel.paths.map(ordAtPath));
    if (selected.has(-1) || anchorOrd < 0 || focusOrd < 0) return null;
    const bounds = map.expandCellPair(anchorOrd, focusOrd);
    for (let r = bounds.startRow; r < bounds.endRow; r += 1) {
      for (let c = bounds.startCol; c < bounds.endCol; c += 1) {
        if (!selected.has(map.ordinalAt(r, c))) return null;
      }
    }
  }
  if (focusOrd < 0) focusOrd = anchorOrd;
  return {
    anchorOrd,
    ...(resolvedExplicitIndex !== undefined
      ? { explicitIndex: resolvedExplicitIndex }
      : {}),
    isMultiCell: anchorOrd >= 0 && focusOrd >= 0 && anchorOrd !== focusOrd,
    map,
    ...(opts ? { opts } : {}),
    rect:
      anchorOrd >= 0 && focusOrd >= 0
        ? map.expandCellPair(anchorOrd, focusOrd)
        : null,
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
  const candidatePath =
    at !== undefined
      ? (resolveTableTarget(ed, at, root)?.path ?? null)
      : selectionFirstPath(tx.selection() ?? selectionGet(ed));
  const hit = findTableAncestor(tx.getValue(), candidatePath, root);
  return hit
    ? { path: hit.tablePath, ...(root ? { root } : {}), table: hit.table }
    : null;
}
