import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  sameValue,
  type Selection,
  type TextNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  GRID_CONTAINER_MESSAGE,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
} from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  containsTableElement,
  getAuthoredEntries,
  getDocRootNodes,
  getMarkAuthor,
  getMarkChangeId,
  getSingleInlineAuthor,
  hasAuthoredKind,
  isSingleTextElement,
  isStruckBlockWithoutJoin,
  isStruckNode,
  isTableElement,
  isTableRowElement,
  isVoidElementLike,
  makeCollapsedTextSel,
  nonReviewLeafProps,
} from '../node-helpers';
import { markPastedNodesInserted } from '../paste';
import { getBlockPlainText } from '../review/inline';
import { isPlainRecord } from '../verdict-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import { applyInlineJoin } from './track-join';
import {
  type AuthoredTxContext,
  consumeActiveStoredMarks,
  consumeSuppressedPasteSplitIndex,
  emitGridRefusal,
  getTxIgnoreGridIds,
  getTxSharedChangeId,
  makeInlineMark,
  setRedirectedCaret,
} from './tx-context';
import {
  detectCrossContainerBackwardJoin,
  findBlockAncestorPath,
  findFirstTextPoint,
  findLiveEndPoint,
  findNearestLiveBlockAfter,
  findNearestLiveBlockBefore,
  findNearestLiveLeafInParent,
  getSelectionRoot,
  isInlineElementNode,
  refuseSingleTextEdit,
  samePropsObj,
} from './tx-nav';
import { checkInsideStruckTable, refuseTablePendingOrStruck } from './tx-table';

export const tryInsertIntoAllStruckRoot = (
  ctx: AuthoredTxContext,
  text: string,
  curSel: Selection | null,
  optRoot: string | undefined,
  proposing: boolean
): boolean => {
  const docRoot = normalizeRoot(getSelectionRoot(curSel, optRoot));
  const rootNodes = getDocRootNodes(ctx.tx.getValue(), docRoot);
  if (
    !rootNodes.every(
      (n) => isVoidElementLike(getHostEditor(ctx.session), n) || isStruckNode(n)
    )
  ) {
    return false;
  }
  const newPara: ElementNode = proposing
    ? (() => {
        ctx.session.allowInternalInlineAuthored = true;
        const insertMark = makeInlineMark(ctx, 'insert');
        return {
          authored: [insertMark],
          children: [{ authored: [insertMark], text }],
          type: 'paragraph',
        };
      })()
    : { children: [{ text }], type: 'paragraph' };
  ctx.origInsertNodes([], 0, [newPara], docRoot);
  ctx.tx.setSelection(
    makeCollapsedTextSel({ offset: text.length, path: [0, 0] }, docRoot)
  );
  return true;
};

