import type {
  Descendant,
  Editor,
  NodeKey,
  Point,
  RangeAnchorHandle,
} from '../core';
import {
  AUTOSCROLL_BAND_PX,
  clearDropIndicators,
  DRAG_INDEX_MIME,
  DRAG_SESSION_MIME,
  DRAGGING_ATTR,
  getAllMountedViews,
  type MountedViewEntry,
} from './drag-registry';

const DRAG_SESSION_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.dragSessionState');

export interface DragSlicePayload {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

export interface ActiveDragSession {
  cancelled: boolean;
  consumed: boolean;
  readonly copyOnly: boolean;
  readonly document: Document;
  readonly draggedElements: readonly HTMLElement[];
  readonly fragment: string | null;
  readonly html: string;
  readonly id: string;
  readonly kind: 'block' | 'inline-void' | 'text';
  lastDragOver: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target: EventTarget | null;
  } | null;
  readonly nodeKeys: readonly NodeKey[];
  readonly plainText: string;
  readonly release: () => void;
  readonly slicePayload: DragSlicePayload | null;
  readonly sourceBlockIndex?: number;
  readonly sourceEditable: HTMLElement;
  readonly sourceEditor: Editor;
  readonly sourceEpoch: number;
  readonly sourceRoot: string | undefined;
  readonly sourceSession: object;
  readonly textAnchor?: RangeAnchorHandle | null;
  readonly textRange?: { readonly from: Point; readonly to: Point };
}

export interface DocumentDragState {
  active: ActiveDragSession | null;
  autoscrollContainer: HTMLElement | null;
  autoscrollRaf: number | null;
  autoscrollVelocity: number;
  lastDragOver: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target: EventTarget | null;
  } | null;
  originX: number | undefined;
  ownerId: string | null;
  repaint: {
    readonly owner: object;
    readonly repaint: () => void;
  } | null;
  rest: {
    readonly key: string;
    readonly owner: object;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null;
}

interface GlobalDragStore {
  activeGlobal: ActiveDragSession | null;
  readonly byDoc: WeakMap<Document, DocumentDragState>;
}

export function getGlobalDragStore(): GlobalDragStore {
  const g = globalThis as Record<symbol, unknown>;
  let store = g[DRAG_SESSION_SYMBOL] as GlobalDragStore | undefined;
  if (!store) {
    store = {
      activeGlobal: null,
      byDoc: new WeakMap<Document, DocumentDragState>(),
    };
    g[DRAG_SESSION_SYMBOL] = store;
  }
  return store;
}

