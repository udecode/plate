import {
  breakInsert,
  type Descendant,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  nodesMove,
  nodesReplaceChildren,
  nodesUnwrap,
  nodesWrap,
  type Path,
  type Point,
  type Selection,
  selectionRoot,
  sliceDelete,
  textDelete,
  textDeleteBackward,
  textDeleteForward,
  textInsert,
} from '../../core';
import { countWork } from '../../core/ports';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_PENDING_MESSAGE, GRID_UNSUPPORTED_MESSAGE } from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  getAuthoredEntries,
  getMarkChangeId,
  getSingleInlineAuthor,
  hasAuthoredKind,
  isStruckNode,
  isTableElement,
  isTableRowElement,
  makeCollapsedTextSel,
} from '../node-helpers';
import { getBlockPlainText } from '../review/inline';
import { isLockPropOnlySetProps } from '../verdict-helpers';
import { createSuggestTextDeleteHandlers } from './intercept-suggest-delete';
import { createSuggestTextCoreHandlers } from './intercept-suggest-text';
import { currentAuthorId, isTargetLocked } from './session';
import { applyInlineDelete } from './track-delete';
import {
  applyInlineSetLeafMarks,
  applyInlineSetNodeProps,
} from './track-format';
import { applyInlineInsert, applyInlineInsertNodes } from './track-insert';
import { applyInlineJoin } from './track-join';
import {
  applyInlineRangeDelete,
  tryConsumeInitialSelectAll,
} from './track-range-delete';
import { applyInlineRemoveNodes } from './track-remove';
import { applyInlineSplit, applyStruckBlockEnter } from './track-split';
import {
  applyInlineMoveNode,
  applyInlineUnwrap,
  applyInlineWrap,
} from './track-structure';
import {
  applySanitizedSetStoredMarks,
  type AuthoredTxContext,
  emitGridRefusal,
  getTxIgnoreGridIds,
  type MutableTx,
  overrideMethod,
  overrideVerb,
  recordTextDelete,
  recordTextInsert,
} from './tx-context';
import {
  comparePaths,
  detectCrossContainerBackwardJoin,
  findBlockAncestorPath,
  isForwardDeleteFromSelection,
  isInlineReviewMode,
  recordExpandedRangeDelete,
  resolvePostDeleteInsertPoint,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

function installSuggestTextInterception(ctx: AuthoredTxContext): void {
  countWork('command.baseline');
  overrideMethod(ctx, 'setSelection', (sel) => {
    if (ctx.redirectedSelection !== null) {
      const nextSel = ctx.redirectedSelection;
      ctx.redirectedSelection = null;
      ctx.origSetSelection(nextSel);
      return;
    }
    ctx.origSetSelection(sel);
  });
  overrideMethod(ctx, 'insertText', (path, offset, text, root) => {
    if (isInlineReviewMode(ctx)) {
      const docRoot = normalizeRoot(root);
      if (ctx.txSelectAllConsumed && ctx.txSelectAllInsertPt) {
        ctx.origInsertText(
          ctx.txSelectAllInsertPt.path,
          ctx.txSelectAllInsertPt.offset,
          text,
          docRoot
        );
        ctx.txSelectAllInsertPt = {
          offset: ctx.txSelectAllInsertPt.offset + text.length,
          path: ctx.txSelectAllInsertPt.path,
        };
        ctx.redirectedSelection = makeCollapsedTextSel(
          ctx.txSelectAllInsertPt,
          docRoot
        );
        return;
      }
      if (path.length >= 3 && text.length > 0) {
        const docBefore = ctx.tx.getValue();
        const parentPath = path.slice(0, -1);
        const parentBefore = getNodeAtDoc(docBefore, parentPath, docRoot);
        const targetLeaf = getNodeAtDoc(docBefore, path, docRoot);
        if (
          parentBefore &&
          isElementNode(parentBefore) &&
          path.at(-1) === parentBefore.children.length - 1 &&
          targetLeaf &&
          isTextNode(targetLeaf) &&
          offset === targetLeaf.text.length
        ) {
          const joinedPath = detectCrossContainerBackwardJoin(
            ctx,
            docBefore,
            parentPath,
            docRoot,
            (curBlock) => {
              const firstChild = curBlock.children[0];
              return (
                text === getBlockPlainText(curBlock) ||
                Boolean(
                  firstChild &&
                  isTextNode(firstChild) &&
                  text === firstChild.text
                )
              );
            }
          );
          if (joinedPath) {
            applyInlineJoin(ctx, joinedPath, docRoot);
            ctx.txCrossContainerJoinPath = joinedPath;
            return;
          }
        }
      }
      const target = resolvePostDeleteInsertPoint(ctx, path, offset, root);
      applyInlineInsert(ctx, target.path, target.offset, text, root, true);
      return;
    }
    recordTextInsert(ctx, path, offset, text, root);
  });
  overrideMethod(ctx, 'deleteText', (path, offset, length, root) => {
    if (isInlineReviewMode(ctx)) {
      if (tryConsumeInitialSelectAll(ctx, normalizeRoot(root))) return;
      const preferForward = isForwardDeleteFromSelection(
        path,
        offset,
        ctx.redirectedSelection ?? ctx.tx.selection()
      );
      applyInlineDelete(ctx, path, offset, length, root, preferForward);
      return;
    }
    recordTextDelete(ctx, path, offset, length, root);
  });
  const coreTextHandlers = createSuggestTextCoreHandlers(ctx);
  const deleteTextHandlers = createSuggestTextDeleteHandlers(ctx);
  overrideVerb(
    ctx,
    textDelete,
    (_next, _tx, pathOrOpts, offset, length, root) => {
      coreTextHandlers.delete(pathOrOpts, offset, length, root);
    }
  );
  overrideVerb(
    ctx,
    textInsert,
    (_next, _tx, pathOrText, offsetOrOpts, text, root) => {
      coreTextHandlers.insert(pathOrText, offsetOrOpts, text, root);
    }
  );
  overrideVerb(ctx, textDeleteBackward, (_next, _tx, opts) => {
    deleteTextHandlers.deleteBackward(opts);
  });
  overrideVerb(ctx, textDeleteForward, (_next, _tx, opts) => {
    deleteTextHandlers.deleteForward(opts);
  });
  overrideVerb(ctx, sliceDelete, (_next, _tx, opts) => {
    const inline = isInlineReviewMode(ctx);
    const at = opts?.at as Selection | undefined;
    const targetSel = at ?? ctx.tx.selection();
    if (!targetSel) return;
    if (
      targetSel.kind === 'text' ||
      ('anchor' in targetSel && 'focus' in targetSel)
    ) {
      const textSel = targetSel as {
        readonly anchor: Point & { readonly root?: string };
        readonly focus: Point & { readonly root?: string };
        readonly root?: string;
      };
      const selRoot = selectionRoot(targetSel);
      const nextPt = inline
        ? applyInlineRangeDelete(ctx, textSel.anchor, textSel.focus, selRoot)
        : recordExpandedRangeDelete(
            ctx,
            textSel.anchor,
            textSel.focus,
            selRoot
          );
      ctx.tx.setSelection(makeCollapsedTextSel(nextPt, selRoot));
    } else if (targetSel.kind === 'node' && inline) {
      const selRoot =
        typeof targetSel.root === 'string' ? targetSel.root : undefined;
      const sorted = [...targetSel.paths].sort((a, b) => comparePaths(b, a));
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
    }
  });
  overrideMethod(ctx, 'pushStep', (step) => {
    if (step.kind === 'setSelection') {
      if (ctx.redirectedSelection !== null) {
        const nextSel = ctx.redirectedSelection;
        ctx.redirectedSelection = null;
        ctx.origSetSelection(nextSel);
        return;
      }
      ctx.origPushStep(step);
      return;
    }
    if (step.kind === 'spliceText') {
      const inline = isInlineReviewMode(ctx);
      if (step.removed.length > 0) {
        if (inline) {
          // An input rule can turn an author's pending prefix into block properties.
          if (
            !ctx.txSharedChangeId &&
            !ctx.txProposeGroupId &&
            step.offset === 0
          ) {
            const leaf = getNodeAtDoc(ctx.tx.getValue(), step.path, step.root);
            if (
              leaf &&
              isTextNode(leaf) &&
              leaf.text === step.removed &&
              getSingleInlineAuthor(leaf, 'insert') ===
                currentAuthorId(ctx.session)
            ) {
              ctx.txSharedChangeId = getMarkChangeId(
                getAuthoredEntries(leaf)[0]
              );
            }
          }
          applyInlineDelete(
            ctx,
            step.path,
            step.offset,
            step.removed.length,
            step.root,
            false
          );
        } else {
          recordTextDelete(
            ctx,
            step.path,
            step.offset,
            step.removed.length,
            step.root
          );
        }
      }
      if (step.insert.length > 0) {
        if (inline) {
          const target = resolvePostDeleteInsertPoint(
            ctx,
            step.path,
            step.offset,
            step.root
          );
          applyInlineInsert(
            ctx,
            target.path,
            target.offset,
            step.insert,
            step.root,
            true
          );
        } else {
          recordTextInsert(ctx, step.path, step.offset, step.insert, step.root);
        }
      }
      return;
    }
    if (isLockPropOnlySetProps(step)) {
      ctx.origPushStep(step);
    } else if (step.kind === 'setProps' && isInlineReviewMode(ctx)) {
      applyInlineSetNodeProps(ctx, step.path, step.next, step.root);
    }
  });
}

function installSuggestNodesOverride(ctx: AuthoredTxContext): void {
  overrideVerb(ctx, nodesMove, (_next, _tx, opts) => {
    if (opts?.at) {
      applyInlineMoveNode(
        ctx,
        opts.at,
        opts.to ?? [],
        opts.fromRoot ?? opts.root,
        opts.toRoot ?? opts.root
      );
    }
  });
  overrideVerb(ctx, nodesReplaceChildren, (next, tx, nodes, opts) => {
    if (
      nodes.length === 0 &&
      Array.isArray(opts?.at) &&
      typeof opts.index === 'number' &&
      typeof opts.count === 'number' &&
      opts.count > 0
    ) {
      ctx.tx.removeNodes(opts.at, opts.index, opts.count, opts.root);
      return;
    }
    const table = Array.isArray(opts?.at)
      ? getNodeAtDoc(ctx.tx.getValue(), opts.at, opts.root)
      : null;
    if (isTableElement(table)) {
      const pending = getTableGridPending(table, getTxIgnoreGridIds(ctx));
      if (
        pending.hasPendingRow ||
        pending.hasPendingColumn ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan
      ) {
        emitGridRefusal(ctx, GRID_PENDING_MESSAGE);
        return;
      }
      const count = opts?.count ?? table.children.length;
      const width = Math.max(
        ...table.children.map((row) =>
          isTableRowElement(row) ? row.children.length : 0
        )
      );
      if (
        nodes.length !== count ||
        nodes.some(
          (row: Descendant) =>
            isTableRowElement(row) && row.children.length > width
        )
      ) {
        emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
        return;
      }
    }
    next(tx, nodes, opts);
  });
  overrideVerb(ctx, nodesUnwrap, (_next, _tx, opts) =>
    applyInlineUnwrap(ctx, opts)
  );
  overrideVerb(ctx, nodesWrap, (_next, _tx, wrapper, opts) =>
    applyInlineWrap(ctx, wrapper, opts)
  );
}

function installSuggestBreakOverride(ctx: AuthoredTxContext): void {
  overrideVerb(ctx, breakInsert, (next, tx, opts) => {
    if (ctx.txRefused) return;
    const curSel = ctx.tx.selection();
    const selRoot = normalizeRoot(
      opts?.root ??
        (curSel && 'root' in curSel && typeof curSel.root === 'string'
          ? curSel.root
          : undefined)
    );
    const curDoc = ctx.tx.getValue();
    const targetPath = Array.isArray(opts?.at)
      ? (opts.at as Path)
      : curSel?.kind === 'text'
        ? curSel.anchor.path
        : null;
    if (targetPath) {
      if (checkInsideStruckTable(ctx, curDoc, targetPath, selRoot)) {
        return;
      }
      const blockPath = findBlockAncestorPath(ctx, curDoc, targetPath, selRoot);
      const blockNode = getNodeAtDoc(curDoc, blockPath, selRoot);
      if (
        blockNode &&
        isElementNode(blockNode) &&
        isStruckNode(blockNode) &&
        !hasAuthoredKind(blockNode, 'join')
      ) {
        applyStruckBlockEnter(ctx, blockPath, selRoot, true);
        return;
      }
    }
    if (
      !opts?.at &&
      tryConsumeInitialSelectAll(ctx, selRoot) &&
      ctx.txSelectAllInsertPt
    ) {
      const first = getNodeAtDoc(curDoc, [0], selRoot);
      if (first && isElementNode(first) && first.type === 'paragraph') {
        const {
          authored: _marks,
          children: _children,
          id: _id,
          ...props
        } = first;
        ctx.origSetNodeProps(
          ctx.txSelectAllInsertPt.path.slice(0, -1),
          props,
          selRoot
        );
      }
      ctx.origSetSelection(
        makeCollapsedTextSel(ctx.txSelectAllInsertPt, selRoot)
      );
      ctx.redirectedSelection = null;
    }
    const afterSel = ctx.tx.selection();
    if (
      !opts?.at &&
      afterSel?.kind === 'text' &&
      (comparePaths(afterSel.anchor.path, afterSel.focus.path) !== 0 ||
        afterSel.anchor.offset !== afterSel.focus.offset)
    ) {
      const nextPt = isInlineReviewMode(ctx)
        ? applyInlineRangeDelete(
            ctx,
            afterSel.anchor,
            afterSel.focus,
            selRoot,
            true
          )
        : recordExpandedRangeDelete(
            ctx,
            afterSel.anchor,
            afterSel.focus,
            selRoot
          );
      ctx.origSetSelection(makeCollapsedTextSel(nextPt, selRoot));
      ctx.redirectedSelection = null;
    }
    next(tx, opts);
  });
}

function installInlineStructuralMethods(
  ctx: AuthoredTxContext,
  noop: () => void
): void {
  overrideMethod(ctx, 'splitLeaf', (path, offset, root) => {
    if (ctx.txRefused) return;
    const docRoot = normalizeRoot(root);
    if (isTargetLocked(ctx.session, path, docRoot)) return;
    const leaf = getNodeAtDoc(ctx.tx.getValue(), path, docRoot);
    if (ctx.isPaste && leaf && isTextNode(leaf) && isStruckNode(leaf)) {
      ctx.suppressedSplitForPaste = {
        leafIdx: path.at(-1) ?? 0,
        parentPath: path.slice(0, -1),
      };
      return;
    }
    ctx.session.allowInternalInlineAuthored = true;
    ctx.origSplitLeaf(path, offset, docRoot);
  });
  overrideMethod(ctx, 'insertNodes', (parentPath, index, nodes, root) => {
    applyInlineInsertNodes(ctx, parentPath, index, nodes, root);
  });
  overrideMethod(ctx, 'removeNodes', (parentPath, index, count, root) => {
    applyInlineRemoveNodes(ctx, parentPath, index, count, root);
  });
  overrideMethod(ctx, 'splitNode', (path, position, props, root) => {
    applyInlineSplit(ctx, path, position, props, root);
  });
  overrideMethod(ctx, 'joinNodes', (path, root) => {
    if (ctx.txSelectAllConsumed) return;
    applyInlineJoin(ctx, path, root);
  });
  overrideMethod(ctx, 'setNodeProps', (path, props, root) => {
    applyInlineSetNodeProps(ctx, path, props, root);
  });
  overrideMethod(ctx, 'setLeafMarks', (path, marks, root) => {
    applyInlineSetLeafMarks(ctx, path, marks, root);
  });
  overrideMethod(ctx, 'setStoredMarks', (marks) => {
    applySanitizedSetStoredMarks(ctx, marks);
  });
  overrideMethod(ctx, 'moveNode', (from, to, fromRoot, toRoot) =>
    applyInlineMoveNode(ctx, from, to, fromRoot, toRoot)
  );
  installSuggestNodesOverride(ctx);
  installSuggestBreakOverride(ctx);
  for (const k of ['createRoot', 'deleteRoot', 'setMeta'] as const) {
    overrideMethod(ctx, k, noop as MutableTx[typeof k]);
  }
}

export const installSuggestInterception = (
  ctx: AuthoredTxContext,
  allowStructuralInline: boolean
) => {
  if (ctx.interceptionMode === 'full') return;
  if (ctx.interceptionMode === 'text-only' && !allowStructuralInline) return;
  const noop = () => {};
  if (ctx.interceptionMode === 'none') {
    installSuggestTextInterception(ctx);
  }
  if (allowStructuralInline) {
    ctx.interceptionMode = 'full';
    installInlineStructuralMethods(ctx, noop);
  } else {
    ctx.interceptionMode = 'text-only';
    if (isInlineReviewMode(ctx)) {
      installInlineStructuralMethods(ctx, noop);
    } else {
      for (const k of [
        'insertNodes',
        'removeNodes',
        'setLeafMarks',
        'setNodeProps',
        'splitNode',
        'splitLeaf',
        'joinNodes',
        'moveNode',
        'createRoot',
        'deleteRoot',
        'setMeta',
        'setRecord',
        'deleteRecord',
        'setStoredMarks',
      ] as const) {
        overrideMethod(ctx, k, noop as MutableTx[typeof k]);
      }
    }
  }
};
