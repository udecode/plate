import {
  AuthoredPolicyPort,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import { getAttr } from '../../../dom/dom-tree';
import {
  findFirstLeafPath,
  findLastLeafPoint,
  findEnclosingBlockEl,
  isInlineTypeName,
} from '../../../dom/input-helpers';
import type {
  InputHandlers,
  PendingBottomPaddingClick,
  RichAutoScrollState,
} from '../../../dom/input/handler-types';
import type { InputPointerDragContext } from '../../../dom/input/pointer-types';
import { isElOrWidgetDom } from '../../../dom/input/points';
import { getContentContainer, toDOMPoint } from '../../../dom/reconciler';
import type { EditorDomElement } from '../../../dom/types';
import { getEditorViewAuthored } from '../../../view/editor-view';
import { resolveCodeBlockLineClickPoint } from './code-block-input';

function findActiveDragScrollContainer(
  doc: Document,
  editable: HTMLElement
): HTMLElement | null {
  const winObj = doc.defaultView;
  let cur: HTMLElement | null = editable;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const ov = winObj?.getComputedStyle?.(cur)?.overflowY;
    if (
      (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function getVisibleDragScrollBounds(
  doc: Document,
  container: HTMLElement
): { readonly bottom: number; readonly top: number } | null {
  const rect = container.getBoundingClientRect?.();
  if (!rect || rect.height <= 0) return null;
  const winObj = doc.defaultView;
  let top = Math.max(rect.top, 0);
  let bottom =
    winObj && winObj.innerHeight > 0
      ? Math.min(rect.bottom, winObj.innerHeight)
      : rect.bottom;
  let ancestor = container.parentElement;
  while (
    ancestor &&
    ancestor !== doc.body &&
    ancestor !== doc.documentElement
  ) {
    const ov = winObj?.getComputedStyle?.(ancestor)?.overflowY;
    if (
      ov === 'auto' ||
      ov === 'clip' ||
      ov === 'hidden' ||
      ov === 'overlay' ||
      ov === 'scroll'
    ) {
      const aRect = ancestor.getBoundingClientRect?.();
      if (aRect) {
        top = Math.max(top, aRect.top);
        bottom = Math.min(bottom, aRect.bottom);
      }
    }
    ancestor = ancestor.parentElement;
  }
  return bottom > top ? { bottom, top } : null;
}

function computeDragAutoScrollDelta(
  state: RichAutoScrollState,
  direction: -1 | 1,
  intensity: number,
  now: number
): number {
  const elapsed =
    state.direction === direction && state.lastTime > 0
      ? now - state.lastTime
      : Number.POSITIVE_INFINITY;
  const isContinuous = elapsed > 0 && elapsed <= 200;
  const dt = isContinuous ? Math.min(elapsed, 64) : 1000 / 60;
  const carry = isContinuous ? state.remainder : 0;
  const exact = direction * intensity * (28 * 60) * (dt / 1000) + carry;
  const truncated = Math.trunc(exact);
  const delta = truncated === 0 ? direction : truncated;
  state.direction = direction;
  state.lastTime = now;
  state.remainder = truncated === 0 ? 0 : exact - truncated;
  return delta;
}

export const handlePointerMoveEdgeScroll: InputHandlers['handlePointerMoveEdgeScroll'] =
  ({
    applyClampedSelection,
    doc,
    editable,
    isDestroyed,
    ps,
    resolveCaretPointFromCoords,
    state,
    stopDragAutoScroll,
  }) => {
    const step = (timestamp?: number) => {
      state.rafId = null;
      if (
        isDestroyed() ||
        !ps.pointerDownInEditable ||
        !ps.pointerDownDragAnchor
      ) {
        return;
      }
      const now = typeof timestamp === 'number' ? timestamp : performance.now();
      const container = findActiveDragScrollContainer(doc, editable);
      const winObj = doc.defaultView;
      let delta = 0;
      let clampedY = ps.lastDragClientY;
      if (container) {
        const box = getVisibleDragScrollBounds(doc, container);
        if (!box) return;
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        if (edgeSize <= 0) return;
        const topDist = ps.lastDragClientY - box.top;
        const bottomDist = box.bottom - ps.lastDragClientY;
        if (topDist < edgeSize && container.scrollTop > 0) {
          delta = computeDragAutoScrollDelta(
            state,
            -1,
            1 - Math.max(0, topDist) / edgeSize,
            now
          );
          clampedY = Math.max(box.top + 4, ps.lastDragClientY);
        } else if (
          bottomDist < edgeSize &&
          container.scrollTop + container.clientHeight <
            container.scrollHeight - 1
        ) {
          delta = computeDragAutoScrollDelta(
            state,
            1,
            1 - Math.max(0, bottomDist) / edgeSize,
            now
          );
          clampedY = Math.min(box.bottom - 4, ps.lastDragClientY);
        }
        if (delta === 0) {
          stopDragAutoScroll();
          return;
        }
        const beforeTop = container.scrollTop;
        container.scrollTop = Math.max(
          0,
          Math.min(
            container.scrollHeight - container.clientHeight,
            beforeTop + delta
          )
        );
        if (container.scrollTop !== beforeTop) {
          const nextFocus = resolveCaretPointFromCoords(
            ps.lastDragClientX,
            clampedY
          );
          if (nextFocus) {
            applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
          }
          if (typeof globalThis.requestAnimationFrame === 'function') {
            state.rafId = globalThis.requestAnimationFrame(step);
          }
        }
        return;
      }
      if (winObj && winObj.innerHeight > 0) {
        const scrollingEl = doc.scrollingElement as HTMLElement | null;
        if (
          !scrollingEl ||
          scrollingEl.scrollHeight <= winObj.innerHeight + 1
        ) {
          return;
        }
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        const topDist = ps.lastDragClientY;
        const bottomDist = winObj.innerHeight - ps.lastDragClientY;
        if (topDist < edgeSize && winObj.scrollY > 0) {
          delta = computeDragAutoScrollDelta(
            state,
            -1,
            1 - Math.max(0, topDist) / edgeSize,
            now
          );
          clampedY = Math.max(4, ps.lastDragClientY);
        } else if (
          bottomDist < edgeSize &&
          winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1
        ) {
          delta = computeDragAutoScrollDelta(
            state,
            1,
            1 - Math.max(0, bottomDist) / edgeSize,
            now
          );
          clampedY = Math.min(winObj.innerHeight - 4, ps.lastDragClientY);
        }
        if (delta === 0) {
          stopDragAutoScroll();
          return;
        }
        const beforeY = winObj.scrollY;
        winObj.scrollBy(0, delta);
        if (winObj.scrollY !== beforeY) {
          const nextFocus = resolveCaretPointFromCoords(
            ps.lastDragClientX,
            clampedY
          );
          if (nextFocus) {
            applyClampedSelection(ps.pointerDownDragAnchor, nextFocus);
          }
          if (typeof globalThis.requestAnimationFrame === 'function') {
            state.rafId = globalThis.requestAnimationFrame(step);
          }
        }
      }
    };

    const container = findActiveDragScrollContainer(doc, editable);
    let inEdgeBand = false;
    if (container) {
      const box = getVisibleDragScrollBounds(doc, container);
      if (box) {
        const edgeSize = Math.min(48, (box.bottom - box.top) / 2);
        inEdgeBand =
          (ps.lastDragClientY - box.top < edgeSize &&
            container.scrollTop > 0) ||
          (box.bottom - ps.lastDragClientY < edgeSize &&
            container.scrollTop + container.clientHeight <
              container.scrollHeight - 1);
      }
    } else if (doc.defaultView && doc.defaultView.innerHeight > 0) {
      const winObj = doc.defaultView;
      const scrollingEl = doc.scrollingElement as HTMLElement | null;
      if (scrollingEl && scrollingEl.scrollHeight > winObj.innerHeight + 1) {
        const edgeSize = Math.min(48, winObj.innerHeight / 2);
        inEdgeBand =
          (ps.lastDragClientY < edgeSize && winObj.scrollY > 0) ||
          (winObj.innerHeight - ps.lastDragClientY < edgeSize &&
            winObj.scrollY + winObj.innerHeight < scrollingEl.scrollHeight - 1);
      }
    }
    if (inEdgeBand) {
      if (
        state.rafId === null &&
        typeof globalThis.requestAnimationFrame === 'function'
      ) {
        state.rafId = globalThis.requestAnimationFrame(step);
      }
    } else {
      stopDragAutoScroll();
    }
  };

const TRAILING_CLICK_DRAG_DISTANCE = 4;

function isScrollbarClick(
  element: HTMLElement,
  clientX: number,
  clientY: number
): boolean {
  const box = element.getBoundingClientRect();
  const scaleX =
    element.offsetWidth && Math.abs(box.width - element.offsetWidth) >= 1
      ? box.width / element.offsetWidth
      : 1;
  const scaleY =
    element.offsetHeight && Math.abs(box.height - element.offsetHeight) >= 1
      ? box.height / element.offsetHeight
      : 1;
  const x = (clientX - box.left) / scaleX - element.clientLeft;
  const y = (clientY - box.top) / scaleY - element.clientTop;
  return (
    (element.scrollHeight > element.clientHeight &&
      (x < 0 || x >= element.clientWidth)) ||
    (element.scrollWidth > element.clientWidth && y >= element.clientHeight)
  );
}

export function captureBottomPaddingPointerDown(
  ctx: InputPointerDragContext,
  event: Event
): PendingBottomPaddingClick {
  const mEv = event as MouseEvent;
  const hasTrailingBlock =
    ctx.editor.kit.pluginsByKey.has('trailingBlock') &&
    !ctx.editor.kit.pluginsByKey.has('singleBlock');
  if (
    !hasTrailingBlock ||
    ctx.isReadOnly() ||
    ctx.isSetRoot() ||
    event.defaultPrevented ||
    ctx.editable.hasAttribute('data-editor-marquee-active') ||
    event.target !== ctx.editable ||
    mEv.button !== 0 ||
    mEv.detail > 1 ||
    mEv.shiftKey ||
    mEv.ctrlKey ||
    mEv.metaKey ||
    mEv.altKey ||
    isScrollbarClick(ctx.editable, mEv.clientX, mEv.clientY)
  ) {
    return { eligible: false };
  }
  const totalBlocks = ctx.editor.read.blockCount(ctx.root);
  if (totalBlocks > 0) {
    const lastBlockEl = ctx.slotView.getBlockElement(totalBlocks - 1);
    if (lastBlockEl && lastBlockEl.isConnected) {
      const lastRect = lastBlockEl.getBoundingClientRect();
      if (
        (lastRect.height > 0 || lastRect.width > 0) &&
        mEv.clientY > lastRect.bottom + 2
      ) {
        return { eligible: true, x: mEv.clientX, y: mEv.clientY };
      }
    }
  }
  return { eligible: false };
}

function handleBottomPaddingPointerUp(
  ctx: InputPointerDragContext,
  rawEvent: Event,
  pendingPadding: PendingBottomPaddingClick,
  wasMarqueeDrag: boolean
): boolean {
  if (!pendingPadding.eligible) return false;
  const {
    commitCollapsedSelection,
    compLease,
    editable,
    editor,
    getBlock,
    getDefaultParagraphType,
    getDomSel,
    inEditable,
    isSetRoot,
    ps,
    root,
    syncSelectionToDOM,
  } = ctx;
  const upEv = rawEvent as MouseEvent;
  const movedTooFar =
    typeof upEv.clientX === 'number' &&
    typeof upEv.clientY === 'number' &&
    Math.max(
      Math.abs(upEv.clientX - pendingPadding.x),
      Math.abs(upEv.clientY - pendingPadding.y)
    ) >= TRAILING_CLICK_DRAG_DISTANCE;
  const rejectedByEvent =
    upEv.defaultPrevented ||
    (typeof upEv.button === 'number' && upEv.button !== 0) ||
    upEv.shiftKey ||
    upEv.ctrlKey ||
    upEv.metaKey ||
    upEv.altKey ||
    (upEv.target !== null && upEv.target !== editable);
  const curDomSel = getDomSel();
  const hasExpandedDomSel = Boolean(
    curDomSel &&
    curDomSel.rangeCount > 0 &&
    !curDomSel.isCollapsed &&
    curDomSel.anchorNode &&
    inEditable(curDomSel.anchorNode)
  );
  const hasTrailingBlock =
    editor.kit.pluginsByKey.has('trailingBlock') &&
    !editor.kit.pluginsByKey.has('singleBlock');
  if (
    !hasTrailingBlock ||
    rejectedByEvent ||
    wasMarqueeDrag ||
    movedTooFar ||
    hasExpandedDomSel ||
    ctx.isReadOnly() ||
    isSetRoot() ||
    compLease.active
  ) {
    return false;
  }
  const totalBlocks = editor.read.blockCount(root);
  if (totalBlocks <= 0) return false;
  const lastIdx = totalBlocks - 1;
  const lastBlock = getBlock(lastIdx);
  const defaultParaType = getDefaultParagraphType();
  const resetPs = () => {
    ps.pointerDownInEditable = false;
    ps.pointerDownSelectedObject = false;
    ps.objectSelectPointerEvent = null;
    ps.pointerDownShiftKey = false;
    ps.pointerDownInDoc = false;
    ps.pointerAnchorMemberIdx = null;
    ps.pointerDownTableAnchor = null;
    ps.pointerDownDragAnchor = null;
  };
  const isTrailingEmptyPlainPara = Boolean(
    lastBlock &&
    isElementNode(lastBlock) &&
    lastBlock.type === defaultParaType &&
    !lastBlock.listType &&
    !lastBlock.listStyleType &&
    !lastBlock.indent &&
    !lastBlock.align &&
    lastBlock.children.length === 1 &&
    isTextNode(lastBlock.children[0]) &&
    lastBlock.children[0].text.length === 0
  );
  if (isTrailingEmptyPlainPara) {
    resetPs();
    editor.tx(
      (tx) => {
        commitCollapsedSelection(tx, { offset: 0, path: [lastIdx, 0] });
      },
      { origin: 'dom:selection', save: false }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  const authoredView = getEditorViewAuthored(editor);
  const authoredPort = authoredView
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode?: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined);
  const authoredViewMode = authoredPort?.getViewMode?.();
  const isAuthoredPreview = authoredView
    ? 'preview' in authoredView && authoredView.preview !== undefined
    : authoredViewMode === 'accepted' || authoredViewMode === 'proposed';
  const isAuthoredPropose = authoredView
    ? !isAuthoredPreview &&
      'intent' in authoredView &&
      authoredView.intent === 'propose'
    : !isAuthoredPreview && authoredPort?.getMode?.() === 'suggesting';
  if (isAuthoredPropose && lastBlock) {
    const endPoint = findLastLeafPoint(lastBlock, [lastIdx]);
    resetPs();
    editor.tx(
      (tx) => {
        commitCollapsedSelection(tx, endPoint);
      },
      { origin: 'dom:selection', save: false }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  if (!isAuthoredPreview) {
    const newIdx = totalBlocks;
    resetPs();
    editor.tx(
      (tx) => {
        tx.insertNodes(
          [],
          newIdx,
          [{ children: [{ text: '' }], type: defaultParaType }],
          root
        );
        commitCollapsedSelection(tx, { offset: 0, path: [newIdx, 0] });
      },
      { merge: false, origin: 'dom:padding-click' }
    );
    editable.focus({ preventScroll: true });
    syncSelectionToDOM(undefined, true);
    return true;
  }
  return false;
}

export function handleTrailingInlinePointerDown(
  ctx: InputPointerDragContext,
  event: Event,
  mouseEv: MouseEvent
): boolean {
  if (
    mouseEv.detail !== 1 ||
    mouseEv.shiftKey ||
    !(event.target instanceof HTMLElement)
  ) {
    return false;
  }
  const {
    commitCollapsedSelection,
    editable,
    editor,
    getBlock,
    getSelectionHintIdx,
    isForeign,
    isSchemaInline,
    ps,
    syncSelectionToDOM,
  } = ctx;
  let blockEl = findEnclosingBlockEl(
    editable,
    event.target,
    getSelectionHintIdx()
  );
  if (!blockEl && event.target === editable) {
    let closestEl: EditorDomElement | null = null;
    let closestDist = Number.POSITIVE_INFINITY;
    const hintIdx = getSelectionHintIdx();
    for (const kid of Array.from(editable.children)) {
      if (isForeign(kid)) continue;
      const targetKid =
        getAttr(kid, 'data-virtual-slot') === 'true' &&
        typeof (kid as EditorDomElement).__edBlockIdx !== 'number'
          ? kid.firstElementChild
          : kid;
      if (
        !targetKid ||
        (!isElOrWidgetDom(targetKid) &&
          typeof (targetKid as EditorDomElement).__edBlockIdx !== 'number')
      ) {
        continue;
      }
      const candidate = findEnclosingBlockEl(editable, targetKid, hintIdx);
      if (!candidate || typeof candidate.__edBlockIdx !== 'number') continue;
      const rect = candidate.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (
        mouseEv.clientY >= rect.top - 4 &&
        mouseEv.clientY <= rect.bottom + 4
      ) {
        blockEl = candidate;
        break;
      }
      const dist =
        mouseEv.clientY < rect.top
          ? rect.top - mouseEv.clientY
          : mouseEv.clientY - rect.bottom;
      if (dist < closestDist) {
        closestDist = dist;
        closestEl = candidate;
      }
    }
    if (!blockEl) blockEl = closestEl;
  }
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return false;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = getBlock(blockIdx);
  if (
    !blockNode ||
    !isElementNode(blockNode) ||
    blockNode.children.length < 2
  ) {
    return false;
  }
  const lastIdx = blockNode.children.length - 1;
  const lastChild = blockNode.children[lastIdx];
  const prevChild = blockNode.children[lastIdx - 1];
  if (
    !isTextNode(lastChild) ||
    lastChild.text.length !== 0 ||
    !isElementNode(prevChild) ||
    !isInlineTypeName(prevChild.type, isSchemaInline)
  ) {
    return false;
  }
  const container = getContentContainer(blockEl);
  const inlineEls = Array.from(container.children).filter(
    (ch): ch is HTMLElement => isElOrWidgetDom(ch)
  );
  const lastInlineEl = inlineEls.at(-1);
  if (!lastInlineEl || lastInlineEl.contains(event.target)) return false;
  const measureRect = (el: HTMLElement): DOMRect | null => {
    const rects = el.getClientRects();
    if (rects.length > 0) {
      const r = rects.item(rects.length - 1);
      if (r && (r.width > 0 || r.height > 0)) return r;
    }
    const br = el.getBoundingClientRect();
    return br.width > 0 || br.height > 0 ? br : null;
  };
  const innerInlineEl = lastInlineEl.querySelector<HTMLElement>(
    'a, [data-editor-node="element"]'
  );
  const lastRect =
    measureRect(lastInlineEl) ??
    (innerInlineEl ? measureRect(innerInlineEl) : null);
  const clickedAfterTrailingInline =
    lastRect !== null &&
    (mouseEv.clientY > lastRect.bottom ||
      (mouseEv.clientX >= lastRect.right &&
        mouseEv.clientY >= lastRect.top - 4 &&
        mouseEv.clientY <= lastRect.bottom + 4));
  if (!clickedAfterTrailingInline) return false;
  const targetPt: Point = { offset: 0, path: [blockIdx, lastIdx] };
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  // native-override: clicking past trailing inline element lands caret in trailing empty text leaf in model
  mouseEv.preventDefault();
  editor.tx(
    (tx) => {
      commitCollapsedSelection(tx, targetPt);
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
}

export function extendDragOntoBlockVoid(
  ctx: InputPointerDragContext,
  rawEvent: Event
): boolean {
  const {
    applyClampedSelection,
    doc,
    editable,
    getBlock,
    getSelectionHintIdx,
    inEditable,
    isSchemaInline,
    isSetRoot,
    isVoidBlock,
    ps,
  } = ctx;
  if (!ps.pointerDownInEditable || !ps.pointerDownDragAnchor || isSetRoot()) {
    return false;
  }
  const resolveVoidBlockIdx = (node: Node | null): number | null => {
    if (!node || !inEditable(node)) return null;
    const blockEl = findEnclosingBlockEl(editable, node, getSelectionHintIdx());
    if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
    const idx = blockEl.__edBlockIdx;
    if (idx === ps.pointerDownDragAnchor?.path[0]) return null;
    const blockNode = getBlock(idx);
    if (
      !blockNode ||
      !isElementNode(blockNode) ||
      !isVoidBlock(blockNode) ||
      isInlineTypeName(blockNode.type, isSchemaInline)
    ) {
      return null;
    }
    return idx;
  };
  const ev = rawEvent as MouseEvent;
  let targetIdx = resolveVoidBlockIdx(
    rawEvent.target instanceof Node ? rawEvent.target : null
  );
  if (
    targetIdx === null &&
    typeof ev.clientX === 'number' &&
    typeof ev.clientY === 'number' &&
    typeof doc.elementFromPoint === 'function'
  ) {
    targetIdx = resolveVoidBlockIdx(
      doc.elementFromPoint(ev.clientX, ev.clientY)
    );
  }
  if (targetIdx === null) return false;
  const blockNode = getBlock(targetIdx);
  if (!blockNode || !isElementNode(blockNode)) return false;
  applyClampedSelection(ps.pointerDownDragAnchor, {
    offset: 0,
    path: findFirstLeafPath(blockNode.children, [targetIdx]),
  });
  return true;
}

function handleDraggableInlineVoidPointerUp(
  ctx: InputPointerDragContext,
  pendingInlineVoid: {
    readonly targetEl: HTMLElement;
    readonly voidPath: Path;
  },
  hasActiveDrag: boolean,
  resolveVoidElementPath: (el: HTMLElement) => Path | null
): void {
  const {
    commitCollapsedSelection,
    editable,
    editor,
    ps,
    readNode,
    syncSelectionToDOM,
  } = ctx;
  ps.pointerDownInEditable = false;
  ps.pointerDownSelectedObject = false;
  ps.hasDragClientPos = false;
  ps.objectSelectPointerEvent = null;
  ps.pointerDownShiftKey = false;
  ps.pointerDownInDoc = false;
  ps.pointerAnchorMemberIdx = null;
  ps.pointerDownTableAnchor = null;
  ps.pointerDownDragAnchor = null;
  ps.touchPointerDownInEditable = false;
  if (!hasActiveDrag && pendingInlineVoid.targetEl.isConnected) {
    const livePath =
      resolveVoidElementPath(pendingInlineVoid.targetEl) ??
      pendingInlineVoid.voidPath;
    const liveNode = readNode(livePath);
    if (liveNode && isElementNode(liveNode)) {
      ps.pendingKeyNavClamp = null;
      ps.focusNonTextGuardUntil = 0;
      editor.tx(
        (tx) => {
          commitCollapsedSelection(tx, {
            offset: 0,
            path: findFirstLeafPath(liveNode.children, livePath),
          });
        },
        { origin: 'dom:selection', save: false }
      );
      editable.focus({ preventScroll: true });
      if (!ctx.isReadOnly()) {
        syncSelectionToDOM();
      }
    }
  }
}

export const resolveCaretPointFromCoordsRich: InputHandlers['resolveCaretPointFromCoordsRich'] =
  (ctx, x, y) => {
    const {
      doc,
      editable,
      editor,
      fromDOMPoint,
      getBlock,
      getSelectionHintIdx,
      inEditable,
      isCodeBlockType,
      isVoidBlock,
      root,
      slotView,
    } = ctx;
    const docAny = doc as unknown as {
      caretPositionFromPoint?: (
        cx: number,
        cy: number
      ) => { readonly offset: number; readonly offsetNode: Node } | null;
      caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
    };
    const blockCount = editor.read.blockCount(root);
    let blockAtYIdx = -1;
    let blockAtYEl: HTMLElement | null = null;
    for (let i = 0; i < blockCount; i += 1) {
      const bEl = slotView.getBlockElement(i);
      if (!bEl || !bEl.isConnected) continue;
      const bRect = bEl.getBoundingClientRect();
      if (bRect.height <= 0 && bRect.width <= 0) continue;
      if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
        blockAtYIdx = i;
        blockAtYEl = bEl;
        break;
      }
    }
    if (blockAtYEl && blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode) && !isVoidBlock(blockNode)) {
        const codeSnap = resolveCodeBlockLineClickPoint({
          blockIdx: blockAtYIdx,
          blockNode,
          doc,
          getBlock,
          isCodeBlockType,
          slotView,
          x,
          y,
        });
        if (codeSnap) return codeSnap;
        const lastPt = findLastLeafPoint(blockNode, [blockAtYIdx]);
        const lastDom = toDOMPoint(slotView, lastPt, null, getBlock);
        if (lastDom) {
          try {
            const endRange = doc.createRange();
            endRange.setStart(lastDom[0], lastDom[1]);
            endRange.collapse(true);
            const endRect =
              endRange.getClientRects()[0] ?? endRange.getBoundingClientRect();
            if (
              endRect &&
              (endRect.height > 0 || endRect.width > 0) &&
              y >= endRect.top - 4 &&
              y <= endRect.bottom + 4 &&
              x >= endRect.right + 1
            ) {
              return lastPt;
            }
          } catch {
            // Fall through to caretRangeFromPoint.
          }
        }
      }
    }
    let domNode: Node | null = null;
    let domOff = 0;
    if (typeof docAny.caretRangeFromPoint === 'function') {
      const r = docAny.caretRangeFromPoint(x, y);
      if (r) {
        domNode = r.startContainer;
        domOff = r.startOffset;
      }
    } else if (typeof docAny.caretPositionFromPoint === 'function') {
      const p = docAny.caretPositionFromPoint(x, y);
      if (p) {
        domNode = p.offsetNode;
        domOff = p.offset;
      }
    }
    if (domNode && inEditable(domNode)) {
      const resolved = fromDOMPoint(
        editable,
        getBlock,
        domNode,
        domOff,
        getSelectionHintIdx()
      );
      if (resolved) return resolved;
    }
    if (blockAtYIdx >= 0) {
      const blockNode = getBlock(blockAtYIdx);
      if (blockNode && isElementNode(blockNode)) {
        return findLastLeafPoint(blockNode, [blockAtYIdx]);
      }
    }
    if (blockCount > 0) {
      const firstEl = slotView.getBlockElement(0);
      const firstRect = firstEl?.getBoundingClientRect();
      if (firstRect && y < firstRect.top) {
        const firstBlock = getBlock(0);
        if (firstBlock && isElementNode(firstBlock)) {
          return {
            offset: 0,
            path: findFirstLeafPath(firstBlock.children, [0]),
          };
        }
      }
      const lastBlock = getBlock(blockCount - 1);
      if (lastBlock && isElementNode(lastBlock)) {
        return findLastLeafPoint(lastBlock, [blockCount - 1]);
      }
    }
    return null;
  };

export const handleTripleClickRich: InputHandlers['handleTripleClickRich'] = (
  ctx,
  mouseEv,
  resolveCaretPointFromCoords
) => {
  const {
    editable,
    editor,
    fromDOMPoint,
    getBlock,
    getSelectionHintIdx,
    isForeign,
    isVoidBlock,
    ps,
    readNode,
    resolveBlockPathForPoint,
    root,
    syncSelectionToDOM,
    withRoot,
  } = ctx;
  if (mouseEv.button !== 0 || mouseEv.detail < 3 || isForeign(mouseEv.target)) {
    return false;
  }
  const targetNode = mouseEv.target instanceof Node ? mouseEv.target : null;
  const blockEl = targetNode
    ? findEnclosingBlockEl(editable, targetNode, getSelectionHintIdx())
    : null;
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return false;
  const blockIdx = blockEl.__edBlockIdx;
  const topBlock = getBlock(blockIdx);
  if (!topBlock || !isElementNode(topBlock) || isVoidBlock(topBlock)) {
    return false;
  }
  const hitPt =
    resolveCaretPointFromCoords(mouseEv.clientX, mouseEv.clientY) ??
    (targetNode
      ? fromDOMPoint(editable, getBlock, targetNode, 0, blockIdx)
      : null);
  const hitLeaf = hitPt ? readNode(hitPt.path) : null;
  let startPt: Point;
  let endPt: Point;
  if (hitPt && hitLeaf && isTextNode(hitLeaf) && hitLeaf.text.includes('\n')) {
    const txt = hitLeaf.text;
    const off = Math.max(0, Math.min(hitPt.offset, txt.length));
    const prevNl = off > 0 ? txt.lastIndexOf('\n', off - 1) : -1;
    const nextNl = txt.indexOf('\n', off);
    startPt = { offset: prevNl !== -1 ? prevNl + 1 : 0, path: hitPt.path };
    endPt = { offset: nextNl !== -1 ? nextNl : txt.length, path: hitPt.path };
  } else {
    const resolvedBlockPath = hitPt
      ? resolveBlockPathForPoint(hitPt)
      : [blockIdx];
    const resolvedBlock = readNode(resolvedBlockPath);
    const useResolved = Boolean(
      resolvedBlock &&
      isElementNode(resolvedBlock) &&
      !isVoidBlock(resolvedBlock)
    );
    const targetBlockPath = useResolved ? resolvedBlockPath : [blockIdx];
    const targetBlock = (useResolved ? resolvedBlock : topBlock) as ElementNode;
    startPt = {
      offset: 0,
      path: findFirstLeafPath(targetBlock.children, targetBlockPath),
    };
    endPt = findLastLeafPoint(targetBlock, targetBlockPath);
    ps.tripleClickedBlockPath = [...targetBlockPath];
  }
  ps.pointerDownInEditable = true;
  ps.pendingKeyNavClamp = null;
  ps.focusNonTextGuardUntil = 0;
  // native-override: select full target block in model on triple click instead of native DOM
  mouseEv.preventDefault();
  editor.tx(
    (tx) => {
      tx.setSelection({
        anchor: withRoot(startPt),
        focus: withRoot(endPt),
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
    },
    { origin: 'dom:selection', save: false }
  );
  editable.focus({ preventScroll: true });
  syncSelectionToDOM();
  return true;
};

export const handlePointerUpDocRich: InputHandlers['handlePointerUpDocRich'] = (
  ctx,
  rawEvent,
  state
) => {
  const { compLease, editable, onSelectionChange, ps } = ctx;
  state.stopDragAutoScroll();
  const wasMarqueeDrag =
    ps.sawMarqueeDuringPointer ||
    editable.hasAttribute('data-editor-marquee-active');
  ps.sawMarqueeDuringPointer = false;
  const pendingInlineVoid = state.takePendingInlineVoid();
  if (pendingInlineVoid) {
    handleDraggableInlineVoidPointerUp(
      ctx,
      pendingInlineVoid,
      state.hasActiveDrag(),
      state.resolveVoidElementPath
    );
    return;
  }
  const pendingPadding = state.takePendingPadding();
  if (
    pendingPadding?.eligible &&
    handleBottomPaddingPointerUp(ctx, rawEvent, pendingPadding, wasMarqueeDrag)
  ) {
    return;
  }
  const wasPointerDownInEditable = ps.pointerDownInEditable;
  const wasPointerDownSelectedObject = ps.pointerDownSelectedObject;
  const wasShiftPointerDown = ps.pointerDownShiftKey;
  const isTouchUp =
    ps.touchPointerDownInEditable ||
    (rawEvent as PointerEvent).pointerType === 'touch';
  if (!wasMarqueeDrag && ps.pointerDownInEditable && ps.pointerDownDragAnchor) {
    extendDragOntoBlockVoid(ctx, rawEvent);
  }
  ps.pointerDownInEditable = false;
  ps.pointerDownSelectedObject = false;
  ps.objectSelectPointerEvent = null;
  ps.pointerDownShiftKey = false;
  ps.pointerDownInDoc = false;
  ps.pointerAnchorMemberIdx = null;
  ps.pointerDownTableAnchor = null;
  ps.pointerDownDragAnchor = null;
  if (isTouchUp) {
    if (ps.touchPointerResetTimer !== null) {
      clearTimeout(ps.touchPointerResetTimer);
    }
    ps.touchPointerResetTimer = setTimeout(() => {
      ps.touchPointerResetTimer = null;
      ps.touchPointerDownInEditable = false;
    }, 50);
  } else {
    ps.touchPointerDownInEditable = false;
  }
  if (
    !wasMarqueeDrag &&
    wasPointerDownInEditable &&
    !wasPointerDownSelectedObject &&
    !isTouchUp &&
    !compLease.active
  ) {
    const upEv = rawEvent as MouseEvent;
    if (
      ps.hasDragClientPos &&
      typeof upEv.clientX === 'number' &&
      typeof upEv.clientY === 'number' &&
      (upEv.clientX !== 0 || upEv.clientY !== 0)
    ) {
      ps.lastDragClientX = upEv.clientX;
      ps.lastDragClientY = upEv.clientY;
    }
    ps.allowVirtualizedPointerUp = !wasShiftPointerDown;
    if (ps.pointerUpSelectionSyncTimer !== null) {
      clearTimeout(ps.pointerUpSelectionSyncTimer);
      ps.pointerUpSelectionSyncTimer = null;
    }
    ps.pointerUpSelectionSync = true;
    try {
      onSelectionChange();
    } finally {
      ps.pointerUpSelectionSyncTimer = setTimeout(() => {
        ps.pointerUpSelectionSyncTimer = null;
        ps.pointerUpSelectionSync = false;
        ps.allowVirtualizedPointerUp = false;
        ps.hasDragClientPos = false;
      }, 50);
    }
  } else if (
    rawEvent.type === 'mouseup' &&
    ps.pointerUpSelectionSyncTimer !== null &&
    !wasMarqueeDrag &&
    !compLease.active
  ) {
    onSelectionChange();
  } else {
    ps.allowVirtualizedPointerUp = false;
    ps.hasDragClientPos = false;
  }
};
