import {
  cloneValue,
  pathCompare,
  pathIsAncestor,
  pathStartsWith,
} from '../clone';
import {
  collectBlocks,
  extractFilterNodeTypes,
  findAncestor,
  intersectsRange,
  queryBounds,
} from '../node-query';
import { isObj, isNumber, isString } from '../plugin-utils';
import { isInline } from '../repair';
import { selectedCells } from '../selected-cells';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  commonPathLength,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import {
  collectExclusiveChildRoots,
  getNode,
  getRootChildren,
  childrenAt,
  resolveTxTarget,
  matchingTextSelection,
  findEdgeTextPoint,
  cloneInsertedNodes,
  pushRootStep,
  canInsertNodesAt,
  insertNodes,
  removeNodes,
  splitLeaf,
  moveNode,
} from '../tx-operations';
import type {
  TxPathOpts,
  TxNodeQueryOptions,
  TxNodesHelper,
  Transaction,
  TxDraft,
} from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  readRootSafe,
  optRoot,
  parentAndIndex,
  isUnknownPreserveSchema,
} from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
  isElementNode,
  isTextNode,
} from '../types';
import { beginSuggestion, insertInlineAtPoint, deletion } from './delete';
import {
  mergeAdjacentEqualMarkLeaves,
  markLeafRange,
  trackLeafParent,
} from './marks';
import { pointsStart } from './points';
import {
  getSelectionRoot,
  setSelection,
  setCollapsedSelection,
  selectEdge,
} from './selection';
import { nodesEqual } from './value';

export const findNodeAcrossRoots = (
  draft: TxDraft,
  predicate: (
    node: Descendant,
    path: Path,
    root: string | undefined
  ) => boolean,
  explicitRoot?: string,
  mainOnly = false
): {
  readonly node: Descendant;
  readonly path: Path;
  readonly root?: string;
} | null => {
  const searchTree = (
    nodes: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ): {
    readonly node: Descendant;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (predicate(n, p, root)) {
        return { node: n, path: p, ...optRoot(root) };
      }
      if (isElementNode(n)) {
        const found = searchTree(n.children, p, root);
        if (found) return found;
      }
    }
    return null;
  };
  if (explicitRoot !== undefined) {
    const list = readRootSafe(draft.curValue.roots, explicitRoot);
    return list ? searchTree(list, [], explicitRoot) : null;
  }
  const inMain = searchTree(draft.curValue.children, [], undefined);
  if (inMain || mainOnly) return inMain;
  if (draft.curValue.roots) {
    for (const rootName of Object.keys(draft.curValue.roots)) {
      if (!Object.hasOwn(draft.curValue.roots, rootName)) continue;
      const list = draft.curValue.roots[rootName];
      if (!list) continue;
      const found = searchTree(list, [], rootName);
      if (found) return found;
    }
  }
  return null;
};

export const resolveLocationPath = (
  draft: TxDraft,
  at: unknown,
  explicitRoot?: string
): { readonly path: Path; readonly root?: string } | null => {
  if (Array.isArray(at)) {
    return {
      path: at as Path,
      ...optRoot(explicitRoot),
    };
  }
  if (isString(at) || isNumber(at)) {
    const keyStr = String(at);
    return findNodeAcrossRoots(
      draft,
      (n) =>
        (draft.params.getNodeKey !== undefined &&
          String(draft.params.getNodeKey(n)) === keyStr) ||
        (isElementNode(n) && n.id === keyStr),
      explicitRoot
    );
  }
  if (at && typeof at === 'object') {
    if ('id' in at && isString(at.id) && !('children' in at)) {
      return resolveLocationPath(draft, at.id, explicitRoot);
    }
    if ('path' in at && Array.isArray((at as { path?: unknown }).path)) {
      const pt = at as { readonly path: Path; readonly root?: string };
      const r = explicitRoot ?? pt.root;
      return { path: pt.path, ...optRoot(r) };
    }
    if ('anchor' in at && (at as { anchor?: { path?: unknown } }).anchor) {
      const sel = at as {
        readonly anchor: { readonly path: Path };
        readonly root?: string;
      };
      const r = explicitRoot ?? sel.root;
      return {
        path: sel.anchor.path,
        ...optRoot(r),
      };
    }
    if ('children' in at || 'text' in at) {
      return findNodeAcrossRoots(draft, (n) => n === at, explicitRoot);
    }
  }
  return null;
};

export const selectBlockStart = (draft: TxDraft, path: Path, root?: string) =>
  setCollapsedSelection(
    draft,
    pointsStart(draft.txHandle, path, root) ?? {
      offset: 0,
      path: [...path, 0],
    },
    root
  );

export const resolveActiveTextPoint = (
  draft: TxDraft,
  at?: Path | Point | Selection | null,
  root?: string,
  hasExplicitRoot = false
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null => {
  const normRoot = normalizeRoot(root);
  const optR = hasExplicitRoot ? (normRoot ?? 'main') : undefined;
  if (isRangeLike(at) || isPointLike(at)) {
    const r = resolveTxTarget(draft, optR, at);
    if (r === INVALID_ROOT) return null;
    const pt = isRangeLike(at) ? at.anchor : at;
    return { offset: pt.offset, path: pt.path, root: r };
  }
  const sel =
    !Array.isArray(at) && matchingTextSelection(draft, optR, normRoot);
  if (sel) {
    const [start] = orderRangePoints(sel.anchor, sel.focus);
    return {
      offset: start.offset,
      path: start.path,
      root: hasExplicitRoot ? normRoot : normalizeRoot(sel.root),
    };
  }
  const lastPt = findEdgeTextPoint(
    draft,
    Array.isArray(at) ? at : [],
    true,
    normRoot
  );
  return lastPt
    ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
    : null;
};

export const enclosingBlock = (
  draft: TxDraft,
  path: Path,
  root?: string
): Path => {
  for (let len = path.length - 1; len > 1; len -= 1) {
    const prefix = path.slice(0, len);
    const ancestor = getNode(draft, prefix, root);
    if (
      isElementNode(ancestor) &&
      !draft.activeSchema.isInline(ancestor.type)
    ) {
      return prefix;
    }
  }
  return path.slice(0, 1);
};

const matchingAncestor = (
  draft: TxDraft,
  path: Path,
  root: string | undefined,
  match: (node: Descendant, path: Path) => boolean
) => {
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const at = path.slice(0, len);
    const target = getNode(draft, at, root);
    if (target && match(target, at)) return { at, target, targetRoot: root };
  }
  return null;
};

