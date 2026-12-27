import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type TextNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getSingleInlineAuthor,
  isSingleTextElement,
  isStruckNode,
  sameNonReviewMarks,
} from '../node-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import {
  appendAuthoredMark,
  type AuthoredTxContext,
  makeInlineMark,
  setRedirectedCaret,
} from './tx-context';
import {
  findNearestLiveLeafInParent,
  mergeAdjacentEqualTextLeaves,
  recordInlineDeleteRedirect,
  refuseSingleTextEdit,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

export const applyInlineDelete = (
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  length: number,
  root: string | undefined,
  preferForward = false,
  forcedId?: string
): Point | null => {
  if (ctx.txRefused || length <= 0) return null;
  const docRoot = normalizeRoot(root);
  if (isTargetLocked(ctx.session, path, docRoot)) return null;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return null;
  const leaf = getNodeAtDoc(curDoc, path, docRoot);
  if (!leaf || !isTextNode(leaf)) return null;
  const parentPath = path.slice(0, -1);
  const leafIdx = path.at(-1) ?? 0;
  const parent = getNodeAtDoc(curDoc, parentPath, docRoot);
  if (!parent || !isElementNode(parent)) return null;
  if (isSingleTextElement(getHostEditor(ctx.session), parent.type)) {
    return refuseSingleTextEdit(ctx);
  }

  const start = Math.max(0, Math.min(offset, leaf.text.length));
  const end = Math.max(start, Math.min(offset + length, leaf.text.length));
  const delLen = end - start;
  if (delLen <= 0) return { offset: start, path };

  ctx.session.allowInternalInlineAuthored = true;
  const actor = currentAuthorId(ctx.session);

  // 1. Already struck: redirect single-character Backspace/Delete to nearest live sibling text.
  if (isStruckNode(leaf)) {
    if (delLen === 1 && !forcedId) {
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
        return applyInlineDelete(
          ctx,
          liveNeighbor.path,
          targetOff,
          1,
          docRoot,
          preferForward
        );
      }
    }
    recordInlineDeleteRedirect(ctx, path, start, docRoot, {
      offset: end,
      path,
    });
    const pt: Point = preferForward
      ? { offset: end, path }
      : { offset: start, path };
    return setRedirectedCaret(ctx, pt, docRoot);
  }

  // 2. Own [insert:actor] leaf (including nested inside another author's insert): delete characters directly.
  const leafEntries = getAuthoredEntries(leaf);
  const lastLeafEntry = leafEntries.at(-1);
  const isOwnInsertLeaf =
    lastLeafEntry !== undefined &&
    leafEntries.every((m) => m.kind === 'insert') &&
    getMarkAuthor(lastLeafEntry) === actor;
  if (isOwnInsertLeaf) {
    ctx.origDeleteText(path, start, delLen, docRoot);
    if (delLen === leaf.text.length && parent.children.length > 1) {
      ctx.origRemoveNodes(parentPath, leafIdx, 1, docRoot);
      const afterParent = getNodeAtDoc(ctx.tx.getValue(), parentPath, docRoot);
      if (afterParent && isElementNode(afterParent)) {
        const prev =
          leafIdx > 0 ? afterParent.children[leafIdx - 1] : undefined;
        const nextLeaf = afterParent.children[leafIdx];
        let pt: Point =
          prev && isTextNode(prev)
            ? {
                offset: prev.text.length,
                path: [...parentPath, leafIdx - 1],
              }
            : nextLeaf && isTextNode(nextLeaf)
              ? { offset: 0, path: [...parentPath, leafIdx] }
              : { offset: 0, path: [...parentPath, 0] };
        pt =
          mergeAdjacentEqualTextLeaves(
            ctx,
            parentPath,
            Math.max(0, leafIdx - 1),
            docRoot,
            pt
          ) ?? pt;
        recordInlineDeleteRedirect(ctx, path, start, docRoot, pt);
        return setRedirectedCaret(ctx, pt, docRoot);
      }
    }
    const pt: Point = { offset: start, path };
    recordInlineDeleteRedirect(ctx, path, start, docRoot, pt);
    return setRedirectedCaret(ctx, pt, docRoot);
  }

  const deletedText = leaf.text.slice(start, end);
  const nextSib = parent.children[leafIdx + 1];
  const prevSib = leafIdx > 0 ? parent.children[leafIdx - 1] : undefined;
  const isOwnAdjacentDelete = (sib: unknown): sib is TextNode =>
    isTextNode(sib) &&
    getSingleInlineAuthor(sib, 'delete') === actor &&
    sameNonReviewMarks(sib, leaf);

  // 3. Coalesce backward into adjacent trailing [delete:actor] leaf (contiguous Backspaces -> 1 proposal).
  if (end === leaf.text.length && isOwnAdjacentDelete(nextSib)) {
    const nextPath = [...parentPath, leafIdx + 1];
    const mergedLen = deletedText.length + nextSib.text.length;
    ctx.origDeleteText(path, start, delLen, docRoot);
    ctx.origInsertText(nextPath, 0, deletedText, docRoot);
    if (start === 0 && parent.children.length > 1) {
      ctx.origRemoveNodes(parentPath, leafIdx, 1, docRoot);
      recordInlineDeleteRedirect(ctx, path, start, docRoot, {
        offset: mergedLen,
        path: [...parentPath, leafIdx],
      });
      return setRedirectedCaret(
        ctx,
        isTextNode(prevSib)
          ? { offset: prevSib.text.length, path: [...parentPath, leafIdx - 1] }
          : { offset: 0, path: [...parentPath, leafIdx] },
        docRoot
      );
    }
    recordInlineDeleteRedirect(ctx, path, start, docRoot, {
      offset: mergedLen,
      path: nextPath,
    });
    return setRedirectedCaret(ctx, { offset: start, path }, docRoot);
  }

  // 4. Coalesce forward into adjacent preceding [delete:actor] leaf (contiguous Delete keys -> 1 proposal).
  if (start === 0 && isOwnAdjacentDelete(prevSib)) {
    const prevPath = [...parentPath, leafIdx - 1];
    const prevLen = prevSib.text.length;
    const afterStruck: Point = {
      offset: prevLen + deletedText.length,
      path: prevPath,
    };
    ctx.origInsertText(prevPath, prevLen, deletedText, docRoot);
    ctx.origDeleteText(path, 0, delLen, docRoot);
    recordInlineDeleteRedirect(ctx, path, start, docRoot, afterStruck);
    if (end === leaf.text.length && parent.children.length > 1) {
      ctx.origRemoveNodes(parentPath, leafIdx, 1, docRoot);
      return setRedirectedCaret(ctx, afterStruck, docRoot);
    }
    return setRedirectedCaret(ctx, { offset: 0, path }, docRoot);
  }

  // Split in place so the proposal never removes and reinserts unchanged text.
  const hasSuffix = end < leaf.text.length;
  if (hasSuffix) ctx.origSplitLeaf(path, end, docRoot);
  if (start > 0) ctx.origSplitLeaf(path, start, docRoot);
  const struckIndex = start > 0 ? leafIdx + 1 : leafIdx;
  const struckEnd = {
    offset: deletedText.length,
    path: [...parentPath, struckIndex],
  };
  appendAuthoredMark(
    ctx,
    struckEnd.path,
    leaf,
    makeInlineMark(ctx, 'delete', undefined, forcedId),
    docRoot
  );
  recordInlineDeleteRedirect(ctx, path, start, docRoot, struckEnd);
  let pt: Point = { offset: start, path };
  if (preferForward) {
    pt = hasSuffix
      ? { offset: 0, path: [...parentPath, struckIndex + 1] }
      : struckEnd;
  } else if (start === 0 && !hasSuffix && prevSib && isTextNode(prevSib)) {
    pt = {
      offset: prevSib.text.length,
      path: [...parentPath, leafIdx - 1],
    };
  }
  return setRedirectedCaret(ctx, pt, docRoot);
};
