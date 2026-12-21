import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  PathApi,
  pathEquals,
  type Point,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  GRID_CONTAINER_MESSAGE,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
} from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  collectLeafPathsBetween,
  containsTableElement,
  getAuthoredEntries,
  hasAuthoredKind,
  isStruckNode,
  isTableElement,
  isTableRowElement,
  isVoidElementLike,
  makeCollapsedTextSel,
} from '../node-helpers';
import { getHostEditor, isTargetLocked } from './session';
import { applyInlineDelete } from './track-delete';
import { applyInlineJoin } from './track-join';
import {
  type AuthoredTxContext,
  emitGridRefusal,
  getTxSharedDeleteId,
  makeInlineMark,
  mintBoundaryKey,
} from './tx-context';
import {
  comparePaths,
  findBlockAncestorPath,
  findFirstTextPath,
  findFirstTextPoint,
  findLastTextPoint,
  getSiblingsAtParent,
  isBlockEmptyPlain,
} from './tx-nav';
import {
  checkInsideStruckTable,
  findTableAncestors,
  markSubtreeDeleted,
} from './tx-table';

function refuseTableSpanConflict(
  ctx: AuthoredTxContext,
  curDocBefore: DocumentValue,
  start: Point,
  end: Point,
  docRoot?: string
): boolean {
  const spanStartTop = start.path[0];
  const spanEndTop = end.path[0];
  if (
    spanStartTop === undefined ||
    spanEndTop === undefined ||
    spanEndTop < spanStartTop
  ) {
    return false;
  }
  const topSiblings = getSiblingsAtParent(ctx, curDocBefore, [], docRoot);
  const ignoreIds = ctx.txProposeGroupId
    ? new Set([ctx.txProposeGroupId])
    : undefined;
  for (let bi = spanStartTop; bi <= spanEndTop; bi += 1) {
    const cand = topSiblings[bi];
    if (!cand || !isElementNode(cand)) continue;
    if (isTableElement(cand)) {
      const pending = getTableGridPending(cand, ignoreIds);
      if (
        spanStartTop !== spanEndTop &&
        !pending.hasStruckTable &&
        (pending.hasPendingColumn ||
          pending.hasPendingRow ||
          pending.hasPendingSpan ||
          pending.hasPendingColumnWidths)
      ) {
        emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
        return true;
      }
      if (
        pending.hasStruckTable &&
        (bi === spanStartTop || bi === spanEndTop)
      ) {
        emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
        return true;
      }
    } else if (
      containsTableElement(cand) &&
      !(spanStartTop === bi && spanEndTop === bi)
    ) {
      emitGridRefusal(ctx, GRID_CONTAINER_MESSAGE);
      return true;
    }
  }
  return false;
}

function applyMultiCellRangeDelete(
  ctx: AuthoredTxContext,
  startTableAnc: ReturnType<typeof findTableAncestors>,
  endTableAnc: ReturnType<typeof findTableAncestors>,
  start: Point,
  docRoot: string | undefined,
  rangeId: string
): Point {
  ctx.session.allowInternalInlineAuthored = true;
  const tableNode = startTableAnc.table;
  const cellPaths: Path[] = [];
  if (
    tableNode &&
    startTableAnc.tablePath &&
    startTableAnc.cellPath &&
    endTableAnc.cellPath
  ) {
    for (let r = 0; r < tableNode.children.length; r += 1) {
      const row = tableNode.children[r];
      if (!isTableRowElement(row)) continue;
      for (let c = 0; c < row.children.length; c += 1) {
        const cp = [...startTableAnc.tablePath, r, c];
        if (
          comparePaths(cp, startTableAnc.cellPath) >= 0 &&
          comparePaths(cp, endTableAnc.cellPath) <= 0
        ) {
          cellPaths.push(cp);
        }
      }
    }
  }
  let lastInsertedPt: Point = start;
  for (const cp of cellPaths) {
    const cell = getNodeAtDoc(ctx.tx.getValue(), cp, docRoot);
    if (!cell || !isElementNode(cell)) continue;
    for (let ci = cell.children.length - 1; ci >= 0; ci -= 1) {
      markSubtreeDeleted(ctx, [...cp, ci], docRoot, rangeId);
    }
    const liveCell = getNodeAtDoc(ctx.tx.getValue(), cp, docRoot);
    const insIdx =
      liveCell && isElementNode(liveCell) ? liveCell.children.length : 1;
    const emptyPara: ElementNode = {
      authored: [makeInlineMark(ctx, 'insert', undefined, rangeId)],
      children: [
        {
          authored: [makeInlineMark(ctx, 'insert', undefined, rangeId)],
          text: '',
        },
      ],
      type: 'paragraph',
    };
    ctx.origInsertNodes(cp, insIdx, [emptyPara], docRoot);
    lastInsertedPt = { offset: 0, path: [...cp, insIdx, 0] };
  }
  ctx.redirectedSelection = makeCollapsedTextSel(lastInsertedPt, docRoot);
  return lastInsertedPt;
}