export const nodeSelectionAt = (draft: TxDraft, at: unknown) => {
  if (at === undefined && draft.curSel?.kind === 'node') return draft.curSel;
  if (
    isObj(at) &&
    !Array.isArray(at) &&
    at.kind === 'node' &&
    Array.isArray(at.paths)
  ) {
    return at as { readonly paths: readonly Path[]; readonly root?: string };
  }
  return null;
};

const resolveNodeTarget = (draft: TxDraft, at: unknown, root?: string) => {
  const loc = resolveLocationPath(draft, at ?? draft.curSel, root);
  if (
    loc &&
    at === undefined &&
    loc.path.length > 1 &&
    isTextNode(getNode(draft, loc.path, loc.root))
  ) {
    return { path: loc.path.slice(0, -1), root: loc.root };
  }
  return loc;
};

export const removeSelectedPaths = (
  draft: TxDraft,
  paths: readonly Path[],
  root?: string
) => {
  for (let i = paths.length - 1; i >= 0; i -= 1) {
    const [parent, index] = parentAndIndex(paths[i]);
    draft.txHandle.removeNodes(parent, index, 1, root);
  }
};

const resolveWrapTarget = (
  draft: TxDraft,
  opts?: {
    readonly at?: Path;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }
) => {
  const targetRoot = resolveTxTarget(draft, opts?.root, opts?.at);
  if (targetRoot === INVALID_ROOT) return null;
  if (opts?.at) {
    if (opts.at.length === 0) return null;
    const target = getNode(draft, opts.at, targetRoot);
    return target ? { at: opts.at, target, targetRoot } : null;
  }
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  if (!sel || sel.anchor.path.length === 0) return null;
  if (opts?.match) {
    return matchingAncestor(draft, sel.anchor.path, targetRoot, opts.match);
  }
  const at = sel.anchor.path.slice(0, 1);
  const target = getNode(draft, at, targetRoot);
  return target ? { at, target, targetRoot } : null;
};

const remapTextSelectionIfCleared = (
  draft: TxDraft,
  prevSel: Selection | null,
  targetRoot: string | undefined,
  matches: (path: Path) => boolean,
  remapPath: (path: Path) => Path
): void => {
  if (
    draft.curSel !== null ||
    prevSel?.kind !== 'text' ||
    normalizeRoot(prevSel.root) !== targetRoot ||
    !matches(prevSel.anchor.path) ||
    !matches(prevSel.focus.path)
  ) {
    return;
  }
  setSelection(draft, {
    anchor: {
      offset: prevSel.anchor.offset,
      path: remapPath(prevSel.anchor.path),
    },
    focus: {
      offset: prevSel.focus.offset,
      path: remapPath(prevSel.focus.path),
    },
    kind: 'text',
    ...optRoot(targetRoot),
  });
};

const replaceWrapNode = (
  draft: TxDraft,
  opts:
    | (TxPathOpts & {
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly replace?: boolean;
        readonly split?: boolean;
      })
    | undefined,
  buildNext: (target: Descendant, at: Path) => readonly Descendant[] | null,
  matchSel: (at: Path, p: Path) => boolean,
  remapSel: (at: Path, parentPath: Path, idx: number, p: Path) => Path
): boolean => {
  const hit = resolveWrapTarget(draft, opts);
  if (!hit) return false;
  const { at, target, targetRoot } = hit;
  const replacement = buildNext(target, at);
  if (
    at.length === 1 &&
    (!targetRoot || targetRoot === 'main') &&
    draft.activeSchema.rootConstraint?.prefix[at[0]]
  ) {
    const slot = draft.activeSchema.rootConstraint.prefix[at[0]];
    if (
      replacement?.length !== 1 ||
      !isElementNode(replacement[0]) ||
      replacement[0].type !== slot.type
    ) {
      return false;
    }
  }
  if (replacement === null) return false;
  const prevSel = draft.curSel;
  const [parentPath, idx] = parentAndIndex(at);
  if (
    replacement.length > 0 &&
    !canInsertNodesAt(draft, parentPath, replacement, targetRoot)
  ) {
    return false;
  }
  removeNodes(draft, parentPath, idx, 1, targetRoot);
  if (replacement.length > 0) {
    insertNodes(draft, parentPath, idx, replacement, targetRoot);
  }
  remapTextSelectionIfCleared(
    draft,
    prevSel,
    targetRoot,
    (p) => matchSel(at, p),
    (p) => remapSel(at, parentPath, idx, p)
  );
  return true;
};

export const nodesAbove = (
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly type?: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const match = opts?.match;
  const targetTypes = extractFilterNodeTypes(opts?.type);
  const rawAt = opts?.at;
  const targetRoot = resolveTxTarget(draft, opts?.root, rawAt);
  if (targetRoot === INVALID_ROOT) return undefined;
  const at: Path = Array.isArray(rawAt)
    ? rawAt
    : isRangeLike(rawAt)
      ? rawAt.anchor.path
      : isPointLike(rawAt)
        ? rawAt.path
        : rawAt === undefined
          ? (matchingTextSelection(draft, opts?.root, targetRoot)?.anchor
              .path ?? [])
          : [];
  return findAncestor(
    getNode.bind(null, draft),
    at,
    targetRoot,
    targetTypes,
    match
  );
};

export const nodesBlock = (
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly type?: unknown;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
  }
) => nodesBlocks(tx, { mode: opts?.mode ?? 'lowest', ...opts })[0];

export const nodesBlocks = (
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly type?: unknown;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  return collectBlocks({
    at: opts?.at === undefined ? draft.curSel : opts.at,
    getNode: getNode.bind(null, draft),
    getRootChildren: getRootChildren.bind(null, draft),
    match: opts?.match,
    mode: opts?.mode,
    root: normalizeRoot(
      opts?.root ??
        explicitRootOf(opts?.at) ??
        getSelectionRoot(draft, draft.curSel)
    ),
    schema: draft.activeSchema,
  });
};

