import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  pathEquals,
} from '../../core';
import {
  getAuthoredEntries,
  isStruckNode,
  isVoidElementLike,
  makeCollapsedTextSel,
  hasAuthoredKind,
} from '../node-helpers';
import { getHostEditor } from './session';
import { applyInlineDelete } from './track-delete';
import { applyInlineJoin } from './track-join';
import { applyInlineRangeDelete } from './track-range-delete';
import {
  applyInlineRemoveNodes,
  backspaceAtReviewedBoundary,
} from './track-remove';
import {
  type AuthoredTxContext,
  recordTextDelete,
  makeInlineMark,
  mintBoundaryKey,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPoint,
  findLastTextPoint,
  findNearestLiveBlockAfter,
  isInlineReviewMode,
  recordExpandedRangeDelete,
  comparePaths,
} from './tx-nav';

export function createSuggestTextDeleteHandlers(ctx: AuthoredTxContext) {
  return {
    deleteBackward: (opts?: {
      readonly distance?: number;
      readonly root?: string;
      readonly unit?: 'character' | 'line' | 'word';
    }) => {
      const curSel = ctx.tx.selection();
      if (!curSel) return;
      const inline = isInlineReviewMode(ctx);
      if (curSel.kind === 'node') {
        if (!inline) return;
        const selRoot =
          opts?.root ??
          (typeof curSel.root === 'string' ? curSel.root : undefined);
        const sorted = [...curSel.paths].sort((a, b) => comparePaths(b, a));
        for (const p of sorted) {
          if (p.length > 0) {
            applyInlineRemoveNodes(
              ctx,
              p.slice(0, -1),
              p.at(-1) ?? 0,
              1,
              selRoot
            );
          }
        }
        return;
      }
      if (curSel.kind !== 'text') return;
      const selRoot = opts?.root ?? curSel.root;
      const isExpanded =
        !pathEquals(curSel.anchor.path, curSel.focus.path) ||
        curSel.anchor.offset !== curSel.focus.offset;
      if (isExpanded) {
        const nextPt = inline
          ? applyInlineRangeDelete(ctx, curSel.anchor, curSel.focus, selRoot)
          : recordExpandedRangeDelete(
              ctx,
              curSel.anchor,
              curSel.focus,
              selRoot
            );
        ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
        return;
      }
      const curDoc = ctx.tx.getValue();
      const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
      if (leaf && isTextNode(leaf) && curSel.anchor.offset > 0) {
        let delLen = Math.max(1, opts?.distance ?? 1);
        if (opts?.unit === 'line') {
          delLen = curSel.anchor.offset;
        } else if (opts?.unit === 'word') {
          const before = leaf.text.slice(0, curSel.anchor.offset);
          const match = /(\S+\s*|\s+)$/u.exec(before);
          delLen = match ? match[0].length : 1;
        }
        const clamped = Math.min(delLen, curSel.anchor.offset);
        const nextOff = curSel.anchor.offset - clamped;
        const nextPt = inline
          ? applyInlineDelete(
              ctx,
              curSel.anchor.path,
              nextOff,
              clamped,
              selRoot,
              false
            )
          : (recordTextDelete(
              ctx,
              curSel.anchor.path,
              nextOff,
              clamped,
              selRoot
            ),
            { offset: nextOff, path: curSel.anchor.path });
        if (nextPt) {
          ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
        }
        return;
      }
      if (!inline) return;
      if (
        backspaceAtReviewedBoundary(ctx, curSel.anchor, selRoot, true, opts)
      ) {
        return;
      }
      const anchorPath = curSel.anchor.path;
      const leafParentPath = anchorPath.slice(0, -1);
      const leafIdx = anchorPath.at(-1) ?? 0;
      if (leafIdx > 0) {
        const prevSibPath = [...leafParentPath, leafIdx - 1];
        const prevSib = getNodeAtDoc(curDoc, prevSibPath, selRoot);
        if (prevSib) {
          if (isVoidElementLike(getHostEditor(ctx.session), prevSib)) {
            applyInlineRemoveNodes(
              ctx,
              leafParentPath,
              leafIdx - 1,
              1,
              selRoot
            );
            return;
          }
          if (isElementNode(prevSib)) {
            const lastPt = findLastTextPoint(ctx, curDoc, prevSibPath, selRoot);
            if (lastPt && lastPt.offset > 0) {
              const nextPt = applyInlineDelete(
                ctx,
                lastPt.path,
                lastPt.offset - 1,
                1,
                selRoot,
                false
              );
              if (nextPt) {
                ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
              }
            }
            return;
          }
          if (isTextNode(prevSib) && prevSib.text.length > 0) {
            const nextPt = applyInlineDelete(
              ctx,
              prevSibPath,
              prevSib.text.length - 1,
              1,
              selRoot,
              false
            );
            if (nextPt) {
              ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
            }
            return;
          }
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
      if (blockPath.length > 0 && (blockPath.at(-1) ?? 0) > 0) {
        const prevBlockPath = [
          ...blockPath.slice(0, -1),
          (blockPath.at(-1) ?? 1) - 1,
        ];
        const prevBlock = getNodeAtDoc(curDoc, prevBlockPath, selRoot);
        if (
          prevBlock &&
          isVoidElementLike(getHostEditor(ctx.session), prevBlock)
        ) {
          applyInlineRemoveNodes(
            ctx,
            blockPath.slice(0, -1),
            (blockPath.at(-1) ?? 1) - 1,
            1,
            selRoot
          );
          return;
        }
        applyInlineJoin(ctx, blockPath, selRoot);
      }
    },
    deleteForward: (opts?: {
      readonly distance?: number;
      readonly root?: string;
      readonly unit?: 'character' | 'line' | 'word';
    }) => {
      const curSel = ctx.tx.selection();
      if (!curSel) return;
      const inline = isInlineReviewMode(ctx);
      if (curSel.kind === 'node') {
        if (!inline) return;
        const selRoot =
          opts?.root ??
          (typeof curSel.root === 'string' ? curSel.root : undefined);
        const sorted = [...curSel.paths].sort((a, b) => comparePaths(b, a));
        for (const p of sorted) {
          if (p.length > 0) {
            applyInlineRemoveNodes(
              ctx,
              p.slice(0, -1),
              p.at(-1) ?? 0,
              1,
              selRoot
            );
          }
        }
        return;
      }
      if (curSel.kind !== 'text') return;
      const selRoot = opts?.root ?? curSel.root;
      const isExpanded =
        !pathEquals(curSel.anchor.path, curSel.focus.path) ||
        curSel.anchor.offset !== curSel.focus.offset;
      if (isExpanded) {
        const nextPt = inline
          ? applyInlineRangeDelete(ctx, curSel.anchor, curSel.focus, selRoot)
          : recordExpandedRangeDelete(
              ctx,
              curSel.anchor,
              curSel.focus,
              selRoot
            );
        ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
        return;
      }
      const curDoc = ctx.tx.getValue();
      const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
      if (leaf && isTextNode(leaf) && curSel.anchor.offset < leaf.text.length) {
        const remaining = leaf.text.length - curSel.anchor.offset;
        let delLen = Math.max(1, opts?.distance ?? 1);
        if (opts?.unit === 'line') {
          delLen = remaining;
        } else if (opts?.unit === 'word') {
          const after = leaf.text.slice(curSel.anchor.offset);
          const match = /^(\s*\S+|\s+)/u.exec(after);
          delLen = match ? match[0].length : 1;
        }
        const clamped = Math.min(delLen, remaining);
        if (clamped > 0) {
          if (inline) {
            const nextPt = applyInlineDelete(
              ctx,
              curSel.anchor.path,
              curSel.anchor.offset,
              clamped,
              selRoot,
              true
            );
            if (nextPt) {
              ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
            }
          } else {
            recordTextDelete(
              ctx,
              curSel.anchor.path,
              curSel.anchor.offset,
              clamped,
              selRoot
            );
          }
        }
        return;
      }
      if (!inline) return;
      const anchorPath = curSel.anchor.path;
      const leafParentPath = anchorPath.slice(0, -1);
      const leafIdx = anchorPath.at(-1) ?? 0;
      const leafParent = getNodeAtDoc(curDoc, leafParentPath, selRoot);
      if (
        leafParent &&
        isElementNode(leafParent) &&
        leafIdx + 1 < leafParent.children.length
      ) {
        const nextSibPath = [...leafParentPath, leafIdx + 1];
        const nextSib = leafParent.children[leafIdx + 1];
        if (isVoidElementLike(getHostEditor(ctx.session), nextSib)) {
          applyInlineRemoveNodes(ctx, leafParentPath, leafIdx + 1, 1, selRoot);
          return;
        }
        if (isElementNode(nextSib)) {
          const firstPt = findFirstTextPoint(ctx, curDoc, nextSibPath, selRoot);
          if (firstPt) {
            const nextPt = applyInlineDelete(
              ctx,
              firstPt.path,
              0,
              1,
              selRoot,
              true
            );
            if (nextPt) {
              ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
            }
          }
          return;
        }
        if (isTextNode(nextSib) && nextSib.text.length > 0) {
          const nextPt = applyInlineDelete(
            ctx,
            nextSibPath,
            0,
            1,
            selRoot,
            true
          );
          if (nextPt) {
            ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
          }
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
      const blockIdx = blockPath.at(-1) ?? 0;
      const blockParent =
        blockParentPath.length === 0
          ? null
          : getNodeAtDoc(curDoc, blockParentPath, selRoot);
      const siblingBlocks =
        blockParent && isElementNode(blockParent)
          ? blockParent.children
          : selRoot && curDoc.roots && Object.hasOwn(curDoc.roots, selRoot)
            ? curDoc.roots[selRoot]
            : curDoc.children;
      if (blockIdx + 1 < siblingBlocks.length) {
        const nextBlockPath = [...blockParentPath, blockIdx + 1];
        const nextBlock = siblingBlocks[blockIdx + 1];
        if (isVoidElementLike(getHostEditor(ctx.session), nextBlock)) {
          applyInlineRemoveNodes(
            ctx,
            blockParentPath,
            blockIdx + 1,
            1,
            selRoot
          );
          return;
        }
        if (isStruckNode(nextBlock)) {
          const liveNextPath = findNearestLiveBlockAfter(
            ctx,
            curDoc,
            blockPath,
            selRoot
          );
          if (liveNextPath) {
            const liveNext = getNodeAtDoc(curDoc, liveNextPath, selRoot);
            if (liveNext && isElementNode(liveNext)) {
              ctx.session.allowInternalInlineAuthored = true;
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
                  selRoot
                );
              }
              const firstPt = findFirstTextPoint(
                ctx,
                ctx.tx.getValue(),
                liveNextPath,
                selRoot
              );
              if (firstPt) {
                ctx.redirectedSelection = makeCollapsedTextSel(
                  firstPt,
                  selRoot
                );
                ctx.tx.setSelection(ctx.redirectedSelection);
              }
            }
          }
          return;
        }
        applyInlineJoin(ctx, nextBlockPath, selRoot);
      }
    },
  };
}
