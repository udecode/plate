import { getNodeAt } from '../clone';
import {
  collectBlocks,
  extractFilterNodeTypes,
  findAncestor,
  findEdgeTextPointIn,
  queryBounds,
  walkNodeEntries,
  withTextSelectionAt,
} from '../node-query';
import { isNumber, isObj, isString } from '../plugin-utils';
import {
  getTxScope,
  RAW_ROOT_PATH,
  rawChild,
  rawParentAndIndex,
  resolveScopePath,
  resolveScopeRoot,
  type TxScopeResolver,
} from '../scope-coords';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import {
  clampLeafOffset,
  INVALID_ROOT,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import { getRawNode, getTxDraft } from '../tx-internal';
import {
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  matchingTextSelection,
  readPointRoot,
  resolveTxTarget,
} from '../tx-operations';
import { getSelectionRoot } from '../tx-selection';
import type { Transaction, TxNodeQueryOptions } from '../tx-types';
import { optRoot, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { findNodeAcrossRoots, resolveLocationPath } from './resolve';

export type NodesMatchOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly root?: string;
  readonly type?: unknown;
};

export type NodesBlockOpts = {
  readonly at?: any;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
  readonly type?: unknown;
};

const projectedNode = (scope: TxScopeResolver, p: Path, r?: string) =>
  getNodeAt(scope.getViewChildren(r), p);

const projectedTarget = (
  scope: TxScopeResolver,
  target: PointTarget | undefined,
  root?: string
) => {
  const nr = scope.resolveRoot(root);
  if (target === undefined || Array.isArray(target)) {
    return { path: (target ?? []) as Path, ...optRoot(nr) };
  }
  const hit = scope.findViewEntry(target, nr, true);
  return hit ? { path: hit[1], ...optRoot(hit[2]) } : null;
};

export const nodesAbove = (tx: Transaction, opts?: NodesMatchOpts) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const rawAt = opts?.at;
    const viewSel = scope.getViewSelection();
    const at: Path = Array.isArray(rawAt)
      ? rawAt
      : isRangeLike(rawAt)
        ? rawAt.anchor.path
        : isPointLike(rawAt)
          ? rawAt.path
          : rawAt === undefined && viewSel?.kind === 'text'
            ? viewSel.anchor.path
            : [];
    return findAncestor(
      (p, r) => projectedNode(scope, p, r),
      at,
      scope.resolveRoot(opts?.root),
      extractFilterNodeTypes(opts?.type),
      opts?.match,
      at.length
    );
  }
  const rawAt = opts?.at;
  const optRootArg = scope ? scope.resolveRoot(opts?.root) : opts?.root;
  const targetRoot = resolveTxTarget(draft, optRootArg, rawAt);
  if (targetRoot === INVALID_ROOT) return undefined;
  const at: Path = Array.isArray(rawAt)
    ? rawAt
    : isRangeLike(rawAt)
      ? rawAt.anchor.path
      : isPointLike(rawAt)
        ? rawAt.path
        : rawAt === undefined
          ? (matchingTextSelection(draft, optRootArg, targetRoot)?.anchor
              .path ?? [])
          : [];
  return findAncestor(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    at,
    targetRoot,
    extractFilterNodeTypes(opts?.type),
    opts?.match
  );
};

export const nodesBlock = (tx: Transaction, opts?: NodesBlockOpts) =>
  nodesBlocks(tx, { mode: opts?.mode ?? 'lowest', ...opts })[0];

export const nodesBlocks = (tx: Transaction, opts?: NodesBlockOpts) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const curSel = scope.getViewSelection();
    return collectBlocks({
      at: opts?.at === undefined ? curSel : opts.at,
      getNode: (p, r) => projectedNode(scope, p, r),
      getRootChildren: (r) => scope.getViewChildren(r),
      match: opts?.match,
      mode: opts?.mode,
      root: scope.resolveRoot(
        opts?.root ?? explicitRootOf(opts?.at) ?? explicitRootOf(curSel)
      ),
      schema: draft.activeSchema,
      types: extractFilterNodeTypes(opts?.type),
    });
  }
  const sel = scope ? scope.getViewSelection() : draft.curSel;
  const baseRoot =
    opts?.root ?? explicitRootOf(opts?.at) ?? getSelectionRoot(draft, sel);
  return collectBlocks({
    at: opts?.at === undefined ? sel : opts.at,
    getNode: (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    getRootChildren: getRootChildren.bind(null, draft),
    match: opts?.match,
    mode: opts?.mode,
    root: scope ? scope.resolveRoot(baseRoot) : normalizeRoot(baseRoot),
    schema: draft.activeSchema,
    types: extractFilterNodeTypes(opts?.type),
  });
};