export const nodesById = (tx: Transaction, id: string, root?: string) => {
  const draft = getTxDraft(tx);
  const normRoot = normalizeRoot(root);
  for (const [node, path] of nodesEntries(tx, { root: normRoot })) {
    if (isElementNode(node) && node.id === id) {
      return {
        key: draft.params.getNodeKey ? draft.params.getNodeKey(node) : id,
        node,
        path,
        ...optRoot(normRoot),
      };
    }
  }
  return undefined;
};

export const nodesEntries = function* nodesEntries(
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly type?: unknown;
  }
) {
  const draft = getTxDraft(tx);
  const match = opts?.match;
  const targetTypes = extractFilterNodeTypes(opts?.type);
  const rawAt = opts?.at;
  let scopePath: Path | null = null;
  let bounds: readonly [Path, Path] | null = null;
  let effectiveRoot = opts?.root;
  if (Array.isArray(rawAt)) {
    scopePath = rawAt.length > 0 ? (rawAt as Path) : null;
  } else if (isString(rawAt) || isNumber(rawAt)) {
    const loc = resolveLocationPath(draft, rawAt, effectiveRoot);
    if (!loc) return;
    scopePath = loc.path.length > 0 ? loc.path : null;
    effectiveRoot = loc.root;
  } else if (rawAt && typeof rawAt === 'object') {
    if (effectiveRoot === undefined) {
      effectiveRoot = explicitRootOf(rawAt);
    }
    bounds = queryBounds(rawAt);
  }
  const rangeStart = bounds?.[0];
  const rangeEnd = bounds?.[1];
  function* walk(
    nodes: readonly Descendant[],
    prefix: Path
  ): IterableIterator<readonly [Descendant, Path]> {
    const depth = prefix.length;
    let minI = 0;
    let maxI = nodes.length - 1;
    if (scopePath !== null && depth < scopePath.length) {
      const targetIdx = scopePath[depth];
      if (targetIdx < 0 || targetIdx >= nodes.length) return;
      minI = targetIdx;
      maxI = targetIdx;
    } else if (rangeStart && rangeEnd) {
      if (pathIsAncestor(prefix, rangeStart)) {
        minI = Math.max(0, rangeStart[depth]);
      }
      if (pathIsAncestor(prefix, rangeEnd)) {
        maxI = Math.min(nodes.length - 1, rangeEnd[depth]);
      }
    }
    for (let i = minI; i <= maxI; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      const inScope = scopePath
        ? pathStartsWith(p, scopePath)
        : intersectsRange(p, bounds);
      const matchesType =
        !targetTypes || (isElementNode(n) && targetTypes.has(n.type));
      if (inScope && matchesType && (!match || match(n, p))) {
        yield [n, p] as const;
      }
      if (isElementNode(n)) {
        if (
          rangeEnd &&
          p.length >= rangeEnd.length &&
          pathCompare(p, rangeEnd) >= 0
        ) {
          continue;
        }
        yield* walk(n.children, p);
      }
    }
  }
  yield* walk(getRootChildren(draft, effectiveRoot), []);
};

export const nodesFind = (
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts =
    opts?.at === undefined &&
    draft.curSel?.kind === 'text' &&
    (opts?.root === undefined ||
      normalizeRoot(opts.root) === normalizeRoot(draft.curSel.root))
      ? { ...opts, at: draft.curSel }
      : opts;
  const iter = nodesEntries(tx, effectiveOpts)[Symbol.iterator]();
  const first = iter.next();
  return first.done ? undefined : first.value;
};

export const nodesGet = (
  tx: Transaction,
  at?: Path | Selection | import('../types').NodeKey | Descendant | string,
  opts?: string | Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const root = isString(opts) ? opts : explicitRootOf(opts);
  const loc = resolveLocationPath(draft, at, normalizeRoot(root));
  if (!loc) return undefined;
  const found = getNode(draft, loc.path, loc.root);
  return found ? ([found, loc.path] as const) : undefined;
};

export const nodesInsert = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly at?: any;
    readonly root?: string;
    readonly select?: boolean;
  }
) => {
  const draft = getTxDraft(tx);
  const list = Array.isArray(nodes) ? nodes : [nodes];
  const targetRoot = resolveTxTarget(draft, opts?.root, opts?.at);
  if (targetRoot === INVALID_ROOT) return;
  const isPointInput = isPointLike(opts?.at);
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  const isImplicitTextSel = opts?.at === undefined && sel !== null;
  const loc =
    opts?.at !== undefined
      ? resolveLocationPath(draft, opts.at, targetRoot)
      : sel !== null
        ? { path: sel.anchor.path, root: targetRoot }
        : {
            path: [getRootChildren(draft, targetRoot).length],
            root: targetRoot,
          };
  if (!loc || loc.path.length === 0 || !list.length) return;
  const insertAt = (parent: Path, index: number) => {
    tx.insertNodes(parent, index, list, loc.root);
    if (opts?.select) {
      selectEdge(draft, [...parent, index + list.length - 1], loc.root);
    }
  };
  const insertingBlock = list.some(
    (n) => isElementNode(n) && !draft.activeSchema.isInline(n.type)
  );
  if (
    (isPointInput || isImplicitTextSel) &&
    insertingBlock &&
    loc.path.length >= 2
  ) {
    let at: Path = loc.path;
    let hoisted = false;
    const schema = draft.activeSchema;
    while (at.length > 1) {
      const parentPath = at.slice(0, -1);
      const parent = getNode(draft, parentPath, loc.root);
      if (!isElementNode(parent)) break;
      if (
        !parent.children.some(isTextNode) &&
        schema.isBlockContent(parent.type) &&
        !list.some(
          (n) =>
            isElementNode(n) && !schema.allowsElementType(parent.type, n.type)
        )
      ) {
        break;
      }
      at = parentPath;
      hoisted = true;
    }
    const [parentPath, blockIdx] = parentAndIndex(at);
    const ptOffset = isPointInput
      ? ((opts?.at as { readonly offset?: number } | undefined)?.offset ?? 0)
      : sel?.kind === 'text'
        ? sel.anchor.offset
        : 0;
    if (
      isPointInput &&
      at.length === loc.path.length - 1 &&
      isTextNode(getNode(draft, loc.path, loc.root)) &&
      canInsertNodesAt(draft, parentPath, list, loc.root)
    ) {
      tx.splitNode(loc.path, ptOffset, undefined, loc.root);
      insertAt(parentPath, blockIdx + 1);
      return;
    }
    const insertIdx =
      hoisted && ptOffset === 0 ? blockIdx : blockIdx + (hoisted ? 1 : 0);
    insertAt(parentPath, insertIdx);
    return;
  }
  if (
    (isImplicitTextSel || isPointInput) &&
    !insertingBlock &&
    list.some(isInline.bind(null, draft))
  ) {
    const start = isPointInput
      ? {
          offset:
            (opts?.at as { readonly offset?: number } | undefined)?.offset ?? 0,
          path: loc.path,
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        }
      : sel
        ? orderRangePoints(sel.anchor, sel.focus)[0]
        : null;
    if (
      !start ||
      !canInsertNodesAt(draft, start.path.slice(0, -1), list, targetRoot)
    ) {
      return;
    }
    const proposing = beginSuggestion(draft);
    let pt: Point = start;
    if (isImplicitTextSel && sel && isRangeExpanded(sel.anchor, sel.focus)) {
      if (proposing) {
        tx.slice.delete({ at: sel });
        const collapsed = tx.selection();
        if (collapsed?.kind !== 'text') return;
        pt = collapsed.anchor;
      } else {
        const collapsed = deletion(draft).deleteExpandedTextRange(
          sel.anchor,
          sel.focus,
          targetRoot
        );
        if (!collapsed) return;
        pt = collapsed;
      }
    }
    insertInlineAtPoint(draft, pt, list, targetRoot, opts ?? {});
    return;
  }
  const [parentPath, index] = parentAndIndex(loc.path);
  insertAt(parentPath, index);
};

