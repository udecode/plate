import type {
  Descendant,
  Editor,
  NodeKey,
  Point,
  RangeAnchorHandle,
} from '../../../core';
import {
  clearDropIndicators,
  DRAG_INDEX_MIME,
  DRAG_SESSION_MIME,
  DRAGGING_ATTR,
} from '../../../dom/drag-registry';
import { getActiveElement } from '../../../dom/platform';
import {
  clearDOMSelection,
  getSelectionForEditable,
} from '../../../dom/selection-writes';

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
  hasPointerDownActive: boolean;
  lastDragOver: {
    readonly clientX: number;
    readonly clientY: number;
    readonly target: EventTarget | null;
  } | null;
  originX: number | undefined;
  ownerId: string | null;
  pointerDownActive: Element | null;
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

interface CopyModifierTracker {
  alt: boolean;
  ctrl: boolean;
  readonly detach: () => void;
  refCount: number;
}

interface GlobalDragStore {
  activeGlobal: ActiveDragSession | null;
  readonly byDoc: WeakMap<Document, DocumentDragState>;
  readonly copyTrackers: WeakMap<Document, CopyModifierTracker>;
}

export function getGlobalDragStore(): GlobalDragStore {
  const g = globalThis as Record<symbol, unknown>;
  let store = g[DRAG_SESSION_SYMBOL] as GlobalDragStore | undefined;
  if (!store) {
    store = {
      activeGlobal: null,
      byDoc: new WeakMap<Document, DocumentDragState>(),
      copyTrackers: new WeakMap<Document, CopyModifierTracker>(),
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
      hasPointerDownActive: false,
      lastDragOver: null,
      originX: undefined,
      ownerId: null,
      pointerDownActive: null,
      repaint: null,
      rest: null,
    };
    store.byDoc.set(doc, state);
  }
  return state;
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

function clearDocRest(doc: Document): void {
  const state = getGlobalDragStore().byDoc.get(doc);
  if (state?.rest) {
    globalThis.clearTimeout(state.rest.timer);
    state.rest = null;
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
    clearDocRest(doc);
    if (state) state.repaint = null;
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

export function isCopyModifierActive(
  doc: Document,
  event: { readonly altKey?: boolean; readonly ctrlKey?: boolean }
): boolean {
  const tracker = getGlobalDragStore().copyTrackers.get(doc);
  return isAppleDoc(doc)
    ? Boolean(event.altKey || tracker?.alt)
    : Boolean(event.ctrlKey || tracker?.ctrl);
}

type DragSource =
  | { readonly kind: 'text'; readonly draggedElements?: never }
  | {
      readonly kind: 'block' | 'inline-void';
      readonly draggedElements: readonly HTMLElement[];
      readonly markDragging: typeof import('./drag-session-runtime').markDragging;
    };

export function beginDragSession(
  params: DragSource & {
    readonly copyOnly?: boolean;
    readonly dataTransfer: DataTransfer | null | undefined;
    readonly document: Document;
    readonly fragment?: string | null;
    readonly html?: string;
    readonly nodeKeys?: readonly NodeKey[];
    readonly onBlockDragOver?: (doc: Document, event: DragEvent) => void;
    readonly originX?: number;
    readonly plainText?: string;
    readonly slicePayload?: DragSlicePayload | null;
    readonly sourceBlockIndex?: number;
    readonly sourceEditable: HTMLElement;
    readonly sourceEditor: Editor;
    readonly sourceRoot: string | undefined;
    readonly textAnchor?: RangeAnchorHandle | null;
    readonly textRange?: { readonly from: Point; readonly to: Point };
  }
): ActiveDragSession | null {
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
  const markedDraggingElements =
    params.kind === 'text'
      ? []
      : params.markDragging(draggedElements, params.nodeKeys ?? []);

  const curSession = params.sourceEditor.getSession();
  const state = getOrCreateDocDragState(doc);
  const store = getGlobalDragStore();
  const preDragActive = state.hasPointerDownActive
    ? state.pointerDownActive
    : getActiveElement(doc);
  state.pointerDownActive = null;
  state.hasPointerDownActive = false;

  let blurredSource: HTMLElement | null = null;
  if (params.kind === 'block') {
    const active = getActiveElement(doc);
    if (
      active &&
      (active === params.sourceEditable ||
        params.sourceEditable.contains(active))
    ) {
      clearDOMSelection(getSelectionForEditable(params.sourceEditable));
      (active as HTMLElement).blur?.();
    }
    if (
      preDragActive &&
      (preDragActive === params.sourceEditable ||
        params.sourceEditable.contains(preDragActive))
    ) {
      blurredSource =
        preDragActive === params.sourceEditable ||
        !preDragActive.closest?.('button,[data-editor-drag-handle]')
          ? (preDragActive as HTMLElement)
          : params.sourceEditable;
    }
  }
  let released = false;

  const endIfCurrent = () => {
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      endActiveDragSession(doc);
    }
  };
  const onDragEnd = () => {
    const cur = store.byDoc.get(doc)?.active ?? store.activeGlobal;
    if (cur?.id === id) {
      if (!cur.consumed) cur.cancelled = true;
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
    if (params.kind === 'block') {
      params.onBlockDragOver?.(doc, dragEv);
    }
  };
  const onScrollRepaint = () => {
    const curState = store.byDoc.get(doc);
    if (curState?.ownerId === id) {
      curState.repaint?.repaint();
    }
  };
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

  const listeners: ReadonlyArray<readonly [string, EventListener]> = [
    ['dragend', onDragEnd],
    ['keydown', onKeyDownEscape],
    ['dragover', onTrackDragOver],
    ['scroll', onScrollRepaint],
    ['pointerdown', endIfCurrent],
    ['pointerup', onPointerUpEnd],
    ['pointermove', onPointerMoveEnd],
  ];
  for (const [type, handler] of listeners) {
    doc.addEventListener(
      type,
      handler,
      type === 'scroll' ? { capture: true, passive: true } : true
    );
  }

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
      for (const [type, handler] of listeners) {
        doc.removeEventListener(type, handler, true);
      }
      if (state.ownerId === id) {
        state.repaint = null;
        state.originX = undefined;
        state.lastDragOver = null;
        state.ownerId = null;
        clearDocRest(doc);
      }
      for (const el of markedDraggingElements) {
        el.removeAttribute(DRAGGING_ATTR);
        el.closest<HTMLElement>('[data-editor="true"]')?.removeAttribute(
          'data-editor-has-dragging'
        );
      }
      params.textAnchor?.destroy();
      clearDropIndicators();
      stopDragAutoscroll(doc);
      if (session.cancelled && blurredSource?.isConnected) {
        const cur = getActiveElement(doc);
        if (
          !cur ||
          cur === doc.body ||
          cur === doc.documentElement ||
          cur.closest?.('[data-editor-drag-handle]')
        ) {
          blurredSource.focus({ preventScroll: true });
        }
      }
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

  clearDocRest(doc);
  state.active = session;
  state.ownerId = id;
  state.originX = params.originX;
  state.lastDragOver = null;
  state.repaint = null;
  store.activeGlobal = session;
  return session;
}