export function getOrCreateDocDragState(doc: Document): DocumentDragState {
  const store = getGlobalDragStore();
  let state = store.byDoc.get(doc);
  if (!state) {
    state = {
      active: null,
      autoscrollContainer: null,
      autoscrollRaf: null,
      autoscrollVelocity: 0,
      lastDragOver: null,
      originX: undefined,
      ownerId: null,
      repaint: null,
      rest: null,
    };
    store.byDoc.set(doc, state);
  }
  return state;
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

export function stopDragAutoscroll(doc: Document): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (!state) return;
  if (state.autoscrollRaf !== null) {
    doc.defaultView?.cancelAnimationFrame?.(state.autoscrollRaf);
    state.autoscrollRaf = null;
  }
  state.autoscrollVelocity = 0;
  state.autoscrollContainer = null;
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
    if (bounds) {
      if (clientY >= bounds.top && clientY <= bounds.top + AUTOSCROLL_BAND_PX) {
        const dist = Math.max(0, clientY - bounds.top);
        velocity = -Math.max(
          4,
          Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
        );
        container = activeContainer;
      } else if (
        clientY <= bounds.bottom &&
        clientY >= bounds.bottom - AUTOSCROLL_BAND_PX
      ) {
        const dist = Math.max(0, bounds.bottom - clientY);
        velocity = Math.max(
          4,
          Math.ceil(((AUTOSCROLL_BAND_PX - dist) / AUTOSCROLL_BAND_PX) * 18)
        );
        container = activeContainer;
      }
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

export function endActiveDragSession(doc?: Document): void {
  const store = getGlobalDragStore();
  const state = doc ? store.byDoc.get(doc) : undefined;
  const session = state?.active ?? store.activeGlobal;
  if (session) {
    if (state && state.active === session) state.active = null;
    if (store.activeGlobal === session) store.activeGlobal = null;
    stopDragAutoscroll(session.document);
    session.release();
  } else if (doc) {
    cancelDragRest(doc);
    clearDragScrollRepaint(doc);
    stopDragAutoscroll(doc);
    clearDropIndicators();
  }
}

export function readActiveDragSession(doc: Document): ActiveDragSession | null {
  const store = getGlobalDragStore();
  const state = store.byDoc.get(doc);
  const session = state?.active ?? store.activeGlobal;
  if (!session || session.cancelled) return null;
  return session;
}

export function recordDragOverCoordinates(
  doc: Document,
  event: Pick<DragEvent, 'clientX' | 'clientY' | 'target'>
): void {
  if (event.clientX === 0 && event.clientY === 0) return;
  const state = getOrCreateDocDragState(doc);
  const pt = {
    clientX: event.clientX,
    clientY: event.clientY,
    target: event.target,
  };
  state.lastDragOver = pt;
  if (state.active) {
    state.active.lastDragOver = pt;
  }
}

export function resolveDropCoordinates(
  doc: Document,
  editable: HTMLElement,
  input: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target?: EventTarget | null;
  }
): {
  readonly clientX: number;
  readonly clientY: number;
  readonly target?: EventTarget | null;
} {
  if (input.clientX !== 0 || input.clientY !== 0) return input;
  const state = getGlobalDragStore().byDoc.get(doc);
  const last = state?.active?.lastDragOver ?? state?.lastDragOver ?? null;
  if (!last) return input;
  const targetInRoot = Boolean(
    last.target &&
    typeof last.target === 'object' &&
    'nodeType' in last.target &&
    editable.contains(last.target as Node)
  );
  const rect = editable.getBoundingClientRect?.();
  const pointInRoot = Boolean(
    rect &&
    (rect.width > 0 || rect.height > 0) &&
    last.clientX >= rect.left &&
    last.clientX <= rect.right &&
    last.clientY >= rect.top &&
    last.clientY <= rect.bottom
  );
  if (!targetInRoot && !pointInRoot) return input;
  return {
    clientX: last.clientX,
    clientY: last.clientY,
    target: targetInRoot ? last.target : input.target,
  };
}

function isStrippedNativeTransfer(
  types: readonly string[],
  dataTransfer: DataTransfer,
  session: ActiveDragSession
): boolean {
  const hasPlain = types.includes('text/plain');
  const hasHtml = types.includes('text/html');
  if (!hasPlain && !hasHtml) return false;
  for (const t of types) {
    if (t !== 'text/plain' && t !== 'Files' && t !== 'text/html') {
      return false;
    }
  }
  if (types.includes('Files')) {
    if (dataTransfer.files && dataTransfer.files.length > 0) return false;
    if (dataTransfer.items) {
      for (const item of Array.from(dataTransfer.items)) {
        if (
          item.kind === 'file' &&
          item.type !== 'text/plain' &&
          item.type !== 'text/html'
        ) {
          return false;
        }
      }
    }
  }
  let plain = '';
  let html = '';
  try {
    plain = hasPlain ? dataTransfer.getData('text/plain') : '';
    html = hasHtml ? dataTransfer.getData('text/html') : '';
  } catch {
    return true;
  }
  if (!plain && !html) return true;
  if (html && session.fragment && html.includes(session.fragment)) return true;
  if (html && session.html && html === session.html) return true;
  if (plain && session.plainText && plain === session.plainText) return true;
  return false;
}

export function readMatchingDragSession(
  doc: Document,
  dataTransfer: DataTransfer | null | undefined
): ActiveDragSession | null {
  const session = readActiveDragSession(doc);
  if (!session || !dataTransfer) return null;
  let token = '';
  try {
    token = dataTransfer.getData(DRAG_SESSION_MIME) ?? '';
  } catch {
    token = '';
  }
  if (token) {
    if (token === session.id) return session;
    if (session.kind === 'block' && session.sourceBlockIndex !== undefined) {
      let idxToken = '';
      try {
        idxToken = dataTransfer.getData(DRAG_INDEX_MIME) ?? '';
      } catch {
        idxToken = '';
      }
      if (idxToken === String(session.sourceBlockIndex)) {
        return session;
      }
    }
    return null;
  }
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes(DRAG_SESSION_MIME)) {
    return session;
  }
  if (types.length === 0) return null;
  if (isStrippedNativeTransfer(types, dataTransfer, session)) {
    return session;
  }
  return null;
}

