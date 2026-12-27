import {
  isTextNode,
  pathEquals,
  type Point,
  type TextSelection,
  nodeNodes,
  blockCount,
  childrenGet,
  nodeGet,
  nodesSplit,
  textDelete,
  textInsert,
} from '../../../core';
import { getSurfaceClipboard } from '../../../core/clipboard';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { wordDeleteOffset } from '../../../dom/motion';
import {
  clearRootSelection,
  comparePoints,
  getDocumentSelection,
  isEventOwnedByEditable,
} from '../../../react/plate-view-lazy-shared';
import {
  resolveCoordsToPoint,
  stepVertical,
} from './unmounted-boundary-geometry';
import type { UnmountedBoundaryProjection } from './unmounted-boundary-projection';
import {
  consume,
  INPUT_KIND,
  measureCaretRect,
  type UnmountedBoundaryEnv,
  type UnmountedBoundarySharedState,
} from './unmounted-boundary-types';

const EDIT_ORIGIN = {
  break: 'input:insertBreak',
  delete: 'input:delete',
  insert: 'input:insertText',
} as const;

function applyUnmountedEdit(
  env: UnmountedBoundaryEnv,
  projection: UnmountedBoundaryProjection,
  sel: TextSelection,
  kind: 'break' | 'delete' | 'insert',
  insertStr = ''
) {
  const { editor, normViewRoot } = env.ctx;
  projection.resetProjection();
  const [startPt] = orderedSelectionPoints(sel);
  editor.tx(
    (tx) => {
      textDelete(tx, { root: normViewRoot });
      const after = tx.selection();
      if (after?.kind !== 'text' || !isCollapsedSelection(after)) {
        tx.setSelection(env.selAt(startPt, startPt));
      }
      if (insertStr) textInsert(tx, insertStr, { root: normViewRoot });
      else if (kind === 'break') nodesSplit(tx, { root: normViewRoot });
    },
    { origin: EDIT_ORIGIN[kind] }
  );
}

function handleBoundaryKeyDown(
  env: UnmountedBoundaryEnv,
  state: UnmountedBoundarySharedState,
  projection: UnmountedBoundaryProjection,
  ev: KeyboardEvent,
  sel: TextSelection
) {
  const { editor, hiddenBoundaryRegistry, normViewRoot } = env.ctx;
  if (!hiddenBoundaryRegistry.entries.size) return;
  const { key } = ev;
  const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
  const fwd = key === 'ArrowRight' || key === 'ArrowDown';
  const isWord = Boolean(
    ev.shiftKey && (ev.ctrlKey || ev.altKey) && !ev.metaKey && horiz
  );
  if (
    ((ev.metaKey || ev.ctrlKey || ev.altKey) && !isWord) ||
    (!fwd && key !== 'ArrowLeft' && key !== 'ArrowUp')
  ) {
    return;
  }
  const { anchor, focus } = sel;
  const cur = nodeGet(editor, focus.path, normViewRoot);
  if (!cur || !isTextNode(cur)) return;
  const curBoundary = env.findBoundary(focus.path);
  if (
    horiz &&
    !ev.shiftKey &&
    comparePoints(anchor, focus) !== 0 &&
    !curBoundary &&
    !env.findBoundary(anchor.path)
  ) {
    return;
  }
  const step = (text: string, off: number) =>
    isWord
      ? wordDeleteOffset(text, off, fwd)
      : Math.max(0, Math.min(text.length, off + (fwd ? 1 : -1)));
  let target: Point | undefined;
  let boundary = curBoundary;
  if (horiz && (fwd ? focus.offset < cur.text.length : focus.offset > 0)) {
    if (
      !curBoundary &&
      !(
        ev.shiftKey &&
        (state.projectedSel || !projection.resolveMountedDOM(anchor))
      )
    ) {
      return;
    }
    target = { offset: step(cur.text, focus.offset), path: focus.path };
  } else {
    let skipped = false;
    for (const [node, path] of nodeNodes(
      childrenGet(editor, normViewRoot),
      fwd ? { from: focus.path } : { reverse: true, to: focus.path }
    )) {
      if (
        !isTextNode(node) ||
        (horiz ? pathEquals(path, focus.path) : path[0] === focus.path[0])
      ) {
        continue;
      }
      boundary = env.findBoundary(path);
      if (!boundary && !curBoundary && !skipped) return;
      if (boundary?.selectionPolicy === 'skip') {
        skipped = true;
        continue;
      }
      const edge = fwd ? 0 : node.text.length;
      target = {
        offset:
          horiz && !boundary && (isWord || (ev.shiftKey && skipped))
            ? step(node.text, edge)
            : edge,
        path,
      };
      break;
    }
    if (!target && !(horiz ? skipped : curBoundary)) return;
  }
  consume(ev);
  if (!target) return;
  const nextAnchor = ev.shiftKey ? anchor : target;
  env.select(nextAnchor, target, 'dom:boundary-nav');
  projection.materialize(nextAnchor, target, boundary);
  queueMicrotask(() => {
    if (!env.isDisposed()) {
      projection.flushMaterialize();
      projection.projectVisibleSelectionForUnmounted();
    }
  });
}

