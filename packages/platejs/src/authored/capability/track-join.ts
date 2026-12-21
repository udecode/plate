import {
  cloneValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  SelectionApi,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_DELETED_MESSAGE } from '../contracts';
import {
  getAuthoredEntries,
  getMarkAuthor,
  hasAuthoredKind,
  isStruckNode,
  isTableElement,
  makeCollapsedTextSel,
  isVoidElementLike,
} from '../node-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import {
  type AuthoredTxContext,
  getTxSharedDeleteId,
  makeInlineMark,
  emitGridRefusal,
  mintBoundaryKey,
} from './tx-context';
import {
  findFirstTextPoint,
  findLastNonStruckTextPoint,
  findLastTextPoint,
  findNearestLiveBlockBefore,
  getSiblingsAtParent,
  stripDeleteMarksInSubtree,
  findNearestLiveBlockAfter,
  isPathPrefix,
  isBlockEmptyPlain,
} from './tx-nav';
import { checkInsideStruckTable, markSubtreeDeleted } from './tx-table';

export const applyInlineJoin = (
  ctx: AuthoredTxContext,
  path: Path,
  root?: string,
  forcedId?: string
): void => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  if (path.length === 0 || (path.at(-1) ?? 0) <= 0) return;
  if (isTargetLocked(ctx.session, path, docRoot)) return;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  const block = getNodeAtDoc(curDoc, path, docRoot);
  if (!block || !isElementNode(block)) return;
  const parentPath = path.slice(0, -1);
  const blockIdx = path.at(-1) ?? 1;
  const prevPath = [...parentPath, blockIdx - 1];
  const prevBlock = getNodeAtDoc(curDoc, prevPath, docRoot);
  if (!prevBlock || !isElementNode(prevBlock)) return;
  if (isTableElement(prevBlock) || isTableElement(block)) {
    if (isStruckNode(prevBlock) || isStruckNode(block)) {
      emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
    }
    return;
  }
  const joinSiblings = getSiblingsAtParent(ctx, curDoc, parentPath, docRoot);
  for (let scan = blockIdx - 1; scan >= 0; scan -= 1) {
    const sib = joinSiblings[scan];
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
  if (isStruckNode(block)) {
    const liveNextPath = findNearestLiveBlockAfter(
      ctx,
      curDoc,
      prevPath,
      docRoot
    );
    if (liveNextPath) {
      const liveNext = getNodeAtDoc(curDoc, liveNextPath, docRoot);
      if (liveNext && isElementNode(liveNext)) {
        ctx.session.allowInternalInlineAuthored = true;
        if (!hasAuthoredKind(liveNext, 'join')) {
          ctx.origSetNodeProps(
            liveNextPath,
            {
              authored: [
                ...getAuthoredEntries(liveNext),
                makeInlineMark(ctx, 'join', undefined, forcedId, {
                  key: mintBoundaryKey(ctx),
                }),
              ],
            },
            docRoot
          );
        }
        const wasCollapsedForwardJoin = Boolean(
          !forcedId &&
          ctx.txInitialSel?.kind === 'text' &&
          pathEquals(
            ctx.txInitialSel.anchor.path,
            ctx.txInitialSel.focus.path
          ) &&
          ctx.txInitialSel.anchor.offset === ctx.txInitialSel.focus.offset &&
          isPathPrefix(prevPath, ctx.txInitialSel.anchor.path)
        );
        const targetPt = wasCollapsedForwardJoin
          ? (findFirstTextPoint(
              ctx,
              ctx.tx.getValue(),
              liveNextPath,
              docRoot
            ) ??
            findLastNonStruckTextPoint(ctx, curDoc, prevPath, docRoot) ??
            findLastTextPoint(ctx, curDoc, prevPath, docRoot))
          : (findLastNonStruckTextPoint(ctx, curDoc, prevPath, docRoot) ??
            findLastTextPoint(ctx, curDoc, prevPath, docRoot));
        if (targetPt) {
          ctx.redirectedSelection = makeCollapsedTextSel(targetPt, docRoot);
        }
      }
    }
    return;
  }
  ctx.session.allowInternalInlineAuthored = true;
  const actor = currentAuthorId(ctx.session);

  const blockMarks = getAuthoredEntries(block);
  const nonEndBlockMarks = blockMarks.filter((m) => m.kind !== 'end');
  const ownSplitMark =
    nonEndBlockMarks.length === 1 &&
    nonEndBlockMarks[0].kind === 'split' &&
    getMarkAuthor(nonEndBlockMarks[0]) === actor
      ? nonEndBlockMarks[0]
      : null;

  // Owner's sequence & own-split handling:
  // Only withdraw an own split when prevBlock is NOT struck.
  if (ownSplitMark && !isStruckNode(prevBlock)) {
    const prevMarks = getAuthoredEntries(prevBlock);
    const prevOwnSplit = prevMarks.find(
      (m) => m.kind === 'split' && getMarkAuthor(m) === actor
    );
    // Case A: prevBlock is an empty own-split block (e.g. second Enter -> Backspace):
    // withdraw prevBlock and transfer its `end` marks onto the block before prevBlock.
    if (isBlockEmptyPlain(prevBlock) && prevOwnSplit && blockIdx >= 2) {
      const prevSplitKey =
        typeof prevOwnSplit.key === 'string' ? prevOwnSplit.key : null;
      const transferredEnds = prevMarks.filter(
        (m) =>
          m.kind === 'end' && (prevSplitKey === null || m.key !== prevSplitKey)
      );
      const prevPrevPath = [...parentPath, blockIdx - 2];
      const prevPrev = getNodeAtDoc(curDoc, prevPrevPath, docRoot);
      if (prevPrev && isElementNode(prevPrev)) {
        const keptPrevPrev = getAuthoredEntries(prevPrev).filter(
          (m) =>
            !(
              m.kind === 'end' &&
              prevSplitKey !== null &&
              m.key === prevSplitKey
            )
        );
        const nextPrevPrev = [...keptPrevPrev, ...transferredEnds];
        ctx.origSetNodeProps(
          prevPrevPath,
          {
            authored: nextPrevPrev.length > 0 ? nextPrevPrev : undefined,
          },
          docRoot
        );
      }
      ctx.origRemoveNodes(parentPath, blockIdx - 1, 1, docRoot);
      ctx.redirectedSelection = makeCollapsedTextSel(
        { offset: 0, path: [...parentPath, blockIdx - 1, 0] },
        docRoot
      );
      return;
    }
    // Case B: prevBlock is an empty original (non-split) block while block has struck content:
    // strike prevBlock (and its empty leaf) instead of merging struck text into it.
    if (
      isBlockEmptyPlain(prevBlock) &&
      !prevOwnSplit &&
      block.children.some((ch) => isStruckNode(ch))
    ) {
      const delId = forcedId ?? getTxSharedDeleteId(ctx);
      markSubtreeDeleted(ctx, prevPath, docRoot, delId);
      ctx.redirectedSelection = makeCollapsedTextSel(
        { offset: 0, path: [...path, 0] },
        docRoot
      );
      return;
    }
    // Case C: normal withdrawal of own split back into prevBlock.
    const splitKey =
      typeof ownSplitMark.key === 'string' ? ownSplitMark.key : null;
    const carryEnds = blockMarks.filter((m) => m.kind === 'end');
    const keptPrev = prevMarks.filter(
      (m) => !(m.kind === 'end' && splitKey !== null && m.key === splitKey)
    );
    const nextPrev = [...keptPrev, ...carryEnds];
    if (nextPrev.length !== prevMarks.length || carryEnds.length > 0) {
      ctx.origSetNodeProps(
        prevPath,
        { authored: nextPrev.length > 0 ? nextPrev : undefined },
        docRoot
      );
    }
    const endPrev = findLastTextPoint(
      ctx,
      ctx.tx.getValue(),
      prevPath,
      docRoot
    );
    const onlyChild = block.children[0];
    if (
      block.children.length === 1 &&
      isTextNode(onlyChild) &&
      onlyChild.text === '' &&
      getAuthoredEntries(onlyChild).some(
        (m) => m.kind === 'insert' && getMarkAuthor(m) === actor
      )
    ) {
      ctx.origRemoveNodes(parentPath, blockIdx, 1, docRoot);
    } else {
      ctx.origSetNodeProps(path, { authored: undefined }, docRoot);
      ctx.origJoinNodes(path, docRoot);
    }
    if (endPrev) {
      ctx.redirectedSelection = makeCollapsedTextSel(endPrev, docRoot);
    }
    return;
  }

  const alreadyRedirectedInPrev =
    ctx.redirectedSelection !== null &&
    ctx.redirectedSelection.kind === 'text' &&
    normalizeRoot(SelectionApi.root(ctx.redirectedSelection)) === docRoot &&
    isPathPrefix(prevPath, ctx.redirectedSelection.anchor.path);

  // When prevBlock is struck, jump caret past all contiguous struck blocks to the nearest live block before.
  const livePrevPath = isStruckNode(prevBlock)
    ? findNearestLiveBlockBefore(ctx, curDoc, path, docRoot)
    : prevPath;
  const fallbackEndPrev = alreadyRedirectedInPrev
    ? null
    : livePrevPath
      ? (findLastNonStruckTextPoint(ctx, curDoc, livePrevPath, docRoot) ??
        findLastTextPoint(ctx, curDoc, livePrevPath, docRoot))
      : null;

  const editorInst = getHostEditor(ctx.session);
  const isBlockContainer = (el: ElementNode): boolean =>
    el.children.length > 0 &&
    !isVoidElementLike(editorInst, el) &&
    !isTableElement(el) &&
    el.children.every(
      (c) => isElementNode(c) && !editorInst?.kit.schema.isInline(c.type)
    );

  // Joining a paragraph into a preceding block container (e.g. Backspace across a blockquote's edge).
  if (
    !isStruckNode(prevBlock) &&
    isBlockContainer(prevBlock) &&
    !isBlockContainer(block)
  ) {
    if (!hasAuthoredKind(block, 'delete')) {
      const groupId = forcedId ?? getTxSharedDeleteId(ctx);
      const joinKey = mintBoundaryKey(ctx);
      const clonedBlock = cloneValue(block);
      const markedChildren = clonedBlock.children.map((ch) => {
        if (isTextNode(ch)) {
          return {
            ...ch,
            authored: [
              ...getAuthoredEntries(ch),
              makeInlineMark(ctx, 'insert', undefined, groupId),
            ],
          };
        }
        return ch;
      });
      const insertedCopy: ElementNode = {
        ...clonedBlock,
        authored: [
          ...getAuthoredEntries(clonedBlock),
          makeInlineMark(ctx, 'join', undefined, groupId, {
            key: joinKey,
          }),
          makeInlineMark(ctx, 'insert', undefined, groupId),
        ],
        children: markedChildren,
      };
      ctx.origInsertNodes(
        prevPath,
        prevBlock.children.length,
        [insertedCopy],
        docRoot
      );
      markSubtreeDeleted(ctx, path, docRoot, groupId);
    }
    if (!alreadyRedirectedInPrev && fallbackEndPrev) {
      ctx.redirectedSelection = makeCollapsedTextSel(fallbackEndPrev, docRoot);
    }
    return;
  }

  if (
    !isStruckNode(prevBlock) &&
    prevBlock.type === block.type &&
    isBlockContainer(prevBlock) &&
    isBlockContainer(block)
  ) {
    if (!hasAuthoredKind(block, 'delete')) {
      const groupId = forcedId ?? getTxSharedDeleteId(ctx);
      const joinKey = mintBoundaryKey(ctx);
      const clonedChildren = block.children.map((child, idx) => {
        const cloned = cloneValue(child);
        if (!isElementNode(cloned)) return cloned;
        const existingChildMarks = getAuthoredEntries(cloned);
        const addedMarks =
          idx === 0
            ? [
                makeInlineMark(ctx, 'insert', undefined, groupId),
                makeInlineMark(ctx, 'join', undefined, groupId, {
                  key: joinKey,
                }),
              ]
            : [makeInlineMark(ctx, 'insert', undefined, groupId)];
        return {
          ...cloned,
          authored: [...existingChildMarks, ...addedMarks],
        };
      });
      ctx.origInsertNodes(
        prevPath,
        prevBlock.children.length,
        clonedChildren,
        docRoot
      );
      stripDeleteMarksInSubtree(ctx, path, docRoot);
      const liveBlock = getNodeAtDoc(ctx.tx.getValue(), path, docRoot);
      if (liveBlock && isElementNode(liveBlock)) {
        const existingBlockMarks = getAuthoredEntries(liveBlock);
        ctx.origSetNodeProps(
          path,
          {
            authored: [
              ...existingBlockMarks,
              makeInlineMark(ctx, 'delete', undefined, groupId),
            ],
          },
          docRoot
        );
      }
    }
    if (!alreadyRedirectedInPrev && fallbackEndPrev) {
      ctx.redirectedSelection = makeCollapsedTextSel(fallbackEndPrev, docRoot);
    }
    return;
  }

  if (!hasAuthoredKind(block, 'join')) {
    const existing = getAuthoredEntries(block);
    const groupId = forcedId ?? getTxSharedDeleteId(ctx);
    ctx.origSetNodeProps(
      path,
      {
        authored: [
          ...existing,
          makeInlineMark(ctx, 'join', undefined, groupId, {
            key: mintBoundaryKey(ctx),
          }),
        ],
      },
      docRoot
    );
  }
  if (!alreadyRedirectedInPrev && fallbackEndPrev) {
    ctx.redirectedSelection = makeCollapsedTextSel(fallbackEndPrev, docRoot);
  }
};
