import { pathIsAncestor, pathStartsWith } from '../clone';
import { nodesBlocks } from '../queries/nodes';
import {
  getTxScope,
  HIDDEN_VIEW_SEL,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParentAndIndex,
  resolveVerbOpts,
  type RawPath,
} from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import { INVALID_ROOT } from '../tx-delete';
import {
  getTxDraft,
  isTxIntercepted,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  matchingTextSelection,
  moveNode,
  resolveTxTarget,
} from '../tx-operations';
import { setCollapsedSelection } from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  optRoot,
  parentAndIndex,
  readRootSafe,
} from '../tx-utils';
import { isElementNode, type Path } from '../types';
import { mergeAdjacentEqualMarkLeaves } from './marks';
import { nodeSelectionAt, resolveNodeTarget } from './resolve';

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

/** Merges the targeted node into its previous sibling in a transaction. */
export const nodesMerge = (
  tx: Transaction,
  opts?: { readonly at?: Path; readonly root?: string }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  let effectiveOpts = opts;
  if (scope) {
    if (scope.isProjected) {
      if (opts?.at !== undefined && !Array.isArray(opts.at)) {
        return;
      }
      const viewSel = scope.getViewSelection();
      if (opts?.at === undefined && draft.curSel !== null && !viewSel) {
        return;
      }
      const viewAt =
        opts?.at ??
        (viewSel?.kind === 'text'
          ? viewSel.anchor.path.slice(0, 1)
          : undefined);
      if (viewAt && !scope.canJoinAt(viewAt, opts?.root)) {
        return;
      }
    }
    effectiveOpts = scope.toRawOpts(opts);
  }
  const intercepted = runVerbInterceptor(draft, nodesMerge, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const targetRoot = resolveTxTarget(
    draft,
    effectiveOpts?.root,
    effectiveOpts?.at
  );
  if (targetRoot === INVALID_ROOT) return;
  const at =
    effectiveOpts?.at ??
    matchingTextSelection(
      draft,
      effectiveOpts?.root,
      targetRoot
    )?.anchor.path.slice(0, 1);
  if (at?.length && (at.at(-1) ?? 0) > 0) rawTx.joinNodes(at, targetRoot);
};

/** Moves targeted nodes to a destination path in a transaction. */
export const nodesMove = (
  tx: Transaction,
  opts?: {
    readonly adjusted?: boolean;
    readonly at?: Path;
    readonly fromRoot?: string;
    readonly root?: string;
    readonly to?: Path;
    readonly toRoot?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  let effectiveOpts = opts;
  if (scope && opts) {
    const base = scope.resolveRoot(opts.root);
    const fromR =
      opts.fromRoot !== undefined ? scope.resolveRoot(opts.fromRoot) : base;
    const toR =
      opts.toRoot !== undefined ? scope.resolveRoot(opts.toRoot) : base;
    if (opts.at && opts.to) {
      const [rawAt, rawTo] = scope.toRawMovePaths(opts.at, opts.to, fromR, toR);
      effectiveOpts = {
        ...opts,
        at: rawAt,
        fromRoot: fromR,
        root: base,
        to: rawTo,
        toRoot: toR,
      };
    } else {
      effectiveOpts = {
        ...opts,
        ...(opts.at ? { at: scope.toRawPath(opts.at, 'node', fromR) } : {}),
        fromRoot: fromR,
        root: base,
        ...(opts.to ? { to: scope.toRawPath(opts.to, 'insert', toR) } : {}),
        toRoot: toR,
      };
    }
  }
  const intercepted = runVerbInterceptor(draft, nodesMove, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  if (!effectiveOpts?.at || !effectiveOpts?.to) return;
  const fromRoot = normalizeRoot(effectiveOpts.fromRoot ?? effectiveOpts.root);
  const toRoot = normalizeRoot(effectiveOpts.toRoot ?? effectiveOpts.root);
  const rawFrom = mintRawPath(effectiveOpts.at);
  const rawTo = mintRawPath(effectiveOpts.to);
  if (
    !getNode(draft, rawFrom, fromRoot) ||
    (toRoot !== undefined && !readRootSafe(draft.curValue.roots, toRoot)) ||
    (!opts?.adjusted && fromRoot === toRoot && pathStartsWith(rawTo, rawFrom))
  ) {
    return;
  }
  let adjustedTo: RawPath = rawTo;
  if (
    !opts?.adjusted &&
    fromRoot === toRoot &&
    rawFrom.length &&
    rawTo.length > rawFrom.length
  ) {
    const [fromParent, fromIdx] = rawParentAndIndex(rawFrom);
    if (
      pathStartsWith(rawTo, fromParent) &&
      fromIdx < rawTo[fromParent.length]
    ) {
      const nextTo = [...rawTo];
      nextTo[fromParent.length] -= 1;
      adjustedTo = mintRawPath(nextTo);
    }
  }
  if (isTxIntercepted(draft)) {
    draft.txHandle.moveNode(rawFrom, adjustedTo, fromRoot, toRoot);
    return;
  }
  moveNode(draft, rawFrom, adjustedTo, fromRoot, toRoot);
};

/** Removes matching or targeted nodes in a transaction. */
export const nodesRemove = (
  tx: Transaction,
  opts?: {
    readonly at?: any;
    readonly match?: (node: any, path: Path) => boolean;
    readonly root?: string;
    readonly type?: unknown;
    readonly voids?: boolean;
  }
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return;
  const intercepted = runVerbInterceptor(draft, nodesRemove, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const removeMany = (paths: readonly Path[], targetRoot?: string) => {
    const normTarget = normalizeRoot(targetRoot);
    for (let i = paths.length - 1; i >= 0; i -= 1) {
      const path = mintRawPath(paths[i]);
      if (!path.length || !getNode(draft, path, targetRoot)) continue;
      const [parentPath, idx] = rawParentAndIndex(path);
      const prevSel = draft.curSel;
      const hadSel =
        parentPath.length > 0 &&
        prevSel?.kind === 'text' &&
        normalizeRoot(prevSel.root) === normTarget &&
        (pathIsAncestor(parentPath, prevSel.anchor.path) ||
          pathIsAncestor(parentPath, prevSel.focus.path));
      rawTx.removeNodes(parentPath, idx, 1, targetRoot);
      if (parentPath.length) {
        mergeAdjacentEqualMarkLeaves(draft, parentPath, targetRoot);
      } else if (!getRootChildren(draft, targetRoot).length) {
        const fallback = draft.activeSchema.createDefaultChild('root');
        if (isElementNode(fallback)) {
          rawTx.insertNodes([], 0, [fallback], targetRoot);
          const firstBlock = rawChild(RAW_ROOT_PATH, 0);
          setCollapsedSelection(
            draft,
            findEdgeTextPoint(draft, firstBlock, false, targetRoot) ?? {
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
  const rawAt = effectiveOpts?.at;
  const nodeSel = nodeSelectionAt(draft, rawAt);
  if (nodeSel) {
    removeMany(
      dedupeNodeSelectionPaths(nodeSel.paths),
      normalizeRoot(nodeSel.root ?? effectiveOpts?.root)
    );
    return;
  }
  if (rawAt === undefined && draft.curSel?.kind === 'text') {
    const targetRoot = normalizeRoot(draft.curSel.root ?? effectiveOpts?.root);
    const blocks = nodesBlocks(rawTx, {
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
  const loc = resolveNodeTarget(
    draft,
    rawAt,
    normalizeRoot(effectiveOpts?.root)
  );
  if (loc?.path.length) removeMany([loc.path], loc.root);
};
