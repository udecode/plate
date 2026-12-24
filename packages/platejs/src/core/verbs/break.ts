import { pathCompare } from '../clone';
import { isFunction, isNumber } from '../plugin-utils';
import {
  HIDDEN_VIEW_SEL,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParent,
  rawParentAndIndex,
  type RawPath,
  rawSlice,
  resolveVerbOpts,
} from '../scope-coords';
import { normalizeRoot } from '../step-validate';
import { isRangeExpanded } from '../tx-delete';
import {
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  getDefaultBlockType,
  getNode,
  getRootChildren,
} from '../tx-operations';
import { getSelectionRoot } from '../tx-selection';
import type { Transaction } from '../tx-types';
import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
} from '../types';
import { blocksReset } from './blocks';
import { deletion } from './delete';
import {
  enclosingBlock,
  nodeSelectionAt,
  resolveActiveTextPoint,
  selectBlockStart,
} from './resolve';
import { nodesReplace } from './set';

/** Exits the current block container by inserting a sibling block in a transaction. */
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
  const effectiveOpts = resolveVerbOpts(tx, draft, opts) as
    | typeof opts
    | typeof HIDDEN_VIEW_SEL;
  if (effectiveOpts === HIDDEN_VIEW_SEL) return false;
  const intercepted = runVerbInterceptor(draft, breakExit, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return Boolean(intercepted);
  const rawTx = draft.txHandle;
  const at = effectiveOpts?.at;
  const nodeSel = nodeSelectionAt(draft, at);
  let startPath: RawPath | null = null;
  let selRoot = normalizeRoot(effectiveOpts?.root);
  if (Array.isArray(at)) {
    selRoot ??= getSelectionRoot(draft, draft.curSel);
    startPath = mintRawPath(at);
  } else if (nodeSel?.paths.length) {
    selRoot ??= getSelectionRoot(draft, nodeSel as Selection);
    startPath = mintRawPath(nodeSel.paths[0]);
  } else {
    const pt = resolveActiveTextPoint(draft, at, effectiveOpts?.root);
    if (pt) ({ path: startPath, root: selRoot } = pt);
  }
  if (!startPath?.length) return false;

  const defaultType = effectiveOpts?.defaultType ?? getDefaultBlockType(draft);
  const direct = getNode(draft, startPath, selRoot);
  const leafBlockPath =
    isElementNode(direct) && !draft.activeSchema.isInline(direct.type)
      ? startPath
      : enclosingBlock(draft, startPath, selRoot);
  const parentBlockStatus = (
    path: RawPath
  ): 'allowed' | 'disallowed' | 'full' => {
    const schema = draft.activeSchema;
    if (path.length <= 1) {
      if (selRoot && selRoot !== 'main') return 'allowed';
      if (!schema.allowsElementType('root', defaultType)) return 'disallowed';
      return isNumber(schema.rootMax) &&
        getRootChildren(draft, selRoot).length >= schema.rootMax
        ? 'full'
        : 'allowed';
    }
    const parent = getNode(draft, rawParent(path), selRoot);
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
  const matchFn = isFunction(effectiveOpts?.match) ? effectiveOpts.match : null;
  let exitedPath: RawPath | null = null;
  const depth = leafBlockPath.length;
  for (let i = matchFn || depth <= 1 ? depth : depth - 1; i >= 1; i -= 1) {
    const cand = rawSlice(leafBlockPath, 0, i);
    if (matchFn) {
      const node = getNode(draft, cand, selRoot);
      if (!isElementNode(node) || !matchFn(node, cand)) continue;
    }
    const status = parentBlockStatus(cand);
    if (status === 'allowed') {
      exitedPath = cand;
      break;
    }
    if (!matchFn && status === 'full') return false;
  }
  if (!exitedPath || !getNode(draft, exitedPath, selRoot)) return false;
  const [parentPath, idx] = rawParentAndIndex(exitedPath);
  const insertIdx = effectiveOpts?.before ? idx : idx + 1;
  rawTx.insertNodes(
    parentPath,
    insertIdx,
    [{ children: [{ text: '' }], type: defaultType }],
    selRoot
  );
  selectBlockStart(draft, rawChild(parentPath, insertIdx), selRoot);
  return true;
};

/** Inserts a block break (splits the current block) in a transaction. */
export const breakInsert = (
  tx: Transaction,
  opts?: {
    readonly at?: Path | Point | Selection | null;
    readonly root?: string;
    readonly splitReset?: { readonly unset?: readonly string[] };
  }
) => {
  const draft = getTxDraft(tx);
  const effectiveOpts = resolveVerbOpts(tx, draft, opts) as
    | typeof opts
    | typeof HIDDEN_VIEW_SEL;
  if (effectiveOpts === HIDDEN_VIEW_SEL) return;
  const intercepted = runVerbInterceptor(draft, breakInsert, [
    draft.txHandle,
    effectiveOpts,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
  const pt = resolveActiveTextPoint(
    draft,
    effectiveOpts?.at,
    effectiveOpts?.root
  );
  if (!pt) return;
  const selRoot = pt.root;
  const crossesBlocks =
    !effectiveOpts?.at &&
    draft.curSel?.kind === 'text' &&
    pathCompare(
      draft.curSel.anchor.path.slice(0, -1),
      draft.curSel.focus.path.slice(0, -1)
    ) !== 0;
  let splitPt: { readonly offset: number; readonly path: RawPath } = {
    offset: pt.offset,
    path: pt.path,
  };
  if (
    !effectiveOpts?.at &&
    draft.curSel?.kind === 'text' &&
    isRangeExpanded(draft.curSel.anchor, draft.curSel.focus)
  ) {
    const collapsed = deletion(draft).deleteExpandedTextRange(
      draft.curSel.anchor,
      draft.curSel.focus,
      draft.curSel.root
    );
    if (!collapsed) return;
    splitPt = {
      offset: collapsed.offset,
      path: mintRawPath(collapsed.path),
    };
  }
  const blockPath = splitPt.path.length
    ? enclosingBlock(draft, splitPt.path, selRoot)
    : rawChild(RAW_ROOT_PATH, 0);
  const nextBlockPath = rawChild(
    rawParent(blockPath),
    (blockPath.at(-1) ?? 0) + 1
  );
  const owner = getNode(draft, blockPath, selRoot);
  if (isElementNode(owner) && draft.activeSchema.isVoid(owner.type)) {
    breakExit(rawTx, { at: blockPath, root: selRoot });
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
      rawTx.splitLeaf(splitPt.path, splitPt.offset, selRoot);
      for (let curPath = splitPt.path; curPath.length > blockPath.length;) {
        const [parentPath, idx] = rawParentAndIndex(curPath);
        rawTx.splitNode(parentPath, idx + 1, undefined, selRoot);
        curPath = parentPath;
      }
    } else {
      const before = isTextNode(leaf) && splitPt.offset === 0;
      const index = before ? inlineIdx : inlineIdx + 1;
      if (before ? index === 0 : index >= blockChildCount) {
        const [parent, blockIndex] = rawParentAndIndex(blockPath);
        rawTx.insertNodes(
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
      } else rawTx.splitNode(blockPath, index, undefined, selRoot);
    }
  } else rawTx.splitNode(splitPt.path, splitPt.offset, undefined, selRoot);
  const task = getNode(draft, blockPath, selRoot);
  const resetTask =
    isElementNode(task) && task.listType === 'task' && task.checked === true;
  if (resetTask || effectiveOpts?.splitReset) {
    const tail = getNode(draft, nextBlockPath, selRoot);
    const atStart =
      !crossesBlocks &&
      splitPt.offset === 0 &&
      isElementNode(tail) &&
      tail.children.some((c) => isElementNode(c) || c.text.length > 0) &&
      splitPt.path.slice(blockPath.length).every((index) => index === 0);
    const at = atStart ? blockPath : nextBlockPath;
    if (resetTask) rawTx.setNodeProps(at, { checked: false }, selRoot);
    if (effectiveOpts?.splitReset) {
      blocksReset(rawTx, {
        at,
        root: selRoot,
        unset: effectiveOpts.splitReset.unset,
      });
    }
  }
  if (exit) {
    const next = getNode(draft, nextBlockPath, selRoot);
    const parent =
      blockPath.length > 1
        ? getNode(draft, rawParent(blockPath), selRoot)
        : null;
    const type = isElementNode(parent)
      ? draft.activeSchema.nodes.get(parent.type)?.defaultChild
      : draft.activeSchema.rootConstraint?.remainderDefault?.type;
    if (isElementNode(next)) {
      nodesReplace(
        rawTx,
        { type: type ?? 'paragraph', children: next.children },
        { at: nextBlockPath, root: selRoot }
      );
    }
  }
  selectBlockStart(draft, nextBlockPath, selRoot);
};
