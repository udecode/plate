import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type Transaction,
  SelectionApi,
  type Descendant,
  type ElementNode,
} from '../../core';
import { countWork } from '../../core/ports';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_PENDING_MESSAGE, GRID_UNSUPPORTED_MESSAGE } from '../contracts';
import { getTableGridPending } from '../grid-pending';
import {
  getAuthoredEntries,
  isStruckNode,
  makeCollapsedTextSel,
  getSingleInlineAuthor,
  getMarkChangeId,
  isTableElement,
  isTableRowElement,
  hasAuthoredKind,
} from '../node-helpers';
import { getBlockPlainText } from '../review/inline';
import { isLockPropOnlySetProps } from '../verdict-helpers';
import { createSuggestTextDeleteHandlers } from './intercept-suggest-delete';
import { createSuggestTextCoreHandlers } from './intercept-suggest-text';
import { isTargetLocked, currentAuthorId } from './session';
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
  overrideMethod,
  recordTextDelete,
  recordTextInsert,
  getTxIgnoreGridIds,
  emitGridRefusal,
  type MutableTx,
} from './tx-context';
import {
  findBlockAncestorPath,
  isInlineReviewMode,
  detectCrossContainerBackwardJoin,
  resolvePostDeleteInsertPoint,
  isForwardDeleteFromSelection,
  recordExpandedRangeDelete,
  comparePaths,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

export const installSuggestInterception = (
  ctx: AuthoredTxContext,
  allowStructuralInline: boolean
) => {
  if (ctx.interceptionMode === 'full') return;
  if (ctx.interceptionMode === 'text-only' && !allowStructuralInline) {
    return;
  }
  const noop = () => {};
  if (ctx.interceptionMode === 'none') {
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
    const baseText =
      ctx.origText && typeof ctx.origText === 'object' ? ctx.origText : {};
    overrideMethod(ctx, 'text', {
      ...baseText,
      ...createSuggestTextCoreHandlers(ctx),
      ...createSuggestTextDeleteHandlers(ctx),
    } as unknown as Transaction['text']);
    if (ctx.origSlice && typeof ctx.origSlice === 'object') {
      overrideMethod(ctx, 'slice', {
        ...ctx.origSlice,
        delete: (opts?: Record<string, unknown>) => {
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
            const selRoot = SelectionApi.root(targetSel);
            const nextPt = inline
              ? applyInlineRangeDelete(
                  ctx,
                  textSel.anchor,
                  textSel.focus,
                  selRoot
                )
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
            const sorted = [...targetSel.paths].sort((a, b) =>
              comparePaths(b, a)
            );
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
        },
      });
    }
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
              const leaf = getNodeAtDoc(
                ctx.tx.getValue(),
                step.path,
                step.root
              );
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
            recordTextInsert(
              ctx,
              step.path,
              step.offset,
              step.insert,
              step.root
            );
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
  const installInlineStructuralMethods = () => {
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
    if (ctx.origNodes && typeof ctx.origNodes === 'object') {
      overrideMethod(ctx, 'nodes', {
        ...ctx.origNodes,
        replaceChildren: (nodes, opts) => {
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
                (row) => isTableRowElement(row) && row.children.length > width
              )
            ) {
              emitGridRefusal(ctx, GRID_UNSUPPORTED_MESSAGE);
              return;
            }
          }
          ctx.origNodes.replaceChildren(nodes, opts);
        },
        move: (opts?: {
          readonly at?: Path;
          readonly fromRoot?: string;
          readonly root?: string;
          readonly to?: Path;
          readonly toRoot?: string;
        }) => {
          if (opts?.at) {
            applyInlineMoveNode(
              ctx,
              opts.at,
              opts.to ?? [],
              opts.fromRoot ?? opts.root,
              opts.toRoot ?? opts.root
            );
          }
        },
        unwrap: (opts?: {
          readonly at?: unknown;
          readonly match?: (node: Descendant, path: Path) => boolean;
          readonly root?: string;
          readonly split?: boolean;
          readonly type?: string;
        }) => applyInlineUnwrap(ctx, opts),
        wrap: (
          wrapper: ElementNode,
          opts?: {
            readonly at?: unknown;
            readonly match?: (node: Descendant, path: Path) => boolean;
            readonly replace?: boolean;
            readonly root?: string;
            readonly split?: boolean;
          }
        ) => applyInlineWrap(ctx, wrapper, opts),
      });
    }
    if (ctx.origBreak && typeof ctx.origBreak === 'object') {
      overrideMethod(ctx, 'break', {
        ...ctx.origBreak,
        insert: (opts?: { readonly at?: unknown; readonly root?: string }) => {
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
            const blockPath = findBlockAncestorPath(
              ctx,
              curDoc,
              targetPath,
              selRoot
            );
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
          (ctx.origBreak.insert as (o?: unknown) => void)(opts);
        },
      });
    }
    for (const k of ['createRoot', 'deleteRoot', 'setMeta'] as const) {
      overrideMethod(ctx, k, noop as MutableTx[typeof k]);
    }
  };
  if (allowStructuralInline) {
    ctx.interceptionMode = 'full';
    installInlineStructuralMethods();
  } else {
    ctx.interceptionMode = 'text-only';
    if (isInlineReviewMode(ctx)) {
      installInlineStructuralMethods();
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
