import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
} from '../../core';
import { countWork } from '../../core/ports';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_DELETED_MESSAGE } from '../contracts';
import {
  getAuthoredEntries,
  hasAuthoredKind,
  isStruckNode,
  isTableElement,
  makeCollapsedTextSel,
  stripReviewMarksFromNode,
} from '../node-helpers';
import { installEditingTextOverrides } from './intercept-editing-text';
import { applyInlineInsert } from './track-insert';
import { tryConsumeInitialSelectAll } from './track-range-delete';
import { applyStruckBlockEnter } from './track-split';
import {
  applySanitizedSetStoredMarks,
  type AuthoredTxContext,
  emitGridRefusal,
  makeInlineMark,
  mintBoundaryKey,
  overrideMethod,
  readActiveStoredMarks,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPoint,
  findLastNonStruckTextPoint,
  findLastTextPoint,
  findNearestLiveBlockAfter,
  findNearestLiveBlockBefore,
  findNearestLiveLeafInParent,
  getSiblingsAtParent,
  isForwardDeleteFromSelection,
  mergeAdjacentEqualTextLeaves,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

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
        const pt: Point = { offset: targetOff, path: liveNeighbor.path };
        ctx.redirectedSelection = makeCollapsedTextSel(pt, docRoot);
        return;
      }
    }
    const pt: Point = preferForward
      ? { offset: Math.min(leaf.text.length, offset + length), path }
      : { offset: Math.max(0, offset), path };
    ctx.redirectedSelection = makeCollapsedTextSel(pt, docRoot);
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
      { authored: remaining.length ? remaining : undefined },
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
    const editJoinSiblings = getSiblingsAtParent(
      ctx,
      curDoc,
      parentPath,
      docRoot
    );
    for (let scan = blockIdx - 1; scan >= 0; scan -= 1) {
      const sib = editJoinSiblings[scan];
      if (!isElementNode(sib)) break;
      if (isTableElement(sib)) {
        if (isStruckNode(sib)) {
          emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
          return;
        }
        break;
      }
      if (!isStruckNode(sib)) break;
    }
    if (
      prevBlock &&
      isElementNode(prevBlock) &&
      isStruckNode(prevBlock) &&
      curBlock &&
      isElementNode(curBlock)
    ) {
      if (!hasAuthoredKind(curBlock, 'join')) {
        ctx.origSetNodeProps(
          path,
          {
            authored: [
              ...getAuthoredEntries(curBlock),
              makeInlineMark(ctx, 'join', undefined, undefined, {
                key: mintBoundaryKey(ctx),
              }),
            ],
          },
          docRoot
        );
      }
      const livePrevBlock = findNearestLiveBlockBefore(
        ctx,
        ctx.tx.getValue(),
        path,
        docRoot
      );
      const endPt = livePrevBlock
        ? (findLastNonStruckTextPoint(
            ctx,
            ctx.tx.getValue(),
            livePrevBlock,
            docRoot
          ) ??
          findLastTextPoint(ctx, ctx.tx.getValue(), livePrevBlock, docRoot))
        : null;
      if (endPt) {
        ctx.redirectedSelection = makeCollapsedTextSel(endPt, docRoot);
      }
      return;
    }
    if (curBlock && isElementNode(curBlock) && isStruckNode(curBlock)) {
      const liveNextPath = findNearestLiveBlockAfter(
        ctx,
        curDoc,
        prevPath,
        docRoot
      );
      if (liveNextPath) {
        const liveNext = getNodeAtDoc(curDoc, liveNextPath, docRoot);
        if (liveNext && isElementNode(liveNext) && !isTableElement(liveNext)) {
          if (!hasAuthoredKind(liveNext, 'join')) {
            ctx.origSetNodeProps(
              liveNextPath,
              {
                authored: [
                  ...getAuthoredEntries(liveNext),
                  makeInlineMark(ctx, 'join', undefined, undefined, {
                    key: mintBoundaryKey(ctx),
                  }),
                ],
              },
              docRoot
            );
          }
          const firstPt = findFirstTextPoint(
            ctx,
            ctx.tx.getValue(),
            liveNextPath,
            docRoot
          );
          if (firstPt) {
            ctx.redirectedSelection = makeCollapsedTextSel(firstPt, docRoot);
          }
        }
      }
      return;
    }
  }
  ctx.origJoinNodes(path, docRoot);
}