function applyFullDocumentSelectAllDelete(
  ctx: AuthoredTxContext,
  rootNodes: readonly Descendant[],
  docRoot: string | undefined,
  rangeId: string
): Point {
  ctx.session.allowInternalInlineAuthored = true;
  for (let bi = rootNodes.length - 1; bi >= 0; bi -= 1) {
    if (
      !isTargetLocked(ctx.session, [bi], docRoot) &&
      !(isTableElement(rootNodes[bi]) && isStruckNode(rootNodes[bi]))
    ) {
      markSubtreeDeleted(ctx, [bi], docRoot, rangeId);
    }
  }
  const insertIdx = getSiblingsAtParent(
    ctx,
    ctx.tx.getValue(),
    [],
    docRoot
  ).length;
  const replacementPara: ElementNode = {
    authored: [makeInlineMark(ctx, 'insert', undefined, rangeId)],
    children: [
      {
        authored: [makeInlineMark(ctx, 'insert', undefined, rangeId)],
        text: '',
      },
    ],
    type: 'paragraph',
  };
  ctx.origInsertNodes([], insertIdx, [replacementPara], docRoot);
  const nextPt: Point = { offset: 0, path: [insertIdx, 0] };
  ctx.redirectedSelection = makeCollapsedTextSel(nextPt, docRoot);
  return nextPt;
}

function applyCrossBlockBoundaryMarks(
  ctx: AuthoredTxContext,
  curDocBefore: DocumentValue,
  start: Point,
  startBlockPath: Path,
  endBlockPath: Path,
  startTableAnc: ReturnType<typeof findTableAncestors>,
  endTableAnc: ReturnType<typeof findTableAncestors>,
  docRoot: string | undefined,
  rangeId: string
): void {
  // If deletion starts at offset 0 of startBlock's first leaf and reaches into a later block,
  // mark startBlock with block-level 'delete' so numbered lists skip numbering it.
  const startBlockBefore = getNodeAtDoc(curDocBefore, startBlockPath, docRoot);
  const startFirstLeaf =
    startBlockBefore && isElementNode(startBlockBefore)
      ? findFirstTextPath(startBlockBefore.children, startBlockPath)
      : null;
  let startBlockMarkedDeleted = false;
  if (
    start.offset === 0 &&
    startFirstLeaf !== null &&
    pathEquals(start.path, startFirstLeaf) &&
    !hasAuthoredKind(
      getNodeAtDoc(curDocBefore, endBlockPath, docRoot),
      'join'
    ) &&
    !isTargetLocked(ctx.session, startBlockPath, docRoot)
  ) {
    const startBlock = getNodeAtDoc(ctx.tx.getValue(), startBlockPath, docRoot);
    if (startBlock && isElementNode(startBlock)) {
      if (!hasAuthoredKind(startBlock, 'delete')) {
        const existing = getAuthoredEntries(startBlock);
        ctx.origSetNodeProps(
          startBlockPath,
          {
            authored: [
              ...existing,
              makeInlineMark(ctx, 'delete', undefined, rangeId),
            ],
          },
          docRoot
        );
      }
      startBlockMarkedDeleted = true;
    }
  }
  // Mark any strictly intermediate top-level sibling blocks between startBlock and endBlock as deleted.
  const startTop = startBlockPath[0];
  const endTop = endBlockPath[0];
  if (startTop !== undefined && endTop !== undefined && endTop > startTop + 1) {
    for (let bi = endTop - 1; bi > startTop; bi -= 1) {
      const bp: Path = [bi];
      if (!isTargetLocked(ctx.session, bp, docRoot)) {
        markSubtreeDeleted(ctx, bp, docRoot, rangeId);
      }
    }
  }
  const endBlock = getNodeAtDoc(ctx.tx.getValue(), endBlockPath, docRoot);
  if (
    !startBlockMarkedDeleted &&
    !startTableAnc.cellPath &&
    !endTableAnc.cellPath &&
    endBlock &&
    isElementNode(endBlock) &&
    !hasAuthoredKind(endBlock, 'join') &&
    !isTargetLocked(ctx.session, endBlockPath, docRoot)
  ) {
    const left = startBlockPath.slice(0, -1);
    const right = endBlockPath.slice(0, -1);
    if (left.length && pathEquals(PathApi.next(left), right)) {
      applyInlineJoin(ctx, right, docRoot, rangeId);
      return;
    }
    const existing = getAuthoredEntries(endBlock);
    ctx.origSetNodeProps(
      endBlockPath,
      {
        authored: [
          ...existing,
          makeInlineMark(ctx, 'join', undefined, rangeId, {
            key: mintBoundaryKey(ctx),
          }),
        ],
      },
      docRoot
    );
  }
}

