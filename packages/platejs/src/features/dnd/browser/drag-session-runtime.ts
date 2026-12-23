import type { NodeKey } from '../../../core';
import {
  AUTOSCROLL_BAND_PX,
  clearDropIndicators,
  DRAG_SESSION_MIME,
  DRAGGING_ATTR,
  getAllMountedViews,
  type MountedViewEntry,
} from '../../../dom/drag-registry';
import { getActiveElement } from '../../../dom/platform';
import {
  getGlobalDragStore,
  getOrCreateDocDragState,
  readActiveDragSession,
  stopDragAutoscroll,
} from './drag-session';

export function escapeAttrValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

export function markDragging(
  draggedElements: readonly HTMLElement[],
  keys: readonly NodeKey[]
): readonly HTMLElement[] {
  const markedDraggingElements: HTMLElement[] = [];
  const seenDragging = new Set<HTMLElement>();
  const addDraggingTarget = (target: HTMLElement | null | undefined) => {
    if (!target || seenDragging.has(target)) return;
    seenDragging.add(target);
    markedDraggingElements.push(target);
  };
  const draggedKeySet = new Set(keys.map(String));
  for (const el of draggedElements) {
    const elKey =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-node-key') ??
      el.getAttribute('data-widget-key');
    const widgetHost = el.hasAttribute('data-widget-key')
      ? el
      : el.closest<HTMLElement>('[data-widget-key]');
    let markedWidgetInner = false;
    if (widgetHost) {
      const widgetKey = widgetHost.getAttribute('data-widget-key');
      const ownsWidget =
        el === widgetHost ||
        (widgetKey !== null &&
          (widgetKey === elKey ||
            (elKey === null && draggedKeySet.has(widgetKey))));
      if (ownsWidget) {
        const portalEl = widgetHost.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (portalEl && (el === widgetHost || portalEl.contains(el))) {
          const primaryInner =
            (widgetKey !== null
              ? portalEl.querySelector<HTMLElement>(
                  `[data-editor-node="element"][data-editor-node-key="${escapeAttrValue(widgetKey)}"], [data-editor-node="element"][data-node-key="${escapeAttrValue(widgetKey)}"]`
                )
              : null) ??
            portalEl.querySelector<HTMLElement>('[data-editor-node="element"]');
          addDraggingTarget(primaryInner ?? widgetHost);
          markedWidgetInner = true;
        }
      }
    }
    if (!markedWidgetInner) {
      addDraggingTarget(el);
    }
  }
  for (const el of markedDraggingElements) {
    el.setAttribute(DRAGGING_ATTR, 'true');
    el.closest<HTMLElement>('[data-editor="true"]')?.setAttribute(
      'data-editor-has-dragging',
      'true'
    );
  }

  return markedDraggingElements;
}

export function cancelDragRest(doc: Document, owner?: object): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  const rest = state?.rest;
  if (!rest || (owner && rest.owner !== owner)) return;
  globalThis.clearTimeout(rest.timer);
  state.rest = null;
}

export function scheduleDragRest(
  doc: Document,
  owner: object,
  key: string | null,
  delayMs: number,
  settle: (key: string) => void
): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state) return;
  const existing = state.rest;
  if (existing?.owner === owner && existing.key === key) return;
  cancelDragRest(doc);
  if (key === null || !state.active || state.active.cancelled) return;
  const timer = globalThis.setTimeout(() => {
    if (state.rest?.timer === timer) state.rest = null;
    if (!state.active || state.active.cancelled) return;
    settle(key);
  }, delayMs);
  state.rest = { key, owner, timer };
}

export function setDragScrollRepaint(
  doc: Document,
  owner: object,
  repaint: () => void
): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (state?.active && !state.active.cancelled) {
    state.repaint = { owner, repaint };
  }
}

export function clearDragScrollRepaint(doc: Document, owner?: object): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state?.repaint) return;
  if (owner && state.repaint.owner !== owner) return;
  state.repaint = null;
}

export function readDragOriginX(doc: Document): number | undefined {
  return getGlobalDragStore().byDoc.get(doc)?.originX;
}