export const nodesMerge = (
  tx: Transaction,
  opts?: { readonly at?: Path; readonly root?: string }
) => {
  const draft = getTxDraft(tx);
  const targetRoot = resolveTxTarget(draft, opts?.root, opts?.at);
  if (targetRoot === INVALID_ROOT) return;
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  const at =
    opts?.at ?? (sel !== null ? sel.anchor.path.slice(0, 1) : undefined);
  if (!at || at.length === 0 || (at.at(-1) ?? 0) === 0) return;
  tx.joinNodes(at, targetRoot);
};

export const nodesMove = (
  tx: Transaction,
  opts?: {
    readonly at?: Path;
    readonly fromRoot?: string;
    readonly root?: string;
    readonly to?: Path;
    readonly toRoot?: string;
  }
) => {
  const draft = getTxDraft(tx);
  if (!opts?.at || !opts?.to) return;
  const fromRoot = normalizeRoot(opts.fromRoot ?? opts.root);
  const toRoot = normalizeRoot(opts.toRoot ?? opts.root);
  if (!getNode(draft, opts.at, fromRoot)) return;
  if (toRoot !== undefined && !readRootSafe(draft.curValue.roots, toRoot)) {
    return;
  }
  if (fromRoot === toRoot && pathStartsWith(opts.to, opts.at)) {
    return;
  }
  let adjustedTo = opts.to;
  if (
    fromRoot === toRoot &&
    opts.at.length > 0 &&
    opts.to.length > opts.at.length
  ) {
    const [fromParent, fromIdx] = parentAndIndex(opts.at);
    if (
      pathStartsWith(opts.to, fromParent) &&
      fromIdx < opts.to[fromParent.length]
    ) {
      const copy = [...opts.to];
      copy[fromParent.length] -= 1;
      adjustedTo = copy;
    }
  }
  moveNode(draft, opts.at, adjustedTo, fromRoot, toRoot);
};

export const nodesRemove = (
  tx: Transaction,
  opts?: { readonly at?: any; readonly root?: string }
) => {
  const draft = getTxDraft(tx);
  const removeSinglePath = (path: Path, targetRoot?: string) => {
    if (path.length === 0 || !getNode(draft, path, targetRoot)) return;
    const [parentPath, idx] = parentAndIndex(path);
    const prevSel = draft.curSel;
    const hadSelectionInParent =
      parentPath.length > 0 &&
      prevSel?.kind === 'text' &&
      normalizeRoot(prevSel.root) === normalizeRoot(targetRoot) &&
      (pathIsAncestor(parentPath, prevSel.anchor.path) ||
        pathIsAncestor(parentPath, prevSel.focus.path));
    tx.removeNodes(parentPath, idx, 1, targetRoot);
    if (parentPath.length > 0) {
      mergeAdjacentEqualMarkLeaves(draft, parentPath, targetRoot);
    } else if (getRootChildren(draft, targetRoot).length === 0) {
      const fallbackBlock = draft.activeSchema.createDefaultChild('root');
      if (isElementNode(fallbackBlock)) {
        tx.insertNodes([], 0, [fallbackBlock], targetRoot);
        const startPt = findEdgeTextPoint(draft, [0], false, targetRoot) ?? {
          offset: 0,
          path: [0, 0],
        };
        setCollapsedSelection(draft, startPt, targetRoot);
      }
    }
    if (hadSelectionInParent) {
      (draft.pendingEmptyRepairForceSel ??= new Set()).add(
        `${normalizeRoot(targetRoot) ?? ''}:${parentPath.join(',')}`
      );
    }
  };
  const rawAt = opts?.at;
  const nodeSel = nodeSelectionAt(draft, rawAt);
  if (nodeSel) {
    const targetRoot = normalizeRoot(nodeSel.root ?? opts?.root);
    const deduped = dedupeNodeSelectionPaths(nodeSel.paths);
    for (let i = deduped.length - 1; i >= 0; i -= 1) {
      removeSinglePath(deduped[i], targetRoot);
    }
    return;
  }
  if (rawAt === undefined && draft.curSel?.kind === 'text') {
    const targetRoot = normalizeRoot(draft.curSel.root ?? opts?.root);
    const selectedBlocks = nodesBlocks(tx, {
      at: draft.curSel,
      mode: 'lowest',
      ...optRoot(targetRoot),
    });
    if (selectedBlocks.length > 0) {
      for (let i = selectedBlocks.length - 1; i >= 0; i -= 1) {
        removeSinglePath(selectedBlocks[i][1], targetRoot);
      }
      return;
    }
  }
  const loc = resolveNodeTarget(draft, rawAt, normalizeRoot(opts?.root));
  if (loc?.path.length) removeSinglePath(loc.path, loc.root);
};

