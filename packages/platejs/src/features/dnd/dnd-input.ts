import {
  blockCount,
  type Descendant,
  facet,
  getNodeAtDoc,
  inputRuleFacet,
  insertClipboardData,
  isElementNode,
  isTextNode,
  nodesGet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  type Path,
  pathEquals,
  type Point,
  pointsEnd,
  pointsStart,
  sliceReplace,
  slotFacet,
  textInsertAt,
  type TextSelection,
  type Transaction,
  valueGet,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import { decodeSlice } from '../../core/transfer-slice';
import { isClipboardNode } from '../../dom/html-clipboard';
import {
  stripReviewMarks,
  comparePoints,
  sameTextLeafMarks,
  findEnclosingBlockEl,
  isInlineTypeName,
} from '../../dom/input-helpers';
import { inputFeatures } from '../../dom/input/features';
import type {
  InputHandlers,
  RichDragDropCtx,
} from '../../dom/input/handler-types';
import { applyRichHtmlPasteInPlace } from '../../html/html-insert';
import {
  type ActiveDragSession,
  endActiveDragSession,
  isCopyModifierActive,
  readMatchingDragSession,
  recordDragOverCoordinates,
  resolveDropCoordinates,
} from './browser/drag-session';
import { clearBlockSelectionCaret } from './dnd-gestures';

function normalizeInlineBlockChildren(
  ctx: RichDragDropCtx,
  tx: Transaction,
  blockPath: Path
): void {
  const block = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
  if (!block || !isElementNode(block)) return;
  for (let i = block.children.length - 1; i > 0; i -= 1) {
    const curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
    if (!curBlock || !isElementNode(curBlock)) return;
    const prev = curBlock.children[i - 1];
    const cur = curBlock.children[i];
    if (
      prev &&
      cur &&
      isTextNode(prev) &&
      isTextNode(cur) &&
      sameTextLeafMarks(prev, cur)
    ) {
      if (cur.text.length > 0) {
        textInsertAt(
          tx,
          { offset: prev.text.length, path: [...blockPath, i - 1] },
          cur.text,
          ctx.root
        );
      }
      nodesReplaceChildren(tx, [], {
        at: blockPath,
        count: 1,
        index: i,
        root: ctx.root,
      });
    }
  }
  let curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
  if (!curBlock || !isElementNode(curBlock)) return;
  for (let i = curBlock.children.length - 1; i >= 0; i -= 1) {
    curBlock = getNodeAtDoc(tx.getValue(), blockPath, ctx.root);
    if (!curBlock || !isElementNode(curBlock)) return;
    const child = curBlock.children[i];
    if (
      !child ||
      !isElementNode(child) ||
      !isInlineTypeName(child.type, ctx.isSchemaInline)
    ) {
      continue;
    }
    const next = curBlock.children[i + 1];
    if (!next || !isTextNode(next)) {
      nodesInsert(tx, [{ text: '' }], {
        at: [...blockPath, i + 1],
        root: ctx.root,
      });
    }
    const prev = curBlock.children[i - 1];
    if (!prev || !isTextNode(prev)) {
      nodesInsert(tx, [{ text: '' }], {
        at: [...blockPath, i],
        root: ctx.root,
      });
    }
  }
}

function handleVoidBlockDrop(
  ctx: RichDragDropCtx,
  rawEvent: Event,
  event: DragEvent,
  voidDrag: {
    readonly boundEpoch: number;
    readonly boundSession: object;
    readonly fromIdx: number;
  },
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): void {
  if (
    ctx.isReadOnly() ||
    ctx.isForeignClipboardTarget(rawEvent.target) ||
    !ctx.isSessionBound(voidDrag.boundSession, voidDrag.boundEpoch)
  ) {
    return;
  }
  const targetNode =
    coords.target && isClipboardNode(ctx.doc, coords.target)
      ? coords.target
      : isClipboardNode(ctx.doc, rawEvent.target)
        ? rawEvent.target
        : null;
  const blockEl = targetNode
    ? findEnclosingBlockEl(ctx.editable, targetNode, ctx.getSelectionHintIdx())
    : null;
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return;
  const targetIdx = blockEl.__edBlockIdx;
  const total = blockCount(ctx.editor, ctx.root);
  if (
    voidDrag.fromIdx < 0 ||
    voidDrag.fromIdx >= total ||
    targetIdx < 0 ||
    targetIdx >= total
  ) {
    return;
  }
  const voidTarget = ctx.findEnclosingVoidEl(targetNode);
  const rect = (voidTarget ?? blockEl).getBoundingClientRect();
  const after = coords.clientY > rect.top + rect.height / 2;
  let toIdx = after ? targetIdx + 1 : targetIdx;
  if (voidDrag.fromIdx < toIdx) toIdx -= 1;
  toIdx = Math.max(0, Math.min(toIdx, total - 1));
  // native-override: reorder dragged void block via model moveNode transaction instead of native DOM drop
  event.preventDefault();
  ctx.editor.tx(
    (tx) => {
      if (toIdx !== voidDrag.fromIdx) {
        nodesMove(tx, { at: [voidDrag.fromIdx], to: [toIdx], root: ctx.root });
      }
      tx.setSelection({
        anchorPath: [toIdx],
        focusPath: [toIdx],
        kind: 'node',
        mode: 'block',
        paths: [[toIdx]],
        ...(ctx.root !== undefined ? { root: ctx.root } : {}),
      });
    },
    { merge: false, origin: 'dom:drag-drop' }
  );
  clearBlockSelectionCaret(ctx);
}

function handleInlineVoidDrop(
  ctx: RichDragDropCtx,
  rawEvent: Event,
  event: DragEvent,
  activeSession: ActiveDragSession,
  coords: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): void {
  if (ctx.isReadOnly()) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const hitEl =
    (coords.target && isClipboardNode(ctx.doc, coords.target)
      ? ctx.findEnclosingVoidEl(coords.target)
      : null) ??
    ctx.findEnclosingVoidEl(rawEvent.target) ??
    ctx.findEnclosingVoidEl(
      ctx.doc.elementFromPoint?.(coords.clientX, coords.clientY) ?? null
    );
  const hitVoidPath = hitEl ? ctx.resolveVoidElementPath(hitEl) : null;
  const hitVoidNode = hitVoidPath ? ctx.readNode(hitVoidPath) : null;
  const isInlineVoidHit = Boolean(
    hitEl &&
    hitVoidPath &&
    hitVoidPath.length >= 2 &&
    hitVoidNode &&
    isElementNode(hitVoidNode) &&
    isInlineTypeName(hitVoidNode.type, ctx.isSchemaInline)
  );
  if (!isInlineVoidHit && ctx.isForeignClipboardTarget(rawEvent.target)) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const isCopy =
    getRawSession(activeSession.sourceEditor) !== getRawSession(ctx.editor) ||
    isCopyModifierActive(ctx.doc, event);
  const fromKey = activeSession.nodeKeys[0];
  const source =
    fromKey !== undefined
      ? nodesGet(
          activeSession.sourceEditor,
          fromKey,
          activeSession.sourceRoot ?? 'main'
        )
      : undefined;
  const fromPath = source?.[1] ?? null;
  const fromNode = source?.[0] ?? activeSession.slicePayload?.content[0];
  if (!fromNode || !isElementNode(fromNode)) {
    endActiveDragSession(ctx.doc);
    return;
  }
  const draggedClone = stripReviewMarks(fromNode);

  // native-override: move or copy dragged inline-void node via model transaction instead of native DOM drop
  event.preventDefault();
  endActiveDragSession(ctx.doc);

  if (isInlineVoidHit && hitEl && hitVoidPath) {
    const hitRect = hitEl.getBoundingClientRect();
    const isBefore = coords.clientX < hitRect.left + hitRect.width / 2;
    const targetBlockPath = hitVoidPath.slice(0, -1);
    const hitIdx = hitVoidPath.at(-1) ?? 0;
    const rawInsertIdx = isBefore ? hitIdx : hitIdx + 1;
    const sameEditorSameBlock =
      !isCopy &&
      activeSession.sourceEditor === ctx.editor &&
      activeSession.sourceRoot === ctx.root &&
      fromPath !== null &&
      pathEquals(fromPath.slice(0, -1), targetBlockPath);
    if (sameEditorSameBlock && fromPath) {
      const fromIdx = fromPath.at(-1) ?? 0;
      if (rawInsertIdx === fromIdx || rawInsertIdx === fromIdx + 1) return;
      ctx.editor.tx(
        (tx) => {
          if (rawInsertIdx > fromIdx) {
            nodesInsert(tx, [draggedClone], {
              at: [...targetBlockPath, rawInsertIdx],
              root: ctx.root,
            });
            nodesReplaceChildren(tx, [], {
              at: targetBlockPath,
              count: 1,
              index: fromIdx,
              root: ctx.root,
            });
          } else {
            nodesReplaceChildren(tx, [], {
              at: targetBlockPath,
              count: 1,
              index: fromIdx,
              root: ctx.root,
            });
            nodesInsert(tx, [draggedClone], {
              at: [...targetBlockPath, rawInsertIdx],
              root: ctx.root,
            });
          }
          normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        },
        { merge: false, origin: 'dom:drag-drop' }
      );
      ctx.editable.focus({ preventScroll: true });
      ctx.syncSelectionToDOM();
      return;
    }
    ctx.editor.tx(
      (tx) => {
        nodesInsert(tx, [draggedClone], {
          at: [...targetBlockPath, rawInsertIdx],
          root: ctx.root,
        });
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        if (
          !isCopy &&
          activeSession.sourceEditor === ctx.editor &&
          fromPath &&
          fromPath.length >= 2
        ) {
          const srcBlockPath = fromPath.slice(0, -1);
          nodesReplaceChildren(tx, [], {
            at: srcBlockPath,
            count: 1,
            index: fromPath.at(-1) ?? 0,
            root: activeSession.sourceRoot,
          });
          if (activeSession.sourceRoot === ctx.root) {
            normalizeInlineBlockChildren(ctx, tx, srcBlockPath);
          }
        }
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    ctx.editable.focus({ preventScroll: true });
    ctx.syncSelectionToDOM();
    return;
  }

  const dropPt = ctx.resolveCaretPointFromCoords(
    coords.clientX,
    coords.clientY
  );
  if (!dropPt) return;
  const targetBlockPath = dropPt.path.slice(0, -1);
  const targetLeafIdx = dropPt.path.at(-1) ?? 0;
  const sameEditor =
    !isCopy &&
    activeSession.sourceEditor === ctx.editor &&
    activeSession.sourceRoot === ctx.root &&
    fromPath !== null;
  const sameBlock =
    sameEditor &&
    fromPath !== null &&
    pathEquals(fromPath.slice(0, -1), targetBlockPath);

  ctx.editor.tx(
    (tx) => {
      const insertAtLeaf = (leafIdx: number, offset: number) => {
        const leafPath = [...targetBlockPath, leafIdx];
        const leafNode = getNodeAtDoc(tx.getValue(), leafPath, ctx.root);
        if (leafNode && isTextNode(leafNode)) {
          const safeOff = Math.max(0, Math.min(offset, leafNode.text.length));
          if (safeOff === 0) {
            nodesInsert(tx, [draggedClone], {
              at: [...targetBlockPath, leafIdx],
              root: ctx.root,
            });
          } else if (safeOff >= leafNode.text.length) {
            nodesInsert(tx, [draggedClone], {
              at: [...targetBlockPath, leafIdx + 1],
              root: ctx.root,
            });
          } else {
            tx.splitLeaf(leafPath, safeOff, ctx.root);
            nodesInsert(tx, [draggedClone], {
              at: [...targetBlockPath, leafIdx + 1],
              root: ctx.root,
            });
          }
        } else {
          nodesInsert(tx, [draggedClone], {
            at: [...targetBlockPath, leafIdx],
            root: ctx.root,
          });
        }
      };

      if (sameBlock && fromPath) {
        const fromIdx = fromPath.at(-1) ?? 0;
        if (targetLeafIdx > fromIdx) {
          insertAtLeaf(targetLeafIdx, dropPt.offset);
          nodesReplaceChildren(tx, [], {
            at: targetBlockPath,
            count: 1,
            index: fromIdx,
            root: ctx.root,
          });
        } else {
          nodesReplaceChildren(tx, [], {
            at: targetBlockPath,
            count: 1,
            index: fromIdx,
            root: ctx.root,
          });
          insertAtLeaf(targetLeafIdx, dropPt.offset);
        }
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
      } else {
        insertAtLeaf(targetLeafIdx, dropPt.offset);
        normalizeInlineBlockChildren(ctx, tx, targetBlockPath);
        if (sameEditor && fromPath && fromPath.length >= 2) {
          const srcBlockPath = fromPath.slice(0, -1);
          nodesReplaceChildren(tx, [], {
            at: srcBlockPath,
            count: 1,
            index: fromPath.at(-1) ?? 0,
            root: ctx.root,
          });
          normalizeInlineBlockChildren(ctx, tx, srcBlockPath);
        }
      }
    },
    { merge: false, origin: 'dom:drag-drop' }
  );
  ctx.editable.focus({ preventScroll: true });
  ctx.syncSelectionToDOM();
}

export const relocateDraggedTextRich: InputHandlers['relocateDraggedTextRich'] =
  (ctx, from, to, dropPt, draggedSlice, movedText) => {
    const {
      commitCollapsedSelection,
      deleteSelectionInTx,
      resolveBlockPathForPoint,
      root,
      runTx,
      syncSelectionToDOM,
    } = ctx;
    runTx(
      (tx) => {
        const sel: TextSelection = {
          anchor: from,
          focus: to,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        };
        const fromBlockPath = resolveBlockPathForPoint(from);
        const toBlockPath = resolveBlockPathForPoint(to);
        const fromParent = fromBlockPath.slice(0, -1);
        const toParent = toBlockPath.slice(0, -1);
        const fromBlockIdx = fromBlockPath.at(-1) ?? 0;
        const toBlockIdx = toBlockPath.at(-1) ?? 0;
        const getSibs = (docVal: ReturnType<Transaction['getValue']>) =>
          fromParent.length === 0
            ? tx.children(root)
            : (() => {
                const p = getNodeAtDoc(docVal, fromParent, root);
                return p && isElementNode(p) ? p.children : [];
              })();
        const beforeDoc = tx.getValue();
        const beforeSibs = getSibs(beforeDoc);
        const fromBlockNode = getNodeAtDoc(beforeDoc, fromBlockPath, root);
        const fromStart = pointsStart(tx, fromBlockPath, root);
        const toEnd = pointsEnd(tx, toBlockPath, root);
        const removedCount = toBlockIdx - fromBlockIdx + 1;
        const isWholeSiblingBlocks = Boolean(
          pathEquals(fromParent, toParent) &&
          fromBlockIdx <= toBlockIdx &&
          beforeSibs.length > removedCount &&
          fromStart &&
          pathEquals(from.path, fromStart.path) &&
          from.offset === fromStart.offset &&
          toEnd &&
          pathEquals(to.path, toEnd.path) &&
          to.offset === toEnd.offset &&
          (removedCount > 1 ||
            (fromBlockNode &&
              isElementNode(fromBlockNode) &&
              (typeof fromBlockNode.listType === 'string' ||
                typeof fromBlockNode.listStyleType === 'string')))
        );
        const measureBlock = (
          docVal: ReturnType<Transaction['getValue']>,
          blockPath: Path,
          pt?: Point,
          targetOff?: number
        ) => {
          let total = 0;
          let charOff = -1;
          let resolved: Point | null = null;
          let lastLeaf: { path: Path; len: number } | null = null;
          const walk = (n: Descendant | null | undefined, p: Path) => {
            if (!n) return;
            if (isTextNode(n)) {
              const len = n.text.length;
              if (pt && charOff < 0 && pathEquals(p, pt.path)) {
                charOff = total + pt.offset;
              }
              if (
                targetOff !== undefined &&
                !resolved &&
                targetOff <= total + len
              ) {
                resolved = { offset: Math.max(0, targetOff - total), path: p };
              }
              lastLeaf = { len, path: p };
              total += len;
              return;
            }
            if (isElementNode(n)) {
              for (let i = 0; i < n.children.length; i += 1) {
                walk(n.children[i], [...p, i]);
              }
            }
          };
          walk(getNodeAtDoc(docVal, blockPath, root), blockPath);
          const fallback = lastLeaf
            ? {
                offset: (lastLeaf as { len: number; path: Path }).len,
                path: (lastLeaf as { len: number; path: Path }).path,
              }
            : null;
          return {
            charOffset: charOff >= 0 ? charOff : total,
            point: resolved ?? fallback,
            totalLen: total,
          };
        };
        const dropBlockPath = resolveBlockPathForPoint(dropPt);
        const dropM = measureBlock(beforeDoc, dropBlockPath, dropPt);
        const fromM = measureBlock(beforeDoc, fromBlockPath, from);
        const toM = measureBlock(beforeDoc, toBlockPath, to);
        const dropAfterSel = comparePoints(dropPt, to) > 0;
        if (isWholeSiblingBlocks) {
          nodesReplaceChildren(tx, [], {
            at: fromParent,
            count: removedCount,
            index: fromBlockIdx,
            root,
          });
        } else {
          deleteSelectionInTx(tx, sel, 'delete');
        }
        const afterDoc = tx.getValue();
        const actualBlocksRemoved = Math.max(
          0,
          beforeSibs.length - getSibs(afterDoc).length
        );
        let targetPt = dropPt;
        const shiftDropPath = () => {
          const d = fromParent.length;
          if (
            dropPt.path.length > d &&
            fromParent.every((seg, i) => dropPt.path[i] === seg) &&
            dropPt.path[d] > toBlockIdx
          ) {
            const nextPath = dropPt.path.slice();
            nextPath[d] -= actualBlocksRemoved;
            return { offset: dropPt.offset, path: nextPath };
          }
          return dropPt;
        };
        if (isWholeSiblingBlocks) {
          if (dropAfterSel && actualBlocksRemoved > 0) {
            targetPt = shiftDropPath();
          }
        } else if (
          pathEquals(fromBlockPath, toBlockPath) &&
          pathEquals(dropBlockPath, fromBlockPath)
        ) {
          const afterTotal = measureBlock(afterDoc, dropBlockPath).totalLen;
          const nextOff = dropAfterSel
            ? Math.max(
                0,
                dropM.charOffset - Math.max(0, dropM.totalLen - afterTotal)
              )
            : dropM.charOffset;
          targetPt =
            measureBlock(afterDoc, dropBlockPath, undefined, nextOff).point ??
            dropPt;
        } else if (
          dropAfterSel &&
          pathEquals(fromParent, toParent) &&
          fromBlockIdx < toBlockIdx
        ) {
          if (actualBlocksRemoved > 0) {
            if (pathEquals(dropBlockPath, toBlockPath)) {
              const nextOff =
                fromM.charOffset +
                Math.max(0, dropM.charOffset - toM.charOffset);
              targetPt = measureBlock(
                afterDoc,
                fromBlockPath,
                undefined,
                nextOff
              ).point ?? {
                offset: from.offset + (dropPt.offset - to.offset),
                path: from.path,
              };
            } else {
              targetPt = shiftDropPath();
            }
          } else if (pathEquals(dropBlockPath, toBlockPath)) {
            const afterLen = measureBlock(afterDoc, dropBlockPath).totalLen;
            targetPt =
              measureBlock(
                afterDoc,
                dropBlockPath,
                undefined,
                Math.max(
                  0,
                  dropM.charOffset - Math.max(0, dropM.totalLen - afterLen)
                )
              ).point ?? dropPt;
          }
        }
        const targetLeaf = getNodeAtDoc(afterDoc, targetPt.path, root);
        const safeTargetPt: Point = {
          offset:
            targetLeaf && isTextNode(targetLeaf)
              ? Math.max(0, Math.min(targetPt.offset, targetLeaf.text.length))
              : targetPt.offset,
          path: targetPt.path,
        };
        if (draggedSlice && draggedSlice.content.length > 0) {
          const targetSel: TextSelection = {
            anchor: safeTargetPt,
            focus: safeTargetPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          };
          commitCollapsedSelection(tx, safeTargetPt);
          sliceReplace(tx, draggedSlice, {
            at: targetSel,
            ...(root !== undefined ? { root } : {}),
          });
        } else if (movedText) {
          textInsertAt(
            tx,
            { offset: safeTargetPt.offset, path: safeTargetPt.path },
            movedText,
            root
          );
          commitCollapsedSelection(tx, {
            offset: safeTargetPt.offset + movedText.length,
            path: safeTargetPt.path,
          });
        }
      },
      'dom:drag-text',
      false
    );
    syncSelectionToDOM();
  };

export const insertDroppedRichPayload: InputHandlers['insertDroppedRichPayload'] =
  (ctx, dt, html, text, dropPt) => {
    const uriListRaw = dt.getData('text/uri-list') ?? '';
    const uriListUrl =
      uriListRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('#')) ?? '';
    const droppedUrl =
      inputFeatures(ctx.editor).extractSingleUrlMatchingHtml?.(
        ctx.doc,
        html,
        text
      ) ??
      (!html && /^https?:\/\/\S+$/i.test(text.trim()) ? text.trim() : null) ??
      (uriListUrl && /^https?:\/\/\S+$/i.test(uriListUrl) ? uriListUrl : null);
    if (droppedUrl) {
      if (
        facet(ctx.editor, inputRuleFacet).some((r) => r.target === 'insertData')
      ) {
        const rawTypes = Array.from(dt.types ?? []);
        const dropData =
          text && text.trim() === droppedUrl
            ? dt
            : {
                files: dt.files,
                getData: (type: string) =>
                  type === 'text/plain' ? droppedUrl : dt.getData(type),
                types: rawTypes.includes('text/plain')
                  ? rawTypes
                  : [...rawTypes, 'text/plain'],
              };
        const leaf = getNodeAtDoc(valueGet(ctx.editor), dropPt.path, ctx.root);
        const safeDropPt = {
          offset:
            leaf && isTextNode(leaf)
              ? Math.max(0, Math.min(dropPt.offset, leaf.text.length))
              : dropPt.offset,
          path: dropPt.path,
        };
        ctx.editor.tx(
          (tx) => {
            ctx.commitCollapsedSelection(tx, safeDropPt);
          },
          { merge: false, origin: 'dom:drag-drop', save: false }
        );
        if (insertClipboardData(ctx.editor, dropData)) {
          ctx.editable.focus({ preventScroll: true });
          ctx.syncSelectionToDOM();
          return true;
        }
      }
      if (ctx.runInputRules(dropPt, 'paste', droppedUrl)) {
        ctx.editable.focus({ preventScroll: true });
        ctx.syncSelectionToDOM();
        return true;
      }
    }
    if (html && ctx.editorSupportsRichHtml() && /<[a-z!/]/i.test(html)) {
      const boundSession = ctx.editor.getSession();
      const boundEpoch = boundSession.epoch;
      const boundDocVersion = ctx.editor.state.docVersion;
      const collapsedSel: TextSelection = {
        anchor: ctx.withRoot(dropPt),
        focus: ctx.withRoot(dropPt),
        kind: 'text',
        ...(ctx.root !== undefined ? { root: ctx.root } : {}),
      };
      applyRichHtmlPasteInPlace({
        boundDocVersion,
        boundEpoch,
        boundSelection: collapsedSel,
        boundSession,
        deleteRange: (tx, sel) => ctx.deleteSelectionInTx(tx, sel, 'replace'),
        editor: ctx.editor,
        fallbackPoint: dropPt,
        html,
        isCancelled: () => ctx.isDestroyed() || ctx.isReadOnly(),
        root: ctx.root,
      });
      ctx.syncSelectionToDOM();
      return true;
    }
    return false;
  };

export const handleDragOverTextRich: InputHandlers['handleDragOverTextRich'] = (
  ctx,
  rawEvent,
  h
) => {
  if (ctx.isReadOnly()) return;
  const event = rawEvent as DragEvent;
  if (event.defaultPrevented) {
    h.clearDropCursor();
    return;
  }
  const activeSession = readMatchingDragSession(ctx.doc, event.dataTransfer);
  const enclosingVoidEl = h.findEnclosingVoidEl(rawEvent.target);
  if (
    activeSession?.kind !== 'inline-void' &&
    !enclosingVoidEl &&
    ctx.isForeignClipboardTarget(rawEvent.target)
  ) {
    return;
  }
  recordDragOverCoordinates(ctx.doc, event);
  if (activeSession?.kind === 'block') {
    h.clearDropCursor();
    return;
  }
  const activeVoidBlockDrag = h.dragState.block;
  if (activeVoidBlockDrag) {
    if (
      !ctx.isSessionBound(
        activeVoidBlockDrag.boundSession,
        activeVoidBlockDrag.boundEpoch
      )
    ) {
      h.dragState.block = null;
      h.clearDropCursor();
      return;
    }
    const targetNode = isClipboardNode(ctx.doc, rawEvent.target)
      ? rawEvent.target
      : null;
    const blockEl = targetNode
      ? findEnclosingBlockEl(
          ctx.editable,
          targetNode,
          ctx.getSelectionHintIdx()
        )
      : null;
    const cursorTarget = enclosingVoidEl ?? blockEl;
    if (cursorTarget) {
      // native-override: allow drop over void or block target and render custom drop cursor
      event.preventDefault();
      h.showDropCursor(cursorTarget, event);
    }
    return;
  }
  if (
    activeSession &&
    (activeSession.kind === 'inline-void' || activeSession.kind === 'text')
  ) {
    if (
      activeSession.kind !== 'inline-void' &&
      !enclosingVoidEl &&
      ctx.isForeignClipboardTarget(rawEvent.target)
    ) {
      return;
    }
    // native-override: allow dropping active inline-void or text drag session inside editable
    event.preventDefault();
    h.setDropEffectSafe(event);
    if (enclosingVoidEl) {
      h.showDropCursor(enclosingVoidEl, event);
    }
    return;
  }
  const activeTextDrag = h.dragState.text;
  if (activeTextDrag) {
    if (
      !ctx.isSessionBound(
        activeTextDrag.boundSession,
        activeTextDrag.boundEpoch
      )
    ) {
      h.dragState.text = null;
      return;
    }
    if (ctx.isForeignClipboardTarget(rawEvent.target)) return;
    // native-override: allow drop target during active bound editor text drag
    event.preventDefault();
    h.setDropEffectSafe(event);
    return;
  }
  const types = new Set(Array.from(event.dataTransfer?.types ?? []));
  if (types.has('Files') && facet(ctx.editor, slotFacet).has('dragRuntime')) {
    return;
  }
  const hasSupportedDropType =
    types.has('application/x-editor-fragment') ||
    types.has('text/html') ||
    types.has('text/plain') ||
    types.has('text/uri-list') ||
    types.has('Files');
  if (!hasSupportedDropType) return;
  if (enclosingVoidEl) {
    // native-override: allow drop over void block target and render drop indicator cursor
    event.preventDefault();
    h.showDropCursor(enclosingVoidEl, event);
    return;
  }
  if (!ctx.isForeignClipboardTarget(rawEvent.target)) {
    // native-override: allow dropping supported clipboard text, HTML, URLs, fragments, or files
    event.preventDefault();
  }
};

export const handleDropTextRich: InputHandlers['handleDropTextRich'] = (
  ctx,
  rawEvent,
  h
) => {
  h.clearDropCursor();
  const event = rawEvent as DragEvent;
  if (event.defaultPrevented) return;
  const activeSession = readMatchingDragSession(ctx.doc, event.dataTransfer);
  if (activeSession?.kind === 'block') return;
  try {
    const rawBlockIdx =
      event.dataTransfer?.getData('application/x-editor-block-index') ?? '';
    if (rawBlockIdx && /^\d+$/.test(rawBlockIdx)) return;
  } catch {
    // Ignore
  }
  const coords = resolveDropCoordinates(ctx.doc, ctx.editable, event);
  const voidDrag = h.dragState.block;
  h.dragState.block = null;
  if (voidDrag) {
    handleVoidBlockDrop(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      voidDrag,
      coords
    );
    return;
  }
  if (activeSession?.kind === 'inline-void') {
    handleInlineVoidDrop(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      activeSession,
      coords
    );
    return;
  }
  if (activeSession?.kind === 'text') {
    const isSameEditorSameRoot =
      activeSession.sourceEditor === ctx.editor &&
      activeSession.sourceRoot === ctx.root &&
      !isCopyModifierActive(ctx.doc, event);
    const dropPt = h.resolveCaretPointFromCoords(
      coords.clientX,
      coords.clientY
    );
    h.dragState.text = null;
    if (
      ctx.isReadOnly() ||
      ctx.isForeignClipboardTarget(rawEvent.target) ||
      !dropPt
    ) {
      endActiveDragSession(ctx.doc);
      return;
    }
    if (isSameEditorSameRoot && activeSession.textRange) {
      const { from, to } = activeSession.textRange;
      const dt = event.dataTransfer;
      const draggedSlice =
        activeSession.slicePayload ??
        ctx.decodeBuiltInClipboardSlice(dt, activeSession.html ?? '') ??
        (activeSession.fragment
          ? (decodeSlice(ctx.editor, activeSession.fragment)?.slice ?? null)
          : null);
      endActiveDragSession(ctx.doc);
      // native-override: relocate same-editor dragged text through model transaction instead of DOM
      event.preventDefault();
      h.relocateDraggedText(
        from,
        to,
        dropPt,
        draggedSlice,
        dt?.getData('text/plain') || activeSession.plainText
      );
      return;
    }
    // native-override: insert dropped cross-editor text drag payload via model transaction
    event.preventDefault();
    const dt = event.dataTransfer;
    endActiveDragSession(ctx.doc);
    if (h.insertDroppedFragmentOrText(dt, dropPt)) return;
    if (activeSession.plainText) {
      h.insertPlainTextAtDrop(dropPt, activeSession.plainText);
    }
    return;
  }
  const drag = h.dragState.text;
  h.dragState.text = null;
  if (drag) {
    if (
      ctx.isReadOnly() ||
      ctx.isForeignClipboardTarget(rawEvent.target) ||
      !ctx.isSessionBound(drag.boundSession, drag.boundEpoch)
    ) {
      return;
    }
    const dropPt = h.resolveCaretPointFromCoords(
      coords.clientX,
      coords.clientY
    );
    if (!dropPt) return;
    // native-override: relocate bound dragged text range via model transaction instead of DOM
    event.preventDefault();
    h.relocateDraggedText(
      drag.from,
      drag.to,
      dropPt,
      drag.slicePayload ??
        ctx.decodeBuiltInClipboardSlice(event.dataTransfer, ''),
      event.dataTransfer?.getData('text/plain') || drag.text
    );
    return;
  }
  if (ctx.isReadOnly() || ctx.isForeignClipboardTarget(rawEvent.target)) return;
  const droppedFiles = event.dataTransfer?.files;
  if (droppedFiles && droppedFiles.length > 0) {
    inputFeatures(ctx.editor).handleDroppedFilesUpload?.(
      h.getRichDragDropCtx(),
      rawEvent,
      event,
      coords,
      droppedFiles
    );
    return;
  }
  const dropPt = h.resolveCaretPointFromCoords(coords.clientX, coords.clientY);
  if (dropPt && h.insertDroppedFragmentOrText(event.dataTransfer, dropPt)) {
    // native-override: prevent native browser drop after inserting fragment or text into model
    event.preventDefault();
  }
};