function isScrollableDragContainer(
  doc: Document,
  el: HTMLElement | null | undefined
): boolean {
  if (!el || el === doc.body || el === doc.documentElement) return false;
  const ov = doc.defaultView?.getComputedStyle?.(el)?.overflowY;
  return (
    (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
    el.scrollHeight > el.clientHeight + 1
  );
}

function findActiveDragScrollContainer(
  doc: Document,
  scrollContainer?: HTMLElement | null
): HTMLElement | null {
  if (scrollContainer && isScrollableDragContainer(doc, scrollContainer)) {
    return scrollContainer;
  }
  let cur: HTMLElement | null = scrollContainer ?? null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (isScrollableDragContainer(doc, cur)) return cur;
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

export function stepDragAutoscroll(
  doc: Document,
  clientY: number,
  scrollContainer?: HTMLElement | null
): void {
  const win = doc.defaultView;
  if (!win) return;
  const state = getOrCreateDocDragState(doc);
  const vh = win.innerHeight || 0;
  let velocity = 0;
  let container: HTMLElement | null = null;

  const activeContainer = findActiveDragScrollContainer(doc, scrollContainer);
  if (activeContainer) {
    const bounds = getVisibleDragScrollBounds(doc, activeContainer);
    if (bounds && clientY >= bounds.top && clientY <= bounds.bottom) {
      // Leave space to target the first visible row in a short or clipped scroller.
      const band = Math.min(
        AUTOSCROLL_BAND_PX,
        (bounds.bottom - bounds.top) / 12
      );
      const above = clientY - bounds.top;
      const below = bounds.bottom - clientY;
      const distance = Math.min(above, below);
      if (distance > band) {
        stopDragAutoscroll(doc);
        return;
      }
      velocity =
        (above < below ? -1 : 1) *
        Math.max(4, Math.ceil(((band - distance) / band) * 18));
      container = activeContainer;
    }
  }

  if (velocity === 0 && vh > 0) {
    if (clientY >= 0 && clientY < AUTOSCROLL_BAND_PX) {
      const dist = Math.max(0, clientY);
      velocity = -Math.max(
        4,
        Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
      );
    } else if (clientY > vh - AUTOSCROLL_BAND_PX && clientY <= vh + 24) {
      const dist = Math.max(0, vh - clientY);
      velocity = Math.max(
        4,
        Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
      );
    }
  }

  if (velocity === 0) {
    stopDragAutoscroll(doc);
    return;
  }

  const applyStep = (dy: number, el: HTMLElement | null) => {
    if (el && el.isConnected) {
      el.scrollTop += dy;
    } else {
      win.scrollBy?.(0, dy);
    }
  };

  state.autoscrollVelocity = velocity;
  state.autoscrollContainer = container;
  applyStep(velocity, container);

  if (
    state.autoscrollRaf === null &&
    typeof win.requestAnimationFrame === 'function'
  ) {
    const tick = () => {
      const cur = getGlobalDragStore().byDoc.get(doc);
      if (
        !cur ||
        !cur.active ||
        cur.active.cancelled ||
        cur.autoscrollVelocity === 0
      ) {
        stopDragAutoscroll(doc);
        return;
      }
      applyStep(cur.autoscrollVelocity, cur.autoscrollContainer);
      cur.autoscrollRaf = win.requestAnimationFrame(tick);
    };
    state.autoscrollRaf = win.requestAnimationFrame(tick);
  }
}

export function retainCopyModifierTracker(doc: Document): () => void {
  const trackers = getGlobalDragStore().copyTrackers;
  let tracker = trackers.get(doc);
  if (!tracker) {
    const win = doc.defaultView;
    const nextTracker = {
      alt: false,
      ctrl: false,
      detach: () => {
        doc.removeEventListener('keydown', onKeyDown, true);
        doc.removeEventListener('keyup', onKeyUp, true);
        doc.removeEventListener('pointerdown', onPointerDown, true);
        doc.removeEventListener('pointerup', onPointerUp, true);
        win?.removeEventListener('keydown', onKeyDown, true);
        win?.removeEventListener('keyup', onKeyUp, true);
        win?.removeEventListener('blur', onWindowBlur, true);
      },
      refCount: 0,
    };
    const onPointerDown = () => {
      const docState = getOrCreateDocDragState(doc);
      docState.pointerDownActive = getActiveElement(doc);
      docState.hasPointerDownActive = true;
    };
    const onPointerUp = () => {
      const docState = getGlobalDragStore().byDoc.get(doc);
      if (!docState) return;
      docState.pointerDownActive = null;
      docState.hasPointerDownActive = false;
    };
    const onKeyDown = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Alt' || ke.altKey) nextTracker.alt = true;
      if (ke.key === 'Control' || ke.ctrlKey) nextTracker.ctrl = true;
    };
    const onKeyUp = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Alt' || !ke.altKey) nextTracker.alt = Boolean(ke.altKey);
      if (ke.key === 'Control' || !ke.ctrlKey) {
        nextTracker.ctrl = Boolean(ke.ctrlKey);
      }
    };
    const onWindowBlur = (ev: Event) => {
      if (ev.target === win) {
        nextTracker.alt = false;
        nextTracker.ctrl = false;
        onPointerUp();
      }
    };
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', onKeyUp, true);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('pointerup', onPointerUp, true);
    win?.addEventListener('keydown', onKeyDown, true);
    win?.addEventListener('keyup', onKeyUp, true);
    win?.addEventListener('blur', onWindowBlur, true);
    tracker = nextTracker;
    trackers.set(doc, tracker);
  }
  tracker.refCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = trackers.get(doc);
    if (!cur) return;
    cur.refCount -= 1;
    if (cur.refCount <= 0) {
      cur.detach();
      trackers.delete(doc);
    }
  };
}

export function rectOf(host: HTMLElement | null): DOMRect | null {
  const rect = host?.getBoundingClientRect?.();
  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
}

export function handleBlockDragOver(doc: Document, dragEv: DragEvent): void {
  if (dragEv.clientX === 0 && dragEv.clientY === 0) return;
  const allViews = getAllMountedViews();
  let overView: MountedViewEntry | null = null;
  for (const v of allViews) {
    const r = rectOf(v.editable);
    if (
      r &&
      dragEv.clientX >= r.left &&
      dragEv.clientX <= r.right &&
      dragEv.clientY >= r.top &&
      dragEv.clientY <= r.bottom
    ) {
      overView = v;
      break;
    }
  }
  if (!overView) {
    cancelDragRest(doc);
    clearDragScrollRepaint(doc);
    stopDragAutoscroll(doc);
    clearDropIndicators();
  } else {
    stepDragAutoscroll(doc, dragEv.clientY, overView.scrollContainer);
    if (!overView.isReadOnly()) {
      const types = Array.from(dragEv.dataTransfer?.types ?? []);
      if (
        types.includes(DRAG_SESSION_MIME) ||
        readActiveDragSession(doc)?.kind === 'block'
      ) {
        // native-override: keep active block dragover accepted even over nested widgets and edges
        dragEv.preventDefault();
      }
    }
  }
}