export const applyInlineRangeDelete = (
  ctx: AuthoredTxContext,
  anchor: { readonly offset: number; readonly path: Path },
  focus: { readonly offset: number; readonly path: Path },
  root?: string,
  preferAfterStruck = false
): Point => {
  const docRoot = normalizeRoot(root);
  const cmp = comparePaths(anchor.path, focus.path);
  const ordered = cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset);
  const start = ordered ? anchor : focus;
  const end = ordered ? focus : anchor;
  if (ctx.txRefused) return start;
  if (pathEquals(start.path, end.path)) {
    const len = Math.max(0, end.offset - start.offset);
    if (len > 0) {
      return (
        applyInlineDelete(
          ctx,
          start.path,
          start.offset,
          len,
          docRoot,
          preferAfterStruck
        ) ?? start
      );
    }
    return start;
  }
  const curDocBefore = ctx.tx.getValue();
  if (
    checkInsideStruckTable(ctx, curDocBefore, start.path, docRoot) ||
    checkInsideStruckTable(ctx, curDocBefore, end.path, docRoot)
  ) {
    return start;
  }
  const rangeId = getTxSharedDeleteId(ctx);
  const startBlockPath = findBlockAncestorPath(
    ctx,
    curDocBefore,
    start.path,
    docRoot
  );
  const endBlockPath = findBlockAncestorPath(
    ctx,
    curDocBefore,
    end.path,
    docRoot
  );

  // Refuse deleting a container block that holds a table (e.g. blockquote > table)
  // or a table whose deletion is already pending.
  if (refuseTableSpanConflict(ctx, curDocBefore, start, end, docRoot)) {
    return start;
  }

  // Check if selection spans across different table cells (cannot join across cells).
  const startTableAnc = findTableAncestors(
    ctx,
    curDocBefore,
    start.path,
    docRoot
  );
  const endTableAnc = findTableAncestors(ctx, curDocBefore, end.path, docRoot);
  if (
    startTableAnc.cellPath &&
    endTableAnc.cellPath &&
    !pathEquals(startTableAnc.cellPath, endTableAnc.cellPath) &&
    startTableAnc.tablePath &&
    endTableAnc.tablePath &&
    pathEquals(startTableAnc.tablePath, endTableAnc.tablePath)
  ) {
    return applyMultiCellRangeDelete(
      ctx,
      startTableAnc,
      endTableAnc,
      start,
      docRoot,
      rangeId
    );
  }

  // Detect full-document Select-All range delete.
  const rootNodes = getSiblingsAtParent(ctx, curDocBefore, [], docRoot);
  const docFirstPt =
    rootNodes.length > 0
      ? findFirstTextPoint(ctx, curDocBefore, [0], docRoot)
      : null;
  const docLastPt =
    rootNodes.length > 0
      ? findLastTextPoint(ctx, curDocBefore, [rootNodes.length - 1], docRoot)
      : null;
  const isSelectAll = Boolean(
    rootNodes.length > 1 &&
    docFirstPt &&
    docLastPt &&
    pathEquals(start.path, docFirstPt.path) &&
    start.offset === 0 &&
    pathEquals(end.path, docLastPt.path) &&
    end.offset === docLastPt.offset
  );
  if (isSelectAll) {
    return applyFullDocumentSelectAllDelete(ctx, rootNodes, docRoot, rangeId);
  }

  // Check if range covers exact whole block(s) from start of startBlock to offset 0 of endBlock.
  const startBlockFirstPt = findFirstTextPoint(
    ctx,
    curDocBefore,
    startBlockPath,
    docRoot
  );
  const endBlockFirstPt = findFirstTextPoint(
    ctx,
    curDocBefore,
    endBlockPath,
    docRoot
  );
  const coversWholeStartToEndBoundary = Boolean(
    !pathEquals(startBlockPath, endBlockPath) &&
    startBlockPath.length === endBlockPath.length &&
    pathEquals(startBlockPath.slice(0, -1), endBlockPath.slice(0, -1)) &&
    startBlockFirstPt &&
    pathEquals(start.path, startBlockFirstPt.path) &&
    start.offset === 0 &&
    endBlockFirstPt &&
    pathEquals(end.path, endBlockFirstPt.path) &&
    end.offset === 0
  );
  if (coversWholeStartToEndBoundary) {
    ctx.session.allowInternalInlineAuthored = true;
    const sharedParent = startBlockPath.slice(0, -1);
    const sIdx = startBlockPath.at(-1) ?? 0;
    const eIdx = endBlockPath.at(-1) ?? 0;
    const first = getNodeAtDoc(curDocBefore, startBlockPath, docRoot);
    // Selecting an empty line selects only the paragraph boundary.
    if (
      sIdx > 0 &&
      eIdx === sIdx + 1 &&
      isElementNode(first) &&
      isBlockEmptyPlain(first) &&
      !isVoidElementLike(getHostEditor(ctx.session), first)
    ) {
      applyInlineJoin(ctx, startBlockPath, docRoot, rangeId);
      return start;
    }
    for (let bi = eIdx - 1; bi >= sIdx; bi -= 1) {
      const bp = [...sharedParent, bi];
      if (!isTargetLocked(ctx.session, bp, docRoot)) {
        markSubtreeDeleted(ctx, bp, docRoot, rangeId);
      }
    }
    ctx.redirectedSelection = makeCollapsedTextSel(end, docRoot);
    return end;
  }

  const targets = collectLeafPathsBetween(
    curDocBefore,
    start.path,
    end.path,
    comparePaths,
    docRoot
  );
  ctx.session.allowInternalInlineAuthored = true;
  let finalStart: Point = start;
  for (let i = targets.length - 1; i >= 0; i -= 1) {
    const item = targets[i];
    if (isTargetLocked(ctx.session, item.path, docRoot)) continue;
    if (item.isElement) {
      const node = getNodeAtDoc(ctx.tx.getValue(), item.path, docRoot);
      if (node && !isStruckNode(node)) {
        const existing = getAuthoredEntries(node);
        ctx.origSetNodeProps(
          item.path,
          {
            authored: [
              ...existing,
              makeInlineMark(ctx, 'delete', undefined, rangeId),
            ],
          },
          docRoot
        );
      }
      continue;
    }
    const leaf = getNodeAtDoc(ctx.tx.getValue(), item.path, docRoot);
    if (!leaf || !isTextNode(leaf)) continue;
    if (pathEquals(item.path, end.path)) {
      if (end.offset > 0) {
        applyInlineDelete(
          ctx,
          item.path,
          0,
          end.offset,
          docRoot,
          false,
          rangeId
        );
      }
    } else if (pathEquals(item.path, start.path)) {
      const tail = Math.max(0, leaf.text.length - start.offset);
      if (tail > 0) {
        finalStart =
          applyInlineDelete(
            ctx,
            item.path,
            start.offset,
            tail,
            docRoot,
            false,
            rangeId
          ) ?? start;
      }
    } else if (leaf.text.length > 0) {
      applyInlineDelete(
        ctx,
        item.path,
        0,
        leaf.text.length,
        docRoot,
        false,
        rangeId
      );
    }
  }
  if (!pathEquals(startBlockPath, endBlockPath)) {
    applyCrossBlockBoundaryMarks(
      ctx,
      curDocBefore,
      start,
      startBlockPath,
      endBlockPath,
      startTableAnc,
      endTableAnc,
      docRoot,
      rangeId
    );
  }
  ctx.redirectedSelection = makeCollapsedTextSel(finalStart, docRoot);
  return finalStart;
};

