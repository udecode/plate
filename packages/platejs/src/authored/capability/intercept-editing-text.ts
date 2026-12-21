import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  isStruckNode,
  makeCollapsedTextSel,
  hasAuthoredKind,
  isVoidElementLike,
} from '../node-helpers';
import { getHostEditor } from './session';
import { applyInlineInsert } from './track-insert';
import { backspaceAtReviewedBoundary } from './track-remove';
import {
  type AuthoredTxContext,
  overrideMethod,
  readActiveStoredMarks,
  makeInlineMark,
  mintBoundaryKey,
} from './tx-context';
import {
  findBlockAncestorPath,
  findFirstTextPoint,
  findLastTextPoint,
  findNearestLiveLeafInParent,
  findNearestLiveBlockBefore,
  findLastNonStruckTextPoint,
  getSiblingsAtParent,
  findNearestLiveBlockAfter,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

export function installEditingTextOverrides(ctx: AuthoredTxContext): void {
  if (ctx.origText && typeof ctx.origText === 'object') {
    overrideMethod(ctx, 'text', {
      ...ctx.origText,
      deleteBackward: (opts?: {
        readonly distance?: number;
        readonly root?: string;
        readonly unit?: 'character' | 'line' | 'word';
      }) => {
        const curSel = ctx.tx.selection();
        if (curSel?.kind === 'text') {
          const selRoot = normalizeRoot(opts?.root ?? curSel.root);
          const isCollapsed =
            pathEquals(curSel.anchor.path, curSel.focus.path) &&
            curSel.anchor.offset === curSel.focus.offset;
          if (isCollapsed) {
            const curDoc = ctx.tx.getValue();
            if (
              checkInsideStruckTable(ctx, curDoc, curSel.anchor.path, selRoot)
            ) {
              return;
            }
            const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
            const parentPath = curSel.anchor.path.slice(0, -1);
            const leafIdx = curSel.anchor.path.at(-1) ?? 0;
            if (
              backspaceAtReviewedBoundary(
                ctx,
                curSel.anchor,
                selRoot,
                false,
                opts
              )
            ) {
              return;
            }
            // Inside a struck leaf or right after a struck leaf: remove nearest preceding live char.
            const prevSib =
              leafIdx > 0
                ? getNodeAtDoc(curDoc, [...parentPath, leafIdx - 1], selRoot)
                : undefined;
            const insideStruckLeaf = Boolean(
              leaf && isTextNode(leaf) && isStruckNode(leaf)
            );
            const atEdgeAfterStruck = Boolean(
              curSel.anchor.offset === 0 &&
              prevSib &&
              isTextNode(prevSib) &&
              isStruckNode(prevSib)
            );
            if (insideStruckLeaf || atEdgeAfterStruck) {
              const livePrev = findNearestLiveLeafInParent(
                ctx,
                curDoc,
                parentPath,
                leafIdx,
                -1,
                selRoot
              );
              if (livePrev) {
                const delOff = livePrev.leaf.text.length - 1;
                ctx.origDeleteText(livePrev.path, delOff, 1, selRoot);
                const pt: Point = {
                  offset: delOff,
                  path: livePrev.path,
                };
                ctx.redirectedSelection = makeCollapsedTextSel(pt, selRoot);
                ctx.origSetSelection(ctx.redirectedSelection);
                return;
              }
            }
            // At start of block right after a struck block: record waiting join and jump caret before struck block.
            if (curSel.anchor.offset === 0 && leafIdx === 0) {
              const blockPath = findBlockAncestorPath(
                ctx,
                curDoc,
                curSel.anchor.path,
                selRoot
              );
              const blockIdx = blockPath.at(-1) ?? 0;
              if (blockPath.length > 0 && blockIdx > 0) {
                const prevBlockPath = [...blockPath.slice(0, -1), blockIdx - 1];
                const prevBlock = getNodeAtDoc(curDoc, prevBlockPath, selRoot);
                if (
                  prevBlock &&
                  isElementNode(prevBlock) &&
                  isStruckNode(prevBlock)
                ) {
                  const curBlock = getNodeAtDoc(curDoc, blockPath, selRoot);
                  if (curBlock && isElementNode(curBlock)) {
                    if (!hasAuthoredKind(curBlock, 'join')) {
                      ctx.origSetNodeProps(
                        blockPath,
                        {
                          authored: [
                            ...getAuthoredEntries(curBlock),
                            makeInlineMark(ctx, 'join', undefined, undefined, {
                              key: mintBoundaryKey(ctx),
                            }),
                          ],
                        },
                        selRoot
                      );
                    }
                    const livePrevBlock = findNearestLiveBlockBefore(
                      ctx,
                      ctx.tx.getValue(),
                      blockPath,
                      selRoot
                    );
                    const endPt = livePrevBlock
                      ? (findLastNonStruckTextPoint(
                          ctx,
                          ctx.tx.getValue(),
                          livePrevBlock,
                          selRoot
                        ) ??
                        findLastTextPoint(
                          ctx,
                          ctx.tx.getValue(),
                          livePrevBlock,
                          selRoot
                        ))
                      : null;
                    if (endPt) {
                      ctx.redirectedSelection = makeCollapsedTextSel(
                        endPt,
                        selRoot
                      );
                      ctx.origSetSelection(ctx.redirectedSelection);
                    }
                    return;
                  }
                }
              }
            }
          }
        }
        (ctx.origText.deleteBackward as (o?: unknown) => void)(opts);
      },
      deleteForward: (opts?: {
        readonly distance?: number;
        readonly root?: string;
        readonly unit?: 'character' | 'line' | 'word';
      }) => {
        const curSel = ctx.tx.selection();
        if (curSel?.kind === 'text') {
          const selRoot = normalizeRoot(opts?.root ?? curSel.root);
          const isCollapsed =
            pathEquals(curSel.anchor.path, curSel.focus.path) &&
            curSel.anchor.offset === curSel.focus.offset;
          if (isCollapsed) {
            const curDoc = ctx.tx.getValue();
            if (
              checkInsideStruckTable(ctx, curDoc, curSel.anchor.path, selRoot)
            ) {
              return;
            }
            const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
            const parentPath = curSel.anchor.path.slice(0, -1);
            const leafIdx = curSel.anchor.path.at(-1) ?? 0;
            const parent = getNodeAtDoc(curDoc, parentPath, selRoot);
            const nextSib =
              parent &&
              isElementNode(parent) &&
              leafIdx + 1 < parent.children.length
                ? parent.children[leafIdx + 1]
                : undefined;
            const insideStruckLeaf = Boolean(
              leaf && isTextNode(leaf) && isStruckNode(leaf)
            );
            const atEdgeBeforeStruck = Boolean(
              leaf &&
              isTextNode(leaf) &&
              curSel.anchor.offset >= leaf.text.length &&
              nextSib &&
              isTextNode(nextSib) &&
              isStruckNode(nextSib)
            );
            if (insideStruckLeaf || atEdgeBeforeStruck) {
              const liveNext = findNearestLiveLeafInParent(
                ctx,
                curDoc,
                parentPath,
                leafIdx,
                1,
                selRoot
              );
              if (liveNext) {
                ctx.origDeleteText(liveNext.path, 0, 1, selRoot);
                const pt: Point = {
                  offset: curSel.anchor.offset,
                  path: curSel.anchor.path,
                };
                ctx.redirectedSelection = makeCollapsedTextSel(
                  atEdgeBeforeStruck ? pt : { offset: 0, path: liveNext.path },
                  selRoot
                );
                ctx.origSetSelection(ctx.redirectedSelection);
                return;
              }
            }
            // At end of block right before a struck block: record waiting join on next live block.
            const isAtEndOfLeaf = Boolean(
              leaf &&
              isTextNode(leaf) &&
              curSel.anchor.offset >= leaf.text.length
            );
            const isLastChild = Boolean(
              parent &&
              isElementNode(parent) &&
              leafIdx === parent.children.length - 1
            );
            if (isAtEndOfLeaf && isLastChild) {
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
              if (blockIdx + 1 < siblings.length) {
                const nextBlock = siblings[blockIdx + 1];
                if (isElementNode(nextBlock) && isStruckNode(nextBlock)) {
                  const liveNextPath = findNearestLiveBlockAfter(
                    ctx,
                    curDoc,
                    blockPath,
                    selRoot
                  );
                  if (liveNextPath) {
                    const liveNext = getNodeAtDoc(
                      curDoc,
                      liveNextPath,
                      selRoot
                    );
                    if (liveNext && isElementNode(liveNext)) {
                      if (!hasAuthoredKind(liveNext, 'join')) {
                        ctx.origSetNodeProps(
                          liveNextPath,
                          {
                            authored: [
                              ...getAuthoredEntries(liveNext),
                              makeInlineMark(
                                ctx,
                                'join',
                                undefined,
                                undefined,
                                { key: mintBoundaryKey(ctx) }
                              ),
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
                        ctx.origSetSelection(ctx.redirectedSelection);
                      }
                      return;
                    }
                  }
                }
              }
            }
          }
        }
        (ctx.origText.deleteForward as (o?: unknown) => void)(opts);
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?:
          | number
          | {
              readonly at?: unknown;
              readonly root?: string;
            },
        text?: string,
        root?: string
      ) => {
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
            if (
              checkInsideStruckTable(ctx, curDoc, curSel.anchor.path, selRoot)
            ) {
              return;
            }
            const curBlockPath = findBlockAncestorPath(
              ctx,
              curDoc,
              curSel.anchor.path,
              selRoot
            );
            const curBlock = getNodeAtDoc(curDoc, curBlockPath, selRoot);
            const leaf = getNodeAtDoc(curDoc, curSel.anchor.path, selRoot);
            const isCollapsed =
              pathEquals(curSel.anchor.path, curSel.focus.path) &&
              curSel.anchor.offset === curSel.focus.offset;
            // Replacing a complete leaf must not inherit the adjacent deletion.
            if (
              !isCollapsed &&
              leaf &&
              isTextNode(leaf) &&
              !isStruckNode(leaf) &&
              pathEquals(curSel.anchor.path, curSel.focus.path) &&
              Math.min(curSel.anchor.offset, curSel.focus.offset) === 0 &&
              Math.max(curSel.anchor.offset, curSel.focus.offset) ===
                leaf.text.length &&
              curBlock &&
              isElementNode(curBlock) &&
              !isStruckNode(curBlock) &&
              isStruckNode(
                curBlock.children[(curSel.anchor.path.at(-1) ?? 0) + 1]
              ) &&
              readActiveStoredMarks(ctx) === null
            ) {
              const { path } = curSel.anchor;
              ctx.origDeleteText(path, 0, leaf.text.length, selRoot);
              ctx.origInsertText(path, 0, pathOrText, selRoot);
              ctx.origSetSelection(
                makeCollapsedTextSel(
                  { path, offset: pathOrText.length },
                  selRoot
                )
              );
              return;
            }
            if (
              isCollapsed &&
              ((curBlock &&
                isElementNode(curBlock) &&
                isStruckNode(curBlock) &&
                !hasAuthoredKind(curBlock, 'join')) ||
                (leaf && isTextNode(leaf) && isStruckNode(leaf)))
            ) {
              const pt = applyInlineInsert(
                ctx,
                curSel.anchor.path,
                curSel.anchor.offset,
                pathOrText,
                selRoot,
                false
              );
              if (pt) {
                ctx.origSetSelection(makeCollapsedTextSel(pt, selRoot));
              }
              return;
            }
          }
          if (!opts?.at && (!curSel || curSel.kind !== 'text')) {
            const selRoot =
              typeof opts?.root === 'string'
                ? opts.root
                : curSel && 'root' in curSel && typeof curSel.root === 'string'
                  ? curSel.root
                  : undefined;
            const docRoot = normalizeRoot(selRoot);
            const curVal = ctx.tx.getValue();
            const rootNodes =
              docRoot && curVal.roots && Object.hasOwn(curVal.roots, docRoot)
                ? curVal.roots[docRoot]
                : curVal.children;
            if (
              rootNodes.every(
                (n) =>
                  isVoidElementLike(getHostEditor(ctx.session), n) ||
                  isStruckNode(n)
              )
            ) {
              ctx.origInsertNodes(
                [],
                0,
                [
                  {
                    children: [{ text: pathOrText }],
                    type: 'paragraph',
                  },
                ],
                docRoot
              );
              ctx.tx.setSelection(
                makeCollapsedTextSel(
                  { offset: pathOrText.length, path: [0, 0] },
                  docRoot
                )
              );
              return;
            }
          }
        }
        (ctx.origText.insert as (...a: unknown[]) => unknown)(
          pathOrText,
          offsetOrOpts,
          text,
          root
        );
      },
    });
  }
}
