import React, {
  createElement,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import {
  blockAt as plateBlockAt,
  type Editor,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  selectionGet,
} from '../../../core';
import type { MountedEditorHandle } from '../../../dom';
import {
  createViewportRect,
  cutViewportRect,
  readOverlayClipRect,
  toViewportRect,
  type ViewportRect,
} from '../../../dom/clip-rect';
import {
  isCollapsedSelection,
  orderedSelectionPoints,
} from '../../../dom/input-helpers';
import { toDOMPoint } from '../../../dom/reconciler';
import type { MountedBlockSlotView } from '../../../dom/types';
import {
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR,
  type InactiveSelectionCoordinator,
  type InactiveSelectionStore,
  keepsSelectionVisibleTarget,
  MOUNTED_HANDLE_BY_EDITABLE,
  normalizeRoot,
  type StructuralDecorationSource,
} from '../../../react/plate-view-lazy-shared';
import { ManagedSlotHost } from '../../../react/view-features';

export function sliceLeafRange(
  path: Path,
  len: number,
  start: Point,
  end: Point
): readonly [number, number] | null {
  if (pathCompare(path, start.path) < 0 || pathCompare(path, end.path) > 0) {
    return null;
  }
  const from = pathEquals(path, start.path) ? Math.min(start.offset, len) : 0;
  const to = pathEquals(path, end.path) ? Math.min(end.offset, len) : len;
  return to > from ? [from, to] : null;
}

export function resolvePointDOM(
  editable: HTMLElement,
  editor: Editor,
  normRoot: string | undefined,
  pt: Point,
  handle?: MountedEditorHandle | null
): readonly [Node, number] | null {
  const h = handle ?? MOUNTED_HANDLE_BY_EDITABLE.get(editable);
  const slotView = {
    getBlockElement: (idx: number) =>
      h
        ? h.getBlockElement(idx)
        : ((editable.children[idx] as HTMLElement | undefined) ?? null),
  } as unknown as MountedBlockSlotView;
  const dom = toDOMPoint(slotView, pt, null, (i) =>
    plateBlockAt(editor, i, normRoot)
  );
  return dom?.[0]?.isConnected && editable.contains(dom[0]) ? dom : null;
}

export function getInactiveSelectionCoordinator(
  doc: Document
): InactiveSelectionCoordinator {
  const existing = DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.get(doc);
  if (existing) return existing;

  let activeStore: InactiveSelectionStore | null = null;
  let pendingStore: InactiveSelectionStore | null = null;
  let lastStore: InactiveSelectionStore | null = null;
  let focusOutVer = 0;
  let pressingMarked = false;
  let pressingEditable: Element | null = null;
  let deferTimer: ReturnType<typeof setTimeout> | null = null;
  let registrations = 0;
  let ac: AbortController | null = null;

  const isTransient = (t: EventTarget | null) =>
    t === null || t === doc.body || t === doc.documentElement;
  const keepsAfterBlur = (t: EventTarget | null) =>
    keepsSelectionVisibleTarget(t) || (isTransient(t) && pressingMarked);
  const cancelDeferClear = () => {
    if (deferTimer !== null) {
      clearTimeout(deferTimer);
      deferTimer = null;
    }
    pressingEditable = null;
  };
  const transition = (
    nextActive: InactiveSelectionStore | null,
    nextPending: InactiveSelectionStore | null,
    nextLast: InactiveSelectionStore | null
  ) => {
    focusOutVer += 1;
    const prev = activeStore;
    activeStore = nextActive;
    pendingStore = nextPending;
    lastStore = nextLast;
    if (prev && prev !== nextActive) prev.setVisible(false);
    if (nextActive) nextActive.setVisible(true);
    else if (nextPending && nextPending !== prev) nextPending.setVisible(false);
  };
  const clear = () => transition(null, null, null);
  const activate = (s: InactiveSelectionStore) => transition(s, null, s);
  const defer = (s: InactiveSelectionStore) => transition(null, s, s);
  const flushDeferClear = () => {
    const was = pressingEditable !== null;
    cancelDeferClear();
    if (was && !pressingMarked) clear();
  };

  const onFocusIn = (ev: FocusEvent) => {
    const path = ev.composedPath();
    if (!path.some(keepsSelectionVisibleTarget)) {
      if (pressingEditable && path.includes(pressingEditable)) return;
      cancelDeferClear();
      const store = activeStore ?? pendingStore;
      if (
        store &&
        (pressingMarked ||
          ev.target === doc.body ||
          ev.target === doc.documentElement)
      ) {
        defer(store);
      } else {
        clear();
      }
      return;
    }
    if (pendingStore) activate(pendingStore);
    else if (activeStore) activate(activeStore);
    else if (lastStore?.hasSelection()) activate(lastStore);
    else focusOutVer += 1;
  };

  const onFocusOut = (ev: FocusEvent) => {
    if (keepsAfterBlur(ev.relatedTarget) || pressingEditable || !activeStore) {
      return;
    }
    const store = activeStore;
    if (!isTransient(ev.relatedTarget)) {
      defer(store);
      return;
    }
    const el = ev.target instanceof HTMLElement ? ev.target : null;
    const hidden = Boolean(
      el &&
      (!el.isConnected ||
        doc.defaultView?.getComputedStyle?.(el)?.visibility === 'hidden')
    );
    focusOutVer += 1;
    const ver = focusOutVer;
    const check = (retry: boolean) => {
      if (focusOutVer !== ver) return;
      const active = doc.activeElement;
      if (keepsSelectionVisibleTarget(active)) return;
      if (retry && isTransient(active)) {
        const win = doc.defaultView;
        if (win?.requestAnimationFrame) {
          win.requestAnimationFrame(() => check(false));
        } else {
          setTimeout(() => check(false), 0);
        }
        return;
      }
      if (activeStore === store) defer(store);
    };
    queueMicrotask(() => check(!hidden));
  };

  const onPointerDown = (ev: PointerEvent) => {
    pressingMarked = false;
    if (!ev.isPrimary || ev.button !== 0) return;
    const path = ev.composedPath();
    if (path.some(keepsSelectionVisibleTarget)) {
      pressingMarked = true;
      return;
    }
    const editable = path.find(
      (t): t is Element =>
        t instanceof Node &&
        t.nodeType === 1 &&
        (t as Element).hasAttribute('contenteditable')
    );
    if (
      editable?.getAttribute('contenteditable') === 'false' &&
      !editable.hasAttribute('data-editor')
    ) {
      return;
    }
    if (editable && editable.getAttribute('contenteditable') !== 'false') {
      cancelDeferClear();
      pressingEditable = editable;
      deferTimer = setTimeout(flushDeferClear, 0);
      return;
    }
    cancelDeferClear();
    clear();
  };

  const onPointerEnd = () => {
    pressingMarked = false;
    if (pressingEditable) flushDeferClear();
  };

  const coordinator: InactiveSelectionCoordinator = {
    register(store) {
      if (registrations === 0) {
        ac = new AbortController();
        const cap = { capture: true, signal: ac.signal };
        for (const [t, fn] of [
          ['pointerdown', onPointerDown],
          ['pointerup', onPointerEnd],
          ['pointercancel', onPointerEnd],
          ['focusin', onFocusIn],
          ['focusout', onFocusOut],
        ] as const) {
          doc.addEventListener(t, fn as EventListener, cap);
        }
        doc.defaultView?.addEventListener(
          'blur',
          () => {
            cancelDeferClear();
            clear();
          },
          { signal: ac.signal }
        );
      }
      registrations += 1;
      let alive = true;
      return () => {
        if (!alive) return;
        alive = false;
        registrations -= 1;
        if (lastStore === store) lastStore = null;
        if (activeStore === store || pendingStore === store) clear();
        if (registrations === 0) {
          cancelDeferClear();
          ac?.abort();
          ac = null;
          DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.delete(doc);
        }
      };
    },
    resolveBlur(store, relatedTarget) {
      if (keepsAfterBlur(relatedTarget)) {
        if (!activeStore || activeStore === store) activate(store);
        return;
      }
      if (!pressingEditable) defer(store);
    },
    setVisible(store, visible) {
      if (visible) {
        activate(store);
        return;
      }
      if (pressingEditable) return;
      if (pressingMarked) {
        if (activeStore === store) defer(store);
        return;
      }
      if (activeStore === store) {
        focusOutVer += 1;
        activeStore = null;
      }
      if (pendingStore === store) pendingStore = null;
      store.setVisible(false);
    },
  };
  DOCUMENT_TO_INACTIVE_SEL_COORDINATOR.set(doc, coordinator);
  return coordinator;
}

export function InactiveSelectionOverlay({
  editable,
  editor,
  root,
}: {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly root: string | undefined;
}): React.ReactElement | null {
  const portalHost = useMemo(
    () => new ManagedSlotHost(editable, true),
    [editable]
  );
  const [state, setState] = useState<{
    readonly clipRect: ViewportRect;
    readonly rect: ViewportRect;
  } | null>(null);

  useLayoutEffect(() => {
    const normRoot = normalizeRoot(root);
    const measure = () => {
      const sel = editable.isConnected ? selectionGet(editor) : null;
      const clipRect =
        sel?.kind === 'text' &&
        normalizeRoot(sel.root) === normRoot &&
        isCollapsedSelection(sel) &&
        readOverlayClipRect(editable);
      const aDom =
        clipRect && resolvePointDOM(editable, editor, normRoot, sel.anchor);
      if (!clipRect || !aDom) {
        setState(null);
        return;
      }
      const range = editable.ownerDocument.createRange();
      try {
        range.setStart(aDom[0], aDom[1]);
        range.setEnd(aDom[0], aDom[1]);
      } catch {
        setState(null);
        return;
      }
      const raw =
        Array.from(range.getClientRects()).find(
          (r) => r.height > 0 || r.width > 0
        ) ?? range.getBoundingClientRect();
      let box: ViewportRect | null = null;
      if (raw && (raw.height > 0 || raw.width > 0)) {
        box = toViewportRect(raw);
      } else {
        const hostEl =
          aDom[0].nodeType === 1
            ? (aDom[0] as HTMLElement)
            : aDom[0].parentElement;
        const hr = hostEl?.getBoundingClientRect();
        if (hr && hr.height > 0) {
          box = createViewportRect(hr.left, hr.top, hr.left, hr.bottom);
        }
      }
      setState(
        box && cutViewportRect(box, clipRect) ? { clipRect, rect: box } : null
      );
    };
    return portalHost.mount(measure, (refresh) => editor.subscribe(refresh));
  }, [editable, editor, portalHost, root]);

  if (!state) return null;
  const { clipRect, rect } = state;
  return createPortal(
    createElement('span', {
      'aria-hidden': 'true',
      contentEditable: false,
      'data-editor-inactive-selection-caret': '',
      'data-editor-root-chrome-ignore': 'true',
      style: {
        clipPath: `inset(${clipRect.top - rect.top}px calc(100% - ${clipRect.right - rect.left}px) calc(100% - ${clipRect.bottom - rect.top}px) ${clipRect.left - rect.left}px)`,
        height: Math.max(rect.height, 1),
        left: rect.left,
        pointerEvents: 'none',
        position: 'fixed',
        top: rect.top,
      },
    }),
    portalHost.element,
    'inactive-selection-caret'
  );
}

export function createInactiveSelectionDecorationSource(
  editor: Editor,
  root: string | undefined
): StructuralDecorationSource {
  const normRoot = normalizeRoot(root);
  return {
    id: '__editor_inactive_selection__',
    observe: ({ refresh }) =>
      editor.subscribe((c) => {
        if (c.selectionChanged || c.docChanged) refresh();
      }),
    read: ({ entry: [node, path] }) => {
      if (!isTextNode(node)) return [];
      const sel = selectionGet(editor);
      if (
        sel?.kind !== 'text' ||
        normalizeRoot(sel.root) !== normRoot ||
        isCollapsedSelection(sel)
      ) {
        return [];
      }
      const [start, end] = orderedSelectionPoints(sel);
      const sliced = sliceLeafRange(path, node.text.length, start, end);
      return sliced
        ? [
            {
              attributes: { 'data-editor-inactive-selection': '' },
              key: `__editor_inactive_selection__:${path.join(',')}`,
              range: {
                anchor: { offset: sliced[0], path },
                focus: { offset: sliced[1], path },
              },
            },
          ]
        : [];
    },
  };
}
