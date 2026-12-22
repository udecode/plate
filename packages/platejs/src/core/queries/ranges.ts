import { isString } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import { trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import {
  clampLeafOffset,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { findNodeEntryWithRoot, nodeGet, resolveEdgePoint } from './nodes';

/** Normalized text range returned by `rangesGet`. */
export interface QueryRange {
  readonly anchor: Point & { readonly root?: string };
  readonly focus: Point & { readonly root?: string };
  readonly root?: string;
}

/** Any location accepted by `rangesGet`, `pointsBefore`, and `pointsAfter`. */
export type QueryLocation =
  | Path
  | Point
  | QueryRange
  | Selection
  | Descendant
  | NodeKey
  | string;

const epRoot = (v: unknown) =>
  isPointLike(v)
    ? v.root
    : isRangeLike(v)
      ? (v.root ?? trySelectionRoot(v))
      : undefined;

/** Resolves a path, point, range, selection, or two endpoints into a normalized `{ anchor, focus, root? }` range. */
export function rangesGet(
  reader: Reader,
  anchorOrAt?: QueryLocation | null,
  focusOrRoot?: QueryLocation | null,
  rootArg?: string
): QueryRange | null {
  const state = readStateOf(reader);
  if (state.destroyed || anchorOrAt === null) return null;
  const startAt: QueryLocation = anchorOrAt === undefined ? [] : anchorOrAt;
  const roots = state.doc.roots ?? {};
  let toLoc: unknown;
  let explicitRoot = rootArg;
  if (isString(focusOrRoot)) {
    if (
      rootArg === undefined &&
      (focusOrRoot === 'main' ||
        Object.hasOwn(roots, focusOrRoot) ||
        !findNodeEntryWithRoot(reader, focusOrRoot, rootArg))
    ) {
      explicitRoot = focusOrRoot;
    } else toLoc = focusOrRoot;
  } else if (focusOrRoot != null) toLoc = focusOrRoot;

  const resolveEndpoint = (
    target: unknown,
    isEnd: boolean,
    r?: string
  ): Point | null => {
    if (isPointLike(target)) {
      const rawPtRoot = r ?? (target as { readonly root?: string }).root;
      const leaf = nodeGet(reader, target.path, rawPtRoot);
      const outPtRoot =
        rawPtRoot === 'main' ? 'main' : normalizeRoot(rawPtRoot ?? state.root);
      return isTextNode(leaf)
        ? {
            offset: clampLeafOffset(target.offset, leaf),
            path: target.path,
            ...optRoot(outPtRoot),
          }
        : null;
    }
    if (isRangeLike(target)) {
      const rawRRoot = r ?? epRoot(target);
      const [s, e] = orderRangePoints(target.anchor, target.focus);
      return resolveEndpoint(isEnd ? e : s, isEnd, rawRRoot);
    }
    return resolveEdgePoint(
      reader,
      isEnd,
      target as Path | Descendant | NodeKey | string | undefined,
      r
    );
  };

  const single =
    toLoc === undefined && isRangeLike(startAt) ? startAt : undefined;
  const queryRootArg =
    explicitRoot ??
    (single ? epRoot(single) : (epRoot(startAt) ?? epRoot(toLoc)));
  const anchor = resolveEndpoint(
    single ? single.anchor : startAt,
    false,
    queryRootArg
  );
  const focus = resolveEndpoint(
    single ? single.focus : (toLoc ?? startAt),
    true,
    queryRootArg
  );
  if (!anchor || !focus) return null;
  const outRoot =
    queryRootArg === 'main'
      ? 'main'
      : normalizeRoot(
          queryRootArg ?? epRoot(anchor) ?? epRoot(focus) ?? state.root
        );
  return { anchor, focus, ...optRoot(outRoot) };
}
