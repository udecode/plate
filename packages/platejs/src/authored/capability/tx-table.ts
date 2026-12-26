import {
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type ElementNode,
} from '../../core';
import { GRID_DELETED_MESSAGE, GRID_PENDING_MESSAGE } from '../contracts';
import { getTableGridPending, hasAnyPendingGrid } from '../grid-pending';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
  isTableCellElement,
  isTableElement,
  isTablePart,
  isTableRowElement,
  nonReviewLeafProps,
} from '../node-helpers';
import { currentAuthorId } from './session';
import {
  appendAuthoredMark,
  type AuthoredTxContext,
  emitGridRefusal,
  makeInlineMark,
  getTxIgnoreGridIds,
} from './tx-context';
import { samePropsObj } from './tx-nav';

export const readCellSpan = (
  cell: Readonly<Record<string, unknown>>,
  key: 'colSpan' | 'rowSpan'
): number => {
  const raw = cell[key];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 1
    ? Math.floor(raw)
    : 1;
};

export const refuseTablePendingOrStruck = (
  ctx: AuthoredTxContext,
  tableNode: ElementNode,
  ignoreIds?: ReadonlySet<string>,
  opts?: {
    readonly checkStruckRowOnly?: boolean;
    readonly pendingBeforeStruck?: boolean;
  }
): boolean => {
  const pending = getTableGridPending(tableNode, ignoreIds);
  if (opts?.pendingBeforeStruck) {
    if (hasAnyPendingGrid(pending)) {
      emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
      return true;
    }
    if (pending.hasStruckTable) {
      emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
      return true;
    }
    return false;
  }
  if (pending.hasStruckTable) {
    emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
    return true;
  }
  if (
    opts?.checkStruckRowOnly &&
    pending.hasStruckRow &&
    !pending.hasPendingColumn &&
    !pending.hasPendingColumnWidths &&
    !pending.hasPendingSpan
  ) {
    emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
    return true;
  }
  if (hasAnyPendingGrid(pending)) {
    emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
    return true;
  }
  return false;
};

export const findTableAncestors = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  path: Path,
  docRoot: string | undefined
): {
  cell?: ElementNode;
  cellPath?: Path;
  row?: ElementNode;
  rowPath?: Path;
  table?: ElementNode;
  tablePath?: Path;
} => {
  const result: {
    cell?: ElementNode;
    cellPath?: Path;
    row?: ElementNode;
    rowPath?: Path;
    table?: ElementNode;
    tablePath?: Path;
  } = {};
  for (let len = 1; len <= path.length; len += 1) {
    const p = path.slice(0, len);
    const n = getNodeAtDoc(doc, p, docRoot);
    if (!n || !isElementNode(n)) continue;
    if (isTableElement(n)) {
      result.table = n;
      result.tablePath = p;
    } else if (isTableRowElement(n)) {
      result.row = n;
      result.rowPath = p;
    } else if (isTableCellElement(n)) {
      result.cell = n;
      result.cellPath = p;
    }
  }
  return result;
};

export const checkInsideStruckTable = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  path: Path,
  docRoot: string | undefined
): boolean => {
  const ignoreIds = getTxIgnoreGridIds(ctx);
  const isStruckOutsideTx = (node: ElementNode | undefined): boolean =>
    Boolean(
      node &&
      getAuthoredEntries(node).some((m) => {
        if (m.kind !== 'delete') return false;
        const cid = getMarkChangeId(m);
        return !(cid && ignoreIds.has(cid));
      })
    );
  const anc = findTableAncestors(ctx, doc, path, docRoot);
  if (
    isStruckOutsideTx(anc.table) ||
    isStruckOutsideTx(anc.row) ||
    isStruckOutsideTx(anc.cell)
  ) {
    emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
    return true;
  }
  return false;
};

export const markSubtreeDeleted = (
  ctx: AuthoredTxContext,
  nodePath: Path,
  docRoot: string | undefined,
  changeId: string,
  sharedDeleteMark?: Record<string, unknown>
): void => {
  const cur = getNodeAtDoc(ctx.tx.getValue(), nodePath, docRoot);
  if (!cur) return;
  const actor = currentAuthorId(ctx.session);
  const existing = getAuthoredEntries(cur);
  if (
    isTextNode(cur) &&
    nodePath.length > 0 &&
    existing.length > 0 &&
    existing.every((m) => m.kind === 'insert' && getMarkAuthor(m) === actor)
  ) {
    const parentPath = nodePath.slice(0, -1);
    const parent = getNodeAtDoc(ctx.tx.getValue(), parentPath, docRoot);
    if (parent && isElementNode(parent) && parent.children.length > 1) {
      ctx.origRemoveNodes(parentPath, nodePath.at(-1) ?? 0, 1, docRoot);
      return;
    }
  }
  const delMark =
    sharedDeleteMark ?? makeInlineMark(ctx, 'delete', undefined, changeId);
  const alreadyMarked = existing.some(
    (m) =>
      m.kind === 'delete' &&
      (getMarkChangeId(m) === changeId ||
        (m.move === undefined && getMarkAuthor(m) === actor))
  );
  if (!alreadyMarked) {
    appendAuthoredMark(ctx, nodePath, cur, delMark, docRoot);
  }
  // A grid part is removed atomically. Its descendants may carry
  // independent text, row or column decisions.
  if (isTablePart(cur)) return;
  if (isElementNode(cur)) {
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      markSubtreeDeleted(ctx, [...nodePath, i], docRoot, changeId, delMark);
    }
    let updated = getNodeAtDoc(ctx.tx.getValue(), nodePath, docRoot);
    if (updated && isElementNode(updated) && updated.children.length > 1) {
      const sameMarkList = (
        a: ReadonlyArray<Record<string, unknown>>,
        b: ReadonlyArray<Record<string, unknown>>
      ): boolean =>
        a.length === b.length &&
        a.every(
          (ma, idx) =>
            ma.kind === b[idx].kind &&
            getMarkChangeId(ma) === getMarkChangeId(b[idx]) &&
            getMarkAuthor(ma) === getMarkAuthor(b[idx]) &&
            ma.key === b[idx].key
        );
      for (let i = updated.children.length - 1; i > 0; i -= 1) {
        const left = updated.children[i - 1];
        const right = updated.children[i];
        if (
          isTextNode(left) &&
          isTextNode(right) &&
          samePropsObj(nonReviewLeafProps(left), nonReviewLeafProps(right)) &&
          sameMarkList(getAuthoredEntries(left), getAuthoredEntries(right))
        ) {
          const leftPath = [...nodePath, i - 1];
          if (right.text.length > 0) {
            ctx.origInsertText(leftPath, left.text.length, right.text, docRoot);
          }
          ctx.origRemoveNodes(nodePath, i, 1, docRoot);
          updated = getNodeAtDoc(ctx.tx.getValue(), nodePath, docRoot);
          if (!updated || !isElementNode(updated)) break;
          i = Math.min(i, updated.children.length);
        }
      }
    }
  }
};
