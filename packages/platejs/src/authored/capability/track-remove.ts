import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Descendant,
  cloneValue,
  type Point,
  pointsEnd,
  textDeleteBackward,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  GRID_CONTAINER_MESSAGE,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
  GRID_UNSUPPORTED_MESSAGE,
} from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  containsTableElement,
  getAuthoredEntries,
  getMarkChangeId,
  hasOtherAuthorMarksInSubtree,
  isStruckNode,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
  makeCollapsedTextSel,
  hasAuthoredKind,
  getSingleInlineAuthor,
  isVoidElementLike,
} from '../node-helpers';
import { isPlainRecord } from '../verdict-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import { tryConsumeInitialSelectAll } from './track-range-delete';
import {
  type AuthoredTxContext,
  emitGridRefusal,
  getTxIgnoreGridIds,
  getTxSharedDeleteId,
  makeInlineMark,
  mintBoundaryKey,
} from './tx-context';
import {
  findFirstTextPoint,
  isPathPrefix,
  getSiblingsAtParent,
  comparePaths,
  isInlineElementNode,
  findLastNonStruckTextPoint,
} from './tx-nav';
import { markSubtreeDeleted } from './tx-table';

export const applyInlineRemoveNodes = (
  ctx: AuthoredTxContext,
  parentPath: Path,
  index: number,
  count: number,
  root?: string
) => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  if (
    ctx.txCrossContainerJoinPath &&
    count === 1 &&
    pathEquals([...parentPath, index], ctx.txCrossContainerJoinPath)
  ) {
    ctx.txCrossContainerJoinPath = null;
    return;
  }
  if (tryConsumeInitialSelectAll(ctx, docRoot)) return;
  const actor = currentAuthorId(ctx.session);
  const ignoreIds = getTxIgnoreGridIds(ctx);
  const docBefore = ctx.tx.getValue();
  const parentBefore =
    parentPath.length === 0
      ? null
      : getNodeAtDoc(docBefore, parentPath, docRoot);

  // Check table / container-around-table refusals before mutating.
  if (
    getSiblingsAtParent(ctx, docBefore, parentPath, docRoot)
      .slice(index, index + count)
      .some(
        (node) =>
          isElementNode(node) && node.children.some(containsTableElement)
      )
  ) {
    emitGridRefusal(ctx, GRID_CONTAINER_MESSAGE);
    return;
  }
  if (
    ctx.session.txCellSpanExpanded &&
    parentBefore &&
    (isTableElement(parentBefore) || isTableRowElement(parentBefore))
  ) {
    emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
    return;
  }
  if (parentBefore && isTableElement(parentBefore)) {
    // Removing a table row.
    const pending = getTableGridPending(parentBefore, ignoreIds);
    const targetRow = parentBefore.children[index];
    const ownInsertedRowWithOther =
      targetRow &&
      isTableRowElement(targetRow) &&
      hasAuthoredKind(targetRow, 'insert') &&
      hasOtherAuthorMarksInSubtree(targetRow, actor, ignoreIds);
    if (parentBefore.children.slice(index, index + count).some(isStruckNode)) {
      emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
      return;
    }
    if (
      ownInsertedRowWithOther ||
      pending.hasPendingSpan ||
      (pending.hasPendingColumnWidths && !pending.hasStruckCell)
    ) {
      emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
      return;
    }
  } else if (parentBefore && isTableRowElement(parentBefore)) {
    // Removing a table cell (column deletion).
    const tablePath = parentPath.slice(0, -1);
    const tableNode = getNodeAtDoc(docBefore, tablePath, docRoot);
    if (tableNode && isTableElement(tableNode)) {
      const cell = parentBefore.children[index];
      if (
        getSingleInlineAuthor(cell, 'insert') === actor &&
        !hasOtherAuthorMarksInSubtree(cell, actor)
      ) {
        const id = getMarkChangeId(getAuthoredEntries(cell)[0]);
        if (id && !hasAuthoredKind(tableNode, 'insert')) {
          ctx.withdrawingColumn = id;
          ignoreIds.add(id);
        }
      }
      const pending = getTableGridPending(tableNode, ignoreIds);
      if (
        pending.hasStruckRow &&
        !pending.hasPendingColumn &&
        !pending.hasPendingColumnWidths &&
        !pending.hasPendingSpan
      ) {
        emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
        return;
      }
      if (
        pending.hasPendingRow ||
        pending.hasPendingColumn ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan
      ) {
        emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
        return;
      }
    }
  } else {
    for (let offset = 0; offset < count; offset += 1) {
      const cand = getNodeAtDoc(
        docBefore,
        [...parentPath, index + offset],
        docRoot
      );
      if (cand && isElementNode(cand)) {
        if (isTableElement(cand)) {
          const pending = getTableGridPending(cand, ignoreIds);
          if (
            pending.hasPendingRow ||
            pending.hasPendingColumn ||
            pending.hasPendingColumnWidths ||
            pending.hasPendingSpan
          ) {
            emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
            return;
          }
          if (pending.hasStruckTable) {
            emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
            return;
          }
        } else if (containsTableElement(cand)) {
          emitGridRefusal(ctx, GRID_CONTAINER_MESSAGE);
          return;
        }
      }
    }
  }

  ctx.session.allowInternalInlineAuthored = true;
  const sharedDelId = getTxSharedDeleteId(ctx);
  let keptNodeIdx = -1;
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const targetIdx = index + offset;
    const targetPath = [...parentPath, targetIdx];
    if (isTargetLocked(ctx.session, targetPath, docRoot)) continue;
    const curDoc = ctx.tx.getValue();
    const curNode = getNodeAtDoc(curDoc, targetPath, docRoot);
    if (!curNode) continue;
    const parent =
      parentPath.length === 0
        ? null
        : getNodeAtDoc(curDoc, parentPath, docRoot);
    const parentChildCount =
      parent && isElementNode(parent)
        ? parent.children.length
        : getSiblingsAtParent(ctx, curDoc, [], docRoot).length;

    // Empty text leaves and own-author insertions (without teammate nested marks) can be removed cleanly.
    if (
      isTextNode(curNode) &&
      curNode.text.length === 0 &&
      parentChildCount > 1
    ) {
      ctx.origRemoveNodes(parentPath, targetIdx, 1, docRoot);
      continue;
    }
    if (
      getSingleInlineAuthor(curNode, 'insert') === actor &&
      !hasOtherAuthorMarksInSubtree(curNode, actor, ignoreIds) &&
      parentChildCount > 1
    ) {
      ctx.origRemoveNodes(parentPath, targetIdx, 1, docRoot);
      continue;
    }

    // Table, tableRow, tableCell, or container block: mark entire subtree deleted while preserving teammate marks (e.g. bob:1).
    if (
      isTableElement(curNode) ||
      isTableRowElement(curNode) ||
      isTableCellElement(curNode) ||
      (isElementNode(curNode) &&
        !isVoidElementLike(getHostEditor(ctx.session), curNode))
    ) {
      const schema = getHostEditor(ctx.session)?.state.schema;
      const prefix =
        parent && isElementNode(parent)
          ? schema?.element(parent.type)?.contentPrefix
          : docRoot === undefined
            ? schema?.rootConstraint?.prefix
            : undefined;
      if (targetIdx < (prefix?.length ?? 0)) {
        for (let ci = curNode.children.length - 1; ci >= 0; ci -= 1) {
          markSubtreeDeleted(ctx, [...targetPath, ci], docRoot, sharedDelId);
        }
      } else {
        markSubtreeDeleted(ctx, targetPath, docRoot, sharedDelId);
      }
      keptNodeIdx = targetIdx;
      continue;
    }

    if (isStruckNode(curNode)) {
      keptNodeIdx = targetIdx;
      continue;
    }
    const existing = getAuthoredEntries(curNode);
    ctx.origSetNodeProps(
      targetPath,
      {
        authored: [
          ...existing,
          makeInlineMark(ctx, 'delete', undefined, sharedDelId),
        ],
      },
      docRoot
    );
    keptNodeIdx = targetIdx;
  }

  // When an expanded range delete removes intermediate container block(s) (e.g. blockquote)
  // between two compatible sibling textblocks ending at offset 0 of the trailing block,
  // mark the trailing block with [join] using the same changeId because DOM canJoinElements
  // cannot join across the kept struck container.
  if (
    ctx.txInitialSel?.kind === 'text' &&
    (!pathEquals(ctx.txInitialSel.anchor.path, ctx.txInitialSel.focus.path) ||
      ctx.txInitialSel.anchor.offset !== ctx.txInitialSel.focus.offset)
  ) {
    const selRoot = normalizeRoot(ctx.txInitialSel.root);
    if (selRoot === docRoot) {
      const [selFrom, selTo] =
        (comparePaths(
          ctx.txInitialSel.anchor.path,
          ctx.txInitialSel.focus.path
        ) || ctx.txInitialSel.anchor.offset - ctx.txInitialSel.focus.offset) <=
        0
          ? [ctx.txInitialSel.anchor, ctx.txInitialSel.focus]
          : [ctx.txInitialSel.focus, ctx.txInitialSel.anchor];
      const afterDoc = ctx.tx.getValue();
      const fromSibIdx =
        selFrom.path.length > parentPath.length &&
        isPathPrefix(parentPath, selFrom.path)
          ? selFrom.path[parentPath.length]
          : -1;
      const toSibIdx =
        selTo.path.length > parentPath.length &&
        isPathPrefix(parentPath, selTo.path)
          ? selTo.path[parentPath.length]
          : -1;
      if (fromSibIdx >= 0 && fromSibIdx < index && toSibIdx >= index + count) {
        const toBlockPath = [...parentPath, toSibIdx];
        const toBlockFirst = findFirstTextPoint(
          ctx,
          afterDoc,
          toBlockPath,
          docRoot
        );
        const toBlock = getNodeAtDoc(afterDoc, toBlockPath, docRoot);
        const fromBlock = getNodeAtDoc(
          afterDoc,
          [...parentPath, fromSibIdx],
          docRoot
        );
        const edInst = getHostEditor(ctx.session);
        const isContainer = (el: Descendant | null): boolean =>
          Boolean(
            el &&
            isElementNode(el) &&
            el.children.length > 0 &&
            !isVoidElementLike(edInst, el) &&
            !isTableElement(el) &&
            el.children.every(
              (c) => isElementNode(c) && !edInst?.state.schema.isInline(c.type)
            )
          );
        let hasStruckContainer = false;
        for (let k = 0; k < count; k += 1) {
          const mid = getNodeAtDoc(
            afterDoc,
            [...parentPath, index + k],
            docRoot
          );
          if (isContainer(mid)) {
            hasStruckContainer = true;
            break;
          }
        }
        if (
          hasStruckContainer &&
          fromBlock &&
          isElementNode(fromBlock) &&
          !isContainer(fromBlock) &&
          toBlock &&
          isElementNode(toBlock) &&
          !isContainer(toBlock) &&
          !isStruckNode(toBlock) &&
          !hasAuthoredKind(toBlock, 'join') &&
          toBlockFirst &&
          pathEquals(selTo.path, toBlockFirst.path) &&
          selTo.offset === 0
        ) {
          ctx.origSetNodeProps(
            toBlockPath,
            {
              authored: [
                ...getAuthoredEntries(toBlock),
                makeInlineMark(ctx, 'join', undefined, sharedDelId, {
                  key: mintBoundaryKey(ctx),
                }),
              ],
            },
            docRoot
          );
          ctx.redirectedSelection = makeCollapsedTextSel(selFrom, docRoot);
        }
      }
    }
  }

  // On column deletion of a resized table, record deferred columnWidths format mark once per ctx.tx
  // while keeping live columnWidths intact so DOM column widths stay aligned while pending.
  if (
    !ctx.txTableWidthUpdated &&
    !ctx.withdrawingColumn &&
    parentBefore &&
    isTableRowElement(parentBefore) &&
    count === 1
  ) {
    const tablePath = parentPath.slice(0, -1);
    const liveTable = getNodeAtDoc(ctx.tx.getValue(), tablePath, docRoot);
    if (
      liveTable &&
      isTableElement(liveTable) &&
      Array.isArray(liveTable.columnWidths) &&
      index >= 0 &&
      index < liveTable.columnWidths.length &&
      liveTable.columnWidths.length > 1
    ) {
      ctx.txTableWidthUpdated = true;
      const oldWidths = cloneValue(liveTable.columnWidths as readonly number[]);
      const nextWidths = oldWidths.filter((_, ci) => ci !== index);
      const existingTableMarks = getAuthoredEntries(liveTable);
      ctx.origSetNodeProps(
        tablePath,
        {
          authored: [
            ...existingTableMarks,
            makeInlineMark(
              ctx,
              'format',
              { columnWidths: oldWidths },
              sharedDelId,
              {
                before: oldWidths,
                key: 'columnWidths',
                write: { kind: 'set', value: nextWidths },
              }
            ),
          ],
        },
        docRoot
      );
    }
  }

  if (
    keptNodeIdx >= 0 &&
    parentPath.length > 0 &&
    !(
      parentBefore &&
      (isTableElement(parentBefore) || isTableRowElement(parentBefore))
    )
  ) {
    const parent = getNodeAtDoc(ctx.tx.getValue(), parentPath, docRoot);
    if (parent && isElementNode(parent)) {
      const prev =
        keptNodeIdx > 0 ? parent.children[keptNodeIdx - 1] : undefined;
      const nextNode = parent.children[keptNodeIdx + 1];
      if (prev && isTextNode(prev)) {
        ctx.redirectedSelection = makeCollapsedTextSel(
          {
            offset: prev.text.length,
            path: [...parentPath, keptNodeIdx - 1],
          },
          docRoot
        );
      } else if (nextNode && isTextNode(nextNode)) {
        ctx.redirectedSelection = makeCollapsedTextSel(
          { offset: 0, path: [...parentPath, keptNodeIdx + 1] },
          docRoot
        );
      }
    }
  }
};

