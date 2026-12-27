import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Selection,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  GRID_CONTAINER_MESSAGE,
  GRID_PENDING_MESSAGE,
  GRID_UNSUPPORTED_MESSAGE,
} from '../contracts';
import { getTableGridPending, hasAnyPendingGrid } from '../grid-pending';
import {
  containsTableElement,
  getAuthoredEntries,
  getMarkAuthor,
  hasAuthoredKind,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
  stripReviewMarksFromNode,
} from '../node-helpers';
import { markPastedNodesInserted } from '../paste';
import { currentAuthorId, isTargetLocked } from './session';
import {
  appendAuthoredMark,
  type AuthoredTxContext,
  emitGridRefusal,
  getTxIgnoreGridIds,
  getTxSharedChangeId,
  makeInlineMark,
  makeSugId,
} from './tx-context';
import {
  findBlockAncestorPath,
  getSelectionRoot,
  isPathPrefix,
  orderRangePoints,
} from './tx-nav';
import {
  checkInsideStruckTable,
  findTableAncestors,
  markSubtreeDeleted,
  readCellSpan,
} from './tx-table';

const remapRedirectedTextSel = (
  ctx: AuthoredTxContext,
  prevSel: Selection | null,
  docRoot: string | undefined,
  remapPt: (pt: Point) => Point
): void => {
  if (prevSel?.kind !== 'text') return;
  ctx.redirectedSelection = {
    anchor: remapPt(prevSel.anchor),
    focus: remapPt(prevSel.focus),
    kind: 'text',
    ...(docRoot !== undefined ? { root: docRoot } : {}),
  };
};

const makeWrappedElement = (
  ctx: AuthoredTxContext,
  wrapper: ElementNode,
  children: readonly Descendant[]
): ElementNode => {
  const wrapId = ctx.txProposeGroupId ?? makeSugId(ctx);
  return {
    ...stripReviewMarksFromNode(wrapper),
    authored: [
      makeInlineMark(ctx, 'reserve', undefined, wrapId, { type: wrapper.type }),
      makeInlineMark(ctx, 'wrap', undefined, wrapId),
    ],
    children,
  };
};

const resolveWrapOrUnwrapPath = (
  ctx: AuthoredTxContext,
  opts?: {
    readonly at?: unknown;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly type?: string;
  }
): {
  readonly path: Path;
  readonly root: string | undefined;
} | null => {
  const curSel = ctx.redirectedSelection ?? ctx.tx.selection();
  const selRoot = normalizeRoot(getSelectionRoot(curSel, opts?.root));
  const curDoc = ctx.tx.getValue();
  if (Array.isArray(opts?.at)) {
    return { path: opts.at as Path, root: selRoot };
  }
  if (opts?.at && typeof opts.at === 'object') {
    const atRec = opts.at as Record<string, unknown>;
    if (Array.isArray(atRec.path)) {
      return {
        path: atRec.path as Path,
        root: normalizeRoot(
          typeof atRec.root === 'string' ? atRec.root : selRoot
        ),
      };
    }
    if (
      atRec.anchor &&
      typeof atRec.anchor === 'object' &&
      Array.isArray((atRec.anchor as { path?: unknown }).path)
    ) {
      return {
        path: findBlockAncestorPath(
          ctx,
          curDoc,
          (atRec.anchor as { path: Path }).path,
          selRoot
        ),
        root: selRoot,
      };
    }
  }
  if (curSel?.kind === 'text') {
    if (opts?.match || opts?.type) {
      for (let len = curSel.anchor.path.length; len >= 1; len -= 1) {
        const cand = curSel.anchor.path.slice(0, len);
        const n = getNodeAtDoc(curDoc, cand, selRoot);
        if (!n) continue;
        if (opts.type && (!isElementNode(n) || n.type !== opts.type)) {
          continue;
        }
        if (opts.match && !opts.match(n, cand)) continue;
        return { path: cand, root: selRoot };
      }
    }
    return {
      path: findBlockAncestorPath(ctx, curDoc, curSel.anchor.path, selRoot),
      root: selRoot,
    };
  }
  if (curSel?.kind === 'node' && curSel.paths.length > 0) {
    return { path: curSel.paths[0], root: selRoot };
  }
  return null;
};