export const nodesReplace = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly at?: any;
    readonly root?: string;
    readonly foldIntoInsert?: boolean;
  }
) => {
  const draft = getTxDraft(tx);
  const loc = resolveLocationPath(draft, opts?.at, normalizeRoot(opts?.root));
  if (!loc || loc.path.length === 0) return;
  const list = Array.isArray(nodes) ? nodes : [nodes];
  const [parentPath, idx] = parentAndIndex(loc.path);
  const removed = getNode(draft, loc.path, loc.root);
  if (
    removed &&
    draft.params.ids &&
    !draft.params.isSuggesting?.() &&
    canInsertNodesAt(draft, parentPath, list, loc.root) &&
    !isUnknownPreserveSchema(draft.activeSchema)
  ) {
    pushRootStep(
      draft,
      {
        kind: 'spliceChildren',
        index: idx,
        insert: cloneInsertedNodes(draft, list),
        removed: [removed],
        path: parentPath,
      },
      loc.root
    );
    if (opts?.foldIntoInsert && list.length === 1) {
      // Omit transient clipboard data from both the forward and inverse history.
      const replacement = draft.recordedSteps.at(-1);
      let i = draft.recordedSteps.length - 2;
      while (i >= 0 && draft.recordedSteps[i].kind === 'setSelection') i -= 1;
      const prior = draft.recordedSteps[i];
      if (
        prior?.kind === 'spliceChildren' &&
        replacement?.kind === 'spliceChildren' &&
        prior.root === replacement.root &&
        pathCompare(prior.path, parentPath) === 0 &&
        nodesEqual(prior.insert[idx - prior.index], removed)
      ) {
        const insert = prior.insert.slice();
        insert[idx - prior.index] = replacement.insert[0];
        draft.recordedSteps[i] = { ...prior, insert };
        draft.recordedSteps.pop();
      }
    }
    if (draft.curValue.roots) {
      collectExclusiveChildRoots(
        draft,
        [removed],
        (draft.removedChildRootCandidates ??= new Set())
      );
    }
  } else {
    tx.removeNodes(parentPath, idx, 1, loc.root);
    tx.insertNodes(parentPath, idx, list, loc.root);
  }
  if (parentPath.length > 0) {
    mergeAdjacentEqualMarkLeaves(draft, parentPath, loc.root);
  }
};

export const nodesReplaceChildren = (
  tx: Transaction,
  nodes: Parameters<TxNodesHelper['replaceChildren']>[0],
  opts?: Parameters<TxNodesHelper['replaceChildren']>[1]
) => {
  const draft = getTxDraft(tx);
  const loc = resolveLocationPath(
    draft,
    opts?.at ?? [],
    normalizeRoot(opts?.root)
  );
  if (!loc) return;
  const { path: at, root: normRoot } = loc;
  const startIdx = opts?.index ?? 0;
  const existing = childrenAt(draft, at, normRoot).length;
  const avail = Math.max(0, existing - startIdx);
  const removeCount =
    opts?.count !== undefined ? Math.min(opts.count, avail) : avail;
  if (
    opts?.preserveKeys &&
    removeCount === nodes.length &&
    nodes.every((node, i) =>
      nodesEqual(
        getNode(draft, [...at, startIdx + i], normRoot) ?? undefined,
        node
      )
    )
  ) {
    return;
  }
  if (removeCount > 0) {
    tx.removeNodes(at, startIdx, removeCount, normRoot);
  }
  if (nodes.length > 0) {
    const afterRemoveCount = childrenAt(draft, at, normRoot).length;
    const keptDeleted = Math.max(
      0,
      afterRemoveCount - (existing - removeCount)
    );
    tx.insertNodes(at, startIdx + keptDeleted, nodes, normRoot);
  }
};

