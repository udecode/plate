'use client';

import {
  blockOf,
  elementOf,
  type ElementNode,
  ends,
  hasPlugin,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  selectionOf,
} from 'platejs';
import { getAIOwnerEditor } from 'platejs/ai/react';
import { getEditableElement, resolveDOMNode } from 'platejs/dom';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import { TablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';

import {
  softKeyboardUp,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const toAnchorElement = (dom: HTMLElement | null | undefined) =>
  dom?.closest<HTMLElement>('[data-editor-ai-preview-wrapper]') ?? dom ?? null;

export const resolveAnchorElement = (
  editor: Editor,
  _anchorNode: NodeJSON | null,
  anchorKey: NodeKey | null
): HTMLElement | null => {
  const resolved = anchorKey ? resolveDOMNode(editor, anchorKey) : null;

  return toAnchorElement(resolved);
};

type AIMenuHostEntry = Readonly<{ element: HTMLElement; key: NodeKey | null }>;

type AIMenuHostStore = {
  entry: AIMenuHostEntry | null;
  listeners: Set<() => void>;
};

const menuHostStores = new WeakMap<Editor, AIMenuHostStore>();

const getMenuHostStore = (editor: Editor) => {
  const owner = getAIOwnerEditor(editor);
  let store = menuHostStores.get(owner);

  if (!store) {
    store = { entry: null, listeners: new Set() };
    menuHostStores.set(owner, store);
  }

  return store;
};

const setMenuHost = (store: AIMenuHostStore, entry: AIMenuHostEntry | null) => {
  store.entry = entry;
  for (const listener of store.listeners) listener();
};

export const useAIMenuHost = (editor: Editor) => {
  const store = getMenuHostStore(editor);

  return React.useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);

      return () => {
        store.listeners.delete(listener);
      };
    },
    () => store.entry,
    () => null
  );
};

// The host sits inside the contenteditable, so these events must not bubble
// on to the editor's native handlers. React already dispatched them at the
// portal container, which is the host itself.
const ISOLATED_MENU_EVENTS = [
  'beforeinput',
  'click',
  'compositionend',
  'compositionstart',
  'compositionupdate',
  'copy',
  'cut',
  'input',
  'keydown',
  'keypress',
  'keyup',
  'mousedown',
  'mouseup',
  'paste',
  'pointerdown',
  'pointerup',
] as const;

const stopEditorPropagation = (event: Event) => event.stopPropagation();

const AI_MENU_FLOATING_ANCESTOR_SELECTOR =
  'td, th, [data-editor-paged-id], [data-board], [data-board-shape]';

const AI_MENU_SURFACE_SELECTOR =
  '[data-editor-ai-surface], [data-editor-ai-menu], [data-editor-ai-preview], [data-editor-ai-preview-label], [data-slot="ai-loading-bar"]';

export const isInsideAIMenuSurface = (
  target: EventTarget | null,
  inlineHost: HTMLElement | null,
  ownerDocument: Document | null
): boolean => {
  const view = ownerDocument?.defaultView;
  const NodeCtor = view?.Node ?? Node;
  const ElementCtor = view?.Element ?? Element;

  if (!(target instanceof NodeCtor)) return false;

  const targetElement =
    target instanceof ElementCtor ? target : target.parentElement;

  return (
    (inlineHost !== null && inlineHost.contains(target)) ||
    Boolean(targetElement?.closest(AI_MENU_SURFACE_SELECTOR))
  );
};

/**
 * The in-flow slot below an anchored block where `AIMenu` renders, so the menu
 * pushes the blocks below down instead of covering them.
 * Sole owner of in-flow vs floating host eligibility (`td, th, [data-editor-paged-id]`),
 * observing live `data-editor-paged-id` toggles on the editor root.
 */
