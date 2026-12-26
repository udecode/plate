import {
  breakInsert,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  sliceDelete,
} from '../../core';
import { countWork } from '../../core/ports';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  hasAuthoredKind,
  isStruckBlockWithoutJoin,
  isStruckNode,
  isTableElement,
  stripReviewMarksFromNode,
  toAuthoredProp,
} from '../node-helpers';
import { installEditingTextOverrides } from './intercept-editing-text';
import { applyInlineInsert } from './track-insert';
import { tryConsumeInitialSelectAll } from './track-range-delete';
import { applyStruckBlockEnter } from './track-split';
import {
  appendJoinMark,
  applySanitizedSetStoredMarks,
  type AuthoredTxContext,
  consumeSuppressedPasteSplitIndex,
  overrideMethod,
  overrideVerb,
  readActiveStoredMarks,
  setRedirectedCaret,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPoint,
  findLiveEndPoint,
  findNearestLiveBlockAfter,
  findNearestLiveBlockBefore,
  findNearestLiveLeafInParent,
  findStruckTableBefore,
  getSelectionRoot,
  isForwardDeleteFromSelection,
  mergeAdjacentEqualTextLeaves,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

const isStruckInsertTarget = (
  ctx: AuthoredTxContext,
  doc: ReturnType<AuthoredTxContext['tx']['getValue']>,
  path: Path,
  docRoot: string | undefined
): boolean => {
  const block = getNodeAtDoc(
    doc,
    findBlockAncestorPath(ctx, doc, path, docRoot),
    docRoot
  );
  const leaf = getNodeAtDoc(doc, path, docRoot);
  return (
    isStruckBlockWithoutJoin(block) ||
    Boolean(leaf && isTextNode(leaf) && isStruckNode(leaf))
  );
};

export function consumeRedirectedSelection(
  ctx: AuthoredTxContext,
  fallback: () => void
): void {
  if (ctx.redirectedSelection !== null) {
    const nextSel = ctx.redirectedSelection;
    ctx.redirectedSelection = null;
    ctx.origSetSelection(nextSel);
    return;
  }
  fallback();
}

export function trySuppressSplitForPaste(
  ctx: AuthoredTxContext,
  path: Path,
  docRoot: string | undefined
): boolean {
  if (!ctx.isPaste) return false;
  const leaf = getNodeAtDoc(ctx.tx.getValue(), path, docRoot);
  if (!leaf || !isTextNode(leaf) || !isStruckNode(leaf)) return false;
  ctx.suppressedSplitForPaste = {
    leafIdx: path.at(-1) ?? 0,
    parentPath: path.slice(0, -1),
  };
  return true;
}

export function tryStruckBreakEnter(
  ctx: AuthoredTxContext,
  opts: { readonly at?: unknown; readonly root?: string } | undefined,
  isSuggest: boolean
): boolean {
  const curSel = ctx.tx.selection();
  const selRoot = normalizeRoot(getSelectionRoot(curSel, opts?.root));
  const curDoc = ctx.tx.getValue();
  const targetPath = Array.isArray(opts?.at)
    ? (opts.at as Path)
    : curSel?.kind === 'text'
      ? curSel.anchor.path
      : null;
  if (!targetPath) return false;
  if (checkInsideStruckTable(ctx, curDoc, targetPath, selRoot)) return true;
  const blockPath = findBlockAncestorPath(ctx, curDoc, targetPath, selRoot);
  if (isStruckBlockWithoutJoin(getNodeAtDoc(curDoc, blockPath, selRoot))) {
    applyStruckBlockEnter(ctx, blockPath, selRoot, isSuggest);
    return true;
  }
  return false;
}

export function markWaitingJoinAndJump(
  ctx: AuthoredTxContext,
  targetBlockPath: Path,
  jumpDir: 'after' | 'before',
  docRoot: string | undefined,
  applyNow = false
): void {
  const curDoc = ctx.tx.getValue();
  const targetBlock = getNodeAtDoc(curDoc, targetBlockPath, docRoot);
  if (!targetBlock || !isElementNode(targetBlock)) return;
  if (!hasAuthoredKind(targetBlock, 'join')) {
    appendJoinMark(ctx, targetBlockPath, targetBlock, docRoot);
  }
  const afterDoc = ctx.tx.getValue();
  let pt: Point | null = null;
  if (jumpDir === 'before') {
    const livePrev = findNearestLiveBlockBefore(
      ctx,
      afterDoc,
      targetBlockPath,
      docRoot
    );
    if (livePrev) pt = findLiveEndPoint(ctx, afterDoc, livePrev, docRoot);
  } else {
    pt = findFirstTextPoint(ctx, afterDoc, targetBlockPath, docRoot);
  }
  if (pt) setRedirectedCaret(ctx, pt, docRoot, applyNow);
}

function handleEditingDeleteText(
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  length: number,
  root?: string
): void {
  const docRoot = normalizeRoot(root);
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  const leaf = getNodeAtDoc(curDoc, path, docRoot);
  if (leaf && isTextNode(leaf) && isStruckNode(leaf)) {
    const parentPath = path.slice(0, -1);
    const leafIdx = path.at(-1) ?? 0;
    const preferForward = isForwardDeleteFromSelection(
      path,
      offset,
      ctx.redirectedSelection ?? ctx.tx.selection()
    );
    if (length === 1) {
      const liveNeighbor = findNearestLiveLeafInParent(
        ctx,
        curDoc,
        parentPath,
        leafIdx,
        preferForward ? 1 : -1,
        docRoot
      );
      if (liveNeighbor) {
        const targetOff = preferForward ? 0 : liveNeighbor.leaf.text.length - 1;
        ctx.origDeleteText(liveNeighbor.path, targetOff, 1, docRoot);
        setRedirectedCaret(
          ctx,
          { offset: targetOff, path: liveNeighbor.path },
          docRoot
        );
        return;
      }
    }
    setRedirectedCaret(
      ctx,
      preferForward
        ? { offset: Math.min(leaf.text.length, offset + length), path }
        : { offset: Math.max(0, offset), path },
      docRoot
    );
    return;
  }
  ctx.origDeleteText(path, offset, length, docRoot);
  if (
    offset === 0 &&
    length > 0 &&
    isTextNode(leaf) &&
    length === leaf.text.length &&
    hasAuthoredKind(leaf, 'insert')
  ) {
    // A retained empty leaf must not attribute the next edit to
    // the proposal whose last character was just removed.
    const remaining = getAuthoredEntries(leaf).filter(
      (entry) => entry.kind !== 'insert'
    );
    ctx.origSetLeafMarks(
      path,
      { authored: toAuthoredProp(remaining) },
      docRoot
    );
  }
}

function handleEditingJoinNodes(
  ctx: AuthoredTxContext,
  path: Path,
  root?: string
): void {
  const docRoot = normalizeRoot(root);
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  if (path.length > 0 && (path.at(-1) ?? 0) > 0) {
    const parentPath = path.slice(0, -1);
    const blockIdx = path.at(-1) ?? 1;
    const prevPath = [...parentPath, blockIdx - 1];
    const prevBlock = getNodeAtDoc(curDoc, prevPath, docRoot);
    const curBlock = getNodeAtDoc(curDoc, path, docRoot);
    if (findStruckTableBefore(ctx, curDoc, parentPath, blockIdx, docRoot)) {
      return;
    }
    if (
      prevBlock &&
      isElementNode(prevBlock) &&
      isStruckNode(prevBlock) &&
      curBlock &&
      isElementNode(curBlock)
    ) {
      markWaitingJoinAndJump(ctx, path, 'before', docRoot);
      return;
    }
    if (curBlock && isElementNode(curBlock) && isStruckNode(curBlock)) {
      const liveNextPath = findNearestLiveBlockAfter(
        ctx,
        curDoc,
        prevPath,
        docRoot
      );
      const liveNext = liveNextPath
        ? getNodeAtDoc(curDoc, liveNextPath, docRoot)
        : undefined;
      if (
        liveNextPath &&
        liveNext &&
        isElementNode(liveNext) &&
        !isTableElement(liveNext)
      ) {
        markWaitingJoinAndJump(ctx, liveNextPath, 'after', docRoot);
      }
      return;
    }
  }
  ctx.origJoinNodes(path, docRoot);
}

function installEditingBreakOverride(ctx: AuthoredTxContext): void {
  overrideVerb(ctx, breakInsert, (next, tx, opts) => {
    if (!tryStruckBreakEnter(ctx, opts, false)) next(tx, opts);
  });
}

function installEditingNodeMutationOverrides(ctx: AuthoredTxContext): void {
  overrideMethod(ctx, 'splitLeaf', (path, offset, root) => {
    if (trySuppressSplitForPaste(ctx, path, normalizeRoot(root))) return;
    ctx.origSplitLeaf(path, offset, root);
  });
  overrideMethod(ctx, 'insertNodes', (parentPath, index, nodes, root) => {
    const docRoot = normalizeRoot(root);
    const targetIdx = consumeSuppressedPasteSplitIndex(ctx, parentPath, index);
    const cleaned = ctx.isPaste
      ? nodes.map((n) => stripReviewMarksFromNode(n))
      : nodes;
    ctx.origInsertNodes(parentPath, targetIdx, cleaned, docRoot);
    if (ctx.isPaste && cleaned.length === 1 && isTextNode(cleaned[0])) {
      const endPt: Point = {
        offset: cleaned[0].text.length,
        path: [...parentPath, targetIdx],
      };
      const mergedPt = mergeAdjacentEqualTextLeaves(
        ctx,
        parentPath,
        targetIdx,
        docRoot,
        endPt
      );
      if (mergedPt) setRedirectedCaret(ctx, mergedPt, docRoot);
    }
  });
  overrideMethod(ctx, 'removeNodes', (parentPath, index, count, root) => {
    if (ctx.txRefused) return;
    const docRoot = normalizeRoot(root);
    const curDoc = ctx.tx.getValue();
    if (
      parentPath.length > 0 &&
      checkInsideStruckTable(ctx, curDoc, parentPath, docRoot)
    ) {
      return;
    }
    for (let offset = 0; offset < count; offset += 1) {
      if (
        checkInsideStruckTable(
          ctx,
          curDoc,
          [...parentPath, index + offset],
          docRoot
        )
      ) {
        return;
      }
    }
    ctx.origRemoveNodes(parentPath, index, count, docRoot);
  });
}

export const installEditingReviewInterception = (ctx: AuthoredTxContext) => {
  countWork('command.baseline');
  overrideVerb(ctx, sliceDelete, (next, tx, opts) => {
    if (
      !opts?.at &&
      ctx.txInitialSel?.kind === 'text' &&
      tryConsumeInitialSelectAll(
        ctx,
        normalizeRoot(ctx.txInitialSel.root),
        true
      )
    ) {
      return;
    }
    next(tx, opts);
  });
  overrideMethod(ctx, 'setSelection', (sel) => {
    consumeRedirectedSelection(ctx, () => ctx.origSetSelection(sel));
  });
  overrideMethod(ctx, 'setStoredMarks', (marks) => {
    applySanitizedSetStoredMarks(ctx, marks);
  });
  overrideMethod(ctx, 'insertText', (path, offset, text, root) => {
    if (typeof path === 'string') {
      ctx.origInsertText(path, offset, text, root);
      return;
    }
    const docRoot = normalizeRoot(root);
    const curDoc = ctx.tx.getValue();
    if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
    if (
      isStruckInsertTarget(ctx, curDoc, path, docRoot) ||
      readActiveStoredMarks(ctx) !== null
    ) {
      applyInlineInsert(ctx, path, offset, text, docRoot, false);
      return;
    }
    ctx.origInsertText(path, offset, text, docRoot);
  });
  overrideMethod(ctx, 'deleteText', (path, offset, length, root) =>
    handleEditingDeleteText(ctx, path, offset, length, root)
  );
  overrideMethod(ctx, 'splitNode', (path, position, props, root) => {
    const docRoot = normalizeRoot(root);
    const curDoc = ctx.tx.getValue();
    if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
    const target = getNodeAtDoc(curDoc, path, docRoot);
    const blockPath = target && isTextNode(target) ? path.slice(0, -1) : path;
    if (isStruckBlockWithoutJoin(getNodeAtDoc(curDoc, blockPath, docRoot))) {
      applyStruckBlockEnter(ctx, blockPath, docRoot, false);
      return;
    }
    if (ctx.isPaste && target && isTextNode(target) && isStruckNode(target)) {
      ctx.origSplitNode(blockPath, (path.at(-1) ?? 0) + 1, props, docRoot);
      return;
    }
    ctx.origSplitNode(path, position, props, docRoot);
  });
  overrideMethod(ctx, 'joinNodes', (path, root) =>
    handleEditingJoinNodes(ctx, path, root)
  );
  overrideMethod(ctx, 'pushStep', (step) => {
    if (step.kind === 'setSelection') {
      consumeRedirectedSelection(ctx, () => ctx.origPushStep(step));
      return;
    }
    if (
      step.kind === 'spliceText' &&
      step.insert.length > 0 &&
      step.removed.length === 0
    ) {
      const docRoot = normalizeRoot(step.root);
      const curDoc = ctx.tx.getValue();
      if (checkInsideStruckTable(ctx, curDoc, step.path, docRoot)) return;
      if (isStruckInsertTarget(ctx, curDoc, step.path, docRoot)) {
        applyInlineInsert(
          ctx,
          step.path,
          step.offset,
          step.insert,
          docRoot,
          false
        );
        return;
      }
    }
    ctx.origPushStep(step);
  });
  installEditingBreakOverride(ctx);
  installEditingTextOverrides(ctx);
  installEditingNodeMutationOverrides(ctx);
};