export const applyInlineInsert = (
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  text: string,
  root: string | undefined,
  proposing: boolean
): Point | null => {
  ctx.lastInlineDeleteRedirect = null;
  if (ctx.txRefused || text.length === 0) return null;
  const docRoot = normalizeRoot(root);
  if (isTargetLocked(ctx.session, path, docRoot)) return null;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return null;

  // A struck block occupies the gap between its live neighbors.
  const blockPath = findBlockAncestorPath(ctx, curDoc, path, docRoot);
  const curBlock = getNodeAtDoc(curDoc, blockPath, docRoot);
  if (isStruckBlockWithoutJoin(curBlock)) {
    const prevLivePath = findNearestLiveBlockBefore(
      ctx,
      curDoc,
      blockPath,
      docRoot
    );
    if (prevLivePath) {
      const endPt = findLiveEndPoint(ctx, curDoc, prevLivePath, docRoot);
      if (endPt) {
        const pt = applyInlineInsert(
          ctx,
          endPt.path,
          endPt.offset,
          text,
          docRoot,
          proposing
        );
        if (pt) setRedirectedCaret(ctx, pt, docRoot);
        return pt;
      }
    }
    const nextPath = findNearestLiveBlockAfter(ctx, curDoc, blockPath, docRoot);
    const start =
      nextPath && findFirstTextPoint(ctx, curDoc, nextPath, docRoot);
    if (start) {
      return applyInlineInsert(
        ctx,
        start.path,
        start.offset,
        text,
        docRoot,
        proposing
      );
    }
    const blockParentPath = blockPath.slice(0, -1);
    const blockIdx = blockPath.at(-1) ?? 0;
    if (proposing) ctx.session.allowInternalInlineAuthored = true;
    const leafProps = consumeActiveStoredMarks(ctx) ?? {};
    const insLeaf = (proposing
      ? {
          ...leafProps,
          authored: [makeInlineMark(ctx, 'insert')],
          text,
        }
      : { ...leafProps, text }) as unknown as TextNode;
    const newPara: ElementNode = {
      ...(proposing ? { authored: [makeInlineMark(ctx, 'insert')] } : {}),
      children: [insLeaf],
      type: 'paragraph',
    };
    ctx.origInsertNodes(blockParentPath, blockIdx, [newPara], docRoot);
    return setRedirectedCaret(
      ctx,
      { offset: text.length, path: [...blockParentPath, blockIdx, 0] },
      docRoot
    );
  }

  const origLeaf = getNodeAtDoc(curDoc, path, docRoot);
  if (!origLeaf || !isTextNode(origLeaf)) return null;
  const parentPath = path.slice(0, -1);
  const origLeafIdx = path.at(-1) ?? 0;
  const parent = getNodeAtDoc(curDoc, parentPath, docRoot);
  if (!parent || !isElementNode(parent)) return null;
  if (
    proposing &&
    isSingleTextElement(getHostEditor(ctx.session), parent.type)
  ) {
    return refuseSingleTextEdit(ctx);
  }
  const parentSplitKey = `${docRoot ?? ''}:${parentPath.join(',')}`;
  let resolvedPath = path;
  let leafIdx = origLeafIdx;
  let leaf = origLeaf;
  let resolvedOffset = offset;
  if (
    proposing &&
    resolvedOffset > leaf.text.length &&
    ctx.txEagerSplitParents.has(parentSplitKey)
  ) {
    let rem = resolvedOffset;
    let curIdx = leafIdx;
    while (rem > leaf.text.length && curIdx + 1 < parent.children.length) {
      const nextChild = parent.children[curIdx + 1];
      if (!isTextNode(nextChild)) break;
      rem -= leaf.text.length;
      curIdx += 1;
      leaf = nextChild;
    }
    leafIdx = curIdx;
    resolvedPath = [...parentPath, curIdx];
    resolvedOffset = rem;
  }
  const clampedOff = Math.max(0, Math.min(resolvedOffset, leaf.text.length));
  const actor = currentAuthorId(ctx.session);
  const struck = isStruckNode(leaf);

  const activeStored = consumeActiveStoredMarks(ctx);
  const hasStored = activeStored !== null;
  let baseProps: Record<string, unknown> = hasStored
    ? { ...activeStored }
    : nonReviewLeafProps(leaf);
  if (
    !hasStored &&
    struck &&
    Object.keys(baseProps).length === 0 &&
    clampedOff > 0 &&
    clampedOff < leaf.text.length
  ) {
    const nextLive = findNearestLiveLeafInParent(
      ctx,
      curDoc,
      parentPath,
      leafIdx,
      1,
      docRoot
    );
    if (nextLive && pathEquals(nextLive.path.slice(0, -1), parentPath)) {
      const nextMarks = nonReviewLeafProps(nextLive.leaf);
      if (Object.keys(nextMarks).length > 0) {
        baseProps = nextMarks;
      }
    }
  }

  if (proposing) ctx.session.allowInternalInlineAuthored = true;

  const makeInsertedLeaf = (
    outerInsertions: ReadonlyArray<Record<string, unknown>> = []
  ): TextNode =>
    proposing
      ? {
          ...baseProps,
          authored: [...outerInsertions, makeInlineMark(ctx, 'insert')],
          text,
        }
      : { ...baseProps, text };

  const matchesInsertion = (mark: Record<string, unknown>) =>
    getMarkAuthor(mark) === actor &&
    (!ctx.txProposeGroupId || getMarkChangeId(mark) === ctx.txProposeGroupId) &&
    sameValue(
      isPlainRecord(mark.data) ? mark.data : undefined,
      ctx.txProposeData
    );

  const canExtend = (node: TextNode) => {
    if (!samePropsObj(nonReviewLeafProps(node), baseProps)) {
      return false;
    }
    const entries = getAuthoredEntries(node);
    if (!proposing) return entries.length === 0;
    const last = entries.at(-1);
    if (!last || entries.some((m) => m.kind !== 'insert')) {
      return false;
    }
    // Only a caret inside a nested insertion inherits its outer authors.
    return node === leaf
      ? matchesInsertion(last)
      : entries.every(matchesInsertion);
  };

  const redirect = (pt: Point): Point => setRedirectedCaret(ctx, pt, docRoot);
  const clearNonBasePatch = (node: TextNode): Record<string, unknown> => {
    const patch: Record<string, unknown> = {};
    for (const k of Object.keys(nonReviewLeafProps(node))) {
      if (!Object.hasOwn(baseProps, k)) patch[k] = undefined;
    }
    return patch;
  };

  const insertBeside = (after: boolean): Point => {
    const index = leafIdx + (after ? 1 : -1);
    const sibling = parent.children[index];
    if (isTextNode(sibling) && canExtend(sibling)) {
      const target = [...parentPath, index];
      const start = after ? 0 : sibling.text.length;
      ctx.origInsertText(target, start, text, docRoot);
      return redirect({ offset: start + text.length, path: target });
    }
    if (proposing) ctx.txEagerSplitParents.add(parentSplitKey);
    const at = after ? index : leafIdx;
    ctx.origInsertNodes(parentPath, at, [makeInsertedLeaf()], docRoot);
    return redirect({ offset: text.length, path: [...parentPath, at] });
  };

  // 1. Struck [delete] leaf: paste lands after; typing/IME splits strictly inside and stays outside at edges.
  if (struck) {
    if (ctx.isPaste || clampedOff >= leaf.text.length) {
      return insertBeside(true);
    }
    if (clampedOff === 0) return insertBeside(false);
    ctx.origSplitLeaf(resolvedPath, clampedOff, docRoot);
    if (proposing) ctx.txEagerSplitParents.add(parentSplitKey);
    ctx.origInsertNodes(parentPath, leafIdx + 1, [makeInsertedLeaf()], docRoot);
    return redirect({
      offset: text.length,
      path: [...parentPath, leafIdx + 1],
    });
  }

  // 2. Editing mode on non-struck leaf: native insert (honoring sanitized storedMarks if changed).
  if (!proposing) {
    if (hasStored && !samePropsObj(nonReviewLeafProps(leaf), baseProps)) {
      if (leaf.text.length === 0) {
        ctx.origSetLeafMarks(
          resolvedPath,
          { ...clearNonBasePatch(leaf), ...baseProps },
          docRoot
        );
        ctx.origInsertText(resolvedPath, 0, text, docRoot);
        return redirect({ offset: text.length, path: resolvedPath });
      }
      if (clampedOff === 0) return insertBeside(false);
      if (clampedOff >= leaf.text.length) return insertBeside(true);
      const rightText = leaf.text.slice(clampedOff);
      ctx.origDeleteText(resolvedPath, clampedOff, rightText.length, docRoot);
      const rightLeaf = {
        ...cloneValue(leaf),
        text: rightText,
      } as unknown as TextNode;
      ctx.origInsertNodes(
        parentPath,
        leafIdx + 1,
        [makeInsertedLeaf(), rightLeaf],
        docRoot
      );
      return redirect({
        offset: text.length,
        path: [...parentPath, leafIdx + 1],
      });
    }
    ctx.origInsertText(resolvedPath, clampedOff, text, docRoot);
    return { offset: clampedOff + text.length, path: resolvedPath };
  }

  // 3. Suggesting mode on own extensible [insert:actor] leaf: extend in place when marks match.
  if (canExtend(leaf)) {
    ctx.origInsertText(resolvedPath, clampedOff, text, docRoot);
    return redirect({ offset: clampedOff + text.length, path: resolvedPath });
  }

  // 4. Suggesting mode on empty plain leaf: replace in place with [insert:actor].
  if (leaf.text.length === 0 && getAuthoredEntries(leaf).length === 0) {
    ctx.origSetNodeProps(
      resolvedPath,
      {
        ...(hasStored ? clearNonBasePatch(leaf) : {}),
        ...baseProps,
        authored: [makeInlineMark(ctx, 'insert')],
      },
      docRoot
    );
    ctx.origInsertText(resolvedPath, 0, text, docRoot);
    return redirect({ offset: text.length, path: resolvedPath });
  }

  // 5. Suggesting mode at edges or inside plain / other-author leaf.
  if (clampedOff === 0) return insertBeside(false);
  if (clampedOff >= leaf.text.length) return insertBeside(true);
  ctx.origSplitLeaf(resolvedPath, clampedOff, docRoot);
  ctx.txEagerSplitParents.add(parentSplitKey);
  const outerInsertions = getAuthoredEntries(leaf).filter(
    (m) => m.kind === 'insert'
  );
  ctx.origInsertNodes(
    parentPath,
    leafIdx + 1,
    [makeInsertedLeaf(outerInsertions)],
    docRoot
  );
  return redirect({ offset: text.length, path: [...parentPath, leafIdx + 1] });
};