export const nodesById = (tx: Transaction, id: string, root?: string) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const r = scope.resolveRoot(root);
    for (const [node, path] of nodesBlocks(tx, { at: [], root: r })) {
      if (node.id === id) {
        return {
          key: draft.params.getNodeKey ? draft.params.getNodeKey(node) : id,
          node,
          path,
          ...optRoot(r),
        };
      }
    }
    return undefined;
  }
  const normRoot = resolveScopeRoot(tx, root);
  const hit = findNodeAcrossRoots(
    draft,
    (n) => isElementNode(n) && n.id === id,
    normRoot,
    true
  );
  return hit
    ? {
        key: draft.params.getNodeKey ? draft.params.getNodeKey(hit.node) : id,
        node: hit.node as ElementNode,
        path: hit.path,
        ...optRoot(normRoot),
      }
    : undefined;
};

export const nodesEntries = function* nodesEntries(
  tx: Transaction,
  opts?: NodesMatchOpts & { readonly reverse?: boolean }
) {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  const rawAt = opts?.at;
  let scopePath: Path | null = null;
  let bounds: readonly [Path, Path] | null = null;
  let root = scope ? scope.resolveRoot(opts?.root) : opts?.root;

  if (scope?.isProjected) {
    if (Array.isArray(rawAt)) {
      scopePath = rawAt.length ? (rawAt as Path) : null;
    } else if (isString(rawAt) || isNumber(rawAt)) {
      const hit = scope.findViewEntry(rawAt, root, false);
      if (!hit) return;
      scopePath = hit[1].length ? hit[1] : null;
      root = hit[2];
    } else if (isObj(rawAt)) {
      root ??= explicitRootOf(rawAt);
      bounds = queryBounds(rawAt);
    }
    const kids = scope.getViewChildren(root);
    const it = walkNodeEntries(
      (p) => getNodeAt(kids, p),
      kids.length,
      (i) => kids[i],
      {
        bounds,
        match: opts?.match,
        scopePath,
        types: extractFilterNodeTypes(opts?.type),
      }
    );
    if (opts?.reverse) yield* [...it].reverse();
    else yield* it;
    return;
  }

  if (Array.isArray(rawAt)) {
    scopePath = rawAt.length ? (rawAt as Path) : null;
  } else if (isString(rawAt) || isNumber(rawAt)) {
    const loc = resolveLocationPath(draft, rawAt, root);
    if (!loc) return;
    scopePath = loc.path.length ? loc.path : null;
    ({ root } = loc);
  } else if (isObj(rawAt)) {
    root ??= explicitRootOf(rawAt);
    bounds = queryBounds(rawAt);
  }
  const kids = getRootChildren(draft, root);
  const it = walkNodeEntries(
    (p) => getNodeAtDoc(draft.curValue, p, normalizeRoot(root)),
    kids.length,
    (i) => kids[i],
    {
      bounds,
      match: opts?.match,
      scopePath,
      types: extractFilterNodeTypes(opts?.type),
    }
  );
  if (opts?.reverse) yield* [...it].reverse();
  else yield* it;
};

export const nodesFind = (tx: Transaction, opts?: NodesMatchOpts) => {
  const scope = getTxScope(tx);
  const sel = scope ? scope.getViewSelection() : getTxDraft(tx).curSel;
  return nodesEntries(
    tx,
    withTextSelectionAt(opts, sel, normalizeRoot as any, true)
  ).next().value;
};

export const nodesGet = (
  tx: Transaction,
  at?: Path | Selection | NodeKey | Descendant | string,
  opts?: string | Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  const rawRoot = isString(opts) ? opts : explicitRootOf(opts);
  const r = scope ? scope.resolveRoot(rawRoot) : normalizeRoot(rawRoot);
  if (scope?.isProjected) {
    if (Array.isArray(at)) {
      const n = projectedNode(scope, at, r);
      return n ? ([n, at] as const) : undefined;
    }
    const hit =
      at === undefined ? undefined : scope.findViewEntry(at, r, false);
    return hit ? ([hit[0], hit[1]] as const) : undefined;
  }
  if (Array.isArray(at)) {
    const found = getRawNode(draft, resolveScopePath(tx, at, 'node', r), r);
    return found ? ([found, at] as const) : undefined;
  }
  const loc = resolveLocationPath(draft, at, r);
  const found = loc && getNode(draft, loc.path, loc.root);
  return found && loc ? ([found, loc.path] as const) : undefined;
};

export const nodesSome = (tx: Transaction, opts?: TxNodeQueryOptions) => {
  const scope = getTxScope(tx);
  const sel = scope ? scope.getViewSelection() : getTxDraft(tx).curSel;
  return !nodesEntries(
    tx,
    opts ? withTextSelectionAt(opts, sel, normalizeRoot as any) : opts
  ).next().done;
};

export const nodesToArray = (tx: Transaction, opts?: TxNodeQueryOptions) => [
  ...nodesEntries(tx, opts),
];