export function AIMenuHost({
  nodeKey,
}: Readonly<{ element?: ElementNode; nodeKey?: NodeKey }>) {
  const editor = useEditor();
  const key = nodeKey ?? null;
  const ref = React.useRef<HTMLDivElement>(null);

  // Registers before paint, so the menu moves in without a floating frame.
  useIsomorphicLayoutEffect(() => {
    const node = ref.current;
    const store = getMenuHostStore(editor);
    const entry: AIMenuHostEntry | null = node ? { element: node, key } : null;
    const listeners = new AbortController();

    for (const type of ISOLATED_MENU_EVENTS) {
      node?.addEventListener(type, stopEditorPropagation, {
        signal: listeners.signal,
      });
    }

    const syncRegistration = () => {
      if (!node || !entry) return;

      if (node.closest(AI_MENU_FLOATING_ANCESTOR_SELECTOR)) {
        if (store.entry === entry) setMenuHost(store, null);
      } else if (store.entry !== entry) {
        setMenuHost(store, entry);
      }
    };

    syncRegistration();

    const editorRoot = node?.closest<HTMLElement>('[data-editor]') ?? null;
    const observer =
      editorRoot && typeof MutationObserver === 'function'
        ? new MutationObserver(syncRegistration)
        : null;

    if (observer && editorRoot) {
      observer.observe(editorRoot, {
        attributeFilter: ['data-editor-paged-id'],
        attributes: true,
      });
    }

    return () => {
      observer?.disconnect();
      listeners.abort();
      if (entry && store.entry === entry) setMenuHost(store, null);
    };
  }, [editor, key]);

  return <div ref={ref} contentEditable={false} data-editor-ai-menu-host="" />;
}

const findAiScrollContainer = (el: HTMLElement | null): HTMLElement | null => {
  const view = el?.ownerDocument.defaultView;

  if (!el || !view) return null;

  let node = el.parentElement;

  while (
    node &&
    node !== el.ownerDocument.documentElement &&
    node !== el.ownerDocument.body
  ) {
    const { overflowY } = view.getComputedStyle(node);

    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
};

const readSoftKeyboardViewportHeight = (
  doc: Document | null
): number | null => {
  if (!doc || !softKeyboardUp(doc)) return null;

  const height = doc.defaultView?.visualViewport?.height;

  return typeof height === 'number' && height > 0 ? Math.floor(height) : null;
};

export function useSoftKeyboardViewportHeight(
  ownerDoc: Document | null,
  active: boolean
): number | null {
  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!active || !ownerDoc) return () => {};

        const view = ownerDoc.defaultView;
        const viewport = view?.visualViewport;
        const stopWatch = watchViewport(ownerDoc);

        viewport?.addEventListener('resize', onChange);
        viewport?.addEventListener('scroll', onChange);
        view?.addEventListener('resize', onChange);

        return () => {
          viewport?.removeEventListener('resize', onChange);
          viewport?.removeEventListener('scroll', onChange);
          view?.removeEventListener('resize', onChange);
          stopWatch?.();
        };
      },
      [active, ownerDoc]
    ),
    () => (active ? readSoftKeyboardViewportHeight(ownerDoc) : null),
    () => null
  );
}