function isAppleDoc(doc: Document): boolean {
  const nav = doc.defaultView?.navigator;
  if (!nav) return false;
  return (
    /Mac|iPad|iPhone|iPod/.test(nav.platform ?? '') ||
    (nav.userAgent ?? '').includes('Mac OS X')
  );
}

interface CopyModifierTracker {
  alt: boolean;
  ctrl: boolean;
  refCount: number;
  readonly detach: () => void;
}

const COPY_MODIFIER_TRACKERS = new WeakMap<Document, CopyModifierTracker>();

export function retainCopyModifierTracker(doc: Document): () => void {
  let tracker = COPY_MODIFIER_TRACKERS.get(doc);
  if (!tracker) {
    const win = doc.defaultView;
    const nextTracker = {
      alt: false,
      ctrl: false,
      detach: () => {
        doc.removeEventListener('keydown', onKeyDown, true);
        doc.removeEventListener('keyup', onKeyUp, true);
        win?.removeEventListener('keydown', onKeyDown, true);
        win?.removeEventListener('keyup', onKeyUp, true);
        win?.removeEventListener('blur', onWindowBlur, true);
      },
      refCount: 0,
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
      }
    };
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', onKeyUp, true);
    win?.addEventListener('keydown', onKeyDown, true);
    win?.addEventListener('keyup', onKeyUp, true);
    win?.addEventListener('blur', onWindowBlur, true);
    tracker = nextTracker;
    COPY_MODIFIER_TRACKERS.set(doc, tracker);
  }
  tracker.refCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = COPY_MODIFIER_TRACKERS.get(doc);
    if (!cur) return;
    cur.refCount -= 1;
    if (cur.refCount <= 0) {
      cur.detach();
      COPY_MODIFIER_TRACKERS.delete(doc);
    }
  };
}

export function isCopyModifierActive(
  doc: Document,
  event: { readonly altKey?: boolean; readonly ctrlKey?: boolean }
): boolean {
  const tracker = COPY_MODIFIER_TRACKERS.get(doc);
  return isAppleDoc(doc)
    ? Boolean(event.altKey || tracker?.alt)
    : Boolean(event.ctrlKey || tracker?.ctrl);
}

function escapeAttrValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function rectOf(host: HTMLElement | null): DOMRect | null {
  const rect = host?.getBoundingClientRect?.();
  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
}

