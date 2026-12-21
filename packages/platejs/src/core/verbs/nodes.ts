import {
  cloneValue,
  pathCompare,
  pathEquals,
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
import { isNumber, isObj, isString } from '../plugin-utils';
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
  canInsertNodesAt,
  childrenAt,
  cloneInsertedNodes,
  collectExclusiveChildRoots,
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  insertNodes,
  matchingTextSelection,
  moveNode,
  pushRootStep,
  removeNodes,
  resolveTxTarget,
  splitLeaf,
} from '../tx-operations';
import type {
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
  type Path,
  type Point,
  type Selection,
} from '../types';
import { beginSuggestion, deletion, insertInlineAtPoint } from './delete';
import {
  applyRangeMarkPatch,
  mergeAdjacentEqualMarkLeaves,
  mergeTouchedLeafParents,
  trackLeafParent,
} from './marks';
import { pointsStart } from './points';
import {
  getSelectionRoot,
  selectEdge,
  setCollapsedSelection,
  setSelection,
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
  matchingAncestor(
    draft,
    path,
    root,
    (n) => isElementNode(n) && !draft.activeSchema.isInline(n.type),
    2
  )?.[0] ?? path.slice(0, 1);

export const nodeSelectionAt = (draft: TxDraft, at: unknown) =>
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
  const [parentPath, idx] = parentAndIndex(at);
  if (
    replacement.length > 0 &&
    !canInsertNodesAt(draft, parentPath, replacement, targetRoot)
  ) {
    return false;
  }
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

export function* walkNodeEntries(
  getNodeAtPath: (path: Path) => Descendant | null,
  blockCount: number,
  getBlockAt: (index: number) => Descendant | undefined,
  opts?: {
    readonly bounds?: readonly [Path, Path] | null;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly onVisit?: (checkRange: boolean) => void;
    readonly scopePath?: Path | null;
    readonly types?: ReadonlySet<string> | null;
  }
): IterableIterator<readonly [Descendant, Path]> {
  const {
    bounds = null,
    match,
    onVisit,
    scopePath = null,
    types = null,
  } = opts ?? {};
  function* visit(
    item: Descendant,
    p: Path,
    checkRange: boolean
  ): IterableIterator<readonly [Descendant, Path]> {
    onVisit?.(checkRange);
    if (
      checkRange &&
      bounds &&
      !intersectsRange(p, bounds) &&
      !pathStartsWith(p, bounds[1])
    ) {
      return;
    }
    if (
      (!types || (isElementNode(item) && types.has(item.type))) &&
      (!match || match(item, p))
    ) {
      yield [item, p] as const;
    }
    if (
      isElementNode(item) &&
      !(
        checkRange &&
        bounds &&
        p.length >= bounds[1].length &&
        pathCompare(p, bounds[1]) >= 0
      )
    ) {
      for (let i = 0; i < item.children.length; i += 1) {
        yield* visit(item.children[i], [...p, i], checkRange);
      }
    }
  }
  if (scopePath?.length) {
    const target = getNodeAtPath(scopePath);
    if (target) yield* visit(target, [...scopePath], false);
    return;
  }
  const from = bounds?.[0].length ? Math.max(0, bounds[0][0]) : 0;
  const to = bounds?.[1].length
    ? Math.min(blockCount - 1, bounds[1][0])
    : blockCount - 1;
  for (let i = from; i <= to; i += 1) {
    const blk = getBlockAt(i);
    if (blk) yield* visit(blk, [i], Boolean(bounds));
  }
}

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

export const nodesFind = (tx: Transaction, opts?: NodesMatchOpts) => {
  const draft = getTxDraft(tx);
  const effectiveOpts =
    opts?.at === undefined &&
    draft.curSel?.kind === 'text' &&
    (opts?.root === undefined ||
      normalizeRoot(opts.root) === normalizeRoot(draft.curSel.root))
      ? { ...opts, at: draft.curSel }
      : opts;
  const first = nodesEntries(tx, effectiveOpts).next();
  return first.done ? undefined : first.value;
};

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
  return deletion(draft).deleteExpandedTextRange(sel.anchor, sel.focus, root);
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
  const removeSingle = (path: Path, targetRoot?: string) => {
    if (!path.length || !getNode(draft, path, targetRoot)) return;
    const [parentPath, idx] = parentAndIndex(path);
    const prevSel = draft.curSel;
    const normTarget = normalizeRoot(targetRoot);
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
  };
  const removeMany = (paths: readonly Path[], targetRoot?: string) => {
    for (let i = paths.length - 1; i >= 0; i -= 1) {
      removeSingle(paths[i], targetRoot);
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
  if (loc?.path.length) removeSingle(loc.path, loc.root);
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
    const entries = [
      ...nodesEntries(tx, {
        at: resolvedAt,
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
  if (opts?.match) {
    const hit = resolveWrapTarget(draft, { match: opts.match, root: normRoot });
    if (hit) setPropsAndMerge(tx, draft, hit[0], props, hit[2]);
    return;
  }
  const loc = resolveNodeTarget(draft, opts?.at, normRoot);
  if (loc) setPropsAndMerge(tx, draft, loc.path, props, loc.root);
};

export const nodesSome = (tx: Transaction, opts?: TxNodeQueryOptions) => {
  const draft = getTxDraft(tx);
  return !nodesEntries(
    tx,
    opts && opts.at === undefined && draft.curSel?.kind === 'text'
      ? { ...opts, at: draft.curSel }
      : opts
  ).next().done;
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
        tx.splitLeaf(pt.path, pt.offset, splitRoot);
        tx.splitNode(blockPath, leafIdx + 1, undefined, splitRoot);
      } else {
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
      }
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
  const patch = Object.fromEntries(
    (Array.isArray(keys) ? keys : [keys]).map((k) => [k, undefined])
  );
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
  if (loc) setPropsAndMerge(tx, draft, loc.path, patch, loc.root);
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
  if (!opts?.at) {
    const targetRoot = resolveTxTarget(draft, opts?.root, undefined);
    const getSel = () =>
      targetRoot === INVALID_ROOT
        ? null
        : matchingTextSelection(draft, opts?.root, targetRoot);
    if (opts?.split && draft.activeSchema.isInline(wrapper.type)) {
      if (targetRoot === INVALID_ROOT) return false;
      const selectedRange = () => {
        const sel = getSel();
        if (!sel || !isRangeExpanded(sel.anchor, sel.focus)) return null;
        const [startPt, endPt] = orderRangePoints(sel.anchor, sel.focus);
        const blockPath = enclosingBlock(draft, startPt.path, targetRoot);
        return pathCompare(
          blockPath,
          enclosingBlock(draft, endPt.path, targetRoot)
        ) === 0
          ? { blockPath, endPt, sel, startPt }
          : null;
      };
      let range = selectedRange();
      if (!range) return false;
      if (opts.replace) {
        for (const p of [
          ...nodesEntries(tx, { at: range.sel, root: targetRoot }),
        ]
          .filter(([n]) => isElementNode(n) && n.type === wrapper.type)
          .map(([, entryPath]) => entryPath)
          .sort((a, b) => pathCompare(b, a))) {
          nodesUnwrap(tx, { at: p, root: targetRoot });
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
      const startLeaf = getNode(draft, startPt.path, targetRoot);
      const endLeaf = sameLeaf
        ? startLeaf
        : getNode(draft, endPt.path, targetRoot);
      if (!isTextNode(startLeaf) || !isTextNode(endLeaf)) return false;
      let firstIdx = initFirst;
      let lastIdx = endPt.path.at(-1) ?? 0;
      const endSplit = endPt.offset > 0 && endPt.offset < endLeaf.text.length;
      if (endSplit) splitLeaf(draft, endPt.path, endPt.offset, targetRoot);
      else if (endPt.offset === 0) lastIdx -= 1;
      const startLen =
        sameLeaf && endSplit ? endPt.offset : startLeaf.text.length;
      if (startPt.offset > 0 && startPt.offset < startLen) {
        splitLeaf(draft, startPt.path, startPt.offset, targetRoot);
        firstIdx += 1;
        lastIdx += 1;
      } else if (!sameLeaf && startPt.offset >= startLen && startLen > 0) {
        firstIdx += 1;
      }
      if (firstIdx > lastIdx) return false;
      const parentNode = getNode(draft, parentPath, targetRoot);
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
      removeNodes(
        draft,
        parentPath,
        firstIdx,
        lastIdx - firstIdx + 1,
        targetRoot
      );
      insertNodes(draft, parentPath, firstIdx, replacement, targetRoot);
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
                  (n) =>
                    isElementNode(n) && !draft.activeSchema.isInline(n.type)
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
  }
  return replaceWrapNode(
    draft,
    opts,
    (target) => [{ ...cloneValue(wrapper), children: [cloneValue(target)] }],
    (at, p) => pathStartsWith(p, at),
    (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
  );
};
