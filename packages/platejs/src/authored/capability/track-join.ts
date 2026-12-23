import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  selectionRoot,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_DELETED_MESSAGE } from '../contracts';
import {
  findEdgeContentBlockPath,
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
  hasAuthoredKind,
  isBlockContainerElement,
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

const markInsertedSubtree = (
  ctx: AuthoredTxContext,
  node: Descendant,
  groupId: string
): Descendant => {
  if (isTextNode(node)) {
    return {
      ...node,
      authored: [
        ...getAuthoredEntries(node),
        makeInlineMark(ctx, 'insert', undefined, groupId),
      ],
    };
  }
  if (isElementNode(node)) {
    return {
      ...node,
      children: node.children.map((ch) =>
        markInsertedSubtree(ctx, ch, groupId)
      ),
    };
  }
  return node;
};

const markEmptiedAncestorsDeleted = (
  ctx: AuthoredTxContext,
  startAncPath: Path,
  minDepth: number,
  docRoot: string | undefined,
  groupId: string
): void => {
  for (
    let ancPath = startAncPath;
    ancPath.length >= minDepth;
    ancPath = ancPath.slice(0, -1)
  ) {
    const ancNode = getNodeAtDoc(ctx.tx.getValue(), ancPath, docRoot);
    if (
      !ancNode ||
      !isElementNode(ancNode) ||
      isTableElement(ancNode) ||
      isTargetLocked(ctx.session, ancPath, docRoot) ||
      !ancNode.children.every((ch) => isStruckNode(ch))
    ) {
      break;
    }
    const existing = getAuthoredEntries(ancNode);
    if (
      !existing.some(
        (m) => m.kind === 'delete' && getMarkChangeId(m) === groupId
      )
    ) {
      ctx.origSetNodeProps(
        ancPath,
        {
          authored: [
            ...existing,
            makeInlineMark(ctx, 'delete', undefined, groupId),
          ],
        },
        docRoot
      );
    }
  }
};

const pullContainerFirstBlock = (
  ctx: AuthoredTxContext,
  targetPath: Path,
  insertParentPath: Path,
  insertIdx: number,
  containerPath: Path,
  docRoot: string | undefined,
  groupId: string
): boolean => {
  const editorInst = getHostEditor(ctx.session);
  const curDoc = ctx.tx.getValue();
  const targetNode = getNodeAtDoc(curDoc, targetPath, docRoot);
  if (
    !targetNode ||
    !isElementNode(targetNode) ||
    isTableElement(targetNode) ||
    isVoidElementLike(editorInst, targetNode) ||
    editorInst?.kit.schema.nodes.get(targetNode.type)?.isolating
  ) {
    return false;
  }
  const firstBlockPath = findEdgeContentBlockPath(
    editorInst,
    curDoc,
    containerPath,
    docRoot,
    'first',
    true
  );
  if (!firstBlockPath) return false;
  const firstBlock = getNodeAtDoc(curDoc, firstBlockPath, docRoot);
  if (
    !firstBlock ||
    !isElementNode(firstBlock) ||
    isTargetLocked(ctx.session, firstBlockPath, docRoot)
  ) {
    return false;
  }
  if (
    editorInst &&
    !editorInst.kit.schema.canPlace(firstBlock.children, {
      parentType: targetNode.type,
    })
  ) {
    return false;
  }
  const clonedChildren = cloneValue(firstBlock.children).map((ch) =>
    markInsertedSubtree(ctx, ch, groupId)
  );
  const insertedCopy: ElementNode = {
    ...(typeof targetNode.level === 'number'
      ? { level: targetNode.level }
      : {}),
    authored: [
      makeInlineMark(ctx, 'join', undefined, groupId, {
        key: mintBoundaryKey(ctx),
      }),
      makeInlineMark(ctx, 'insert', undefined, groupId),
    ],
    children: clonedChildren,
    type: targetNode.type,
  };
  ctx.origInsertNodes(insertParentPath, insertIdx, [insertedCopy], docRoot);
  const containerParentPath = containerPath.slice(0, -1);
  const containerIdx = containerPath.at(-1) ?? 0;
  const shiftedContainerPath =
    pathEquals(insertParentPath, containerParentPath) &&
    insertIdx <= containerIdx
      ? [...containerParentPath, containerIdx + 1]
      : containerPath;
  const shiftedFirstBlockPath = [
    ...shiftedContainerPath,
    ...firstBlockPath.slice(containerPath.length),
  ];
  markSubtreeDeleted(ctx, shiftedFirstBlockPath, docRoot, groupId);
  markEmptiedAncestorsDeleted(
    ctx,
    shiftedFirstBlockPath.slice(0, -1),
    shiftedContainerPath.length,
    docRoot,
    groupId
  );
  return true;
};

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
      const editorInst = getHostEditor(ctx.session);
      if (liveNext && isElementNode(liveNext) && !isTableElement(liveNext)) {
        ctx.session.allowInternalInlineAuthored = true;
        if (isBlockContainerElement(editorInst, liveNext)) {
          const targetPath = isBlockContainerElement(editorInst, prevBlock)
            ? findEdgeContentBlockPath(
                editorInst,
                curDoc,
                prevPath,
                docRoot,
                'last',
                true
              )
            : prevPath;
          if (targetPath) {
            const groupId = forcedId ?? getTxSharedDeleteId(ctx);
            const insertParentPath = isBlockContainerElement(
              editorInst,
              prevBlock
            )
              ? targetPath.slice(0, -1)
              : liveNextPath.slice(0, -1);
            const insertIdx = isBlockContainerElement(editorInst, prevBlock)
              ? (targetPath.at(-1) ?? 0) + 1
              : (liveNextPath.at(-1) ?? 0);
            const pulled = pullContainerFirstBlock(
              ctx,
              targetPath,
              insertParentPath,
              insertIdx,
              liveNextPath,
              docRoot,
              groupId
            );
            if (pulled) {
              const targetPt =
                findLastNonStruckTextPoint(
                  ctx,
                  ctx.tx.getValue(),
                  prevPath,
                  docRoot
                ) ??
                findLastTextPoint(ctx, ctx.tx.getValue(), prevPath, docRoot);
              if (targetPt) {
                ctx.redirectedSelection = makeCollapsedTextSel(
                  targetPt,
                  docRoot
                );
              }
            }
          }
          return;
        }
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
    normalizeRoot(selectionRoot(ctx.redirectedSelection)) === docRoot &&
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
  const prevIsContainer = isBlockContainerElement(editorInst, prevBlock);
  const blockIsContainer = isBlockContainerElement(editorInst, block);

  // Joining a content block into a preceding block container (e.g. Backspace across a blockquote or columnGroup edge).
  if (!isStruckNode(prevBlock) && prevIsContainer && !blockIsContainer) {
    if (!hasAuthoredKind(block, 'delete')) {
      const lastTargetPath = findEdgeContentBlockPath(
        editorInst,
        curDoc,
        prevPath,
        docRoot,
        'last',
        true
      );
      if (!lastTargetPath) return;
      const lastTarget = getNodeAtDoc(curDoc, lastTargetPath, docRoot);
      if (
        !lastTarget ||
        !isElementNode(lastTarget) ||
        (editorInst &&
          !editorInst.kit.schema.canPlace(block.children, {
            parentType: lastTarget.type,
          }))
      ) {
        return;
      }
      const groupId = forcedId ?? getTxSharedDeleteId(ctx);
      const joinKey = mintBoundaryKey(ctx);
      const { id: _id, ...clonedBlock } = cloneValue(block);
      const markedChildren = clonedBlock.children.map((ch) =>
        markInsertedSubtree(ctx, ch, groupId)
      );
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
        lastTargetPath.slice(0, -1),
        (lastTargetPath.at(-1) ?? 0) + 1,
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

  // Joining a following block container into a preceding content block (e.g. Forward Delete before a blockquote or columnGroup).
  if (!prevIsContainer && blockIsContainer) {
    const effectivePrevPath = livePrevPath ?? prevPath;
    const effectivePrev = getNodeAtDoc(curDoc, effectivePrevPath, docRoot);
    if (
      effectivePrev &&
      isElementNode(effectivePrev) &&
      !isBlockContainerElement(editorInst, effectivePrev)
    ) {
      const groupId = forcedId ?? getTxSharedDeleteId(ctx);
      const pulled = pullContainerFirstBlock(
        ctx,
        effectivePrevPath,
        parentPath,
        blockIdx,
        path,
        docRoot,
        groupId
      );
      if (pulled && !alreadyRedirectedInPrev && fallbackEndPrev) {
        ctx.redirectedSelection = makeCollapsedTextSel(
          fallbackEndPrev,
          docRoot
        );
      }
    }
    return;
  }

  if (
    !isStruckNode(prevBlock) &&
    prevBlock.type === block.type &&
    prevIsContainer &&
    blockIsContainer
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

  if (
    !isStruckNode(prevBlock) &&
    prevIsContainer &&
    blockIsContainer &&
    prevBlock.type !== block.type
  ) {
    const lastPrevPath = findEdgeContentBlockPath(
      editorInst,
      curDoc,
      prevPath,
      docRoot,
      'last',
      true
    );
    if (lastPrevPath) {
      const groupId = forcedId ?? getTxSharedDeleteId(ctx);
      const pulled = pullContainerFirstBlock(
        ctx,
        lastPrevPath,
        lastPrevPath.slice(0, -1),
        (lastPrevPath.at(-1) ?? 0) + 1,
        path,
        docRoot,
        groupId
      );
      if (pulled && !alreadyRedirectedInPrev && fallbackEndPrev) {
        ctx.redirectedSelection = makeCollapsedTextSel(
          fallbackEndPrev,
          docRoot
        );
      }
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
  if (!alreadyRedirectedInPrev) {
    const prevParent =
      parentPath.length === 0
        ? null
        : getNodeAtDoc(curDoc, parentPath, docRoot);
    const prevRequiredPrefix =
      parentPath.length === 0
        ? !docRoot &&
          Boolean(editorInst?.kit.schema.rootConstraint?.prefix[blockIdx - 1])
        : isElementNode(prevParent) &&
          Boolean(
            editorInst?.kit.schema.nodes.get(prevParent.type)?.contentPrefix?.[
              blockIdx - 1
            ]
          );
    const prevEffectivelyEmpty =
      !isStruckNode(prevBlock) &&
      !prevIsContainer &&
      !blockIsContainer &&
      !isVoidElementLike(editorInst, prevBlock) &&
      !isVoidElementLike(editorInst, block) &&
      !prevRequiredPrefix &&
      prevBlock.type !== block.type &&
      prevBlock.children.length > 0 &&
      prevBlock.children.every(
        (ch) => isStruckNode(ch) || (isTextNode(ch) && ch.text.length === 0)
      );
    const blockStartPt = prevEffectivelyEmpty
      ? findFirstTextPoint(ctx, ctx.tx.getValue(), path, docRoot)
      : null;
    const nextPt = blockStartPt ?? fallbackEndPrev;
    if (nextPt) {
      ctx.redirectedSelection = makeCollapsedTextSel(nextPt, docRoot);
    }
  }
};