export const applyInlineInsertNodes = (
  ctx: AuthoredTxContext,
  parentPath: Path,
  index: number,
  nodes: readonly Descendant[],
  root?: string
) => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  if (isTargetLocked(ctx.session, parentPath, docRoot)) return;
  if (
    ctx.txCrossContainerJoinPath &&
    parentPath.length >= 2 &&
    pathEquals(parentPath.slice(0, -1), [
      ...ctx.txCrossContainerJoinPath.slice(0, -1),
      (ctx.txCrossContainerJoinPath.at(-1) ?? 0) - 1,
    ])
  ) {
    return;
  }
  const docBefore = ctx.tx.getValue();
  const ignoreIds = getTxIgnoreGridIds(ctx);
  const parentBefore =
    parentPath.length === 0
      ? null
      : getNodeAtDoc(docBefore, parentPath, docRoot);

  // Detect Backspace across a preceding block container's edge (e.g. blockquote):
  // DOM emits insertNodes(lastChildOfContainer, end, curBlockLeaves) + removeNodes(curBlock).
  // Route to applyInlineJoin so it records a paired [join, insert] copy inside the container
  // and strikes the outside block under one shared changeId.
  if (
    parentBefore &&
    isElementNode(parentBefore) &&
    index === parentBefore.children.length &&
    nodes.length > 0 &&
    nodes.every(
      (n) => isTextNode(n) || (isElementNode(n) && isInlineElementNode(ctx, n))
    )
  ) {
    const joinedPath = detectCrossContainerBackwardJoin(
      ctx,
      docBefore,
      parentPath,
      docRoot,
      (curBlock) =>
        nodes.map(getBlockPlainText).join('') === getBlockPlainText(curBlock)
    );
    if (joinedPath) {
      applyInlineJoin(ctx, joinedPath, docRoot);
      ctx.txCrossContainerJoinPath = joinedPath;
      return;
    }
  }

  // Check table structural refusals for Insert row / Insert column.
  if (
    nodes.some((n) => isElementNode(n) && n.children.some(containsTableElement))
  ) {
    emitGridRefusal(ctx, GRID_CONTAINER_MESSAGE);
    return;
  }
  if (
    (isTableElement(parentBefore) || isTableRowElement(parentBefore)) &&
    !ctx.txSharedChangeId &&
    !ctx.txProposeGroupId
  ) {
    const prior = parentBefore.children[index - 1];
    const owner = isTableRowElement(parentBefore)
      ? getNodeAtDoc(docBefore, parentPath.slice(0, -1), docRoot)
      : parentBefore;
    if (
      isTableElement(owner) &&
      !hasAuthoredKind(owner, 'insert') &&
      (!isTableRowElement(parentBefore) ||
        (!hasAuthoredKind(parentBefore, 'insert') &&
          !Array.isArray(owner.columnWidths))) &&
      getSingleInlineAuthor(prior, 'insert') === currentAuthorId(ctx.session)
    ) {
      ctx.txSharedChangeId = getMarkChangeId(getAuthoredEntries(prior)[0]);
      if (ctx.txSharedChangeId) ignoreIds.add(ctx.txSharedChangeId);
    }
  }
  if (parentBefore && isTableElement(parentBefore)) {
    const pending = getTableGridPending(parentBefore, ignoreIds);
    if (
      pending.hasStruckTable ||
      (ctx.txInitialSel?.kind === 'text' &&
        checkInsideStruckTable(
          ctx,
          docBefore,
          ctx.txInitialSel.anchor.path,
          docRoot
        ))
    ) {
      emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
      return;
    }
    if (
      pending.hasPendingColumn ||
      pending.hasPendingColumnWidths ||
      pending.hasPendingSpan
    ) {
      emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
      return;
    }
  } else if (parentBefore && isTableRowElement(parentBefore)) {
    const tableNode = getNodeAtDoc(docBefore, parentPath.slice(0, -1), docRoot);
    if (
      tableNode &&
      isTableElement(tableNode) &&
      refuseTablePendingOrStruck(ctx, tableNode, ignoreIds, {
        checkStruckRowOnly: true,
      })
    ) {
      return;
    }
  }

  ctx.session.allowInternalInlineAuthored = true;
  const targetIdx = consumeSuppressedPasteSplitIndex(ctx, parentPath, index);
  const isGridInsert = Boolean(
    parentBefore &&
    (isTableElement(parentBefore) || isTableRowElement(parentBefore))
  );
  if (isGridInsert) {
    ctx.session.txGridInsertedInTx = true;
  }
  const sharedInsId = getTxSharedChangeId(ctx);
  const shouldMarkElements =
    isGridInsert ||
    ctx.txProposeActive ||
    nodes.some((n) => isElementNode(n) && !isInlineElementNode(ctx, n));
  const tagged = markPastedNodesInserted(
    nodes,
    () => makeInlineMark(ctx, 'insert', undefined, sharedInsId),
    shouldMarkElements
  );
  ctx.origInsertNodes(parentPath, targetIdx, tagged, docRoot);
};
