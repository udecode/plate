import { getNodeAt, pathCompare } from '../clone';
import { isNumber, isString } from '../plugin-utils';
import { nodesBlocks, nodesEntries } from '../queries/nodes';
import {
  getTxScope,
  HIDDEN_VIEW_SEL,
  rawChild,
  rawParentAndIndex,
  resolveVerbOpts,
  type RawPath,
} from '../scope-coords';
import { selectedCells } from '../selected-cells';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import { isRangeLike, orderRangePoints } from '../tx-delete';
import {
  getTxDraft,
  isTxIntercepted,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  canInsertNodesAt,
  childrenAt,
  cloneInsertedNodes,
  collectExclusiveChildRoots,
  getNode,
  pushRootStep,
} from '../tx-operations';
import type { NodeLocation, Transaction, TxDraft } from '../tx-types';
import { isUnknownPreserveSchema } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
} from '../types';
import {
  applyRangeMarkPatch,
  mergeAdjacentEqualMarkLeaves,
  mergeTouchedLeafParents,
  trackLeafParent,
} from './marks';
import {
  resolveLocationPath,
  resolveNodeTarget,
  resolveWrapTarget,
} from './resolve';
import { nodesEqual } from './slice-hooks';

export type NodesSetOpts = {
  readonly at?: any;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly root?: string;
  readonly split?: boolean;
  readonly type?: unknown;
  readonly voids?: boolean;
};

