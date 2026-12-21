import {
  cloneValue,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
} from '../clone';
import type { Editor } from '../editor-types';
import {
  collectBlocks,
  enclosingBlockPath,
  extractFilterNodeTypes,
  findAncestor,
  queryBounds,
  walkNodeEntries,
  withTextSelectionAt,
} from '../node-query';
import { isFunction, isNumber, isObj, isString } from '../plugin-utils';
import { isInline } from '../repair';
import { selectedCells } from '../selected-cells';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  clampLeafOffset,
  commonPathLength,
  deleteExpandedTextRange,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
} from '../tx-delete';
import {
  canInsertNodesAt,
  childrenAt,
  cloneInsertedNodes,
  collectExclusiveChildRoots,
  findEdgeTextPoint,
  getDefaultBlockType,
  getNode,
  getRootChildren,
  insertNodes,
  matchingTextSelection,
  moveNode,
  pushRootStep,
  readPointRoot,
  removeNodes,
  resolveTxTarget,
  splitLeaf,
} from '../tx-operations';
import type {
  NodeLocation,
  Transaction,
  TxDraft,
  TxNodeQueryOptions,
  TxNodesHelper,
  TxPathOpts,
} from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  isUnknownPreserveSchema,
  optRoot,
  parentAndIndex,
  readRootSafe,
} from '../tx-utils';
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
import {
  getSelectionRoot,
  selectEdge,
  setCollapsedSelection,
  setSelection,
} from './selection';
import {
  applyRangeMarkPatch,
  beginSuggestion,
  copyWithRoots,
  deletion,
  insertInlineAtPoint,
  mergeAdjacentEqualMarkLeaves,
  mergeTouchedLeafParents,
  nodesEqual,
  sliceTransformHooks,
  trackLeafParent,
} from './text';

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
  const walk = (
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
      if (predicate(n, p, root)) return { node: n, path: p, ...optRoot(root) };
      if (isElementNode(n)) {
        const hit = walk(n.children, p, root);
        if (hit) return hit;
      }
    }
    return null;
  };
  if (explicitRoot !== undefined) {
    const list = readRootSafe(draft.curValue.roots, explicitRoot);
    return list ? walk(list, [], explicitRoot) : null;
  }
  const inMain = walk(draft.curValue.children, [], undefined);
  if (inMain || mainOnly || !draft.curValue.roots) return inMain;
  for (const [name, list] of Object.entries(draft.curValue.roots)) {
    const hit = list && walk(list, [], name);
    if (hit) return hit;
  }
  return null;
};

export const resolveLocationPath = (
  draft: TxDraft,
  at: unknown,
  explicitRoot?: string
): { readonly path: Path; readonly root?: string } | null => {
  if (Array.isArray(at)) return { path: at as Path, ...optRoot(explicitRoot) };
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
  if (!isObj(at)) return null;
  if (isString(at.id) && !('children' in at)) {
    return resolveLocationPath(draft, at.id, explicitRoot);
  }
  const path = Array.isArray(at.path)
    ? (at.path as Path)
    : isObj(at.anchor) && Array.isArray(at.anchor.path)
      ? (at.anchor.path as Path)
      : null;
  return path
    ? { path, ...optRoot(explicitRoot ?? explicitRootOf(at)) }
    : 'children' in at || 'text' in at
      ? findNodeAcrossRoots(draft, (n) => n === at, explicitRoot)
      : null;
};

const selectBlockStart = (draft: TxDraft, path: Path, root?: string) =>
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

const matchingAncestor = (
  draft: TxDraft,
  path: Path,
  root: string | undefined,
  match: (node: Descendant, path: Path) => boolean,
  minLen = 1
): readonly [Path, Descendant, string | undefined] | null => {
  const hit = findAncestor(
    getNode.bind(null, draft),
    path,
    root,
    null,
    match,
    path.length - 1,
    minLen
  );
  return hit ? [hit[1], hit[0], root] : null;
};

export const enclosingBlock = (
  draft: TxDraft,
  path: Path,
  root?: string
): Path =>
  enclosingBlockPath(
    (p, r) => getNode(draft, p, r),
    draft.activeSchema,
    path,
    root
  );

const nodeSelectionAt = (draft: TxDraft, at: unknown) =>
  at === undefined && draft.curSel?.kind === 'node'
    ? draft.curSel
    : isObj(at) &&
        !Array.isArray(at) &&
        at.kind === 'node' &&
        Array.isArray(at.paths)
      ? (at as { readonly paths: readonly Path[]; readonly root?: string })
      : null;

const resolveNodeTarget = (draft: TxDraft, at: unknown, root?: string) => {
  const loc = resolveLocationPath(draft, at ?? draft.curSel, root);
  return loc &&
    at === undefined &&
    loc.path.length > 1 &&
    isTextNode(getNode(draft, loc.path, loc.root))
    ? { path: loc.path.slice(0, -1), root: loc.root }
    : loc;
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
): readonly [Path, Descendant, string | undefined] | null => {
  const targetRoot = resolveTxTarget(draft, opts?.root, opts?.at);
  if (targetRoot === INVALID_ROOT) return null;
  if (opts?.at) {
    const target = opts.at.length ? getNode(draft, opts.at, targetRoot) : null;
    return target ? [opts.at, target, targetRoot] : null;
  }
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  if (!sel?.anchor.path.length) return null;
  if (opts?.match) {
    return matchingAncestor(draft, sel.anchor.path, targetRoot, opts.match);
  }
  const at = sel.anchor.path.slice(0, 1);
  const target = getNode(draft, at, targetRoot);
  return target ? [at, target, targetRoot] : null;
};

const spliceAndRemapSelection = (
  draft: TxDraft,
  parentPath: Path,
  idx: number,
  removeCount: number,
  replacement: readonly Descendant[],
  targetRoot: string | undefined,
  matches: (path: Path) => boolean,
  remapPath: (path: Path) => Path
): void => {
  const prevSel = draft.curSel;
  removeNodes(draft, parentPath, idx, removeCount, targetRoot);
  if (replacement.length) {
    insertNodes(draft, parentPath, idx, replacement, targetRoot);
  }
  if (
    draft.curSel === null &&
    prevSel?.kind === 'text' &&
    normalizeRoot(prevSel.root) === targetRoot &&
    matches(prevSel.anchor.path) &&
    matches(prevSel.focus.path)
  ) {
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
  }
};