function handleVirtualizedVerticalShift(
  env: UnmountedBoundaryEnv,
  state: UnmountedBoundarySharedState,
  projection: UnmountedBoundaryProjection,
  ev: KeyboardEvent,
  sel: TextSelection,
  down: boolean
): boolean {
  const { ctx, doc } = env;
  const { editor, el, handle, normViewRoot } = ctx;
  const total = blockCount(editor, normViewRoot);
  const nextIdx = Math.max(
    0,
    Math.min(total - 1, (sel.focus.path[0] ?? 0) + (down ? 1 : -1))
  );
  if (
    state.projectedSel !== 'viewport' &&
    projection.fullyMounted(sel, true) &&
    handle.getBlockElement(nextIdx) &&
    total < 1000
  ) {
    return false;
  }
  const stepped = stepVertical(
    env,
    projection,
    sel.focus,
    down,
    state.shiftPreferredX
  );
  if (!stepped) return true;
  consume(ev);
  if (total >= 1000) state.forceViewport = true;
  state.shiftPreferredX = stepped.x;
  env.select(sel.anchor, stepped.point);
  const tIdx = stepped.point.path[0] ?? 0;
  if (!handle.getBlockElement(tIdx)) env.revealBlock(tIdx);
  const host = ctx.resolvedScrollContainer ?? el;
  const dom = projection.resolveMountedDOM(stepped.point);
  const cr =
    dom && host.scrollHeight > host.clientHeight
      ? measureCaretRect(doc, dom[0], dom[1])
      : null;
  const vr = cr ? host.getBoundingClientRect() : null;
  if (cr && vr?.height) {
    if (cr.top < vr.top) host.scrollTop += cr.top - vr.top;
    else if (cr.bottom > vr.bottom) {
      host.scrollTop += cr.bottom - vr.bottom;
    }
  } else {
    handle.getBlockElement(tIdx)?.scrollIntoView?.({ block: 'nearest' });
  }
  projection.projectVisibleSelectionForUnmounted();
  return true;
}

