import { getNodeAtDoc, isElementNode, isTextNode } from '../../core';
import {
  isStruckNode,
  isVoidElementLike,
  makeCollapsedTextSel,
} from '../node-helpers';
import { getHostEditor } from './session';
import { applyInlineDelete } from './track-delete';
import { applyInlineJoin } from './track-join';
import { applyInlineRangeDelete } from './track-range-delete';
import {
  applyInlineRemoveNodes,
  backspaceAtReviewedBoundary,
  deleteNodeSelection,
} from './track-remove';
import { type AuthoredTxContext, recordTextDelete } from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPoint,
  findLastTextPoint,
  getSelectionRoot,
  getSiblingsAtParent,
  isCollapsedTextSel,
  isInlineReviewMode,
  recordExpandedRangeDelete,
} from './tx-nav';

type DeleteOpts = {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'character' | 'line' | 'word';
};

export function createSuggestTextDeleteHandlers(ctx: AuthoredTxContext) {
  const deleteDirection = (dir: -1 | 1, opts?: DeleteOpts) => {
    const curSel = ctx.tx.selection();
    if (!curSel) return;
    const inline = isInlineReviewMode(ctx);
    const forward = dir > 0;
    if (curSel.kind === 'node') {
      if (inline) {
        deleteNodeSelection(
          ctx,
          curSel.paths,
          getSelectionRoot(curSel, opts?.root)
        );
      }
      return;
    }
    if (curSel.kind !== 'text') return;
    const selRoot = opts?.root ?? curSel.root;
    if (!isCollapsedTextSel(curSel)) {
      const nextPt = inline
        ? applyInlineRangeDelete(ctx, curSel.anchor, curSel.focus, selRoot)
        : recordExpandedRangeDelete(ctx, curSel.anchor, curSel.focus, selRoot);
      ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
      return;
    }
    const curDoc = ctx.tx.getValue();
    const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
    const avail =
      leaf && isTextNode(leaf)
        ? forward
          ? leaf.text.length - curSel.anchor.offset
          : curSel.anchor.offset
        : 0;
    if (leaf && isTextNode(leaf) && avail > 0) {
      let delLen = Math.max(1, opts?.distance ?? 1);
      if (opts?.unit === 'line') {
        delLen = avail;
      } else if (opts?.unit === 'word') {
        const slice = forward
          ? leaf.text.slice(curSel.anchor.offset)
          : leaf.text.slice(0, curSel.anchor.offset);
        const match = forward
          ? /^(\s*\S+|\s+)/u.exec(slice)
          : /(\S+\s*|\s+)$/u.exec(slice);
        delLen = match ? match[0].length : 1;
      }
      const clamped = Math.min(delLen, avail);
      const startOff = forward
        ? curSel.anchor.offset
        : curSel.anchor.offset - clamped;
      if (inline) {
        const nextPt = applyInlineDelete(
          ctx,
          curSel.anchor.path,
          startOff,
          clamped,
          selRoot,
          forward
        );
        if (nextPt) ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
      } else {
        recordTextDelete(ctx, curSel.anchor.path, startOff, clamped, selRoot);
        if (!forward) {
          ctx.tx.setSelection(
            makeCollapsedTextSel(
              { offset: startOff, path: curSel.anchor.path },
              selRoot
            )
          );
        }
      }
      return;
    }
    if (!inline) return;
    if (
      !forward &&
      backspaceAtReviewedBoundary(ctx, curSel.anchor, selRoot, true, opts, () =>
        deleteDirection(-1, opts)
      )
    ) {
      return;
    }
    const anchorPath = curSel.anchor.path;
    const leafParentPath = anchorPath.slice(0, -1);
    const sibIdx = (anchorPath.at(-1) ?? 0) + dir;
    const leafParent = getNodeAtDoc(curDoc, leafParentPath, selRoot);
    if (
      leafParent &&
      isElementNode(leafParent) &&
      sibIdx >= 0 &&
      sibIdx < leafParent.children.length
    ) {
      const sibPath = [...leafParentPath, sibIdx];
      const sib = leafParent.children[sibIdx];
      if (isVoidElementLike(getHostEditor(ctx.session), sib)) {
        applyInlineRemoveNodes(ctx, leafParentPath, sibIdx, 1, selRoot);
        return;
      }
      if (isElementNode(sib)) {
        const edgePt = forward
          ? findFirstTextPoint(ctx, curDoc, sibPath, selRoot)
          : findLastTextPoint(ctx, curDoc, sibPath, selRoot);
        if (edgePt && (forward || edgePt.offset > 0)) {
          const nextPt = applyInlineDelete(
            ctx,
            edgePt.path,
            forward ? 0 : edgePt.offset - 1,
            1,
            selRoot,
            forward
          );
          if (nextPt) {
            ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
          }
        }
        return;
      }
      if (isTextNode(sib) && sib.text.length > 0) {
        const nextPt = applyInlineDelete(
          ctx,
          sibPath,
          forward ? 0 : sib.text.length - 1,
          1,
          selRoot,
          forward
        );
        if (nextPt) ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
        return;
      }
    }
    const blockPath = findBlockAncestorPath(ctx, curDoc, anchorPath, selRoot);
    const curBlock = getNodeAtDoc(curDoc, blockPath, selRoot);
    if (
      curBlock &&
      isVoidElementLike(getHostEditor(ctx.session), curBlock) &&
      blockPath.length > 0
    ) {
      applyInlineRemoveNodes(
        ctx,
        blockPath.slice(0, -1),
        blockPath.at(-1) ?? 0,
        1,
        selRoot
      );
      return;
    }
    const blockParentPath = blockPath.slice(0, -1);
    const adjBlockIdx = (blockPath.at(-1) ?? 0) + dir;
    const siblingBlocks = getSiblingsAtParent(
      ctx,
      curDoc,
      blockParentPath,
      selRoot
    );
    if (adjBlockIdx >= 0 && adjBlockIdx < siblingBlocks.length) {
      const adjBlockPath = [...blockParentPath, adjBlockIdx];
      const adjBlock = siblingBlocks[adjBlockIdx];
      if (isVoidElementLike(getHostEditor(ctx.session), adjBlock)) {
        applyInlineRemoveNodes(ctx, blockParentPath, adjBlockIdx, 1, selRoot);
        return;
      }
      applyInlineJoin(ctx, forward ? adjBlockPath : blockPath, selRoot);
      if (forward && isStruckNode(adjBlock) && ctx.redirectedSelection) {
        ctx.tx.setSelection(ctx.redirectedSelection);
      }
    }
  };
  return {
    deleteBackward: (opts?: DeleteOpts) => deleteDirection(-1, opts),
    deleteForward: (opts?: DeleteOpts) => deleteDirection(1, opts),
  };
}
