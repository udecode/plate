import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  textDeleteBackward,
  textDeleteForward,
  textInsert,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  isCollapsedTextSel,
  isStruckBlockWithoutJoin,
  isStruckNode,
  isTableElement,
  makeCollapsedTextSel,
} from '../node-helpers';
import { markWaitingJoinAndJump } from './intercept-editing';
import { applyInlineInsert, tryInsertIntoAllStruckRoot } from './track-insert';
import { backspaceAtReviewedBoundary } from './track-remove';
import {
  type AuthoredTxContext,
  overrideVerb,
  readActiveStoredMarks,
  setRedirectedCaret,
} from './tx-context';
import {
  findBlockAncestorPath,
  findNearestLiveBlockAfter,
  findNearestLiveLeafInParent,
  getSiblingsAtParent,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

type TextDeleteOpts = {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'character' | 'line' | 'word';
};

function handleEditingDeleteDirection(
  ctx: AuthoredTxContext,
  dir: -1 | 1,
  opts: TextDeleteOpts | undefined,
  fallback: () => void
): void {
  const curSel = ctx.tx.selection();
  if (isCollapsedTextSel(curSel)) {
    const selRoot = normalizeRoot(opts?.root ?? curSel.root);
    const curDoc = ctx.tx.getValue();
    if (checkInsideStruckTable(ctx, curDoc, curSel.anchor.path, selRoot)) {
      return;
    }
    const forward = dir > 0;
    if (
      !forward &&
      backspaceAtReviewedBoundary(
        ctx,
        curSel.anchor,
        selRoot,
        false,
        opts,
        () => handleEditingDeleteDirection(ctx, -1, opts, fallback)
      )
    ) {
      return;
    }
    const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
    const parentPath = curSel.anchor.path.slice(0, -1);
    const leafIdx = curSel.anchor.path.at(-1) ?? 0;
    const parent = getNodeAtDoc(curDoc, parentPath, selRoot);
    const adjSib =
      isElementNode(parent) &&
      leafIdx + dir >= 0 &&
      leafIdx + dir < parent.children.length
        ? parent.children[leafIdx + dir]
        : undefined;
    const insideStruckLeaf = isTextNode(leaf) && isStruckNode(leaf);
    const atEdgeOfLeaf = forward
      ? isTextNode(leaf) && curSel.anchor.offset >= leaf.text.length
      : curSel.anchor.offset === 0;
    const atEdgeAdjacentToStruck =
      atEdgeOfLeaf && isTextNode(adjSib) && isStruckNode(adjSib);
    if (insideStruckLeaf || atEdgeAdjacentToStruck) {
      const liveAdj = findNearestLiveLeafInParent(
        ctx,
        curDoc,
        parentPath,
        leafIdx,
        dir,
        selRoot
      );
      if (liveAdj) {
        const delOff = forward ? 0 : liveAdj.leaf.text.length - 1;
        ctx.origDeleteText(liveAdj.path, delOff, 1, selRoot);
        setRedirectedCaret(
          ctx,
          forward && atEdgeAdjacentToStruck
            ? { offset: curSel.anchor.offset, path: curSel.anchor.path }
            : { offset: delOff, path: liveAdj.path },
          selRoot,
          true
        );
        return;
      }
    }
    const atBlockLeafEdge = forward
      ? atEdgeOfLeaf &&
        isElementNode(parent) &&
        leafIdx === parent.children.length - 1
      : curSel.anchor.offset === 0 && leafIdx === 0;
    if (atBlockLeafEdge) {
      const blockPath = findBlockAncestorPath(
        ctx,
        curDoc,
        curSel.anchor.path,
        selRoot
      );
      const blockParentPath = blockPath.slice(0, -1);
      const blockIdx = blockPath.at(-1) ?? 0;
      const siblings = getSiblingsAtParent(
        ctx,
        curDoc,
        blockParentPath,
        selRoot
      );
      const adjBlock = siblings[blockIdx + dir];
      if (isElementNode(adjBlock) && isStruckNode(adjBlock)) {
        if (!forward) {
          markWaitingJoinAndJump(ctx, blockPath, 'before', selRoot, true);
          return;
        }
        const liveNextPath = findNearestLiveBlockAfter(
          ctx,
          curDoc,
          blockPath,
          selRoot
        );
        const liveNext = liveNextPath
          ? getNodeAtDoc(curDoc, liveNextPath, selRoot)
          : undefined;
        if (
          liveNextPath &&
          isElementNode(liveNext) &&
          !isTableElement(liveNext)
        ) {
          markWaitingJoinAndJump(ctx, liveNextPath, 'after', selRoot, true);
          return;
        }
      }
    }
  }
  fallback();
}

function handleEditingTextInsert(
  ctx: AuthoredTxContext,
  pathOrText: Path | string,
  offsetOrOpts:
    | number
    | {
        readonly at?: unknown;
        readonly root?: string;
      }
    | undefined,
  fallback: () => void
): void {
  if (typeof pathOrText === 'string' && pathOrText.length > 0) {
    const opts =
      offsetOrOpts && typeof offsetOrOpts === 'object'
        ? offsetOrOpts
        : undefined;
    const curSel = ctx.tx.selection();
    if (!opts?.at && curSel?.kind === 'text') {
      const selRoot = normalizeRoot(
        typeof opts?.root === 'string' ? opts.root : curSel.root
      );
      const curDoc = ctx.tx.getValue();
      if (checkInsideStruckTable(ctx, curDoc, curSel.anchor.path, selRoot)) {
        return;
      }
      const curBlock = getNodeAtDoc(
        curDoc,
        findBlockAncestorPath(ctx, curDoc, curSel.anchor.path, selRoot),
        selRoot
      );
      const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
      const isCollapsed = isCollapsedTextSel(curSel);
      // Replacing a complete leaf must not inherit the adjacent deletion.
      if (
        !isCollapsed &&
        isTextNode(leaf) &&
        !isStruckNode(leaf) &&
        pathEquals(curSel.anchor.path, curSel.focus.path) &&
        Math.min(curSel.anchor.offset, curSel.focus.offset) === 0 &&
        Math.max(curSel.anchor.offset, curSel.focus.offset) ===
          leaf.text.length &&
        isElementNode(curBlock) &&
        !isStruckNode(curBlock) &&
        isStruckNode(curBlock.children[(curSel.anchor.path.at(-1) ?? 0) + 1]) &&
        readActiveStoredMarks(ctx) === null
      ) {
        const { path } = curSel.anchor;
        ctx.origDeleteText(path, 0, leaf.text.length, selRoot);
        ctx.origInsertText(path, 0, pathOrText, selRoot);
        ctx.origSetSelection(
          makeCollapsedTextSel({ offset: pathOrText.length, path }, selRoot)
        );
        return;
      }
      if (
        isCollapsed &&
        (isStruckBlockWithoutJoin(curBlock) ||
          (isTextNode(leaf) && isStruckNode(leaf)))
      ) {
        const pt = applyInlineInsert(
          ctx,
          curSel.anchor.path,
          curSel.anchor.offset,
          pathOrText,
          selRoot,
          false
        );
        if (pt) ctx.origSetSelection(makeCollapsedTextSel(pt, selRoot));
        return;
      }
    }
    if (
      !opts?.at &&
      (!curSel || curSel.kind !== 'text') &&
      tryInsertIntoAllStruckRoot(ctx, pathOrText, curSel, opts?.root, false)
    ) {
      return;
    }
  }
  fallback();
}

export function installEditingTextOverrides(ctx: AuthoredTxContext): void {
  overrideVerb(ctx, textDeleteBackward, (next, tx, opts) => {
    handleEditingDeleteDirection(ctx, -1, opts, () => next(tx, opts));
  });
  overrideVerb(ctx, textDeleteForward, (next, tx, opts) => {
    handleEditingDeleteDirection(ctx, 1, opts, () => next(tx, opts));
  });
  overrideVerb(
    ctx,
    textInsert,
    (next, tx, pathOrText, offsetOrOpts, text, root) => {
      handleEditingTextInsert(ctx, pathOrText, offsetOrOpts, () => {
        (next as (...a: unknown[]) => void)(
          tx,
          pathOrText,
          offsetOrOpts,
          text,
          root
        );
      });
    }
  );
}