export interface RangeResolverContext {
  readonly fallbackRoot?: (pt: Point) => string | undefined;
  readonly getEdge: (
    target: unknown,
    isEnd: boolean,
    root?: string
  ) => Point | null;
  readonly getNode: (path: Path, root?: string) => Descendant | null;
  readonly hasRoot: (name: string) => boolean;
  readonly isRootName?: (name: string) => boolean;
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
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const viewDoc = scope.getViewDoc();
    return resolveRangeShared(at, toOrRoot, rootArg ?? scope.defaultRoot, {
      fallbackRoot: (pt) => pt.root,
      getEdge: (target, isEnd, r) => {
        const res = projectedTarget(
          scope,
          target as PointTarget | undefined,
          r
        );
        return res
          ? findEdgeTextPointIn(
              (p, rr) => projectedNode(scope, p, rr),
              (rr) => scope.getViewChildren(rr),
              res.path,
              isEnd,
              res.root
            )
          : null;
      },
      getNode: (p, r) => projectedNode(scope, p, r),
      hasRoot: (name) =>
        Boolean(viewDoc.roots && Object.hasOwn(viewDoc.roots, name)),
    });
  }
  const effRoot =
    rootArg !== undefined
      ? scope
        ? scope.resolveRoot(rootArg)
        : rootArg
      : scope?.defaultRoot;
  return resolveRangeShared(at, toOrRoot, effRoot, {
    fallbackRoot: (pt) => readPointRoot(draft, pt),
    getEdge: (target, isEnd, r) => {
      const normR = normalizeRoot(r);
      const loc =
        target === undefined
          ? { path: RAW_ROOT_PATH, root: normR }
          : resolveLocationPath(draft, target, normR);
      return loc ? findEdgeTextPoint(draft, loc.path, isEnd, loc.root) : null;
    },
    getNode: (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    hasRoot: (name) =>
      Boolean(
        draft.curValue.roots && Object.hasOwn(draft.curValue.roots, name)
      ),
  });
};

type PointTarget = Path | Descendant | NodeKey | string;

const siblingPoint = (
  tx: Transaction,
  before: boolean,
  target: PointTarget,
  root?: string
): Point | null => {
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const res = projectedTarget(scope, target, root);
    if (!res?.path.length) return null;
    const [parent, index] = parentAndIndex(res.path);
    if (before && !index) return null;
    const path = [...parent, index + (before ? -1 : 1)];
    const node = projectedNode(scope, path, res.root);
    return isTextNode(node)
      ? { offset: before ? node.text.length : 0, path, ...optRoot(res.root) }
      : before
        ? findEdgeTextPointIn(
            (p, r) => projectedNode(scope, p, r),
            (r) => scope.getViewChildren(r),
            path,
            true,
            res.root
          )
        : null;
  }
  const draft = getTxDraft(tx);
  const effRoot = resolveScopeRoot(tx, root);
  const loc = resolveLocationPath(draft, target, effRoot);
  if (!loc?.path.length) return null;
  const normRoot = normalizeRoot(loc.root ?? effRoot);
  const [parent, index] = rawParentAndIndex(loc.path);
  if (before && !index) return null;
  const path = rawChild(parent, index + (before ? -1 : 1));
  const node = getNode(draft, path, normRoot);
  return isTextNode(node)
    ? { offset: before ? node.text.length : 0, path, ...optRoot(normRoot) }
    : before
      ? findEdgeTextPoint(draft, path, true, normRoot)
      : null;
};

const edgePoint = (
  tx: Transaction,
  isLast: boolean,
  target?: PointTarget,
  root?: string
): Point | null => {
  const scope = getTxScope(tx);
  if (scope?.isProjected) {
    const res = projectedTarget(scope, target, root);
    return res
      ? findEdgeTextPointIn(
          (p, r) => projectedNode(scope, p, r),
          (r) => scope.getViewChildren(r),
          res.path,
          isLast,
          res.root
        )
      : null;
  }
  const draft = getTxDraft(tx);
  const effRoot = resolveScopeRoot(tx, root);
  const loc =
    target === undefined
      ? { path: RAW_ROOT_PATH, root: effRoot }
      : resolveLocationPath(draft, target, effRoot);
  return loc
    ? findEdgeTextPoint(draft, loc.path, isLast, loc.root ?? effRoot)
    : null;
};

export const pointsAfter = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(tx, false, t, r);
export const pointsBefore = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(tx, true, t, r);
export const pointsEnd = (tx: Transaction, t?: PointTarget, r?: string) =>
  edgePoint(tx, true, t, r);
export const pointsStart = (tx: Transaction, t?: PointTarget, r?: string) =>
  edgePoint(tx, false, t, r);

export { findNodeAcrossRoots } from './resolve';