const checkWrapReplacement = (
  draft: TxDraft,
  at: Path,
  replacement: readonly Descendant[] | null,
  targetRoot?: string
) => {
  const slot =
    at.length === 1 && (!targetRoot || targetRoot === 'main')
      ? draft.activeSchema.rootConstraint?.prefix[at[0]]
      : undefined;
  if (
    replacement === null ||
    (slot &&
      (replacement.length !== 1 ||
        !isElementNode(replacement[0]) ||
        replacement[0].type !== slot.type))
  ) {
    return false;
  }
  return (
    !replacement.length ||
    canInsertNodesAt(draft, at.slice(0, -1), replacement, targetRoot)
  );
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
  const [at, target, targetRoot] = hit;
  const replacement = buildNext(target, at);
  if (
    !replacement ||
    !checkWrapReplacement(draft, at, replacement, targetRoot)
  ) {
    return false;
  }
  const [parentPath, idx] = parentAndIndex(at);
  spliceAndRemapSelection(
    draft,
    parentPath,
    idx,
    1,
    replacement,
    targetRoot,
    (p) => matchSel(at, p),
    (p) => remapSel(at, parentPath, idx, p)
  );
  return true;
};

type NodesMatchOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly root?: string;
  readonly type?: unknown;
};
type NodesBlockOpts = {
  readonly at?: any;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
  readonly type?: unknown;
};
type NodesSetOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly root?: string;
  readonly split?: boolean;
  readonly type?: string;
};

export const nodesAbove = (tx: Transaction, opts?: NodesMatchOpts) => {
  const draft = getTxDraft(tx);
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
    extractFilterNodeTypes(opts?.type),
    opts?.match
  );
};

export const nodesBlock = (tx: Transaction, opts?: NodesBlockOpts) =>
  nodesBlocks(tx, { mode: opts?.mode ?? 'lowest', ...opts })[0];

export const nodesBlocks = (tx: Transaction, opts?: NodesBlockOpts) => {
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
    types: extractFilterNodeTypes(opts?.type),
  });
};

export const nodesById = (tx: Transaction, id: string, root?: string) => {
  const draft = getTxDraft(tx);
  const normRoot = normalizeRoot(root);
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
  opts?: NodesMatchOpts
) {
  const draft = getTxDraft(tx);
  const rawAt = opts?.at;
  let scopePath: Path | null = null;
  let bounds: readonly [Path, Path] | null = null;
  let root = opts?.root;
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
  yield* walkNodeEntries(
    (p) => getNode(draft, p, root),
    kids.length,
    (i) => kids[i],
    {
      bounds,
      match: opts?.match,
      scopePath,
      types: extractFilterNodeTypes(opts?.type),
    }
  );
};

export const nodesFind = (tx: Transaction, opts?: NodesMatchOpts) =>
  nodesEntries(
    tx,
    withTextSelectionAt(opts, getTxDraft(tx).curSel, normalizeRoot as any, true)
  ).next().value;

export const nodesGet = (
  tx: Transaction,
  at?: Path | Selection | import('../types').NodeKey | Descendant | string,
  opts?: string | Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const loc = resolveLocationPath(
    draft,
    at,
    normalizeRoot(isString(opts) ? opts : explicitRootOf(opts))
  );
  const found = loc && getNode(draft, loc.path, loc.root);
  return found && loc ? ([found, loc.path] as const) : undefined;
};