export function beginDragSession(params: {
  readonly copyOnly?: boolean;
  readonly dataTransfer: DataTransfer | null | undefined;
  readonly document: Document;
  readonly draggedElements?: readonly HTMLElement[];
  readonly fragment?: string | null;
  readonly html?: string;
  readonly kind: 'block' | 'inline-void' | 'text';
  readonly nodeKeys?: readonly NodeKey[];
  readonly originX?: number;
  readonly plainText?: string;
  readonly slicePayload?: DragSlicePayload | null;
  readonly sourceBlockIndex?: number;
  readonly sourceEditable: HTMLElement;
  readonly sourceEditor: Editor;
  readonly sourceRoot: string | undefined;
  readonly textAnchor?: RangeAnchorHandle | null;
  readonly textRange?: { readonly from: Point; readonly to: Point };
}): ActiveDragSession | null {
  const { document: doc, dataTransfer } = params;
  endActiveDragSession(doc);

  const id = `drag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  if (dataTransfer) {
    try {
      dataTransfer.setData(DRAG_SESSION_MIME, id);
    } catch {
      params.textAnchor?.destroy();
      return null;
    }
  }

  const draggedElements = params.draggedElements ?? [];
  const markedDraggingElements: HTMLElement[] = [];
  const seenDragging = new Set<HTMLElement>();
  const addDraggingTarget = (target: HTMLElement | null | undefined) => {
    if (!target || seenDragging.has(target)) return;
    seenDragging.add(target);
    markedDraggingElements.push(target);
  };
  const draggedKeySet = new Set((params.nodeKeys ?? []).map(String));
  for (const el of draggedElements) {
    addDraggingTarget(el);
    const elKey =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-node-key') ??
      el.getAttribute('data-widget-key');
    const widgetHost = el.hasAttribute('data-widget-key')
      ? el
      : el.closest<HTMLElement>('[data-widget-key]');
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
          addDraggingTarget(widgetHost);
          const primaryInner =
            (widgetKey !== null
              ? portalEl.querySelector<HTMLElement>(
                  `[data-editor-node="element"][data-editor-node-key="${escapeAttrValue(widgetKey)}"], [data-editor-node="element"][data-node-key="${escapeAttrValue(widgetKey)}"]`
                )
              : null) ??
            portalEl.querySelector<HTMLElement>('[data-editor-node="element"]');
          addDraggingTarget(primaryInner);
        }
      }
    }
  }
  for (const el of markedDraggingElements) {
    el.setAttribute(DRAGGING_ATTR, 'true');
  }

  const curSession = params.sourceEditor.getSession();
  const state = getOrCreateDocDragState(doc);
  const store = getGlobalDragStore();
  let released = false;

  const endIfCurrent = () => {
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      endActiveDragSession(doc);
    }
  };
  const onKeyDownEscape = (ev: Event) => {
    if ((ev as KeyboardEvent).key !== 'Escape') return;
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      cur.cancelled = true;
      endActiveDragSession(doc);
    }
  };
  const onTrackDragOver = (ev: Event) => {
    const dragEv = ev as DragEvent;
    recordDragOverCoordinates(doc, dragEv);
    if (
      params.kind === 'block' &&
      (dragEv.clientX !== 0 || dragEv.clientY !== 0)
    ) {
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
  };
  const onScrollRepaint = () => {
    const curState = store.byDoc.get(doc);
    if (curState?.ownerId === id) {
      curState.repaint?.repaint();
    }
  };
  const onPointerDownEnd = () => endIfCurrent();
  const onPointerUpEnd = (ev: Event) => {
    if ((ev as PointerEvent).pointerType !== 'touch') {
      endIfCurrent();
    }
  };
  const onPointerMoveEnd = (ev: Event) => {
    const pe = ev as PointerEvent;
    if (pe.pointerType !== 'touch' && pe.buttons === 0) {
      endIfCurrent();
    }
  };

  doc.addEventListener('dragend', endIfCurrent, true);
  doc.addEventListener('keydown', onKeyDownEscape, true);
  doc.addEventListener('dragover', onTrackDragOver, true);
  doc.addEventListener('scroll', onScrollRepaint, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('pointerdown', onPointerDownEnd, true);
  doc.addEventListener('pointerup', onPointerUpEnd, true);
  doc.addEventListener('pointermove', onPointerMoveEnd, true);

  const session: ActiveDragSession = {
    cancelled: false,
    consumed: false,
    copyOnly: params.copyOnly === true,
    document: doc,
    draggedElements,
    fragment: params.fragment ?? null,
    html: params.html ?? '',
    id,
    kind: params.kind,
    lastDragOver: null,
    nodeKeys: params.nodeKeys ?? [],
    plainText: params.plainText ?? '',
    release: () => {
      if (released) return;
      released = true;
      doc.removeEventListener('dragend', endIfCurrent, true);
      doc.removeEventListener('keydown', onKeyDownEscape, true);
      doc.removeEventListener('dragover', onTrackDragOver, true);
      doc.removeEventListener('scroll', onScrollRepaint, true);
      doc.removeEventListener('pointerdown', onPointerDownEnd, true);
      doc.removeEventListener('pointerup', onPointerUpEnd, true);
      doc.removeEventListener('pointermove', onPointerMoveEnd, true);
      if (state.ownerId === id) {
        state.repaint = null;
        state.originX = undefined;
        state.lastDragOver = null;
        state.ownerId = null;
        cancelDragRest(doc);
      }
      for (const el of markedDraggingElements) {
        el.removeAttribute(DRAGGING_ATTR);
      }
      params.textAnchor?.destroy();
      clearDropIndicators();
      stopDragAutoscroll(doc);
    },
    slicePayload: params.slicePayload ?? null,
    sourceBlockIndex:
      typeof params.sourceBlockIndex === 'number'
        ? params.sourceBlockIndex
        : undefined,
    sourceEditable: params.sourceEditable,
    sourceEditor: params.sourceEditor,
    sourceEpoch: curSession.epoch,
    sourceRoot: params.sourceRoot,
    sourceSession: curSession,
    textAnchor: params.textAnchor ?? null,
    textRange: params.textRange,
  };

  cancelDragRest(doc);
  state.active = session;
  state.ownerId = id;
  state.originX = params.originX;
  state.lastDragOver = null;
  state.repaint = null;
  store.activeGlobal = session;
  return session;
}