export const tryConsumeInitialSelectAll = (
  ctx: AuthoredTxContext,
  docRoot: string | undefined,
  editing = false
): boolean => {
  if (ctx.txSelectAllConsumed) return true;
  if (ctx.tx.steps.length > 0) return false;
  if (!ctx.txInitialSel || ctx.txInitialSel.kind !== 'text') return false;
  const selRoot = normalizeRoot(ctx.txInitialSel.root);
  if (selRoot !== docRoot) return false;
  if (
    pathEquals(ctx.txInitialSel.anchor.path, ctx.txInitialSel.focus.path) &&
    ctx.txInitialSel.anchor.offset === ctx.txInitialSel.focus.offset
  ) {
    return false;
  }
  const [start, end] =
    (comparePaths(ctx.txInitialSel.anchor.path, ctx.txInitialSel.focus.path) ||
      ctx.txInitialSel.anchor.offset - ctx.txInitialSel.focus.offset) <= 0
      ? [ctx.txInitialSel.anchor, ctx.txInitialSel.focus]
      : [ctx.txInitialSel.focus, ctx.txInitialSel.anchor];
  const curDoc = ctx.tx.getValue();
  const rootNodes = getSiblingsAtParent(ctx, curDoc, [], docRoot);
  if (rootNodes.length <= 1) return false;
  const docFirstPt = findFirstTextPoint(ctx, curDoc, [0], docRoot);
  const docLastPt = findLastTextPoint(
    ctx,
    curDoc,
    [rootNodes.length - 1],
    docRoot
  );
  if (
    !docFirstPt ||
    !docLastPt ||
    !pathEquals(start.path, docFirstPt.path) ||
    start.offset !== 0 ||
    !pathEquals(end.path, docLastPt.path) ||
    end.offset !== docLastPt.offset
  ) {
    return false;
  }
  if (editing) {
    if (!rootNodes.some((node) => isTableElement(node) && isStruckNode(node))) {
      return false;
    }
    for (let i = rootNodes.length - 1; i >= 0; i--) {
      const node = rootNodes[i];
      if (
        !(isTableElement(node) && isStruckNode(node)) &&
        !isTargetLocked(ctx.session, [i], docRoot)
      ) {
        ctx.origRemoveNodes([], i, 1, docRoot);
      }
    }
    const index = getSiblingsAtParent(
      ctx,
      ctx.tx.getValue(),
      [],
      docRoot
    ).length;
    ctx.origInsertNodes(
      [],
      index,
      [{ children: [{ text: '' }], type: 'paragraph' }],
      docRoot
    );
    ctx.origSetSelection(
      makeCollapsedTextSel({ offset: 0, path: [index, 0] }, docRoot)
    );
    return true;
  }
  const nextPt = applyInlineRangeDelete(ctx, start, end, docRoot);
  ctx.txSelectAllConsumed = true;
  ctx.txSelectAllInsertPt = nextPt;
  return true;
};