/** Replaces a targeted node with new node(s) in a transaction. */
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
  const scope = getTxScope(tx);
  let effectiveOpts = opts;
  if (scope) {
    effectiveOpts = scope.toRawOpts(opts);
  }
  const intercepted = runVerbInterceptor(draft, nodesReplace, [
    draft.txHandle,
    nodes,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const loc = resolveLocationPath(
    draft,
    effectiveOpts?.at,
    normalizeRoot(effectiveOpts?.root)
  );
  if (!loc?.path.length) return;
  const list = Array.isArray(nodes) ? nodes : [nodes];
  const [parentPath, idx] = rawParentAndIndex(loc.path);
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
    if (effectiveOpts?.foldIntoInsert && list.length === 1) {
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
    rawTx.removeNodes(parentPath, idx, 1, loc.root);
    rawTx.insertNodes(parentPath, idx, list, loc.root);
  }
  if (parentPath.length) {
    mergeAdjacentEqualMarkLeaves(draft, parentPath, loc.root);
  }
};

/** Replaces all children of a targeted element node in a transaction. */
export const nodesReplaceChildren = (
  tx: Transaction,
  nodes: readonly Descendant[],
  opts?: {
    readonly at?: NodeLocation;
    readonly count?: number;
    readonly index?: number;
    readonly preserveKeys?: boolean;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  const isRootAt =
    opts?.at === undefined || (Array.isArray(opts.at) && opts.at.length === 0);

  if (scope?.isProjected) {
    let normRoot = scope.resolveRoot(opts?.root);
    let viewParentPath: Path = [];
    let viewChildren: readonly Descendant[];
    if (isRootAt) {
      viewChildren = scope.getViewChildren(normRoot);
    } else {
      const { at } = opts;
      if (Array.isArray(at)) {
        viewParentPath = at;
      } else if (
        typeof at === 'object' &&
        at !== null &&
        Array.isArray((at as { path?: unknown }).path)
      ) {
        normRoot = scope.resolveRoot(
          (at as { root?: string }).root ?? opts.root
        );
        viewParentPath = (at as { path: Path }).path;
      } else {
        const atRec =
          typeof at === 'object' && at !== null
            ? (at as { id?: unknown; root?: unknown })
            : null;
        const target =
          atRec && isString(atRec.id) && !('children' in atRec) ? atRec.id : at;
        const hit = scope.findViewEntry(
          target,
          atRec && isString(atRec.root) ? atRec.root : opts.root,
          true
        );
        if (!hit) {
          scope.toRawAt(at, opts.root);
          return;
        }
        viewParentPath = hit[1];
        normRoot = hit[2];
      }
      scope.toRawPath(viewParentPath, 'node', normRoot);
      const viewParent = getNodeAt(
        scope.getViewChildren(normRoot),
        viewParentPath
      );
      if (!isElementNode(viewParent)) return;
      viewChildren = viewParent.children;
    }

    const viewStartIdx = opts?.index ?? 0;
    const [parentPath, initialIdx] = rawParentAndIndex(
      scope.toRawPath([...viewParentPath, viewStartIdx], 'insert', normRoot)
    );
    const avail = Math.max(0, viewChildren.length - viewStartIdx);
    const viewRemoveCount =
      opts?.count !== undefined
        ? Math.min(Math.max(0, opts.count), avail)
        : avail;
    const preparedNodes =
      isRootAt && scope.hasInsertProjection
        ? nodes.map(scope.prepareInsertBlock)
        : nodes;
    if (
      opts?.preserveKeys &&
      viewRemoveCount === preparedNodes.length &&
      preparedNodes.every((node, i) =>
        nodesEqual(viewChildren[viewStartIdx + i], node)
      )
    ) {
      return;
    }

    const rawIndices: number[] = [];
    for (let k = 0; k < viewRemoveCount; k += 1) {
      const childRaw = scope.toRawPath(
        [...viewParentPath, viewStartIdx + k],
        'node',
        normRoot
      );
      rawIndices.push(childRaw.at(-1) ?? 0);
    }
    const indices = Array.from(new Set(rawIndices)).sort((a, b) => b - a);
    const rawTx = draft.txHandle;
    const intercepted = isTxIntercepted(draft, nodesReplaceChildren);
    const existingRaw = childrenAt(draft, parentPath, normRoot).length;
    if (
      intercepted &&
      (indices.length <= 1 ||
        indices.every((ri, k) => k === 0 || indices[k - 1] - ri === 1))
    ) {
      nodesReplaceChildren(rawTx, preparedNodes, {
        ...opts,
        at: parentPath,
        count: indices.length,
        index: indices.at(-1) ?? initialIdx,
        root: normRoot,
      });
      return;
    }
    for (const ri of indices) {
      if (intercepted) {
        nodesReplaceChildren(rawTx, [], {
          at: parentPath,
          count: 1,
          index: ri,
          root: normRoot,
        });
      } else rawTx.removeNodes(parentPath, ri, 1, normRoot);
    }
    if (preparedNodes.length > 0) {
      const kept = Math.max(
        0,
        childrenAt(draft, parentPath, normRoot).length -
          (existingRaw - indices.length)
      );
      const insertIdx = (indices.at(-1) ?? initialIdx) + kept;
      if (intercepted) {
        nodesReplaceChildren(rawTx, preparedNodes, {
          at: parentPath,
          count: 0,
          index: insertIdx,
          root: normRoot,
        });
      } else rawTx.insertNodes(parentPath, insertIdx, preparedNodes, normRoot);
    }
    return;
  }

  let effectiveOpts = opts;
  if (scope) {
    effectiveOpts = scope.toRawOpts(opts);
  }
  const intercepted = runVerbInterceptor(draft, nodesReplaceChildren, [
    draft.txHandle,
    nodes,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const loc = resolveLocationPath(
    draft,
    effectiveOpts?.at ?? [],
    normalizeRoot(effectiveOpts?.root)
  );
  if (!loc) return;
  const { path: at, root: normRoot } = loc;
  const startIdx = effectiveOpts?.index ?? 0;
  const existing = childrenAt(draft, at, normRoot).length;
  const avail = Math.max(0, existing - startIdx);
  const removeCount =
    effectiveOpts?.count !== undefined
      ? Math.min(effectiveOpts.count, avail)
      : avail;
  if (
    effectiveOpts?.preserveKeys &&
    removeCount === nodes.length &&
    nodes.every((node, i) =>
      nodesEqual(
        getNode(draft, rawChild(at, startIdx + i), normRoot) ?? undefined,
        node
      )
    )
  ) {
    return;
  }
  if (removeCount > 0) rawTx.removeNodes(at, startIdx, removeCount, normRoot);
  if (nodes.length > 0) {
    const keptDeleted = Math.max(
      0,
      childrenAt(draft, at, normRoot).length - (existing - removeCount)
    );
    rawTx.insertNodes(at, startIdx + keptDeleted, nodes, normRoot);
  }
};

const setPropsAndMerge = (
  rawTx: Transaction,
  draft: TxDraft,
  path: RawPath,
  props: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const text = isTextNode(getNode(draft, path, root));
  rawTx.setNodeProps(path, props, root);
  if (text && path.length > 1) {
    mergeAdjacentEqualMarkLeaves(draft, path.slice(0, -1), root);
  }
};

/** Sets properties on targeted or matching nodes in a transaction. */
export const nodesSet = (
  tx: Transaction,
  props: Readonly<Record<string, unknown>>,
  opts?: NodesSetOpts
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return;
  const intercepted = runVerbInterceptor(draft, nodesSet, [
    draft.txHandle,
    props,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const normRoot = normalizeRoot(effectiveOpts?.root);
  if (effectiveOpts?.type && effectiveOpts.at === undefined) {
    const cells = selectedCells(draft.curSel, (p, r) =>
      getNodeAtDoc(draft.curValue, p, normalizeRoot(r))
    );
    if (
      cells &&
      (effectiveOpts.root === undefined || cells.root === normRoot)
    ) {
      for (const at of cells.paths) {
        nodesSet(rawTx, props, {
          at,
          match: (node, path) =>
            isElementNode(node) &&
            node.type === effectiveOpts.type &&
            (!effectiveOpts.match || effectiveOpts.match(node, path)),
          root: cells.root,
        });
      }
      return;
    }
  }
  if (effectiveOpts?.type && isRangeLike(effectiveOpts.at)) {
    for (const [, path] of nodesBlocks(rawTx, {
      at: effectiveOpts.at,
      root: normRoot,
      type: effectiveOpts.type,
    })) {
      rawTx.setNodeProps(path, props, normRoot);
    }
    return;
  }
  if (effectiveOpts?.split === true && isRangeLike(effectiveOpts.at)) {
    const rangeRoot = normalizeRoot(
      effectiveOpts.root ??
        explicitRootOf(effectiveOpts.at) ??
        explicitRootOf(effectiveOpts.at.anchor)
    );
    const [start, end] = orderRangePoints(
      effectiveOpts.at.anchor,
      effectiveOpts.at.focus
    );
    applyRangeMarkPatch(rawTx, draft, start, end, props, rangeRoot, {
      match: effectiveOpts.match,
    });
    return;
  }
  if (effectiveOpts?.match && effectiveOpts?.at !== undefined) {
    let matchedRoot = normalizeRoot(
      effectiveOpts.root ??
        (Array.isArray(effectiveOpts.at)
          ? undefined
          : explicitRootOf(effectiveOpts.at))
    );
    const loc =
      isString(effectiveOpts.at) || isNumber(effectiveOpts.at)
        ? resolveLocationPath(draft, effectiveOpts.at, matchedRoot)
        : null;
    if ((isString(effectiveOpts.at) || isNumber(effectiveOpts.at)) && !loc) {
      return;
    }
    if (loc) matchedRoot = loc.root;
    const entries = [
      ...nodesEntries(rawTx, {
        at: loc ? loc.path : effectiveOpts.at,
        match: effectiveOpts.match,
        root: matchedRoot,
      }),
    ];
    const touched = new Map<string, Path>();
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const [n, p] = entries[i];
      if (isTextNode(n)) {
        rawTx.setLeafMarks(p, props, matchedRoot);
        trackLeafParent(draft, touched, p);
      } else rawTx.setNodeProps(p, props, matchedRoot);
    }
    mergeTouchedLeafParents(draft, touched, matchedRoot);
    return;
  }
  const hit = effectiveOpts?.match
    ? resolveWrapTarget(draft, { match: effectiveOpts.match, root: normRoot })
    : null;
  const loc = effectiveOpts?.match
    ? hit && { path: hit[0], root: hit[2] }
    : resolveNodeTarget(draft, effectiveOpts?.at, normRoot);
  if (loc) setPropsAndMerge(rawTx, draft, loc.path, props, loc.root);
};

/** Unsets named properties on targeted or matching nodes in a transaction. */
export const nodesUnset = (
  tx: Transaction,
  keys: string | readonly string[],
  opts?: NodesSetOpts
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  if (
    scope?.isProjected &&
    opts?.at === undefined &&
    draft.curSel !== null &&
    !scope.getViewSelection()
  ) {
    return;
  }
  if (
    opts?.at !== undefined ||
    opts?.match !== undefined ||
    opts?.split === true ||
    (opts?.type &&
      selectedCells(draft.curSel, (p, r) =>
        getNodeAtDoc(draft.curValue, p, normalizeRoot(r))
      ))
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
