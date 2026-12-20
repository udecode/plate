import { pathCompare } from '../clone';
import { isNumber, isFunction } from '../plugin-utils';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isRangeExpanded } from '../tx-delete';
import {
  getNode,
  getRootChildren,
  getDefaultBlockType,
} from '../tx-operations';
import type { Transaction } from '../tx-types';
import { parentAndIndex } from '../tx-utils';
import {
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  isElementNode,
  isTextNode,
} from '../types';
import { blocksReset } from './blocks';
import { deletion } from './delete';
import {
  selectBlockStart,
  resolveActiveTextPoint,
  enclosingBlock,
  nodesReplace,
} from './nodes';
import { getSelectionRoot } from './selection';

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
  let startPath: Path | null = null;
  let selRoot = normalizeRoot(opts?.root);
  if (Array.isArray(opts?.at)) {
    startPath = opts.at;
    if (selRoot === undefined) {
      selRoot = getSelectionRoot(draft, draft.curSel);
    }
  } else if (opts?.at !== undefined && opts.at !== null) {
    const pt = resolveActiveTextPoint(draft, opts.at, opts.root);
    if (pt) {
      startPath = pt.path;
      selRoot = pt.root;
    } else if (
      typeof opts.at === 'object' &&
      'kind' in opts.at &&
      opts.at.kind === 'node' &&
      opts.at.paths.length > 0
    ) {
      startPath = opts.at.paths[0];
      if (selRoot === undefined) {
        selRoot = getSelectionRoot(draft, opts.at);
      }
    }
  } else if (draft.curSel?.kind === 'node' && draft.curSel.paths.length > 0) {
    startPath = draft.curSel.paths[0];
    if (selRoot === undefined) {
      selRoot = getSelectionRoot(draft, draft.curSel);
    }
  } else {
    const pt = resolveActiveTextPoint(draft, undefined, opts?.root);
    if (pt) {
      startPath = pt.path;
      selRoot = pt.root;
    }
  }
  if (!startPath || startPath.length === 0) return false;

  const defaultType = opts?.defaultType ?? getDefaultBlockType(draft);

  const directNode = getNode(draft, startPath, selRoot);
  const leafBlockPath =
    isElementNode(directNode) && !draft.activeSchema.isInline(directNode.type)
      ? startPath
      : enclosingBlock(draft, startPath, selRoot);
  const parentBlockStatus = (path: Path): 'allowed' | 'disallowed' | 'full' => {
    if (path.length <= 1) {
      if (
        (selRoot === undefined || selRoot === 'main') &&
        !draft.activeSchema.allowsElementType('root', defaultType)
      ) {
        return 'disallowed';
      }
      if (
        (selRoot === undefined || selRoot === 'main') &&
        isNumber(draft.activeSchema.rootMax) &&
        getRootChildren(draft, selRoot).length >= draft.activeSchema.rootMax
      ) {
        return 'full';
      }
      return 'allowed';
    }
    const parent = getNode(draft, path.slice(0, -1), selRoot);
    if (!isElementNode(parent)) return 'disallowed';
    if (!draft.activeSchema.allowsElementType(parent.type, defaultType)) {
      return 'disallowed';
    }
    const parentSchema = draft.activeSchema.element(parent.type) as
      | { readonly contentMax?: number }
      | undefined;
    if (
      isNumber(parentSchema?.contentMax) &&
      parent.children.length >= parentSchema.contentMax
    ) {
      return 'full';
    }
    return 'allowed';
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
  if (!exitedPath) return false;
  if (!getNode(draft, exitedPath, selRoot)) return false;
  const parentPath = exitedPath.slice(0, -1);
  const idx = exitedPath.at(-1) ?? 0;
  const insertIdx = opts?.before ? idx : idx + 1;
  tx.insertNodes(
    parentPath,
    insertIdx,
    [{ children: [{ text: '' }], type: defaultType }],
    selRoot
  );
  const insertedPath: Path = [...parentPath, insertIdx];
  selectBlockStart(draft, insertedPath, selRoot);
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
  if (!opts?.at && draft.curSel?.kind === 'text') {
    const isExpanded = isRangeExpanded(draft.curSel.anchor, draft.curSel.focus);
    if (isExpanded) {
      const collapsed = deletion(draft).deleteExpandedTextRange(
        draft.curSel.anchor,
        draft.curSel.focus,
        draft.curSel.root
      );
      if (!collapsed) return;
      splitPt = collapsed;
    }
  }
  const blockPath = splitPt.path.length
    ? enclosingBlock(draft, splitPt.path, selRoot)
    : [0];
  const nextBlockPath: Path = [
    ...blockPath.slice(0, -1),
    (blockPath.at(-1) ?? 0) + 1,
  ];
  const owner = getNode(draft, blockPath, selRoot);
  if (owner && isElementNode(owner) && draft.activeSchema.isVoid(owner.type)) {
    breakExit(tx, { at: blockPath, root: selRoot });
    return;
  }
  const exit =
    owner &&
    isElementNode(owner) &&
    draft.activeSchema.nodes.get(owner.type)?.isolating;
  if (splitPt.path.length > blockPath.length + 1) {
    const inlinePath = splitPt.path.slice(0, blockPath.length + 1);
    const inlineIdx = inlinePath.at(-1) ?? 0;
    const leaf = getNode(draft, splitPt.path, selRoot);
    const blockChildCount = isElementNode(owner) ? owner.children.length : 0;
    if (
      leaf &&
      isTextNode(leaf) &&
      splitPt.offset > 0 &&
      splitPt.offset < leaf.text.length
    ) {
      tx.splitLeaf(splitPt.path, splitPt.offset, selRoot);
      let curPath = splitPt.path;
      while (curPath.length > blockPath.length) {
        const [parentPath, idx] = parentAndIndex(curPath);
        tx.splitNode(parentPath, idx + 1, undefined, selRoot);
        curPath = parentPath;
      }
    } else {
      const before = isTextNode(leaf) && splitPt.offset === 0;
      const index = before ? inlineIdx : inlineIdx + 1;
      if (before ? index === 0 : index >= blockChildCount) {
        const [parent, blockIndex] = parentAndIndex(blockPath);
        const type = isElementNode(owner) ? owner.type : 'paragraph';
        tx.insertNodes(
          parent,
          blockIndex + (before ? 0 : 1),
          [{ children: [{ text: '' }], type }],
          selRoot
        );
      } else {
        tx.splitNode(blockPath, index, undefined, selRoot);
      }
    }
  } else {
    tx.splitNode(splitPt.path, splitPt.offset, undefined, selRoot);
  }
  const task = getNode(draft, blockPath, selRoot);
  const resetTask =
    task &&
    isElementNode(task) &&
    task.listType === 'task' &&
    task.checked === true;
  if (resetTask || opts?.splitReset) {
    // A replacement may already have collapsed the selected tasks into
    // an empty one. Only a surviving tail keeps the original check.
    const tail = getNode(draft, nextBlockPath, selRoot);
    const atStart =
      !crossesBlocks &&
      splitPt.offset === 0 &&
      tail &&
      isElementNode(tail) &&
      tail.children.some(
        (child) => isElementNode(child) || child.text.length > 0
      ) &&
      splitPt.path.slice(blockPath.length).every((index) => index === 0);
    const at = atStart ? blockPath : nextBlockPath;
    if (resetTask) tx.setNodeProps(at, { checked: false }, selRoot);
    if (opts?.splitReset) {
      blocksReset(tx, {
        at,
        root: selRoot,
        unset: opts.splitReset.unset,
      });
    }
  }
  if (exit) {
    const next = getNode(draft, nextBlockPath, selRoot);
    const parent =
      blockPath.length > 1
        ? getNode(draft, blockPath.slice(0, -1), selRoot)
        : null;
    const type =
      parent && isElementNode(parent)
        ? draft.activeSchema.nodes.get(parent.type)?.defaultChild
        : draft.activeSchema.rootConstraint?.remainderDefault?.type;
    if (next && isElementNode(next)) {
      nodesReplace(
        tx,
        { type: type ?? 'paragraph', children: next.children },
        { at: nextBlockPath, root: selRoot }
      );
    }
  }
  selectBlockStart(draft, nextBlockPath, selRoot);
};