const resolveWrappableTarget = (
  ctx: AuthoredTxContext,
  opts?: {
    readonly at?: unknown;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly type?: string;
  },
  requireElement = false
): {
  readonly docRoot: string | undefined;
  readonly target: Descendant;
  readonly targetPath: Path;
} | null => {
  const resolved = resolveWrapOrUnwrapPath(ctx, opts);
  if (!resolved || resolved.path.length === 0) return null;
  const { path: targetPath, root: docRoot } = resolved;
  if (isTargetLocked(ctx.session, targetPath, docRoot)) return null;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, targetPath, docRoot)) return null;
  const target = getNodeAtDoc(curDoc, targetPath, docRoot);
  if (!target || (requireElement && !isElementNode(target))) return null;
  if (requireElement && opts?.match && !opts.match(target, targetPath)) {
    return null;
  }
  if (containsTableElement(target)) {
    emitGridRefusal(ctx, GRID_CONTAINER_MESSAGE);
    return null;
  }
  return { docRoot, target, targetPath };
};

export const applyInlineWrap = (
  ctx: AuthoredTxContext,
  wrapper: ElementNode,
  opts?: {
    readonly at?: unknown;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly replace?: boolean;
    readonly root?: string;
    readonly split?: boolean;
  }
): boolean => {
  if (ctx.txRefused) return false;
  if (opts?.split) {
    const curDoc = ctx.tx.getValue();
    const prevSel = ctx.redirectedSelection ?? ctx.tx.selection();
    const atRec =
      opts.at && typeof opts.at === 'object' && !Array.isArray(opts.at)
        ? (opts.at as Record<string, unknown>)
        : null;
    const rangeSource =
      atRec &&
      atRec.anchor &&
      atRec.focus &&
      typeof atRec.anchor === 'object' &&
      typeof atRec.focus === 'object' &&
      Array.isArray((atRec.anchor as { path?: unknown }).path) &&
      Array.isArray((atRec.focus as { path?: unknown }).path)
        ? {
            anchor: atRec.anchor as Point,
            focus: atRec.focus as Point,
            root:
              typeof atRec.root === 'string'
                ? atRec.root
                : (atRec.anchor as Point).root,
          }
        : !opts.at && prevSel?.kind === 'text'
          ? {
              anchor: prevSel.anchor,
              focus: prevSel.focus,
              root: prevSel.root,
            }
          : null;
    if (rangeSource) {
      const docRoot = normalizeRoot(opts.root ?? rangeSource.root);
      const [startPt, endPt] = orderRangePoints(
        rangeSource.anchor,
        rangeSource.focus
      );
      if (
        pathEquals(startPt.path, endPt.path) &&
        endPt.offset > startPt.offset &&
        startPt.path.length >= 2
      ) {
        if (isTargetLocked(ctx.session, startPt.path, docRoot)) return false;
        if (checkInsideStruckTable(ctx, curDoc, startPt.path, docRoot)) {
          return false;
        }
        const leaf = getNodeAtDoc(curDoc, startPt.path, docRoot);
        if (leaf && isTextNode(leaf)) {
          const parentPath = startPt.path.slice(0, -1);
          const baseLeafIdx = startPt.path.at(-1) ?? 0;
          const parentNode = getNodeAtDoc(curDoc, parentPath, docRoot);
          const leafMarks: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(leaf)) {
            if (k !== 'text' && v !== undefined) {
              leafMarks[k] = cloneValue(v);
            }
          }
          const prefixText = leaf.text.slice(0, startPt.offset);
          const selectedText = leaf.text.slice(startPt.offset, endPt.offset);
          const suffixText = leaf.text.slice(endPt.offset);
          const prevSib =
            baseLeafIdx > 0 && parentNode && isElementNode(parentNode)
              ? parentNode.children[baseLeafIdx - 1]
              : undefined;
          const nextSib =
            parentNode && isElementNode(parentNode)
              ? parentNode.children[baseLeafIdx + 1]
              : undefined;
          ctx.session.allowInternalInlineAuthored = true;
          const wrappedNode = makeWrappedElement(ctx, wrapper, [
            { ...leafMarks, text: selectedText },
          ]);
          const replacement: Descendant[] = [];
          if (prefixText.length > 0) {
            replacement.push({ ...leafMarks, text: prefixText });
          } else if (!prevSib || !isTextNode(prevSib)) {
            replacement.push({ text: '' });
          }
          replacement.push(wrappedNode);
          if (suffixText.length > 0) {
            replacement.push({ ...leafMarks, text: suffixText });
          } else if (!nextSib || !isTextNode(nextSib)) {
            replacement.push({ text: '' });
          }
          ctx.origRemoveNodes(parentPath, baseLeafIdx, 1, docRoot);
          ctx.origInsertNodes(parentPath, baseLeafIdx, replacement, docRoot);
          return true;
        }
      }
    }
  }
  const found = resolveWrappableTarget(ctx, opts);
  if (!found) return false;
  const { docRoot, target, targetPath } = found;
  ctx.session.allowInternalInlineAuthored = true;
  const parentPath = targetPath.slice(0, -1);
  const idx = targetPath.at(-1) ?? 0;
  const prevSel = ctx.redirectedSelection ?? ctx.tx.selection();
  const wrappedNode = makeWrappedElement(ctx, wrapper, [cloneValue(target)]);
  ctx.origRemoveNodes(parentPath, idx, 1, docRoot);
  ctx.origInsertNodes(parentPath, idx, [wrappedNode], docRoot);
  remapRedirectedTextSel(ctx, prevSel, docRoot, (pt) =>
    isPathPrefix(targetPath, pt.path)
      ? {
          offset: pt.offset,
          path: [...targetPath, 0, ...pt.path.slice(targetPath.length)],
        }
      : pt
  );
  return true;
};