function installEditingBreakOverride(ctx: AuthoredTxContext): void {
  if (!ctx.origBreak || typeof ctx.origBreak !== 'object') return;
  overrideMethod(ctx, 'break', {
    ...ctx.origBreak,
    insert: (opts?: { readonly at?: unknown; readonly root?: string }) => {
      const curSel = ctx.tx.selection();
      const selRoot = normalizeRoot(
        opts?.root ??
          (curSel && 'root' in curSel && typeof curSel.root === 'string'
            ? curSel.root
            : undefined)
      );
      const curDoc = ctx.tx.getValue();
      const targetPath = Array.isArray(opts?.at)
        ? (opts.at as Path)
        : curSel?.kind === 'text'
          ? curSel.anchor.path
          : null;
      if (targetPath) {
        if (checkInsideStruckTable(ctx, curDoc, targetPath, selRoot)) {
          return;
        }
        const blockPath = findBlockAncestorPath(
          ctx,
          curDoc,
          targetPath,
          selRoot
        );
        const blockNode = getNodeAtDoc(curDoc, blockPath, selRoot);
        if (
          blockNode &&
          isElementNode(blockNode) &&
          isStruckNode(blockNode) &&
          !hasAuthoredKind(blockNode, 'join')
        ) {
          applyStruckBlockEnter(ctx, blockPath, selRoot, false);
          return;
        }
      }
      (ctx.origBreak.insert as (o?: unknown) => void)(opts);
    },
  });
}

function installEditingNodeMutationOverrides(ctx: AuthoredTxContext): void {
  overrideMethod(ctx, 'splitLeaf', (path, offset, root) => {
    if (ctx.isPaste) {
      const leaf = getNodeAtDoc(ctx.tx.getValue(), path, normalizeRoot(root));
      if (leaf && isTextNode(leaf) && isStruckNode(leaf)) {
        ctx.suppressedSplitForPaste = {
          leafIdx: path.at(-1) ?? 0,
          parentPath: path.slice(0, -1),
        };
        return;
      }
    }
    ctx.origSplitLeaf(path, offset, root);
  });
  overrideMethod(ctx, 'insertNodes', (parentPath, index, nodes, root) => {
    const docRoot = normalizeRoot(root);
    let targetIdx = index;
    if (
      ctx.suppressedSplitForPaste &&
      pathEquals(ctx.suppressedSplitForPaste.parentPath, parentPath)
    ) {
      targetIdx = ctx.suppressedSplitForPaste.leafIdx + 1;
      ctx.suppressedSplitForPaste = null;
    }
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
      if (mergedPt) {
        ctx.redirectedSelection = makeCollapsedTextSel(mergedPt, docRoot);
      }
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
  if (ctx.origSlice) {
    overrideMethod(ctx, 'slice', {
      ...ctx.origSlice,
      delete: (opts) => {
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
        ctx.origSlice.delete(opts);
      },
    });
  }
  overrideMethod(ctx, 'setSelection', (sel) => {
    if (ctx.redirectedSelection !== null) {
      const nextSel = ctx.redirectedSelection;
      ctx.redirectedSelection = null;
      ctx.origSetSelection(nextSel);
      return;
    }
    ctx.origSetSelection(sel);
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
    const blockPath = findBlockAncestorPath(ctx, curDoc, path, docRoot);
    const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
    const leaf = getNodeAtDoc(curDoc, path, docRoot);
    if (
      (curBlock &&
        isElementNode(curBlock) &&
        isStruckNode(curBlock) &&
        !hasAuthoredKind(curBlock, 'join')) ||
      (leaf && isTextNode(leaf) && isStruckNode(leaf)) ||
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
    const blockNode = getNodeAtDoc(curDoc, blockPath, docRoot);
    if (
      blockNode &&
      isElementNode(blockNode) &&
      isStruckNode(blockNode) &&
      !hasAuthoredKind(blockNode, 'join')
    ) {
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
      if (ctx.redirectedSelection !== null) {
        const nextSel = ctx.redirectedSelection;
        ctx.redirectedSelection = null;
        ctx.origSetSelection(nextSel);
        return;
      }
      ctx.origPushStep(step);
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
      const blockPath = findBlockAncestorPath(ctx, curDoc, step.path, docRoot);
      const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
      const leaf = getNodeAtDoc(curDoc, step.path, docRoot);
      if (
        (curBlock &&
          isElementNode(curBlock) &&
          isStruckNode(curBlock) &&
          !hasAuthoredKind(curBlock, 'join')) ||
        (leaf && isTextNode(leaf) && isStruckNode(leaf))
      ) {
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
