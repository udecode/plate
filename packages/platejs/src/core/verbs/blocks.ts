import { pathCompare } from '../clone';
import type { Editor } from '../editor-types';
import { isNumber, isObj, isString } from '../plugin-utils';
import { nodesBlocks, nodesGet } from '../queries/nodes';
import {
  getTxScope,
  HIDDEN_VIEW_SEL,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParent,
  resolveVerbOpts,
  type RawPath,
} from '../scope-coords';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import { INVALID_ROOT, isRangeLike } from '../tx-delete';
import {
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  getDefaultBlockType,
  getNode,
  getRootChildren,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import { selectEdge } from '../tx-selection';
import type { NodeLocation, Transaction } from '../tx-types';
import { dedupeNodeSelectionPaths } from '../tx-utils';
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
import { nodeSelectionAt, resolveLocationPath } from './resolve';
import { copyWithRoots, sliceTransformHooks } from './slice-helpers';

/** Duplicates the targeted or selected blocks within a transaction. */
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
  const scope = getTxScope(tx);
  let effectiveOpts = opts;
  let scopedBlockTarget: RawPath | null = null;
  if (scope) {
    const viewSel = scope.isProjected ? scope.getViewSelection() : null;
    if (
      scope.isProjected &&
      opts?.at === undefined &&
      draft.curSel !== null &&
      !viewSel
    ) {
      return false;
    }
    if (scope.isProjected) {
      if (
        opts?.at === undefined &&
        viewSel?.kind === 'text' &&
        viewSel.anchor.path.length
      ) {
        const selRoot = scope.resolveRoot(opts?.root ?? viewSel.root);
        scopedBlockTarget = scope.toRawPath(
          [viewSel.anchor.path[0]],
          'node',
          selRoot
        );
      } else if (isRangeLike(opts?.at) && opts.at.anchor.path.length) {
        const rangeRoot = scope.resolveRoot(
          opts.root ?? explicitRootOf(opts.at)
        );
        scopedBlockTarget = scope.toRawPath(
          [opts.at.anchor.path[0]],
          'node',
          rangeRoot
        );
      }
    }
    effectiveOpts = scope.toRawOpts(opts);
    if (scopedBlockTarget) {
      effectiveOpts = { ...effectiveOpts, at: scopedBlockTarget };
    }
  }
  const intercepted = runVerbInterceptor(draft, blocksDuplicate, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return intercepted as Path | false;
  const rawTx = draft.txHandle;
  const src = effectiveOpts?.at ?? draft.curSel;
  let root = normalizeRoot(effectiveOpts?.root ?? explicitRootOf(src));
  const nodeSel = nodeSelectionAt(draft, src);
  let targetPaths: readonly Path[] = [];
  if (nodeSel?.paths.length) targetPaths = nodeSel.paths;
  else if (Array.isArray(src)) {
    if (src.length) targetPaths = [src];
  } else if (isString(src)) {
    const found = resolveLocationPath(draft, src, effectiveOpts?.root);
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
  if (scope?.isProjected) {
    for (const p of deduped) {
      scope.assertSubtreeFullyVisible(mintRawPath(p), root);
    }
  }
  const nodesToDup = deduped.flatMap((p) => {
    const n = getNodeAtDoc(draft.curValue, p, root);
    return n ? [n] : [];
  });
  const lastPath = deduped.at(-1);
  if (!nodesToDup.length || !lastPath) return false;
  const parentPath = (effectiveOpts?.to ?? lastPath).slice(0, -1);
  const index = effectiveOpts?.to?.at(-1) ?? (lastPath.at(-1) ?? 0) + 1;
  const editor = draft.params.editor as Editor | undefined;
  const hooks = editor ? sliceTransformHooks(draft) : [];
  if (editor) {
    for (const h of hooks) {
      const res = h.beforeDuplicate?.({
        editor,
        nodes: nodesToDup,
        parentPath,
        root,
        tx: rawTx,
      });
      if (res !== undefined) return res;
    }
  }
  const cloned = copyWithRoots(draft, nodesToDup);
  rawTx.insertNodes(parentPath, index, cloned, root);
  if (editor) {
    const insertedNodes = cloned.map(
      (_, i) =>
        getNodeAtDoc(draft.curValue, [...parentPath, index + i], root) ??
        cloned[i]
    );
    for (const h of hooks) {
      h.afterDuplicate?.({
        cloned: insertedNodes,
        editor,
        index,
        nodes: nodesToDup,
        parentPath,
        root,
        tx: rawTx,
      });
    }
  }
  const insertedPath: RawPath = mintRawPath([...parentPath, index]);
  if (effectiveOpts?.select) selectEdge(draft, insertedPath, root, false);
  return insertedPath;
};

/** Inserts one or more blocks into a transaction. */
export const blocksInsert = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly after?: Path | Point | Selection | NodeKey | string;
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly before?: Path | Point | Selection | NodeKey | string;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const scope = getTxScope(tx);
  let inputNodes = nodes;
  let effectiveOpts = opts;
  if (scope) {
    if (scope.isProjected && scope.hasInsertProjection) {
      inputNodes = Array.isArray(nodes)
        ? nodes.map(scope.prepareInsertBlock)
        : scope.prepareInsertBlock(nodes as Descendant);
    }
    effectiveOpts = scope.toRawOpts(opts, true);
    if (
      scope.isProjected &&
      opts?.after === undefined &&
      opts?.before === undefined &&
      opts?.at === undefined &&
      draft.curSel !== null &&
      !scope.getViewSelection()
    ) {
      return false;
    }
  }
  const intercepted = runVerbInterceptor(draft, blocksInsert, [
    draft.txHandle,
    inputNodes,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return intercepted as Path | false;
  const rawTx = draft.txHandle;
  const list = Array.isArray(inputNodes) ? inputNodes : [inputNodes];
  if (!list.length) return false;
  const ref =
    effectiveOpts?.after ?? effectiveOpts?.before ?? effectiveOpts?.at;
  const resolvedRoot = resolveTxTarget(
    draft,
    effectiveOpts?.root ??
      (Array.isArray(ref) &&
      draft.curSel?.kind === 'text' &&
      effectiveOpts?.at === undefined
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
  if (isRangeLike(ref) && !getNodeAtDoc(draft.curValue, ref.focus.path, root)) {
    return false;
  }
  const implicit =
    ref === undefined &&
    matchingTextSelection(draft, effectiveOpts?.root, root);
  let path: RawPath | undefined =
    loc?.path ?? (implicit ? mintRawPath(implicit.anchor.path) : undefined);
  if (path && effectiveOpts?.at === undefined) {
    const node = getNode(draft, path, root);
    if (!node) return false;
    if (isTextNode(node)) path = rawParent(path);
  }
  const parentPath: RawPath | undefined = path ? rawParent(path) : undefined;
  const current = path ? getNode(draft, path, root) : null;
  const candidate = list[0];
  const empty =
    isElementNode(current) &&
    current.children.every((c) => isTextNode(c) && !c.text);
  const after =
    effectiveOpts?.before === undefined && effectiveOpts?.at === undefined;
  const replace = after && (effectiveOpts?.replaceEmpty ?? Boolean(implicit));
  if (
    path &&
    empty &&
    list.length === 1 &&
    isElementNode(candidate) &&
    current.type === candidate.type &&
    current.listType === candidate.listType &&
    replace &&
    effectiveOpts?.reuse !== false &&
    effectiveOpts?.replaceEmpty === true &&
    !draft.activeSchema.isVoid(current)
  ) {
    const { children: _c, type: _t, ...props } = candidate;
    if (Object.keys(props).length) rawTx.setNodeProps(path, props, root);
    if (effectiveOpts.select) selectEdge(draft, path, root, false);
    return path;
  }
  const replacedEmpty = Boolean(
    replace &&
    empty &&
    current.type === 'paragraph' &&
    (!current.listType || effectiveOpts?.reuse !== false)
  );
  const index = path
    ? (path.at(-1) ?? 0) + (after && !replacedEmpty ? 1 : 0)
    : getRootChildren(draft, root).length;
  if (parentPath?.length) {
    const parent = getNode(draft, parentPath, root);
    if (
      !isElementNode(parent) ||
      !draft.activeSchema.canPlace(list, { parent, replace: replacedEmpty })
    ) {
      return false;
    }
  }
  const safeParent: RawPath = parentPath ?? RAW_ROOT_PATH;
  const hadSelInReplaced = Boolean(
    replacedEmpty &&
    draft.curSel?.kind === 'text' &&
    draft.curSel.anchor.path.length > 0 &&
    pathCompare(draft.curSel.anchor.path.slice(0, safeParent.length + 1), [
      ...safeParent,
      index,
    ]) === 0
  );
  if (replacedEmpty) rawTx.removeNodes(safeParent, index, 1, root);
  rawTx.insertNodes(safeParent, index, list, root);
  const insertedPath = rawChild(safeParent, index);
  if (effectiveOpts?.select || hadSelInReplaced) {
    selectEdge(draft, insertedPath, root, false);
  }
  return insertedPath;
};

/** Resets targeted blocks to the default paragraph type in a transaction. */
export const blocksReset = (
  tx: Transaction,
  opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  const intercepted = runVerbInterceptor(draft, blocksReset, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return Boolean(intercepted);
  const rawTx = draft.txHandle;
  let root = normalizeRoot(
    effectiveOpts?.root ??
      explicitRootOf(effectiveOpts?.at) ??
      explicitRootOf(draft.curSel)
  );
  let at = effectiveOpts?.at;
  const selection = nodeSelectionAt(draft, at);
  let matched: Array<readonly [ElementNode, Path]>;
  if (selection && (at !== undefined || selection.paths.length)) {
    const seen = new Set<string>();
    matched = [];
    for (const path of selection.paths) {
      for (const entry of nodesBlocks(rawTx, {
        at: path,
        mode: 'lowest',
        root,
      })) {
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
    matched = nodesBlocks(rawTx, {
      at: at as NodeLocation,
      mode: 'lowest',
      root,
    });
  }
  if (!matched.length) return false;
  const defaultType = getDefaultBlockType(draft);
  const unsetKeys =
    effectiveOpts?.unset === undefined
      ? []
      : (Array.isArray(effectiveOpts.unset)
          ? effectiveOpts.unset
          : [effectiveOpts.unset]
        ).filter(isString);
  const prefixSlot = (path: Path) => {
    const idx = path.at(-1);
    if (idx === undefined) return undefined;
    if (path.length === 1) {
      return draft.activeSchema.rootConstraint?.prefix[idx];
    }
    const parent = getNodeAtDoc(draft.curValue, path.slice(0, -1), root);
    return isElementNode(parent)
      ? draft.activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx]
      : undefined;
  };
  for (const [, path] of matched) {
    if (prefixSlot(path) || path.length <= 1) continue;
    const parent = getNodeAtDoc(draft.curValue, path.slice(0, -1), root);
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
    if (Object.keys(patch).length) rawTx.setNodeProps(path, patch, root);
  }
  return true;
};

/** Sets block properties or block type on targeted blocks in a transaction. */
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
  const effectiveOpts = resolveVerbOpts(tx, draft, opts);
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  const intercepted = runVerbInterceptor(draft, blocksSet, [
    draft.txHandle,
    props,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return Boolean(intercepted);
  const rawTx = draft.txHandle;
  const root = normalizeRoot(
    effectiveOpts?.root ?? explicitRootOf(draft.curSel)
  );
  const at = effectiveOpts?.at;
  const direct = Array.isArray(at)
    ? at
    : isString(at)
      ? nodesGet(rawTx, at, root)?.[1]
      : undefined;
  if (direct) {
    if (effectiveOpts?.match) {
      const node = getNodeAtDoc(draft.curValue, direct, root);
      if (!node || !effectiveOpts.match(node, direct)) return false;
    }
    rawTx.setNodeProps(direct, props, root);
    return true;
  }
  const sel =
    isRangeLike(at) || (isObj(at) && (at as Selection).kind === 'node')
      ? (at as Selection)
      : draft.curSel;
  const targets =
    sel?.kind === 'node'
      ? sel.paths
      : isRangeLike(sel)
        ? nodesBlocks(rawTx, {
            at: sel,
            match: effectiveOpts?.match as any,
            mode: 'lowest',
            root,
          }).map(([, p]) => p)
        : [];
  if (!targets.length) return false;
  for (const p of targets) rawTx.setNodeProps(p, props, root);
  return true;
};