export function attachUnmountedBoundaryEvents(
  env: UnmountedBoundaryEnv,
  state: UnmountedBoundarySharedState,
  projection: UnmountedBoundaryProjection
): () => void {
  const { ctx, doc, on } = env;
  const { editor, el, normViewRoot } = ctx;

  const clipboard = getSurfaceClipboard(editor);
  const originalWrite = clipboard?.writeSelection;
  const writeSelection: NonNullable<typeof originalWrite> = (data) => {
    const text = projection.filteredCopyText();
    if (text === null) {
      return originalWrite?.(data) ?? { content: [], openEnd: 0, openStart: 0 };
    }
    if (text) data?.setData?.('text/plain', text);
    return null as unknown as ReturnType<NonNullable<typeof originalWrite>>;
  };
  if (clipboard && typeof originalWrite === 'function') {
    clipboard.writeSelection = writeSelection;
  }

  const onTouchEnd = (ev: PointerEvent) => {
    if (ev.pointerType !== 'touch') return;
    state.activeTouch = false;
    state.recentTouchEndUntil = performance.now() + 150;
  };
  on(el, 'pointerdown', (e: PointerEvent) => {
    if (e.pointerType === 'touch') state.activeTouch = true;
    else state.recentTouchEndUntil = 0;
  });
  on(el, 'pointerup', onTouchEnd);
  on(el, 'pointercancel', onTouchEnd);

  const clearMode = () => {
    state.forceViewport = false;
    state.preferPinned = false;
  };
  on(el, 'mousedown', (ev: MouseEvent) => {
    if (
      ev.defaultPrevented ||
      ev.button !== 0 ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    state.shiftPreferredX = null;
    const virtualized = env.isVirtualized();
    const modified = ev.altKey || ev.ctrlKey || ev.metaKey;
    const mkDrag = (anchor: Point) => ({
      anchor,
      lastX: ev.clientX,
      lastY: ev.clientY,
      moved: false,
      shift: ev.shiftKey,
      startX: ev.clientX,
      startY: ev.clientY,
    });
    if (!ev.shiftKey) {
      if (state.projectedSel === 'caret') state.projectedSel = null;
      state.activeNonShift = true;
      clearMode();
      const a =
        virtualized &&
        !modified &&
        resolveCoordsToPoint(env, ev.clientX, ev.clientY);
      state.drag = a ? mkDrag(a) : null;
      return;
    }
    state.drag = null;
    const sel = !modified ? env.readSel() : null;
    const clickedPt = sel && resolveCoordsToPoint(env, ev.clientX, ev.clientY);
    if (
      !sel ||
      !clickedPt ||
      (projection.resolveMountedDOM(sel.anchor) &&
        !(virtualized && projection.hasUnmountedBetween(sel.anchor, clickedPt)))
    ) {
      return;
    }
    consume(ev);
    if (doc.activeElement !== el) el.focus({ preventScroll: true });
    state.drag = mkDrag(sel.anchor);
    if (virtualized) {
      state.forceViewport = false;
      state.preferPinned = blockCount(editor, normViewRoot) < 1000;
      if (state.preferPinned) {
        projection.syncSelectionPins([
          sel.anchor.path[0] ?? 0,
          clickedPt.path[0] ?? 0,
        ]);
      }
    }
    env.select(sel.anchor, clickedPt, 'dom:shift-click');
    projection.projectVisibleSelectionForUnmounted();
  });

  on(el, 'beforeinput', (ev: InputEvent) => {
    if (
      ev.defaultPrevented ||
      ctx.effectiveReadOnlyRef.current ||
      ctx.isComposingRef.current ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    const virtualized = env.isVirtualized();
    if (!state.projectedSel && !virtualized) return;
    const sel = env.readSel();
    if (!sel || projection.fullyMounted(sel, virtualized)) {
      if (state.projectedSel || !sel) {
        state.projectedSel = null;
        projection.clearViewportBackedSelectionState();
      }
      return;
    }
    const kind = INPUT_KIND[ev.inputType];
    if (!kind) return;
    consume(ev);
    applyUnmountedEdit(
      env,
      projection,
      sel,
      kind,
      kind === 'insert' && typeof ev.data === 'string' ? ev.data : ''
    );
  });

  on(el, 'keydown', (ev: KeyboardEvent) => {
    state.recentTouchEndUntil = 0;
    if (
      ev.defaultPrevented ||
      ctx.isComposingRef.current ||
      !isEventOwnedByEditable(el, ev.target)
    ) {
      return;
    }
    const { key } = ev;
    if (key !== 'Shift' && key !== 'ArrowDown' && key !== 'ArrowUp') {
      state.shiftPreferredX = null;
    }
    const sel = env.readSel();
    if (!sel) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) {
      handleBoundaryKeyDown(env, state, projection, ev, sel);
      return;
    }
    const virtualized = env.isVirtualized();
    if (
      virtualized &&
      ev.shiftKey &&
      (key === 'ArrowDown' || key === 'ArrowUp') &&
      handleVirtualizedVerticalShift(
        env,
        state,
        projection,
        ev,
        sel,
        key === 'ArrowDown'
      )
    ) {
      return;
    }
    if (
      state.projectedSel === 'viewport' &&
      !ev.shiftKey &&
      /^Arrow(Left|Right|Up|Down)$/.test(key)
    ) {
      const [startPt, endPt] = orderedSelectionPoints(sel);
      const edgePt = key === 'ArrowLeft' || key === 'ArrowUp' ? startPt : endPt;
      consume(ev);
      clearMode();
      env.select(edgePt, edgePt);
      env.revealBlock(edgePt.path[0] ?? 0);
      projection.projectVisibleSelectionForUnmounted();
      return;
    }
    if (
      !ctx.effectiveReadOnlyRef.current &&
      state.projectedSel === 'viewport' &&
      !projection.fullyMounted(sel, virtualized)
    ) {
      const kind =
        key === 'Backspace' || key === 'Delete'
          ? 'delete'
          : key === 'Enter'
            ? 'break'
            : key?.length === 1
              ? 'insert'
              : null;
      if (kind) {
        consume(ev);
        applyUnmountedEdit(
          env,
          projection,
          sel,
          kind,
          kind === 'insert' ? key : ''
        );
        return;
      }
    }
    handleBoundaryKeyDown(env, state, projection, ev, sel);
  });

  on(el, 'copy', (ev: ClipboardEvent) => {
    if (ev.defaultPrevented) return;
    const text = projection.filteredCopyText();
    if (text === null || !ev.clipboardData) return;
    ev.clipboardData.setData('text/plain', text);
    consume(ev);
  });

  on(doc, 'selectionchange', (rawEv: Event) => {
    if (ctx.getSuppressProjectedSelChange()) {
      rawEv.stopImmediatePropagation();
      return;
    }
    if (state.pendingMat) {
      if (performance.now() <= state.pendingMat.expiresAt) {
        if (projection.resolveMountedDOM(state.pendingMat.focus)) {
          projection.flushMaterialize();
        }
        rawEv.stopImmediatePropagation();
        return;
      }
      state.pendingMat = null;
    }
    if (!state.projectedSel) return;
    const domSel = getDocumentSelection(doc);
    if (projection.shouldGuardProjectedSelection(domSel)) {
      if (
        domSel?.rangeCount &&
        !el.contains(domSel.anchorNode) &&
        !el.contains(domSel.focusNode)
      ) {
        return;
      }
      rawEv.stopImmediatePropagation();
      if (typeof state.projectedSel === 'string') {
        clearRootSelection(el, ctx.setSuppressProjectedSelChange);
      }
      return;
    }
    state.projectedSel = null;
    projection.clearViewportBackedSelectionState();
  });

  let dragScrollRaf: number | null = null;
  const stopDragScroll = () => {
    if (dragScrollRaf !== null) {
      doc.defaultView?.cancelAnimationFrame?.(dragScrollRaf);
      dragScrollRaf = null;
    }
  };
  const clampY = (box: DOMRect, y: number) =>
    Math.max(box.top + 4, Math.min(box.bottom - 4, y));
  const pastDragThreshold = (
    drag: NonNullable<UnmountedBoundarySharedState['drag']>,
    x: number,
    y: number
  ) => drag.moved || Math.hypot(x - drag.startX, y - drag.startY) >= 4;
  const scrollHost = () => {
    const c = ctx.resolvedScrollContainer;
    return c && c.scrollHeight > c.clientHeight ? c : el;
  };
  const dragEdgeDelta = (y: number) => {
    const host = scrollHost();
    const box = host.getBoundingClientRect();
    const edge = Math.min(48, box.height / 2);
    const step = (d: number) =>
      Math.max(8, Math.round((edge - Math.max(0, d)) * 0.75));
    const [top, bottom] = [y - box.top, box.bottom - y];
    const delta =
      edge <= 0
        ? 0
        : top < edge && host.scrollTop > 0
          ? -step(top)
          : bottom < edge &&
              host.scrollTop + host.clientHeight < host.scrollHeight - 1
            ? step(bottom)
            : 0;
    return { box, delta, host };
  };
  const syncDragSelectionAt = (x: number, y: number, ev?: MouseEvent) => {
    if (!state.drag || !pastDragThreshold(state.drag, x, y)) return;
    const { anchor, moved, shift } = state.drag;
    const next = resolveCoordsToPoint(env, x, y);
    if (
      !next ||
      (!shift &&
        !moved &&
        projection.resolveMountedDOM(anchor) &&
        !projection.hasUnmountedBetween(anchor, next))
    ) {
      return;
    }
    state.drag.moved = true;
    state.forceViewport = true;
    state.preferPinned = false;
    if (ev) consume(ev, false);
    env.select(anchor, next, shift ? 'dom:shift-drag' : 'dom:virtual-drag');
    projection.projectVisibleSelectionForUnmounted();
  };
  const stepDragEdgeScroll = () => {
    dragScrollRaf = null;
    if (env.isDisposed() || !state.drag || !env.isVirtualized()) return;
    const { lastX, lastY } = state.drag;
    const { box, delta, host } = dragEdgeDelta(lastY);
    if (!delta) return;
    const before = host.scrollTop;
    host.scrollTop = Math.max(
      0,
      Math.min(host.scrollHeight - host.clientHeight, before + delta)
    );
    if (host.scrollTop !== before) {
      syncDragSelectionAt(lastX, clampY(box, lastY));
      dragScrollRaf =
        doc.defaultView?.requestAnimationFrame?.(stepDragEdgeScroll) ?? null;
    }
  };

  const onScroll = () => {
    if (state.drag && env.isVirtualized()) {
      const box = scrollHost().getBoundingClientRect();
      syncDragSelectionAt(state.drag.lastX, clampY(box, state.drag.lastY));
    }
    if (state.projectedSel || env.isVirtualized()) {
      projection.projectVisibleSelectionForUnmounted();
    }
  };
  for (const target of new Set<EventTarget | null | undefined>([
    el,
    ctx.resolvedScrollContainer,
    doc.defaultView,
  ])) {
    target?.addEventListener('scroll', onScroll, {
      passive: true,
      signal: env.ac.signal,
    });
  }

  on(doc.defaultView, 'mousemove', (ev: MouseEvent) => {
    if (!state.drag) return;
    if (!(ev.buttons & 1)) {
      stopDragScroll();
      state.drag = null;
      return;
    }
    state.drag.lastX = ev.clientX;
    state.drag.lastY = ev.clientY;
    syncDragSelectionAt(ev.clientX, ev.clientY, ev);
    if (
      env.isVirtualized() &&
      dragScrollRaf === null &&
      pastDragThreshold(state.drag, ev.clientX, ev.clientY) &&
      dragEdgeDelta(ev.clientY).delta
    ) {
      dragScrollRaf =
        doc.defaultView?.requestAnimationFrame?.(stepDragEdgeScroll) ?? null;
    }
  });

  on(doc.defaultView, 'mouseup', () => {
    stopDragScroll();
    state.activeNonShift = false;
    state.drag = null;
  });

  return () => {
    stopDragScroll();
    if (clipboard?.writeSelection === writeSelection && originalWrite) {
      clipboard.writeSelection = originalWrite;
    }
  };
}