export const nodesSet = (
  tx: Transaction,
  props: Readonly<Record<string, unknown>>,
  opts?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly split?: boolean;
    readonly type?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const normRoot = normalizeRoot(opts?.root);
  if (opts?.type && opts.at === undefined) {
    const cells = selectedCells(draft.curSel, getNode.bind(null, draft));
    if (cells && (opts.root === undefined || cells.root === normRoot)) {
      for (const at of cells.paths) {
        nodesSet(tx, props, {
          at,
          match: (node: Descendant, path: Path) =>
            isElementNode(node) &&
            node.type === opts.type &&
            (!opts.match || opts.match(node, path)),
          root: cells.root,
        });
      }
      return;
    }
  }
  if (opts?.type && isRangeLike(opts.at)) {
    for (const [, path] of nodesBlocks(tx, {
      at: opts.at,
      root: normRoot,
      type: opts.type,
    })) {
      tx.setNodeProps(path, props, normRoot);
    }
    return;
  }
  if (opts?.split === true && isRangeLike(opts.at)) {
    const rangeAt = opts.at;
    const rangeRoot = normalizeRoot(
      opts.root ?? explicitRootOf(rangeAt) ?? explicitRootOf(rangeAt.anchor)
    );
    const [start, end] = orderRangePoints(rangeAt.anchor, rangeAt.focus);
    if (pathCompare(start.path, end.path) === 0) {
      if (end.offset > start.offset) {
        const leaf = getNode(draft, start.path, rangeRoot);
        if (
          leaf &&
          isTextNode(leaf) &&
          (!opts.match || opts.match(leaf, start.path))
        ) {
          const targetPath = markLeafRange(
            draft,
            start.path,
            leaf.text.length,
            Math.max(0, start.offset),
            Math.min(end.offset, leaf.text.length),
            props,
            rangeRoot
          );
          if (targetPath.length > 1) {
            mergeAdjacentEqualMarkLeaves(
              draft,
              targetPath.slice(0, -1),
              rangeRoot
            );
          }
        }
      }
      return;
    }
    const leaves: Path[] = [];
    for (const [n, p] of nodesEntries(tx, { root: rangeRoot })) {
      if (!isTextNode(n)) continue;
      if (pathCompare(p, start.path) < 0) continue;
      if (pathCompare(p, end.path) > 0) break;
      if (opts.match && !opts.match(n, p)) continue;
      leaves.push(p);
    }
    const touchedParents = new Map<string, Path>();
    for (let i = leaves.length - 1; i >= 0; i -= 1) {
      const p = leaves[i];
      const leaf = getNode(draft, p, rangeRoot);
      if (!isTextNode(leaf)) continue;
      const atEnd = pathCompare(p, end.path) === 0;
      const atStart = pathCompare(p, start.path) === 0;
      if (
        (atEnd && end.offset <= 0) ||
        (atStart && start.offset >= leaf.text.length)
      ) {
        continue;
      }
      const target = markLeafRange(
        draft,
        p,
        leaf.text.length,
        atStart ? start.offset : 0,
        atEnd ? end.offset : leaf.text.length,
        props,
        rangeRoot
      );
      trackLeafParent(draft, touchedParents, target);
    }
    for (const parentP of touchedParents.values()) {
      mergeAdjacentEqualMarkLeaves(draft, parentP, rangeRoot);
    }
    return;
  }
  if (opts?.match && opts?.at !== undefined) {
    let resolvedAt = opts.at;
    let matchedRoot = normalizeRoot(
      opts.root ??
        (Array.isArray(opts.at) ? undefined : explicitRootOf(opts.at))
    );
    if (isString(opts.at) || isNumber(opts.at)) {
      const loc = resolveLocationPath(draft, opts.at, matchedRoot);
      if (!loc) return;
      resolvedAt = loc.path;
      matchedRoot = loc.root;
    }
    const matchedEntries = Array.from(
      nodesEntries(tx, {
        at: resolvedAt,
        match: opts.match,
        root: matchedRoot,
      })
    );
    const touchedParents = new Map<string, Path>();
    for (let i = matchedEntries.length - 1; i >= 0; i -= 1) {
      const [n, p] = matchedEntries[i];
      if (isTextNode(n)) {
        tx.setLeafMarks(p, props, matchedRoot);
        trackLeafParent(draft, touchedParents, p);
      } else {
        tx.setNodeProps(p, props, matchedRoot);
      }
    }
    for (const parentP of touchedParents.values()) {
      mergeAdjacentEqualMarkLeaves(draft, parentP, matchedRoot);
    }
    return;
  }
  const setAt = (path: Path, root?: string) => {
    const text = isTextNode(getNode(draft, path, root));
    tx.setNodeProps(path, props, root);
    if (text && path.length > 1) {
      mergeAdjacentEqualMarkLeaves(draft, path.slice(0, -1), root);
    }
  };
  if (opts?.match && opts?.at === undefined) {
    const hit = resolveWrapTarget(draft, { match: opts.match, root: normRoot });
    if (hit) setAt(hit.at, hit.targetRoot);
    return;
  }
  const loc = resolveNodeTarget(draft, opts?.at, normRoot);
  if (loc) setAt(loc.path, loc.root);
};

export const nodesSome = (tx: Transaction, opts?: TxNodeQueryOptions) => {
  const draft = getTxDraft(tx);
  const effectiveOpts =
    opts && opts.at === undefined && draft.curSel?.kind === 'text'
      ? { ...opts, at: draft.curSel }
      : opts;
  return !nodesEntries(tx, effectiveOpts).next().done;
};