export const collapseExpandedRange = (
  tx: Transaction,
  draft: TxDraft,
  sel: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  },
  root: string | undefined,
  proposing: boolean
): Point | null => {
  if (proposing) {
    tx.slice.delete({ at: { ...sel, kind: 'text', root } });
    const collapsed = tx.selection();
    return collapsed?.kind === 'text' ? collapsed.anchor : null;
  }
  return deleteExpandedTextRange(draft, sel.anchor, sel.focus, root);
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
  if (targetRoot === INVALID_ROOT || !list.length) return;
  const isPointInput = isPointLike(opts?.at);
  const sel = matchingTextSelection(draft, opts?.root, targetRoot);
  const isImplicitTextSel = opts?.at === undefined && sel !== null;
  const loc =
    opts?.at !== undefined
      ? resolveLocationPath(draft, opts.at, targetRoot)
      : sel
        ? { path: sel.anchor.path, root: targetRoot }
        : {
            path: [getRootChildren(draft, targetRoot).length],
            root: targetRoot,
          };
  if (!loc?.path.length) return;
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
      if (
        !isElementNode(parent) ||
        (!parent.children.some(isTextNode) &&
          schema.isBlockContent(parent.type) &&
          !list.some(
            (n) =>
              isElementNode(n) && !schema.allowsElementType(parent.type, n.type)
          ))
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
    insertAt(
      parentPath,
      hoisted && ptOffset === 0 ? blockIdx : blockIdx + (hoisted ? 1 : 0)
    );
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
    let pt: Point = start;
    if (isImplicitTextSel && sel && isRangeExpanded(sel.anchor, sel.focus)) {
      const collapsed = collapseExpandedRange(
        tx,
        draft,
        sel,
        targetRoot,
        beginSuggestion(draft)
      );
      if (!collapsed) return;
      pt = collapsed;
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
  const at =
    opts?.at ??
    matchingTextSelection(draft, opts?.root, targetRoot)?.anchor.path.slice(
      0,
      1
    );
  if (at?.length && (at.at(-1) ?? 0) > 0) tx.joinNodes(at, targetRoot);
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
  if (
    !getNode(draft, opts.at, fromRoot) ||
    (toRoot !== undefined && !readRootSafe(draft.curValue.roots, toRoot)) ||
    (fromRoot === toRoot && pathStartsWith(opts.to, opts.at))
  ) {
    return;
  }
  let adjustedTo = opts.to;
  if (
    fromRoot === toRoot &&
    opts.at.length &&
    opts.to.length > opts.at.length
  ) {
    const [fromParent, fromIdx] = parentAndIndex(opts.at);
    if (
      pathStartsWith(opts.to, fromParent) &&
      fromIdx < opts.to[fromParent.length]
    ) {
      adjustedTo = [...opts.to];
      (adjustedTo as number[])[fromParent.length] -= 1;
    }
  }
  moveNode(draft, opts.at, adjustedTo, fromRoot, toRoot);
};

export const nodesRemove = (
  tx: Transaction,
  opts?: { readonly at?: any; readonly root?: string }
) => {
  const draft = getTxDraft(tx);
  const removeMany = (paths: readonly Path[], targetRoot?: string) => {
    const normTarget = normalizeRoot(targetRoot);
    for (let i = paths.length - 1; i >= 0; i -= 1) {
      const path = paths[i];
      if (!path.length || !getNode(draft, path, targetRoot)) continue;
      const [parentPath, idx] = parentAndIndex(path);
      const prevSel = draft.curSel;
      const hadSel =
        parentPath.length > 0 &&
        prevSel?.kind === 'text' &&
        normalizeRoot(prevSel.root) === normTarget &&
        (pathIsAncestor(parentPath, prevSel.anchor.path) ||
          pathIsAncestor(parentPath, prevSel.focus.path));
      tx.removeNodes(parentPath, idx, 1, targetRoot);
      if (parentPath.length) {
        mergeAdjacentEqualMarkLeaves(draft, parentPath, targetRoot);
      } else if (!getRootChildren(draft, targetRoot).length) {
        const fallback = draft.activeSchema.createDefaultChild('root');
        if (isElementNode(fallback)) {
          tx.insertNodes([], 0, [fallback], targetRoot);
          setCollapsedSelection(
            draft,
            findEdgeTextPoint(draft, [0], false, targetRoot) ?? {
              offset: 0,
              path: [0, 0],
            },
            targetRoot
          );
        }
      }
      if (hadSel) {
        (draft.pendingEmptyRepairForceSel ??= new Set()).add(
          `${normTarget ?? ''}:${parentPath.join(',')}`
        );
      }
    }
  };
  const rawAt = opts?.at;
  const nodeSel = nodeSelectionAt(draft, rawAt);
  if (nodeSel) {
    removeMany(
      dedupeNodeSelectionPaths(nodeSel.paths),
      normalizeRoot(nodeSel.root ?? opts?.root)
    );
    return;
  }
  if (rawAt === undefined && draft.curSel?.kind === 'text') {
    const targetRoot = normalizeRoot(draft.curSel.root ?? opts?.root);
    const blocks = nodesBlocks(tx, {
      at: draft.curSel,
      mode: 'lowest',
      ...optRoot(targetRoot),
    });
    if (blocks.length) {
      removeMany(
        blocks.map(([, p]) => p),
        targetRoot
      );
      return;
    }
  }
  const loc = resolveNodeTarget(draft, rawAt, normalizeRoot(opts?.root));
  if (loc?.path.length) removeMany([loc.path], loc.root);
};

export const nodesReplace = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly at?: any;
    readonly foldIntoInsert?: boolean;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const loc = resolveLocationPath(draft, opts?.at, normalizeRoot(opts?.root));
  if (!loc?.path.length) return;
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
        index: idx,
        insert: cloneInsertedNodes(draft, list),
        kind: 'spliceChildren',
        path: parentPath,
        removed: [removed],
      },
      loc.root
    );
    if (opts?.foldIntoInsert && list.length === 1) {
      const steps = draft.recordedSteps;
      const replacement = steps.at(-1);
      let i = steps.length - 2;
      while (i >= 0 && steps[i].kind === 'setSelection') i -= 1;
      const prior = steps[i];
      if (
        prior?.kind === 'spliceChildren' &&
        replacement?.kind === 'spliceChildren' &&
        prior.root === replacement.root &&
        pathCompare(prior.path, parentPath) === 0 &&
        nodesEqual(prior.insert[idx - prior.index], removed)
      ) {
        const insert = prior.insert.slice();
        insert[idx - prior.index] = replacement.insert[0];
        steps[i] = { ...prior, insert };
        steps.pop();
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
  if (parentPath.length) {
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
  if (removeCount > 0) tx.removeNodes(at, startIdx, removeCount, normRoot);
  if (nodes.length > 0) {
    const keptDeleted = Math.max(
      0,
      childrenAt(draft, at, normRoot).length - (existing - removeCount)
    );
    tx.insertNodes(at, startIdx + keptDeleted, nodes, normRoot);
  }
};

const setPropsAndMerge = (
  tx: Transaction,
  draft: TxDraft,
  path: Path,
  props: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const text = isTextNode(getNode(draft, path, root));
  tx.setNodeProps(path, props, root);
  if (text && path.length > 1) {
    mergeAdjacentEqualMarkLeaves(draft, path.slice(0, -1), root);
  }
};

export const nodesSet = (
  tx: Transaction,
  props: Readonly<Record<string, unknown>>,
  opts?: NodesSetOpts
) => {
  const draft = getTxDraft(tx);
  const normRoot = normalizeRoot(opts?.root);
  if (opts?.type && opts.at === undefined) {
    const cells = selectedCells(draft.curSel, getNode.bind(null, draft));
    if (cells && (opts.root === undefined || cells.root === normRoot)) {
      for (const at of cells.paths) {
        nodesSet(tx, props, {
          at,
          match: (node, path) =>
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
    const rangeRoot = normalizeRoot(
      opts.root ?? explicitRootOf(opts.at) ?? explicitRootOf(opts.at.anchor)
    );
    const [start, end] = orderRangePoints(opts.at.anchor, opts.at.focus);
    applyRangeMarkPatch(tx, draft, start, end, props, rangeRoot, {
      match: opts.match,
    });
    return;
  }
  if (opts?.match && opts?.at !== undefined) {
    let matchedRoot = normalizeRoot(
      opts.root ??
        (Array.isArray(opts.at) ? undefined : explicitRootOf(opts.at))
    );
    const loc =
      isString(opts.at) || isNumber(opts.at)
        ? resolveLocationPath(draft, opts.at, matchedRoot)
        : null;
    if ((isString(opts.at) || isNumber(opts.at)) && !loc) return;
    if (loc) matchedRoot = loc.root;
    const entries = [
      ...nodesEntries(tx, {
        at: loc ? loc.path : opts.at,
        match: opts.match,
        root: matchedRoot,
      }),
    ];
    const touched = new Map<string, Path>();
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const [n, p] = entries[i];
      if (isTextNode(n)) {
        tx.setLeafMarks(p, props, matchedRoot);
        trackLeafParent(draft, touched, p);
      } else tx.setNodeProps(p, props, matchedRoot);
    }
    mergeTouchedLeafParents(draft, touched, matchedRoot);
    return;
  }
  const hit = opts?.match
    ? resolveWrapTarget(draft, { match: opts.match, root: normRoot })
    : null;
  const loc = opts?.match
    ? hit && { path: hit[0], root: hit[2] }
    : resolveNodeTarget(draft, opts?.at, normRoot);
  if (loc) setPropsAndMerge(tx, draft, loc.path, props, loc.root);
};

export const nodesSome = (tx: Transaction, opts?: TxNodeQueryOptions) =>
  !nodesEntries(
    tx,
    opts
      ? withTextSelectionAt(opts, getTxDraft(tx).curSel, normalizeRoot as any)
      : opts
  ).next().done;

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
  const pt: (Point & { readonly root?: string }) | null = isPointLike(rawAt)
    ? rawAt
    : isRangeLike(rawAt)
      ? { ...rawAt.anchor, ...optRoot(explicitRootOf(rawAt)) }
      : rawAt === undefined && draft.curSel?.kind === 'text'
        ? { ...draft.curSel.anchor, ...optRoot(draft.curSel.root) }
        : null;
  if (pt && pt.path.length >= 2) {
    const splitRoot = normalizeRoot(opts?.root ?? pt.root);
    const [blockPath, leafIdx] = parentAndIndex(pt.path);
    const leaf = getNode(draft, pt.path, splitRoot);
    if (isTextNode(leaf)) {
      if (pt.offset > 0 && pt.offset < leaf.text.length) {
        tx.splitNode(pt.path, pt.offset, undefined, splitRoot);
        return;
      }
      const blockNode = getNode(draft, blockPath, splitRoot);
      const childCount = isElementNode(blockNode)
        ? blockNode.children.length
        : 1;
      const trailingEmptyAfterEl =
        pt.offset === 0 &&
        !leaf.text.length &&
        leafIdx > 0 &&
        leafIdx === childCount - 1 &&
        isElementNode(blockNode) &&
        isElementNode(blockNode.children[leafIdx - 1]);
      const splitPos =
        pt.offset === 0 && !trailingEmptyAfterEl ? leafIdx : leafIdx + 1;
      if (splitPos >= childCount || splitPos <= 0) {
        const [parentPath, blockIdx] = parentAndIndex(blockPath);
        tx.insertNodes(
          parentPath,
          blockIdx + (splitPos >= childCount ? 1 : 0),
          [
            {
              children: [{ text: '' }],
              type: isElementNode(blockNode) ? blockNode.type : 'paragraph',
            },
          ],
          splitRoot
        );
      } else tx.splitNode(blockPath, splitPos, undefined, splitRoot);
      return;
    }
  }
  if (Array.isArray(rawAt)) {
    tx.splitNode(rawAt as Path, opts?.position ?? 0, undefined, opts?.root);
  }
};

export const nodesToArray = (tx: Transaction, opts?: TxNodeQueryOptions) => [
  ...nodesEntries(tx, opts),
];

export const nodesUnset = (
  tx: Transaction,
  keys: string | readonly string[],
  opts?: NodesSetOpts
) => {
  const draft = getTxDraft(tx);
  if (
    opts?.at !== undefined ||
    opts?.match !== undefined ||
    opts?.split === true ||
    (opts?.type && selectedCells(draft.curSel, getNode.bind(null, draft)))
  ) {
    nodesSet(
      tx,
      Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map((k) => [k, undefined])
      ),
      opts
    );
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
    const [at, target, targetRoot] = hit;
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
        const [parentPath, idx] = parentAndIndex(at);
        const beforeCount = before.length ? 1 : 0;
        spliceAndRemapSelection(
          draft,
          parentPath,
          idx,
          1,
          [
            ...(before.length
              ? [{ ...cloneValue(target), children: cloneValue(before) }]
              : []),
            ...cloneValue(middle),
            ...(after.length
              ? [{ ...cloneValue(target), children: cloneValue(after) }]
              : []),
          ],
          targetRoot,
          (p) => pathIsAncestor(at, p),
          (p) => {
            const ci = p[at.length];
            const tail = p.slice(at.length + 1);
            return ci < startIdx
              ? [...parentPath, idx, ci, ...tail]
              : ci <= endIdx
                ? [...parentPath, idx + beforeCount + ci - startIdx, ...tail]
                : [
                    ...parentPath,
                    idx + beforeCount + middle.length,
                    ci - endIdx - 1,
                    ...tail,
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
  const targetRoot = !opts?.at
    ? resolveTxTarget(draft, opts?.root, undefined)
    : INVALID_ROOT;
  const getSel = () =>
    targetRoot === INVALID_ROOT
      ? null
      : matchingTextSelection(draft, opts?.root, targetRoot);

  if (!opts?.at && opts?.split && draft.activeSchema.isInline(wrapper.type)) {
    const selectedRange = () => {
      const sel = getSel();
      if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return null;
      const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
      const blockPath = enclosingBlock(
        draft,
        startPt.path,
        targetRoot as string | undefined
      );
      return pathCompare(
        blockPath,
        enclosingBlock(draft, endPt.path, targetRoot as string | undefined)
      ) === 0
        ? { blockPath, endPt, sel, startPt }
        : null;
    };
    let range = selectedRange();
    if (!range) return false;
    const root = targetRoot as string | undefined;
    if (opts.replace) {
      for (const p of [...nodesEntries(tx, { at: range.sel, root })]
        .filter(([n]) => isElementNode(n) && n.type === wrapper.type)
        .map(([, entryPath]) => entryPath)
        .sort((a, b) => pathCompare(b, a))) {
        nodesUnwrap(tx, { at: p, root });
      }
      range = selectedRange();
      if (!range) return false;
    }
    const { blockPath, endPt, startPt } = range;
    const sameLeaf = pathEquals(startPt.path, endPt.path);
    const [parentPath, initFirst] = parentAndIndex(startPt.path);
    if (
      !sameLeaf &&
      (startPt.path.length !== blockPath.length + 1 ||
        endPt.path.length !== blockPath.length + 1)
    ) {
      return false;
    }
    const startLeaf = getNode(draft, startPt.path, root);
    const endLeaf = sameLeaf ? startLeaf : getNode(draft, endPt.path, root);
    if (!isTextNode(startLeaf) || !isTextNode(endLeaf)) return false;
    let firstIdx = initFirst;
    let lastIdx = endPt.path.at(-1) ?? 0;
    const endSplit = endPt.offset > 0 && endPt.offset < endLeaf.text.length;
    if (endSplit) splitLeaf(draft, endPt.path, endPt.offset, root);
    else if (endPt.offset === 0) lastIdx -= 1;
    const startLen =
      sameLeaf && endSplit ? endPt.offset : startLeaf.text.length;
    if (startPt.offset > 0 && startPt.offset < startLen) {
      splitLeaf(draft, startPt.path, startPt.offset, root);
      firstIdx += 1;
      lastIdx += 1;
    } else if (!sameLeaf && startPt.offset >= startLen && startLen > 0) {
      firstIdx += 1;
    }
    const parentNode =
      firstIdx <= lastIdx ? getNode(draft, parentPath, root) : null;
    if (!isElementNode(parentNode)) return false;
    const sliceChildren = parentNode.children.slice(firstIdx, lastIdx + 1);
    if (!sliceChildren.every(isTextNode)) return false;
    const replacement: Descendant[] = [];
    if (!firstIdx || !isTextNode(parentNode.children[firstIdx - 1])) {
      replacement.push({ text: '' });
    }
    const wrappedPath = [...parentPath, firstIdx + replacement.length];
    replacement.push({
      ...cloneValue(wrapper),
      children: cloneValue(sliceChildren),
    });
    if (!isTextNode(parentNode.children[lastIdx + 1])) {
      replacement.push({ text: '' });
    }
    removeNodes(draft, parentPath, firstIdx, lastIdx - firstIdx + 1, root);
    insertNodes(draft, parentPath, firstIdx, replacement, root);
    const wrapStart = findEdgeTextPoint(draft, wrappedPath, false, root);
    const wrapEnd =
      wrapStart && findEdgeTextPoint(draft, wrappedPath, true, root);
    if (wrapStart && wrapEnd) {
      setSelection(draft, {
        anchor: wrapStart,
        focus: wrapEnd,
        kind: 'text',
        ...optRoot(root),
      });
    }
    return true;
  }

  const sel = getSel();
  if (sel?.anchor.path.length && sel.focus.path.length) {
    const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
    const match = opts?.match;
    const root = targetRoot as string | undefined;
    const first = match
      ? matchingAncestor(draft, startPt.path, root, match)?.[0]
      : startPt.path;
    const last = match
      ? matchingAncestor(draft, endPt.path, root, match)?.[0]
      : endPt.path;
    if (first && last) {
      const depth = commonPathLength(first, last);
      const startIdx = first[depth];
      const endIdx = last[depth];
      if (
        startIdx >= 0 &&
        startIdx < endIdx &&
        (!match || (depth === first.length - 1 && depth === last.length - 1))
      ) {
        const parentPath = first.slice(0, depth);
        const span = childrenAt(draft, parentPath, root).slice(
          startIdx,
          endIdx + 1
        );
        if (
          match ||
          (span.length > 1 &&
            (!depth ||
              span.every(
                (n) => isElementNode(n) && !draft.activeSchema.isInline(n.type)
              )))
        ) {
          const wrappedNode = {
            ...cloneValue(wrapper),
            children: cloneValue(span),
          };
          if (!canInsertNodesAt(draft, parentPath, [wrappedNode], root)) {
            return false;
          }
          spliceAndRemapSelection(
            draft,
            parentPath,
            startIdx,
            endIdx - startIdx + 1,
            [wrappedNode],
            root,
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
  return replaceWrapNode(
    draft,
    opts,
    (target) => [{ ...cloneValue(wrapper), children: [cloneValue(target)] }],
    (at, p) => pathStartsWith(p, at),
    (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
  );
};

export const blocksDuplicate = (
  tx: Transaction,
  opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly root?: string;
    readonly select?: boolean;
    readonly to?: Path;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const src = opts?.at ?? draft.curSel;
  let root = normalizeRoot(opts?.root ?? explicitRootOf(src));
  const nodeSel = nodeSelectionAt(draft, src);
  let targetPaths: readonly Path[] = [];
  if (nodeSel?.paths.length) targetPaths = nodeSel.paths;
  else if (Array.isArray(src)) {
    if (src.length) targetPaths = [src];
  } else if (isString(src)) {
    const found = resolveLocationPath(draft, src, opts?.root);
    if (found?.path.length) {
      targetPaths = [found.path];
      ({ root } = found);
    }
  } else if (isObj(src)) {
    const r = src as { anchor?: { path?: Path }; path?: Path };
    if (r.path?.length) targetPaths = [r.path.slice()];
    else if (r.anchor?.path?.length) targetPaths = [[r.anchor.path[0]]];
  }
  const deduped = dedupeNodeSelectionPaths(targetPaths);
  const nodesToDup = deduped.flatMap((p) => {
    const n = getNode(draft, p, root);
    return n ? [n] : [];
  });
  const lastPath = deduped.at(-1);
  if (!nodesToDup.length || !lastPath) return false;
  const parentPath = (opts?.to ?? lastPath).slice(0, -1);
  const index = opts?.to?.at(-1) ?? (lastPath.at(-1) ?? 0) + 1;
  const editor = draft.params.editor as Editor | undefined;
  const hooks = editor ? sliceTransformHooks(draft) : [];
  if (editor) {
    for (const h of hooks) {
      const res = h.beforeDuplicate?.({
        editor,
        nodes: nodesToDup,
        parentPath,
        root,
        tx,
      });
      if (res !== undefined) return res;
    }
  }
  const cloned = copyWithRoots(draft, nodesToDup);
  tx.insertNodes(parentPath, index, cloned, root);
  if (editor) {
    const insertedNodes = cloned.map(
      (_, i) => getNode(draft, [...parentPath, index + i], root) ?? cloned[i]
    );
    for (const h of hooks) {
      h.afterDuplicate?.({
        cloned: insertedNodes,
        editor,
        index,
        nodes: nodesToDup,
        parentPath,
        root,
        tx,
      });
    }
  }
  const insertedPath: Path = [...parentPath, index];
  if (opts?.select) selectEdge(draft, insertedPath, root, false);
  return insertedPath;
};

export const blocksInsert = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly after?: Path | NodeKey | string;
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly before?: Path | NodeKey | string;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const list = Array.isArray(nodes) ? nodes : [nodes];
  if (!list.length) return false;
  const ref = opts?.after ?? opts?.before ?? opts?.at;
  const resolvedRoot = resolveTxTarget(
    draft,
    opts?.root ??
      (Array.isArray(ref) &&
      draft.curSel?.kind === 'text' &&
      opts?.at === undefined
        ? draft.curSel.root
        : undefined),
    ref
  );
  if (resolvedRoot === INVALID_ROOT) return false;
  const loc =
    ref === undefined
      ? undefined
      : resolveLocationPath(draft, ref, resolvedRoot);
  if (ref !== undefined && !loc) return false;
  const root = loc?.root ?? resolvedRoot;
  if (isRangeLike(ref) && !getNode(draft, ref.focus.path, root)) return false;
  const implicit =
    ref === undefined && matchingTextSelection(draft, opts?.root, root);
  let path = loc?.path ?? (implicit ? implicit.anchor.path : undefined);
  if (path && opts?.at === undefined) {
    const node = getNode(draft, path, root);
    if (!node) return false;
    if (isTextNode(node)) path = path.slice(0, -1);
  }
  const parentPath = path?.slice(0, -1) ?? [];
  const current = path ? getNode(draft, path, root) : null;
  const candidate = list[0];
  const empty =
    isElementNode(current) &&
    current.children.every((c) => isTextNode(c) && !c.text);
  const after = opts?.before === undefined && opts?.at === undefined;
  const replace = after && (opts?.replaceEmpty ?? Boolean(implicit));
  if (
    path &&
    empty &&
    list.length === 1 &&
    isElementNode(candidate) &&
    current.type === candidate.type &&
    current.listType === candidate.listType &&
    replace &&
    opts?.reuse !== false &&
    opts?.replaceEmpty === true &&
    !draft.activeSchema.isVoid(current)
  ) {
    const { children: _c, type: _t, ...props } = candidate;
    if (Object.keys(props).length) tx.setNodeProps(path, props, root);
    if (opts.select) selectEdge(draft, path, root, false);
    return path;
  }
  const replacedEmpty = Boolean(
    replace &&
    empty &&
    current.type === 'paragraph' &&
    (!current.listType || opts?.reuse !== false)
  );
  const index = path
    ? (path.at(-1) ?? 0) + (after && !replacedEmpty ? 1 : 0)
    : getRootChildren(draft, root).length;
  if (parentPath.length) {
    const parent = getNode(draft, parentPath, root);
    if (
      !isElementNode(parent) ||
      !draft.activeSchema.canPlace(list, { parent, replace: replacedEmpty })
    ) {
      return false;
    }
  }
  const hadSelInReplaced = Boolean(
    replacedEmpty &&
    draft.curSel?.kind === 'text' &&
    draft.curSel.anchor.path.length > 0 &&
    pathCompare(draft.curSel.anchor.path.slice(0, parentPath.length + 1), [
      ...parentPath,
      index,
    ]) === 0
  );
  if (replacedEmpty) tx.removeNodes(parentPath, index, 1, root);
  tx.insertNodes(parentPath, index, list, root);
  const insertedPath: Path = [...parentPath, index];
  if (opts?.select || hadSelInReplaced) {
    selectEdge(draft, insertedPath, root, false);
  }
  return insertedPath;
};

export const blocksReset = (
  tx: Transaction,
  opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }
) => {
  const draft = getTxDraft(tx);
  let root = normalizeRoot(
    opts?.root ?? explicitRootOf(opts?.at) ?? explicitRootOf(draft.curSel)
  );
  let at = opts?.at;
  const selection = nodeSelectionAt(draft, at);
  let matched: Array<readonly [ElementNode, Path]>;
  if (selection && (at !== undefined || selection.paths.length)) {
    const seen = new Set<string>();
    matched = [];
    for (const path of selection.paths) {
      for (const entry of nodesBlocks(tx, { at: path, mode: 'lowest', root })) {
        const key = entry[1].join(',');
        if (!seen.has(key)) {
          seen.add(key);
          matched.push(entry);
        }
      }
    }
  } else {
    if (isString(at) || isNumber(at)) {
      const loc = resolveLocationPath(draft, at, root);
      if (!loc) return false;
      ({ path: at, root } = loc);
    }
    matched = nodesBlocks(tx, { at: at as NodeLocation, mode: 'lowest', root });
  }
  if (!matched.length) return false;
  const defaultType = getDefaultBlockType(draft);
  const unsetKeys =
    opts?.unset === undefined
      ? []
      : (Array.isArray(opts.unset) ? opts.unset : [opts.unset]).filter(
          isString
        );
  const prefixSlot = (path: Path) => {
    const idx = path.at(-1);
    if (idx === undefined) return undefined;
    if (path.length === 1) {
      return draft.activeSchema.rootConstraint?.prefix[idx];
    }
    const parent = getNode(draft, path.slice(0, -1), root);
    return isElementNode(parent)
      ? draft.activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx]
      : undefined;
  };
  for (const [, path] of matched) {
    if (prefixSlot(path) || path.length <= 1) continue;
    const parent = getNode(draft, path.slice(0, -1), root);
    if (
      isElementNode(parent) &&
      !draft.activeSchema.allowsElementType(parent.type, defaultType)
    ) {
      return false;
    }
  }
  for (const [node, path] of matched) {
    const slot = prefixSlot(path);
    const targetType = slot ? slot.type : defaultType;
    const patch: Record<string, unknown> = {};
    if (node.type !== targetType) patch.type = targetType;
    if (slot) {
      for (const [pk, pv] of Object.entries(slot.properties)) {
        if ((node as Record<string, unknown>)[pk] !== pv) patch[pk] = pv;
      }
    }
    for (const k of unsetKeys) {
      if (
        k !== 'type' &&
        k !== 'children' &&
        !(slot && Object.hasOwn(slot.properties, k)) &&
        Object.hasOwn(node, k)
      ) {
        patch[k] = undefined;
      }
    }
    if (Object.keys(patch).length) tx.setNodeProps(path, patch, root);
  }
  return true;
};

export const blocksSet = (
  tx: Transaction,
  props: Readonly<Record<string, unknown>>,
  opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const root = normalizeRoot(opts?.root ?? explicitRootOf(draft.curSel));
  const at = opts?.at;
  const direct = Array.isArray(at)
    ? at
    : isString(at)
      ? nodesGet(tx, at, { root })?.[1]
      : undefined;
  if (direct) {
    tx.setNodeProps(direct, props, root);
    return true;
  }
  const sel = isRangeLike(at) ? (at as Selection) : draft.curSel;
  const targets =
    sel?.kind === 'node'
      ? sel.paths
      : sel?.kind === 'text'
        ? nodesBlocks(tx, {
            at: sel,
            match: opts?.match as any,
            mode: 'lowest',
            root,
          }).map(([, p]) => p)
        : [];
  if (!targets.length) return false;
  for (const p of targets) tx.setNodeProps(p, props, root);
  return true;
};

export const breakExit = (
  tx: Transaction,
  opts?: {
    readonly at?: Path | Point | Selection | null;
    readonly before?: boolean;
    readonly defaultType?: string;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly root?: string;
  }
): boolean => {
  const draft = getTxDraft(tx);
  const at = opts?.at;
  const nodeSel = nodeSelectionAt(draft, at);
  let startPath: Path | null = null;
  let selRoot = normalizeRoot(opts?.root);
  if (Array.isArray(at)) {
    startPath = at;
    selRoot ??= getSelectionRoot(draft, draft.curSel);
  } else if (nodeSel?.paths.length) {
    startPath = nodeSel.paths[0];
    selRoot ??= getSelectionRoot(draft, nodeSel as Selection);
  } else {
    const pt = resolveActiveTextPoint(draft, at, opts?.root);
    if (pt) ({ path: startPath, root: selRoot } = pt);
  }
  if (!startPath?.length) return false;

  const defaultType = opts?.defaultType ?? getDefaultBlockType(draft);
  const direct = getNode(draft, startPath, selRoot);
  const leafBlockPath =
    isElementNode(direct) && !draft.activeSchema.isInline(direct.type)
      ? startPath
      : enclosingBlock(draft, startPath, selRoot);
  const parentBlockStatus = (path: Path): 'allowed' | 'disallowed' | 'full' => {
    const schema = draft.activeSchema;
    if (path.length <= 1) {
      if (selRoot && selRoot !== 'main') return 'allowed';
      if (!schema.allowsElementType('root', defaultType)) return 'disallowed';
      return isNumber(schema.rootMax) &&
        getRootChildren(draft, selRoot).length >= schema.rootMax
        ? 'full'
        : 'allowed';
    }
    const parent = getNode(draft, path.slice(0, -1), selRoot);
    if (
      !isElementNode(parent) ||
      !schema.allowsElementType(parent.type, defaultType)
    ) {
      return 'disallowed';
    }
    const max = (
      schema.element(parent.type) as { contentMax?: number } | undefined
    )?.contentMax;
    return isNumber(max) && parent.children.length >= max ? 'full' : 'allowed';
  };
  const match = isFunction(opts?.match);
  let exitedPath: Path | null = null;
  const depth = leafBlockPath.length;
  for (let i = match || depth <= 1 ? depth : depth - 1; i >= 1; i -= 1) {
    const cand = leafBlockPath.slice(0, i);
    if (match) {
      const node = getNode(draft, cand, selRoot);
      if (!isElementNode(node) || !opts.match(node, cand)) continue;
    }
    const status = parentBlockStatus(cand);
    if (status === 'allowed') {
      exitedPath = cand;
      break;
    }
    if (!match && status === 'full') return false;
  }
  if (!exitedPath || !getNode(draft, exitedPath, selRoot)) return false;
  const [parentPath, idx] = parentAndIndex(exitedPath);
  const insertIdx = opts?.before ? idx : idx + 1;
  tx.insertNodes(
    parentPath,
    insertIdx,
    [{ children: [{ text: '' }], type: defaultType }],
    selRoot
  );
  selectBlockStart(draft, [...parentPath, insertIdx], selRoot);
  return true;
};

export const breakInsert = (
  tx: Transaction,
  opts?: {
    readonly at?: Path | Point | Selection | null;
    readonly root?: string;
    readonly splitReset?: { readonly unset?: readonly string[] };
  }
) => {
  const draft = getTxDraft(tx);
  const pt = resolveActiveTextPoint(draft, opts?.at, opts?.root);
  if (!pt) return;
  const selRoot = pt.root;
  const crossesBlocks =
    !opts?.at &&
    draft.curSel?.kind === 'text' &&
    pathCompare(
      draft.curSel.anchor.path.slice(0, -1),
      draft.curSel.focus.path.slice(0, -1)
    ) !== 0;
  let splitPt: Point = { offset: pt.offset, path: pt.path };
  if (
    !opts?.at &&
    draft.curSel?.kind === 'text' &&
    isRangeExpanded(draft.curSel.anchor, draft.curSel.focus)
  ) {
    const collapsed = deletion(draft).deleteExpandedTextRange(
      draft.curSel.anchor,
      draft.curSel.focus,
      draft.curSel.root
    );
    if (!collapsed) return;
    splitPt = collapsed;
  }
  const blockPath = splitPt.path.length
    ? enclosingBlock(draft, splitPt.path, selRoot)
    : [0];
  const nextBlockPath: Path = [
    ...blockPath.slice(0, -1),
    (blockPath.at(-1) ?? 0) + 1,
  ];
  const owner = getNode(draft, blockPath, selRoot);
  if (isElementNode(owner) && draft.activeSchema.isVoid(owner.type)) {
    breakExit(tx, { at: blockPath, root: selRoot });
    return;
  }
  const exit =
    isElementNode(owner) && draft.activeSchema.nodes.get(owner.type)?.isolating;
  if (splitPt.path.length > blockPath.length + 1) {
    const inlineIdx = splitPt.path[blockPath.length] ?? 0;
    const leaf = getNode(draft, splitPt.path, selRoot);
    const blockChildCount = isElementNode(owner) ? owner.children.length : 0;
    if (
      isTextNode(leaf) &&
      splitPt.offset > 0 &&
      splitPt.offset < leaf.text.length
    ) {
      tx.splitLeaf(splitPt.path, splitPt.offset, selRoot);
      for (let curPath = splitPt.path; curPath.length > blockPath.length;) {
        const [parentPath, idx] = parentAndIndex(curPath);
        tx.splitNode(parentPath, idx + 1, undefined, selRoot);
        curPath = parentPath;
      }
    } else {
      const before = isTextNode(leaf) && splitPt.offset === 0;
      const index = before ? inlineIdx : inlineIdx + 1;
      if (before ? index === 0 : index >= blockChildCount) {
        const [parent, blockIndex] = parentAndIndex(blockPath);
        tx.insertNodes(
          parent,
          blockIndex + (before ? 0 : 1),
          [
            {
              children: [{ text: '' }],
              type: isElementNode(owner) ? owner.type : 'paragraph',
            },
          ],
          selRoot
        );
      } else tx.splitNode(blockPath, index, undefined, selRoot);
    }
  } else tx.splitNode(splitPt.path, splitPt.offset, undefined, selRoot);
  const task = getNode(draft, blockPath, selRoot);
  const resetTask =
    isElementNode(task) && task.listType === 'task' && task.checked === true;
  if (resetTask || opts?.splitReset) {
    const tail = getNode(draft, nextBlockPath, selRoot);
    const atStart =
      !crossesBlocks &&
      splitPt.offset === 0 &&
      isElementNode(tail) &&
      tail.children.some((c) => isElementNode(c) || c.text.length > 0) &&
      splitPt.path.slice(blockPath.length).every((index) => index === 0);
    const at = atStart ? blockPath : nextBlockPath;
    if (resetTask) tx.setNodeProps(at, { checked: false }, selRoot);
    if (opts?.splitReset) {
      blocksReset(tx, { at, root: selRoot, unset: opts.splitReset.unset });
    }
  }
  if (exit) {
    const next = getNode(draft, nextBlockPath, selRoot);
    const parent =
      blockPath.length > 1
        ? getNode(draft, blockPath.slice(0, -1), selRoot)
        : null;
    const type = isElementNode(parent)
      ? draft.activeSchema.nodes.get(parent.type)?.defaultChild
      : draft.activeSchema.rootConstraint?.remainderDefault?.type;
    if (isElementNode(next)) {
      nodesReplace(
        tx,
        { type: type ?? 'paragraph', children: next.children },
        { at: nextBlockPath, root: selRoot }
      );
    }
  }
  selectBlockStart(draft, nextBlockPath, selRoot);
};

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

type PointTarget = Path | Descendant | NodeKey | string;

const siblingPoint = (
  draft: TxDraft,
  before: boolean,
  target: PointTarget,
  root?: string
): Point | null => {
  const loc = resolveLocationPath(draft, target, root);
  if (!loc?.path.length) return null;
  const normRoot = normalizeRoot(loc.root ?? root);
  const [parent, index] = parentAndIndex(loc.path);
  if (before && !index) return null;
  const path = [...parent, index + (before ? -1 : 1)];
  const node = getNode(draft, path, normRoot);
  return isTextNode(node)
    ? { offset: before ? node.text.length : 0, path, ...optRoot(normRoot) }
    : before
      ? findEdgeTextPoint(draft, path, true, normRoot)
      : null;
};

const edgePoint = (
  draft: TxDraft,
  isLast: boolean,
  target?: PointTarget,
  root?: string
): Point | null => {
  const loc =
    target === undefined
      ? { path: [] as Path, root }
      : resolveLocationPath(draft, target, root);
  return loc
    ? findEdgeTextPoint(draft, loc.path, isLast, loc.root ?? root)
    : null;
};

export const pointsAfter = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(getTxDraft(tx), false, t, r);
export const pointsBefore = (tx: Transaction, t: PointTarget, r?: string) =>
  siblingPoint(getTxDraft(tx), true, t, r);
export const pointsEnd = (tx: Transaction, t?: PointTarget, r?: string) =>
  edgePoint(getTxDraft(tx), true, t, r);
export const pointsStart = (tx: Transaction, t?: PointTarget, r?: string) =>
  edgePoint(getTxDraft(tx), false, t, r);