/** Resolves the anchored block and DOM element for `AIMenu` across main and nested roots. */
export function useInlineAIMenuAnchor({
  anchorKey,
  changeId,
  editor,
  hasDraft,
  hasSuggestion,
  onCloseReset,
  storeOpen,
}: Readonly<{
  anchorKey: NodeKey | null;
  changeId: string | null;
  editor: Editor;
  hasDraft: boolean;
  hasSuggestion: boolean;
  onCloseReset: () => void;
  storeOpen: boolean;
}>) {
  const [anchor, setAnchor] = React.useState<{
    element: HTMLElement | null;
    key: NodeKey | null;
    node: NodeJSON | null;
    open: boolean;
  }>({ element: null, key: null, node: null, open: false });

  const anchorTarget = useEditorSelector(
    (current): { key: NodeKey; node: NodeJSON } | null => {
      if (!storeOpen) return null;

      const lastTableCell = hasPlugin(current, TablePlugin)
        ? (tableSelection(current)?.cells?.at(-1) ?? null)
        : null;
      const selection = selectionOf(current);

      if (anchorKey) {
        const byKey = elementOf(current, anchorKey);

        if (byKey) {
          if (
            !hasDraft &&
            !hasSuggestion &&
            lastTableCell &&
            byKey.node.type === 'table'
          ) {
            return { key: lastTableCell[1], node: lastTableCell[0] };
          }

          return { key: byKey.key, node: byKey.node };
        }
      }

      if (selection?.kind === 'node') {
        const lastKey = selection.keys.at(-1);
        const lastEntry = lastKey ? elementOf(current, lastKey) : null;
        if (lastEntry) return { key: lastEntry.key, node: lastEntry.node };
      }

      if (lastTableCell) {
        return { key: lastTableCell[1], node: lastTableCell[0] };
      }

      const range = rangeOf(selection);
      if (range) {
        const { root, to } = ends(range);
        const endBlock = blockOf(current, point(to, root));

        if (endBlock) return { key: endBlock.key, node: endBlock.node };
      }

      // Keep the open anchor when selection transiently clears during an edit so
      // a nested-root menu does not jump to main's first block.
      if (anchor.open && anchor.node && anchor.key) {
        return { key: anchor.key, node: anchor.node };
      }

      const fallback = blockOf(current);
      return fallback ? { key: fallback.key, node: fallback.node } : null;
    }
  );
  const anchorNode = anchorTarget?.node ?? null;
  const resolvedAnchorKey = anchorTarget?.key ?? anchorKey;

  // Closing drops the anchor, and opening or moving to another block resolves
  // the new one during render, so the popover never paints a frame against
  // the previous block. A node not mounted yet keeps the open anchor until the
  // frame below resolves it.
  if (
    anchor.open !== storeOpen ||
    anchor.node !== anchorNode ||
    anchor.key !== resolvedAnchorKey ||
    (storeOpen && (!anchor.element || !anchor.element.isConnected))
  ) {
    const resolved = storeOpen
      ? resolveAnchorElement(editor, anchorNode, resolvedAnchorKey)
      : null;
    const nextElement = storeOpen
      ? (resolved ??
        (anchor.open && anchor.element?.isConnected ? anchor.element : null))
      : null;

    if (
      anchor.open !== storeOpen ||
      anchor.node !== anchorNode ||
      anchor.key !== resolvedAnchorKey ||
      anchor.element !== nextElement
    ) {
      setAnchor({
        element: nextElement,
        key: resolvedAnchorKey,
        node: anchorNode,
        open: storeOpen,
      });
    }
    if (!storeOpen) onCloseReset();
  }

  // A draft wraps its block after the commit that creates it, so the anchor
  // resolves again once the DOM settles.
  React.useEffect(() => {
    if (!storeOpen) return undefined;

    const frame = window.requestAnimationFrame(() => {
      const element = resolveAnchorElement(
        editor,
        anchorNode,
        resolvedAnchorKey
      );

      setAnchor((current) => {
        if (!current.open) return current;

        const nextElement =
          element ?? (current.element?.isConnected ? current.element : null);

        return current.element === nextElement
          ? current
          : { ...current, element: nextElement };
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    resolvedAnchorKey,
    anchorNode,
    changeId,
    editor,
    hasDraft,
    hasSuggestion,
    storeOpen,
  ]);

  return {
    anchorElement: anchor.element,
    anchorKey: anchor.key,
    anchorNode,
  };
}

/** Keeps an open in-flow AI menu card scrolled inside the visible viewport. */
export function useInlineAIMenuReveal({
  askStatus,
  busy,
  cardRef,
  hasDraft,
  hasSuggestion,
  inlineOpen,
  keyboardViewportHeight,
  subMenu,
}: Readonly<{
  askStatus: string | null;
  busy: boolean;
  cardRef: React.RefObject<HTMLDivElement | null>;
  hasDraft: boolean;
  hasSuggestion: boolean;
  inlineOpen: boolean;
  keyboardViewportHeight: number | null;
  subMenu: string | null;
}>) {
  useIsomorphicLayoutEffect(() => {
    if (!inlineOpen || busy) return undefined;

    const cardEl = cardRef.current;

    if (!cardEl) return undefined;

    const reveal = () => {
      const scroller = findAiScrollContainer(cardEl);

      if (!scroller) return;

      const scrollerRect = scroller.getBoundingClientRect();
      const cardRect = cardEl.getBoundingClientRect();
      const doc = cardEl.ownerDocument;
      const vv = doc.defaultView?.visualViewport;
      const viewportBottom =
        keyboardViewportHeight !== null && vv
          ? Math.min(
              Math.max(0, vv.pageTop - (doc.defaultView?.scrollY ?? 0)),
              Math.max(0, vv.offsetTop)
            ) + vv.height
          : Math.min(
              scrollerRect.bottom,
              doc.defaultView?.innerHeight ?? scrollerRect.bottom
            );
      const visibleBottom = Math.min(scrollerRect.bottom, viewportBottom) - 8;
      const visibleTop = Math.max(scrollerRect.top + 8, 0);

      if (cardRect.bottom > visibleBottom) {
        const aiEndEl = doc.querySelector<HTMLElement>('[data-editor-ai-end]');
        const aiEndTop = aiEndEl
          ? aiEndEl.getBoundingClientRect().top
          : cardRect.top;
        const topAnchor = Math.min(cardRect.top, aiEndTop);
        const maxShift = Math.max(0, topAnchor - visibleTop);
        const shift = Math.min(cardRect.bottom - visibleBottom, maxShift);

        if (shift > 1) {
          scroller.scrollTop += shift;
        }
      }
    };

    reveal();
    const frame = window.requestAnimationFrame(reveal);
    const timer = window.setTimeout(reveal, 80);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [
    askStatus,
    busy,
    cardRef,
    hasDraft,
    hasSuggestion,
    inlineOpen,
    keyboardViewportHeight,
    subMenu,
  ]);
}

/**
 * Captures outside presses on window so dismissal runs before
 * `NodeSelectionDrag` stops empty-area pointerdown on document in both
 * in-flow and floating-popover modes, while letting editable clicks place
 * their caret before teardown.
 */
export function useInlineAIMenuOutsideClick({
  anchorElement,
  close,
  confirmOpen = false,
  editor,
  floatingOpen,
  inlineHost,
  inlineOpen,
  needsConfirm = false,
  onRequestConfirm,
}: Readonly<{
  anchorElement: HTMLElement | null;
  close: () => boolean;
  confirmOpen?: boolean;
  editor: Editor;
  floatingOpen: boolean;
  inlineHost: HTMLElement | null;
  inlineOpen: boolean;
  needsConfirm?: boolean;
  onRequestConfirm?: () => void;
}>) {
  const closeRef = React.useRef(close);
  const confirmOpenRef = React.useRef(confirmOpen);
  const needsConfirmRef = React.useRef(needsConfirm);
  const onRequestConfirmRef = React.useRef(onRequestConfirm);
  const pendingEditorClickCloseRef = React.useRef(false);

  useIsomorphicLayoutEffect(() => {
    closeRef.current = close;
    confirmOpenRef.current = confirmOpen;
    needsConfirmRef.current = needsConfirm;
    onRequestConfirmRef.current = onRequestConfirm;
  });

  React.useEffect(() => {
    const activeTarget = inlineOpen
      ? inlineHost
      : floatingOpen
        ? anchorElement
        : null;

    if (!activeTarget) return undefined;

    const { ownerDocument } = activeTarget;
    const ownerWindow = ownerDocument.defaultView ?? window;
    const listenerTarget = ownerDocument.defaultView ?? ownerDocument;
    let deferredTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    let deferredFrame: number | null = null;
    let onDeferredPointerUp: (() => void) | null = null;
    let suppressedClickTimer: ReturnType<typeof globalThis.setTimeout> | null =
      null;
    let onSuppressedClick: ((event: Event) => void) | null = null;

    const clearSuppressedClick = () => {
      if (suppressedClickTimer !== null) {
        globalThis.clearTimeout(suppressedClickTimer);
        suppressedClickTimer = null;
      }
      if (onSuppressedClick) {
        listenerTarget.removeEventListener('click', onSuppressedClick, true);
        onSuppressedClick = null;
      }
    };

    const clearDeferredPointerListeners = () => {
      if (!onDeferredPointerUp) return;
      listenerTarget.removeEventListener(
        'pointerup',
        onDeferredPointerUp,
        true
      );
      listenerTarget.removeEventListener('mouseup', onDeferredPointerUp, true);
      listenerTarget.removeEventListener(
        'pointercancel',
        onDeferredPointerUp,
        true
      );
      onDeferredPointerUp = null;
    };

    const clearDeferred = () => {
      if (deferredTimer !== null) {
        globalThis.clearTimeout(deferredTimer);
        deferredTimer = null;
      }
      if (deferredFrame !== null) {
        ownerWindow.cancelAnimationFrame(deferredFrame);
        deferredFrame = null;
      }
      clearDeferredPointerListeners();
      pendingEditorClickCloseRef.current = false;
    };

    const onPointerDown = (event: Event) => {
      if (confirmOpenRef.current) return;
      if (isInsideAIMenuSurface(event.target, inlineHost, ownerDocument)) {
        return;
      }

      if (needsConfirmRef.current && onRequestConfirmRef.current) {
        clearDeferred();
        clearSuppressedClick();
        event.preventDefault();
        event.stopPropagation();

        const view = ownerDocument.defaultView;
        const ElementCtor = view?.Element ?? Element;
        const NodeCtor = view?.Node ?? Node;

        onSuppressedClick = (clickEvent: Event) => {
          clearSuppressedClick();
          const { target } = clickEvent;
          if (target instanceof NodeCtor) {
            const el =
              target instanceof ElementCtor ? target : target.parentElement;
            if (
              el?.closest(
                '[role="alertdialog"], [data-slot="ai-discard-dialog"]'
              )
            ) {
              return;
            }
          }
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
        };
        listenerTarget.addEventListener('click', onSuppressedClick, true);
        suppressedClickTimer = globalThis.setTimeout(clearSuppressedClick, 400);

        onRequestConfirmRef.current();

        return;
      }

      const editable = getEditableElement(editor);
      const clickedEditable =
        editable !== null &&
        event.target instanceof Node &&
        editable.contains(event.target);

      if (!clickedEditable) {
        clearDeferred();
        closeRef.current();

        return;
      }

      clearDeferred();
      pendingEditorClickCloseRef.current = true;
      const finishClose = () => {
        clearDeferred();

        const currentEditable = getEditableElement(editor);
        const domSel = ownerDocument.getSelection();
        const hasClickedEditableSelection = Boolean(
          currentEditable &&
          domSel?.anchorNode &&
          currentEditable.contains(domSel.anchorNode) &&
          !isInsideAIMenuSurface(domSel.anchorNode, inlineHost, ownerDocument)
        );

        if (hasClickedEditableSelection) {
          const active = ownerDocument.activeElement;
          const HtmlElementCtor = ownerWindow.HTMLElement ?? HTMLElement;
          if (
            active instanceof HtmlElementCtor &&
            isInsideAIMenuSurface(active, inlineHost, ownerDocument)
          ) {
            active.blur();
          }
          // Flush the browser's clicked caret into editor state before
          // closeRef.current() triggers wrapNode teardown + syncSelectionToDOM.
          ownerDocument.dispatchEvent(
            new Event('selectionchange', { bubbles: true })
          );
        }

        closeRef.current();

        if (
          hasClickedEditableSelection &&
          currentEditable &&
          ownerDocument.activeElement !== currentEditable
        ) {
          currentEditable.focus({ preventScroll: true });
        }
      };
      onDeferredPointerUp = () => {
        clearDeferredPointerListeners();
        if (deferredFrame !== null) {
          ownerWindow.cancelAnimationFrame(deferredFrame);
        }
        deferredFrame = ownerWindow.requestAnimationFrame(finishClose);
      };
      listenerTarget.addEventListener('pointerup', onDeferredPointerUp, true);
      listenerTarget.addEventListener('mouseup', onDeferredPointerUp, true);
      listenerTarget.addEventListener(
        'pointercancel',
        onDeferredPointerUp,
        true
      );
      deferredTimer = globalThis.setTimeout(finishClose, 150);
    };

    listenerTarget.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      clearDeferred();
      clearSuppressedClick();
      listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [anchorElement, editor, floatingOpen, inlineHost, inlineOpen]);

  return pendingEditorClickCloseRef;
}