export const nodesSplit = (
  tx: Transaction,
  opts?: {
    readonly always?: boolean;
    readonly at?: any;
    readonly position?: number;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const rawAt = opts?.at;
  const pt =
    rawAt &&
    typeof rawAt === 'object' &&
    !Array.isArray(rawAt) &&
    'path' in rawAt &&
    'offset' in rawAt
      ? (rawAt as Point & { readonly root?: string })
      : rawAt &&
          typeof rawAt === 'object' &&
          !Array.isArray(rawAt) &&
          'anchor' in rawAt &&
          rawAt.anchor
        ? ({
            ...(rawAt.anchor as Point),
            ...(isString(rawAt.root) ? { root: rawAt.root as string } : {}),
          } as Point & { readonly root?: string })
        : rawAt === undefined && draft.curSel?.kind === 'text'
          ? ({
              ...draft.curSel.anchor,
              ...optRoot(draft.curSel.root),
            } as Point & { readonly root?: string })
          : null;
  if (pt && pt.path.length >= 2) {
    const splitRoot = normalizeRoot(opts?.root ?? pt.root);
    const blockPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const leaf = getNode(draft, pt.path, splitRoot);
    if (isTextNode(leaf)) {
      if (pt.offset > 0 && pt.offset < leaf.text.length) {
        tx.splitLeaf(pt.path, pt.offset, splitRoot);
        tx.splitNode(blockPath, leafIdx + 1, undefined, splitRoot);
      } else {
        const blockNode = getNode(draft, blockPath, splitRoot);
        const childCount = isElementNode(blockNode)
          ? blockNode.children.length
          : 1;
        const trailingEmptyAfterElement =
          pt.offset === 0 &&
          leaf.text.length === 0 &&
          leafIdx > 0 &&
          leafIdx === childCount - 1 &&
          blockNode &&
          isElementNode(blockNode) &&
          isElementNode(blockNode.children[leafIdx - 1]);
        const splitPos =
          pt.offset === 0 && !trailingEmptyAfterElement ? leafIdx : leafIdx + 1;
        if (splitPos >= childCount || splitPos <= 0) {
          const [parentPath, blockIdx] = parentAndIndex(blockPath);
          const type = isElementNode(blockNode) ? blockNode.type : 'paragraph';
          tx.insertNodes(
            parentPath,
            blockIdx + (splitPos >= childCount ? 1 : 0),
            [{ children: [{ text: '' }], type }],
            splitRoot
          );
        } else {
          tx.splitNode(blockPath, splitPos, undefined, splitRoot);
        }
      }
      return;
    }
  }
  if (!Array.isArray(rawAt)) return;
  tx.splitNode(rawAt as Path, opts?.position ?? 0, undefined, opts?.root);
};

export const nodesToArray = (tx: Transaction, opts?: TxNodeQueryOptions) =>
  Array.from(nodesEntries(tx, opts));

export const nodesUnset = (
  tx: Transaction,
  keys: string | readonly string[],
  opts?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly split?: boolean;
    readonly type?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const patch: Record<string, unknown> = {};
  for (const k of Array.isArray(keys) ? keys : [keys]) {
    patch[k] = undefined;
  }
  if (
    opts?.split === true ||
    opts?.match !== undefined ||
    (opts?.type &&
      opts.at === undefined &&
      selectedCells(draft.curSel, getNode.bind(null, draft)))
  ) {
    nodesSet(tx, patch, opts);
    return;
  }
  const loc = resolveLocationPath(draft, opts?.at, normalizeRoot(opts?.root));
  if (!loc) return;
  const targetNode = getNode(draft, loc.path, loc.root);
  const isTextTarget = isTextNode(targetNode);
  tx.setNodeProps(loc.path, patch, loc.root);
  if (isTextTarget && loc.path.length > 1) {
    mergeAdjacentEqualMarkLeaves(draft, loc.path.slice(0, -1), loc.root);
  }
};

export const nodesUnwrap = (
  tx: Transaction,
  opts?: TxPathOpts & {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly split?: boolean;
  }
) => {
  const draft = getTxDraft(tx);
  if (opts?.split && !opts.at) {
    const hit = resolveWrapTarget(draft, opts);
    if (!hit) return false;
    const { at, target, targetRoot } = hit;
    if (!isElementNode(target) || (opts.match && !opts.match(target, at))) {
      return false;
    }
    const sel = matchingTextSelection(draft, opts.root, targetRoot);
    if (sel) {
      const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
      const startIdx = pathIsAncestor(at, startPt.path)
        ? startPt.path[at.length]
        : 0;
      const endIdx = pathIsAncestor(at, endPt.path)
        ? endPt.path[at.length]
        : target.children.length - 1;
      if (startIdx > 0 || endIdx < target.children.length - 1) {
        const before = target.children.slice(0, startIdx);
        const middle = target.children.slice(startIdx, endIdx + 1);
        const after = target.children.slice(endIdx + 1);
        const replacement: Descendant[] = [
          ...(before.length > 0
            ? [{ ...cloneValue(target), children: cloneValue(before) }]
            : []),
          ...cloneValue(middle),
          ...(after.length > 0
            ? [{ ...cloneValue(target), children: cloneValue(after) }]
            : []),
        ];
        const prevSel = draft.curSel;
        const [parentPath, idx] = parentAndIndex(at);
        const beforeCount = before.length > 0 ? 1 : 0;
        removeNodes(draft, parentPath, idx, 1, targetRoot);
        if (replacement.length > 0) {
          insertNodes(draft, parentPath, idx, replacement, targetRoot);
        }
        remapTextSelectionIfCleared(
          draft,
          prevSel,
          targetRoot,
          (p) => pathIsAncestor(at, p),
          (p) => {
            const childIdx = p[at.length];
            if (childIdx < startIdx) {
              return [...parentPath, idx, childIdx, ...p.slice(at.length + 1)];
            }
            if (childIdx <= endIdx) {
              return [
                ...parentPath,
                idx + beforeCount + (childIdx - startIdx),
                ...p.slice(at.length + 1),
              ];
            }
            return [
              ...parentPath,
              idx + beforeCount + middle.length,
              childIdx - endIdx - 1,
              ...p.slice(at.length + 1),
            ];
          }
        );
        return true;
      }
    }
  }
  return replaceWrapNode(
    draft,
    opts,
    (target, at) =>
      isElementNode(target) && (!opts?.match || opts.match(target, at))
        ? cloneValue(target.children)
        : null,
    pathIsAncestor,
    (at, parentPath, idx, p) => [
      ...parentPath,
      idx + p[at.length],
      ...p.slice(at.length + 1),
    ]
  );
};

export const nodesWrap = (
  tx: Transaction,
  wrapper: ElementNode,
  opts?: TxPathOpts & {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly replace?: boolean;
    readonly split?: boolean;
  }
) => {
  const draft = getTxDraft(tx);
  if (opts?.split && draft.activeSchema.isInline(wrapper.type) && !opts.at) {
    const targetRoot = resolveTxTarget(draft, opts.root, undefined);
    if (targetRoot === INVALID_ROOT) return false;
    const findBlockOf = (path: Path) => enclosingBlock(draft, path, targetRoot);
    const selectedRange = () => {
      const sel = matchingTextSelection(draft, opts.root, targetRoot);
      if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return null;
      const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
      const blockPath = findBlockOf(startPt.path);
      return pathCompare(blockPath, findBlockOf(endPt.path)) === 0
        ? { sel, blockPath, startPt, endPt }
        : null;
    };
    let range = selectedRange();
    if (!range) return false;
    if (opts.replace) {
      const matchingInlines: Path[] = [];
      for (const [n, p] of nodesEntries(tx, {
        at: range.sel,
        root: targetRoot,
      })) {
        if (isElementNode(n) && n.type === wrapper.type) {
          matchingInlines.push(p);
        }
      }
      matchingInlines.sort((a, b) => pathCompare(b, a));
      for (const p of matchingInlines) {
        nodesUnwrap(tx, { at: p, root: targetRoot });
      }
      range = selectedRange();
      if (!range) return false;
    }
    const { startPt, endPt, blockPath } = range;
    const wrapLeaves = (
      parent: Path,
      first: number,
      last: number,
      children: TextNode[],
      prefix?: TextNode,
      suffix?: TextNode
    ) => {
      const node = getNode(draft, parent, targetRoot);
      const siblings = isElementNode(node) ? node.children : [];
      const replacement: Descendant[] = [];
      if (prefix?.text) replacement.push(prefix);
      else if (!first || !isTextNode(siblings[first - 1])) {
        replacement.push({ text: '' });
      }
      const path = [...parent, first + replacement.length];
      replacement.push({ ...cloneValue(wrapper), children });
      if (suffix?.text) replacement.push(suffix);
      else if (!isTextNode(siblings[last + 1])) {
        replacement.push({ text: '' });
      }
      removeNodes(draft, parent, first, last - first + 1, targetRoot);
      insertNodes(draft, parent, first, replacement, targetRoot);
      return path;
    };
    if (pathCompare(startPt.path, endPt.path) === 0) {
      const leaf = getNode(draft, startPt.path, targetRoot);
      if (!isTextNode(leaf)) return false;
      const [parentPath, baseLeafIdx] = parentAndIndex(startPt.path);
      const selectedText = leaf.text.slice(startPt.offset, endPt.offset);
      const leafMarks: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined) leafMarks[k] = v;
      }
      const prefixText = leaf.text.slice(0, startPt.offset);
      const suffixText = leaf.text.slice(endPt.offset);
      const wrappedPath = wrapLeaves(
        parentPath,
        baseLeafIdx,
        baseLeafIdx,
        [{ ...leafMarks, text: selectedText }],
        { ...leafMarks, text: prefixText },
        { ...leafMarks, text: suffixText }
      );
      const wrappedLeafPath = [...wrappedPath, 0];
      setSelection(draft, {
        anchor: { offset: 0, path: wrappedLeafPath },
        focus: { offset: selectedText.length, path: wrappedLeafPath },
        kind: 'text',
        ...optRoot(targetRoot),
      });
      return true;
    }
    if (
      startPt.path.length === blockPath.length + 1 &&
      endPt.path.length === blockPath.length + 1
    ) {
      const endLeaf = getNode(draft, endPt.path, targetRoot);
      const startLeaf = getNode(draft, startPt.path, targetRoot);
      if (
        !startLeaf ||
        !isTextNode(startLeaf) ||
        !endLeaf ||
        !isTextNode(endLeaf)
      ) {
        return false;
      }
      let firstIdx = startPt.path.at(-1) ?? 0;
      let lastIdx = endPt.path.at(-1) ?? 0;
      if (endPt.offset > 0 && endPt.offset < endLeaf.text.length) {
        splitLeaf(draft, endPt.path, endPt.offset, targetRoot);
      } else if (endPt.offset === 0) {
        lastIdx -= 1;
      }
      if (startPt.offset > 0 && startPt.offset < startLeaf.text.length) {
        splitLeaf(draft, startPt.path, startPt.offset, targetRoot);
        firstIdx += 1;
        lastIdx += 1;
      } else if (
        startPt.offset >= startLeaf.text.length &&
        startLeaf.text.length > 0
      ) {
        firstIdx += 1;
      }
      if (firstIdx > lastIdx) return false;
      const blockNode = getNode(draft, blockPath, targetRoot);
      if (!isElementNode(blockNode)) return false;
      const sliceChildren = blockNode.children.slice(firstIdx, lastIdx + 1);
      const wrappedChildren: TextNode[] = [];
      for (const ch of sliceChildren) {
        if (isTextNode(ch)) {
          wrappedChildren.push(cloneValue(ch));
        } else {
          return false;
        }
      }
      const wrappedPath = wrapLeaves(
        blockPath,
        firstIdx,
        lastIdx,
        wrappedChildren
      );
      const wrapStart = findEdgeTextPoint(
        draft,
        wrappedPath,
        false,
        targetRoot
      );
      const wrapEnd = findEdgeTextPoint(draft, wrappedPath, true, targetRoot);
      if (wrapStart && wrapEnd) {
        setSelection(draft, {
          anchor: wrapStart,
          focus: wrapEnd,
          kind: 'text',
          ...optRoot(targetRoot),
        });
      }
      return true;
    }
    return false;
  }
  if (!opts?.at) {
    const targetRoot = resolveTxTarget(draft, opts?.root, undefined);
    if (targetRoot !== INVALID_ROOT) {
      const sel = matchingTextSelection(draft, opts?.root, targetRoot);
      if (sel && sel.anchor.path.length > 0 && sel.focus.path.length > 0) {
        const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
        const match = opts?.match;
        const first = match
          ? matchingAncestor(draft, startPt.path, targetRoot, match)?.at
          : startPt.path;
        const last = match
          ? matchingAncestor(draft, endPt.path, targetRoot, match)?.at
          : endPt.path;
        if (first && last) {
          const depth = commonPathLength(first, last);
          const startIdx = first[depth];
          const endIdx = last[depth];
          if (
            startIdx < endIdx &&
            startIdx >= 0 &&
            (!match ||
              (depth === first.length - 1 && depth === last.length - 1))
          ) {
            const parentPath = first.slice(0, depth);
            const span = childrenAt(draft, parentPath, targetRoot).slice(
              startIdx,
              endIdx + 1
            );
            if (
              match ||
              (span.length > 1 &&
                (!depth ||
                  span.every(
                    (n) =>
                      isElementNode(n) && !draft.activeSchema.isInline(n.type)
                  )))
            ) {
              const wrappedChildren = span.map((n) => cloneValue(n));
              if (wrappedChildren.length > 0) {
                const wrappedNode = {
                  ...cloneValue(wrapper),
                  children: wrappedChildren,
                };
                if (
                  !canInsertNodesAt(
                    draft,
                    parentPath,
                    [wrappedNode],
                    targetRoot
                  )
                ) {
                  return false;
                }
                const prevSel = draft.curSel;
                removeNodes(
                  draft,
                  parentPath,
                  startIdx,
                  endIdx - startIdx + 1,
                  targetRoot
                );
                insertNodes(
                  draft,
                  parentPath,
                  startIdx,
                  [wrappedNode],
                  targetRoot
                );
                remapTextSelectionIfCleared(
                  draft,
                  prevSel,
                  targetRoot,
                  (p) =>
                    pathStartsWith(p, parentPath) &&
                    p.length > parentPath.length &&
                    p[parentPath.length] >= startIdx &&
                    p[parentPath.length] <= endIdx,
                  (p) => [
                    ...parentPath,
                    startIdx,
                    p[parentPath.length] - startIdx,
                    ...p.slice(parentPath.length + 1),
                  ]
                );
                return true;
              }
            }
          }
        }
      }
    }
  }
  return replaceWrapNode(
    draft,
    opts,
    (target) => [{ ...cloneValue(wrapper), children: [cloneValue(target)] }],
    (at, p) => pathStartsWith(p, at),
    (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
  );
};
