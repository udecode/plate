import { isString } from '../plugin-utils';
import { trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  clampLeafOffset,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import { findEdgeTextPoint, getNode, readPointRoot } from '../tx-operations';
import type { Transaction } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { resolveLocationPath } from './nodes';

export interface RangeResolverContext {
  readonly getEdge: (
    target: unknown,
    isEnd: boolean,
    root?: string
  ) => Point | null;
  readonly getNode: (path: Path, root?: string) => Descendant | null;
  readonly hasRoot: (name: string) => boolean;
  readonly isRootName?: (name: string) => boolean;
  readonly fallbackRoot?: (pt: Point) => string | undefined;
}

export function resolveRangeShared(
  at: unknown,
  toOrRoot: unknown,
  rootArg: string | undefined,
  ctx: RangeResolverContext
) {
  let toLoc: unknown;
  let explicitRoot = rootArg;
  if (isString(toOrRoot)) {
    const isRoot =
      rootArg === undefined &&
      (toOrRoot === 'main' ||
        ctx.hasRoot(toOrRoot) ||
        Boolean(ctx.isRootName?.(toOrRoot)));
    if (isRoot) explicitRoot = toOrRoot;
    else toLoc = toOrRoot;
  } else if (toOrRoot != null) toLoc = toOrRoot;

  const resolveEndpoint = (
    target: unknown,
    isEnd: boolean,
    r?: string
  ): Point | null => {
    if (isPointLike(target)) {
      const ptRoot = normalizeRoot(
        r ?? (target as { readonly root?: string }).root
      );
      const leaf = ctx.getNode(target.path, ptRoot);
      return isTextNode(leaf)
        ? {
            offset: clampLeafOffset(target.offset, leaf),
            path: target.path,
            ...optRoot(ptRoot),
          }
        : null;
    }
    if (isRangeLike(target)) {
      const rRoot = normalizeRoot(
        r ??
          target.root ??
          ctx.fallbackRoot?.(target.anchor) ??
          trySelectionRoot(target)
      );
      const [s, e] = orderRangePoints(target.anchor, target.focus);
      return resolveEndpoint(isEnd ? e : s, isEnd, rRoot);
    }
    return ctx.getEdge(target, isEnd, r);
  };

  const epRoot = (v: unknown) =>
    isPointLike(v)
      ? v.root
      : isRangeLike(v)
        ? (v.root ?? ctx.fallbackRoot?.(v.anchor) ?? trySelectionRoot(v))
        : undefined;

  const single = toLoc === undefined && isRangeLike(at) ? at : undefined;
  const resolvedRoot = normalizeRoot(
    explicitRoot ?? (single ? epRoot(single) : (epRoot(at) ?? epRoot(toLoc)))
  );
  const anchor = resolveEndpoint(
    single ? single.anchor : at,
    false,
    resolvedRoot
  );
  const focus = resolveEndpoint(
    single ? single.focus : (toLoc ?? at),
    true,
    resolvedRoot
  );
  return anchor && focus ? { anchor, focus, ...optRoot(resolvedRoot) } : null;
}

export const rangesGet = (
  tx: Transaction,
  at?: Path | Point | Selection | Descendant | NodeKey | string,
  toOrRoot?: Path | Point | Selection | Descendant | NodeKey | string | null,
  rootArg?: string
) => {
  const draft = getTxDraft(tx);
  return resolveRangeShared(at, toOrRoot, rootArg, {
    fallbackRoot: (pt) => readPointRoot(draft, pt),
    getEdge: (target, isEnd, r) => {
      const normR = normalizeRoot(r);
      const loc =
        target === undefined
          ? { path: [] as Path, root: normR }
          : resolveLocationPath(draft, target, normR);
      return loc ? findEdgeTextPoint(draft, loc.path, isEnd, loc.root) : null;
    },
    getNode: getNode.bind(null, draft),
    hasRoot: (name) =>
      Boolean(
        draft.curValue.roots && Object.hasOwn(draft.curValue.roots, name)
      ),
  });
};
