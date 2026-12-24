import {
  comparePoints,
  pathCompare,
  pathStartsWith,
  sameValue,
} from '../clone';
import { extractLeafMarks } from '../kernel-read';
import { findFirstRangeLeaf } from '../node-query';
import { isFunction } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import {
  gridPaths,
  rectanglePaths,
  selectedCells,
  validPaths,
} from '../selected-cells';
import { explicitRootOf, resolveSelectionRoot } from '../selection-root';
import { isPointLike, isRangeLike, orderRangePoints } from '../tx-delete';
import {
  type Descendant,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { edgePointAtPath, nodeGet, nodesEntries } from './nodes';

/** Returns the active selection visible to `reader` (already projected/clamped in views). */
export function selectionGet(reader: Reader):
  | (Selection & {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    })
  | null {
  const state = readStateOf(reader);
  const sel = state.destroyed ? null : state.selection;
  return sel &&
    (state.root === undefined ||
      (resolveSelectionRoot(sel) ?? 'main') === state.root)
    ? (sel as Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    : null;
}

/** Returns the `{ anchor, focus }` pair when `reader` holds a text selection, else `null`. */
export const selectionRange = (
  reader: Reader
): { readonly anchor: Point; readonly focus: Point } | null => {
  const sel = selectionGet(reader);
  return sel?.kind === 'text' ? { anchor: sel.anchor, focus: sel.focus } : null;
};

/** Returns the list of `[node, path]` entries selected by a node or grid selection. */
export function selectionNodeEntries(
  reader: Reader,
  opts?: Record<string, unknown>
): Array<readonly [Descendant, Path]> {
  const sel = selectionGet(reader);
  if (sel?.kind !== 'node' && sel?.kind !== 'grid') return [];
  const root = explicitRootOf(opts) ?? explicitRootOf(sel);
  const match = isFunction(opts?.match)
    ? (opts.match as (node: Descendant, path: Path) => boolean)
    : undefined;
  return (sel.kind === 'grid' ? gridPaths(sel) : sel.paths).flatMap((p) => {
    const n = nodeGet(reader, p, root);
    return n && (!match || match(n, p)) ? ([[n, p]] as const) : [];
  });
}

/** Returns all text ranges covered by the current selection (one per cell for grid selections). */
export function selectionRanges(
  reader: Reader
): ReadonlyArray<{ readonly anchor: Point; readonly focus: Point }> {
  const sel = selectionGet(reader);
  if (sel?.kind === 'grid') {
    return selectionNodeEntries(reader).flatMap(([, p]) => {
      const anchor = edgePointAtPath(reader, false, p, sel.root);
      const focus = anchor && edgePointAtPath(reader, true, p, sel.root);
      return anchor && focus ? [{ anchor, focus }] : [];
    });
  }
  const r = selectionRange(reader);
  return r ? [r] : [];
}

/** Returns true when `reader` has no expanded text selection. */
export const selectionIsCollapsed = (reader: Reader): boolean => {
  const sel = selectionGet(reader);
  return sel?.kind !== 'text' || comparePoints(sel.anchor, sel.focus) === 0;
};

/** Returns true when `reader` has an expanded text selection. */
export const selectionIsExpanded = (reader: Reader): boolean =>
  !selectionIsCollapsed(reader);

/** Returns true when `reader` has a non-null visible selection (or when `sel` points to existing nodes). */
export const selectionIsValid = (
  reader: Reader,
  sel?: Selection | null
): boolean => {
  if (sel === undefined) return selectionGet(reader) !== null;
  if (sel?.kind !== 'text') return Boolean(sel);
  return (
    isTextNode(nodeGet(reader, sel.anchor.path, sel.root)) &&
    isTextNode(nodeGet(reader, sel.focus.path, sel.root))
  );
};

/** Returns the node selection mode (`'block'` / `'inline'`) when in node selection, else `null`. */
export const selectionNodeMode = (reader: Reader): string | null => {
  const sel = selectionGet(reader);
  return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
};

/** Returns grid selection metadata with resolved `cellPaths`, or `null`. */
export function selectionGridCells(reader: Reader, target?: Selection | null) {
  const sel = target !== undefined ? target : selectionGet(reader);
  if (sel?.kind !== 'grid') return null;
  const paths = 'paths' in sel ? sel.paths : undefined;
  return {
    ...sel,
    cellPaths:
      Array.isArray(paths) && paths.length
        ? validPaths(paths)
        : rectanglePaths(sel),
  };
}

function orderedEndpoints(reader: Reader): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = selectionGet(reader);
  if (sel?.kind !== 'text') return null;
  const [start, end] = orderRangePoints(sel.anchor, sel.focus);
  return { end, root: sel.root, start };
}

/** Returns true when the text selection spans multiple top-level blocks. */
export const selectionIsAcrossBlocks = (reader: Reader): boolean => {
  const ep = orderedEndpoints(reader);
  return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
};

/** Returns true when the start of the text selection is at the start of its enclosing top-level block. */
export const selectionIsAtBlockStart = (reader: Reader): boolean => {
  const ep = orderedEndpoints(reader);
  const start =
    ep &&
    ep.start.path.length > 1 &&
    edgePointAtPath(reader, false, ep.start.path.slice(0, 1), ep.root);
  return Boolean(start && comparePoints(ep.start, start) === 0);
};

/** Returns true when the end of the text selection is at the end of its enclosing top-level block. */
export const selectionIsAtBlockEnd = (reader: Reader): boolean => {
  const ep = orderedEndpoints(reader);
  const end =
    ep &&
    ep.end.path.length > 1 &&
    edgePointAtPath(reader, true, ep.end.path.slice(0, 1), ep.root);
  return Boolean(end && comparePoints(ep.end, end) === 0);
};

function matchSelectionTarget(
  reader: Reader,
  target: unknown,
  intersect: boolean
): boolean {
  const ep = orderedEndpoints(reader);
  if (!ep) return false;
  if (Array.isArray(target)) {
    return (
      (intersect &&
        (pathStartsWith(ep.start.path, target) ||
          pathStartsWith(ep.end.path, target))) ||
      (pathCompare(ep.start.path, target) <= 0 &&
        pathCompare(target, ep.end.path) <= 0)
    );
  }
  if (isRangeLike(target)) {
    const [s, e] = orderRangePoints(target.anchor, target.focus);
    return (
      comparePoints(ep.start, intersect ? e : s) <= 0 &&
      comparePoints(intersect ? s : e, ep.end) <= 0
    );
  }
  return (
    isPointLike(target) &&
    comparePoints(ep.start, target) <= 0 &&
    comparePoints(target, ep.end) <= 0
  );
}

/** Returns true when the active text selection fully contains `target`. */
export const selectionContains = (reader: Reader, target: unknown): boolean =>
  matchSelectionTarget(reader, target, false);

/** Returns true when the active text selection intersects `target`. */
export const selectionIntersects = (reader: Reader, target: unknown): boolean =>
  matchSelectionTarget(reader, target, true);

/** Returns the active leaf marks at `reader`'s selection (or storedMarks when set). */
export function marksGet(
  reader: Reader
): Readonly<Record<string, unknown>> | null {
  const state = readStateOf(reader);
  if (state.destroyed) return null;
  const sel = selectionGet(reader);
  const cells = selectedCells(sel, (p, r) => nodeGet(reader, p, r));
  if (cells) {
    let shared: Record<string, unknown> | undefined;
    for (const at of cells.paths) {
      for (const [leaf] of nodesEntries(reader, {
        at,
        match: isTextNode,
        root: cells.root,
      })) {
        if (!shared) shared = extractLeafMarks(leaf) ?? {};
        else {
          for (const k of Object.keys(shared)) {
            if (!sameValue(leaf[k], shared[k])) delete shared[k];
          }
        }
        if (!Object.keys(shared).length) return shared;
      }
    }
    return shared ?? {};
  }
  if (state.root !== undefined && state.selection && !sel) return null;
  if (state.storedMarks !== null) return state.storedMarks;
  if (sel?.kind !== 'text') return null;
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  if (cmp !== 0) {
    const [start, end] = orderRangePoints(sel.anchor, sel.focus);
    return extractLeafMarks(
      findFirstRangeLeaf(
        nodesEntries(reader, { at: sel, root: sel.root }),
        start,
        end
      ) ?? nodeGet(reader, start.path, sel.root)
    );
  }
  return extractLeafMarks(nodeGet(reader, sel.anchor.path, sel.root));
}