export const applyInlineUnwrap = (
  ctx: AuthoredTxContext,
  opts?: {
    readonly at?: unknown;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
    readonly split?: boolean;
    readonly type?: string;
  }
): boolean => {
  if (ctx.txRefused) return false;
  const found = resolveWrappableTarget(ctx, opts, true);
  if (!found || !isElementNode(found.target)) return false;
  const { docRoot, target, targetPath } = found;
  ctx.session.allowInternalInlineAuthored = true;
  const actor = currentAuthorId(ctx.session);
  const entries = getAuthoredEntries(target);
  const isOwnPendingWrap =
    entries.length > 0 &&
    entries.every(
      (m) =>
        (m.kind === 'wrap' || m.kind === 'reserve') &&
        getMarkAuthor(m) === actor
    ) &&
    entries.some((m) => m.kind === 'wrap');
  if (isOwnPendingWrap) {
    const parentPath = targetPath.slice(0, -1);
    const idx = targetPath.at(-1) ?? 0;
    const prevSel = ctx.redirectedSelection ?? ctx.tx.selection();
    const children = cloneValue(target.children);
    ctx.origRemoveNodes(parentPath, idx, 1, docRoot);
    if (children.length > 0) {
      ctx.origInsertNodes(parentPath, idx, children, docRoot);
    }
    remapRedirectedTextSel(ctx, prevSel, docRoot, (pt) =>
      isPathPrefix(targetPath, pt.path) && pt.path.length > targetPath.length
        ? {
            offset: pt.offset,
            path: [
              ...parentPath,
              idx + pt.path[targetPath.length],
              ...pt.path.slice(targetPath.length + 1),
            ],
          }
        : pt
    );
    return true;
  }
  if (!hasAuthoredKind(target, 'unwrap')) {
    appendAuthoredMark(
      ctx,
      targetPath,
      target,
      makeInlineMark(ctx, 'unwrap'),
      docRoot
    );
  }
  return true;
};

const rowMoveBreaksVerticalSpan = (
  table: ElementNode,
  fromIdx: number,
  toIdx: number
): boolean => {
  const gap = toIdx > fromIdx ? toIdx + 1 : toIdx;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isTableRowElement(row)) continue;
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      const rs = readCellSpan(cell, 'rowSpan');
      if (rs <= 1) continue;
      const end = r + rs;
      if ((r <= fromIdx && end > fromIdx) || (r < gap && end > gap)) {
        return true;
      }
    }
  }
  return false;
};