export const backspaceAtReviewedBoundary = (
  ctx: AuthoredTxContext,
  point: Point,
  root: string | undefined,
  proposing: boolean,
  opts: Record<string, unknown> | undefined,
  onDeleteBackward?: () => void
): boolean => {
  if (point.offset !== 0 || point.path.at(-1) !== 0) return false;
  const doc = ctx.tx.getValue();
  const path = point.path.slice(0, -1);
  const parent = path.slice(0, -1);
  const index = path.at(-1) ?? 0;
  const siblings = getSiblingsAtParent(ctx, doc, parent, root);
  const block = siblings[index];
  if (
    !block ||
    !isElementNode(block) ||
    isStruckNode(block) ||
    isInlineElementNode(ctx, block) ||
    isVoidElementLike(getHostEditor(ctx.session), block)
  ) {
    return false;
  }
  let i = index - 1;
  while (i >= 0 && isStruckNode(siblings[i])) i -= 1;
  const previous = siblings[i];
  if (!previous || !isElementNode(previous)) return false;
  const previousPath = [...parent, i];
  if (isVoidElementLike(getHostEditor(ctx.session), previous)) {
    if (i === index - 1) return false;
    const deletion = isPlainRecord(opts) ? opts : {};
    if (
      (deletion.unit ?? 'character') === 'character' &&
      (deletion.distance ?? 1) === 1 &&
      ctx.tx.schema.getElementBehavior(previous.type).selectable
    ) {
      const end = pointsEnd(ctx.tx, previousPath, root);
      if (end) ctx.origSetSelection(makeCollapsedTextSel(end, root));
    }
    return true;
  }
  if (hasAuthoredKind(block, 'join')) {
    const end = findLastNonStruckTextPoint(ctx, doc, previousPath, root);
    if (!end || end.offset === 0) return true;
    ctx.origSetSelection(makeCollapsedTextSel(end, root));
    if (onDeleteBackward) onDeleteBackward();
    else textDeleteBackward(ctx.tx, opts);
    return true;
  }
  if (
    !previous.children.length ||
    !previous.children.every(
      (child) => isTextNode(child) && isStruckNode(child)
    )
  ) {
    return false;
  }
  if (
    isTargetLocked(ctx.session, previousPath, root) ||
    isTargetLocked(ctx.session, path, root)
  ) {
    return true;
  }
  if (proposing) {
    applyInlineRemoveNodes(ctx, parent, i, 1, root);
  } else {
    // Keep the struck text recoverable without carrying over the empty block's type.
    ctx.origRemoveNodes(parent, i, 1, root);
    const kept = [...parent, index - 1];
    ctx.origInsertNodes(kept, 0, previous.children, root);
    ctx.origSetSelection(
      makeCollapsedTextSel(
        { path: [...kept, previous.children.length], offset: 0 },
        root
      )
    );
  }
  return true;
};
