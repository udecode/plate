import { pathEquals, sameValue } from './clone';
import { isObj, isString } from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
import {
  childrenOf,
  isRange,
  nodeNodes,
  type NodeRoot,
  rangeIsCollapsed,
} from './tree';
import type { NodeEntry, NodeSelection, Range, RootKey } from './tree-api';
import type {
  Descendant,
  GridSelection,
  Path,
  Point,
  Selection,
} from './types';

const isSelKind =
  <K extends Selection['kind']>(kind: K) =>
  (value: unknown): value is Extract<Selection, { kind: K }> =>
    isObj(value) && value.kind === kind;

/** Returns true when `value` is a `GridSelection`. */
export const isGridSelection =
  /*#__PURE__*/
  isSelKind('grid');

/** Returns true when `value` is a `MultiRangeSelection`. */
export const isMultiRangeSelection =
  /*#__PURE__*/
  isSelKind('multi-range');

/** Returns true when `value` is a `NodeSelection`. */
export const isNodeSelection =
  /*#__PURE__*/
  isSelKind('node') as (value: unknown) => value is NodeSelection;

/** Returns true when `value` is a `RecordSelection`. */
export const isRecordSelection =
  /*#__PURE__*/
  isSelKind('record');

/** Returns true when `value` is a `TextSelection`. */
export const isTextSelection =
  /*#__PURE__*/
  isSelKind('text');

/** Returns true when `value` is a range-bearing selection (`anchor` and `focus`). */
export const isRangeSelection = (
  value: unknown
): value is Extract<
  Selection,
  { readonly anchor: Point; readonly focus: Point }
> =>
  isObj(value) &&
  isRange(value) &&
  (value.kind === 'text' || value.kind === undefined);

/** Compares two selection values for structural equality. */
export const selectionEquals = (
  left: Selection | Range | null | undefined,
  right: Selection | Range | null | undefined
): boolean => sameValue(left, right);

/** Creates a plain anchor/focus range selection from `range`. */
export const selectionText = (
  range: Range,
  options?: { readonly root?: RootKey }
): Range => ({
  anchor: range.anchor,
  focus: range.focus,
  ...(options?.root !== undefined ? { root: options.root } : {}),
});

/** Returns true when `value` is any valid Plate `Selection`. */
export function isSelection(value: unknown): value is Selection {
  if (!isObj(value)) return false;
  if (value.kind === 'node') return Array.isArray(value.paths);
  if (value.kind === 'grid') return Array.isArray(value.tablePath);
  if (value.kind === 'record') {
    return isString(value.collection) && Array.isArray(value.ids);
  }
  if (value.kind === 'multi-range') {
    return Array.isArray(value.ranges) && value.ranges.every(isRange);
  }
  return (value.kind === 'text' || value.kind === undefined) && isRange(value);
}

/** Returns true when a text or multi-range selection is collapsed. */
export const isSelectionCollapsed = (selection: Selection | null): boolean =>
  selection?.kind === 'text'
    ? rangeIsCollapsed(selection)
    : selection?.kind === 'multi-range' &&
      selection.ranges.every(rangeIsCollapsed);

/** Returns the explicit root name attached to `selection`, if any. */
export function selectionRoot(
  selection: Selection | Range | null | undefined
): string | undefined {
  return resolveSelectionRoot(selection);
}

/** Builds a validated `GridSelection` between two cell paths in the same table. */
export function selectionGrid(input: {
  readonly anchorCellPath: Path;
  readonly focusCellPath: Path;
  readonly root?: RootKey;
}): GridSelection {
  const { anchorCellPath, focusCellPath, root } = input;
  if (
    !Array.isArray(anchorCellPath) ||
    !Array.isArray(focusCellPath) ||
    anchorCellPath.length < 3 ||
    focusCellPath.length !== anchorCellPath.length ||
    !pathEquals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
  ) {
    throw new Error(
      'Grid cell selection endpoints must share one owning grid path.'
    );
  }
  return {
    anchorCell: [anchorCellPath.at(-2) ?? 0, anchorCellPath.at(-1) ?? 0],
    anchorCellPath,
    focusCell: [focusCellPath.at(-2) ?? 0, focusCellPath.at(-1) ?? 0],
    focusCellPath,
    kind: 'grid',
    ...(root !== undefined ? { root } : {}),
    tablePath: anchorCellPath.slice(0, -2),
  };
}

type SelNodeOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: string;
  readonly [key: string]: unknown;
};

/** Constructs a `NodeSelection` from node paths, or filters node entries in a root container. */
export function selectionNodes(
  paths: readonly Path[],
  options?: {
    readonly anchorPath?: Path;
    readonly focusPath?: Path;
    readonly mode?: 'block' | 'inline' | (string & {});
    readonly root?: RootKey;
  }
): NodeSelection;
export function selectionNodes(
  root: NodeRoot,
  selectionOrOptions?: Selection | Range | SelNodeOpts | null,
  options?: SelNodeOpts
): NodeEntry[];
export function selectionNodes(
  rootOrPaths: readonly Path[] | NodeRoot,
  selectionOrOptions?: any,
  options?: any
): any {
  if (
    Array.isArray(rootOrPaths) &&
    (!rootOrPaths.length || Array.isArray(rootOrPaths[0]))
  ) {
    const { anchorPath, focusPath, mode, root } = selectionOrOptions ?? {};
    return {
      kind: 'node' as const,
      ...(anchorPath !== undefined ? { anchorPath } : {}),
      ...(focusPath !== undefined ? { focusPath } : {}),
      ...(mode !== undefined ? { mode } : {}),
      paths: rootOrPaths as readonly Path[],
      ...(root !== undefined ? { root } : {}),
    } satisfies NodeSelection;
  }
  const match = (
    options ??
    (isObj(selectionOrOptions) &&
    ('match' in selectionOrOptions || 'mode' in selectionOrOptions)
      ? selectionOrOptions
      : undefined)
  )?.match as ((node: Descendant, path: Path) => boolean) | undefined;
  return [...nodeNodes(childrenOf(rootOrPaths))].filter(
    (entry) => !match || match(entry[0], entry[1])
  );
}