export const applyInlineMoveNode = (
  ctx: AuthoredTxContext,
  from: Path,
  to: Path,
  fromRoot?: string,
  toRoot?: string
): void => {
  if (ctx.txRefused) return;
  const docFromRoot = normalizeRoot(fromRoot);
  const docToRoot = normalizeRoot(toRoot ?? fromRoot);
  const curDoc = ctx.tx.getValue();
  const target = getNodeAtDoc(curDoc, from, docFromRoot);
  if (!target) return;
  const anc = findTableAncestors(ctx, curDoc, from, docFromRoot);
  const gridMove = isTableRowElement(target) || isTableCellElement(target);
  if (
    gridMove &&
    anc.table &&
    docFromRoot === docToRoot &&
    pathEquals(from.slice(0, -1), to.slice(0, -1))
  ) {
    const pending = getTableGridPending(anc.table, getTxIgnoreGridIds(ctx));
    if (pending.hasStruckTable || hasAnyPendingGrid(pending)) {
      emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
      return;
    }
    if (
      isTableRowElement(target) &&
      rowMoveBreaksVerticalSpan(anc.table, from.at(-1) ?? 0, to.at(-1) ?? 0)
    ) {
      emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
      return;
    }
  } else if ((anc.table && !isTableElement(target)) || gridMove) {
    emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
    return;
  } else if (to.length > 0) {
    const toParent = to.slice(0, -1);
    if (toParent.length > 0) {
      const toAnc = findTableAncestors(ctx, curDoc, toParent, docToRoot);
      if (toAnc.table) {
        emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
        return;
      }
    }
  }
  if (isTargetLocked(ctx.session, from, docFromRoot)) return;
  if (
    to.length > 0 &&
    isTargetLocked(ctx.session, to.slice(0, -1), docToRoot)
  ) {
    return;
  }
  if (
    docFromRoot === docToRoot &&
    (pathEquals(from, to) || pathIsAncestor(from, to))
  ) {
    return;
  }
  const moveChangeId = gridMove
    ? getTxSharedChangeId(ctx)
    : (ctx.txProposeGroupId ?? makeSugId(ctx));
  const moveId = `move_${ctx.session.state.nextSugId}`;
  ctx.session.state.nextSugId += 1;
  const cloned = cloneValue(target);
  const delMark = makeInlineMark(ctx, 'delete', undefined, moveChangeId, {
    move: moveId,
  });
  ctx.session.allowInternalInlineAuthored = true;
  if (gridMove) {
    appendAuthoredMark(ctx, from, target, delMark, docFromRoot);
  } else {
    markSubtreeDeleted(ctx, from, docFromRoot, moveChangeId, delMark);
  }
  const toParent = to.slice(0, -1);
  let toIndex = to.at(-1) ?? 0;
  if (
    docFromRoot === docToRoot &&
    from.length === to.length &&
    pathEquals(from.slice(0, -1), toParent) &&
    toIndex > (from.at(-1) ?? 0)
  ) {
    toIndex += 1;
  }
  const parentAfter = getNodeAtDoc(ctx.tx.getValue(), toParent, docToRoot);
  const maxIdx =
    toParent.length === 0
      ? docToRoot === undefined
        ? ctx.tx.children().length
        : ctx.tx.children(docToRoot).length
      : parentAfter && isElementNode(parentAfter)
        ? parentAfter.children.length
        : 0;
  const clampedIdx = Math.max(0, Math.min(toIndex, maxIdx));
  const insertMark = () =>
    makeInlineMark(ctx, 'insert', undefined, moveChangeId, {
      move: moveId,
    });
  const tagged =
    gridMove || isTableElement(cloned)
      ? [
          {
            ...cloned,
            authored: [...getAuthoredEntries(cloned), insertMark()],
          },
        ]
      : markPastedNodesInserted([cloned], insertMark, true);
  ctx.origInsertNodes(toParent, clampedIdx, tagged, docToRoot);
};
