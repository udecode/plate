'use client';

import {
  FloatingPortal,
  type Placement,
  type VirtualElement,
  autoUpdate,
  offset,
  useDismiss,
  useFloating,
  useInteractions,
} from '@floating-ui/react';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  selectionRoot,
  focusEditor as plateFocusEditor,
  getEditableElement,
  resolveRangeRect,
} from 'platejs';
import {
  type ComboboxCompletion,
  type ComboboxMatch,
  type UseComboboxOptions,
  type UseComboboxReturn,
  useCombobox,
  useComposedRef,
  useEditor,
  useEditorOverlay,
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  resolveOverlayPortalContainer,
  softKeyboardUp,
  useYieldFloatingToolbar,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import {
  createCanvasPopoverMiddleware,
  readEditorMobileInsetBottom,
  VISUAL_VIEWPORT_PADDING_PX,
} from '@/registry/hooks/use-floating-rect';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';
import { observeResize } from '@/registry/lib/resize-observer';

import { type RankedOption, rankOptions } from './rank-options';

const noopPortalSubscribe = () => () => {};
const getServerPortalRoot = () => null;

type AnchorRectCache = {
  editable: HTMLDivElement | null;
  key: string;
  rect: DOMRect;
};

type ComboboxAnchorCache = {
  invalidate: () => void;
  isInvalidated: () => boolean;
  resolve: (
    currentMatch: ComboboxMatch | null,
    fallbackToCache?: boolean
  ) => DOMRect | null;
};

type ValueStore<T> = {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
};

const createValueStore = <T,>(initial: T): ValueStore<T> => {
  let value = initial;
  const listeners = new Set<() => void>();

  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(value, next)) return;

      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};

type InlineComboboxContextValue = {
  activeIdStore: ValueStore<string | null>;
  anchor: ComboboxAnchorCache;
  box: UseComboboxReturn;
  editableRef: React.RefObject<HTMLDivElement | null>;
  itemCountStore: ValueStore<number>;
  loading: boolean;
  match: ComboboxMatch | null;
  openStore: ValueStore<boolean>;
  registerContent: (node: HTMLDivElement | null) => void;
  registerItem: (id: string, value?: string) => () => void;
  setClipped: (clipped: boolean) => void;
  setContentBusy: (busy: boolean) => void;
  setHasEmpty: (hasEmpty: boolean) => void;
  onOptionPointerMove: (
    id: string,
    event: React.PointerEvent<HTMLDivElement>
  ) => void;
  onUserScroll: () => void;
};

const getShadowRoots = (
  node: Node | null | undefined,
  view: (Window & typeof globalThis) | null | undefined
) => {
  const roots: ShadowRoot[] = [];

  if (!node || !view) return roots;

  let current: Node | null = node;

  while (current) {
    const root: Node = current.getRootNode();

    if (!(root instanceof view.ShadowRoot)) break;

    roots.push(root);
    current = root.host;
  }

  return roots;
};

const isEventInside = (
  event: Event,
  editable: HTMLElement | null,
  listbox: HTMLElement | null
) => {
  const path = event.composedPath();

  if (
    (editable && path.includes(editable)) ||
    (listbox && path.includes(listbox))
  ) {
    return true;
  }

  const view =
    editable?.ownerDocument.defaultView ?? listbox?.ownerDocument.defaultView;
  const NodeCtor = view?.Node ?? globalThis.Node;
  const { target } = event;

  return (
    target instanceof NodeCtor &&
    Boolean(editable?.contains(target) || listbox?.contains(target))
  );
};

const isScrollAffectingEditable = (
  target: EventTarget | null,
  editable: HTMLElement | null
) => {
  if (!editable || !target) return false;

  const { ownerDocument } = editable;
  const view = ownerDocument.defaultView;

  if (
    target === ownerDocument ||
    target === view ||
    target === view?.visualViewport
  ) {
    return true;
  }

  const NodeCtor = view?.Node ?? globalThis.Node;

  if (!(target instanceof NodeCtor)) return false;

  let current: Node | null = editable;

  while (current) {
    if (current === target || target.contains(current)) return true;

    const root: Node = current.getRootNode();

    if (root === target) return true;

    current = view && root instanceof view.ShadowRoot ? root.host : null;
  }

  return false;
};

const getFalse = () => false;

const subscribeOutsideFocusDismiss = (
  editableRef: React.RefObject<HTMLDivElement | null>,
  listboxRef: React.RefObject<HTMLDivElement | null>,
  onDismiss: () => void
) => {
  const editable = editableRef.current;
  const doc = editable?.ownerDocument ?? document;
  const shadowRoots = getShadowRoots(editable, doc.defaultView);
  const onOutsideEvent = (event: Event) => {
    if (isEventInside(event, editableRef.current, listboxRef.current)) {
      return;
    }

    onDismiss();
  };
  const isIframeDocument = doc !== document;

  doc.addEventListener('focusin', onOutsideEvent);
  for (const shadowRoot of shadowRoots) {
    shadowRoot.addEventListener('focusin', onOutsideEvent);
  }
  if (isIframeDocument) {
    doc.addEventListener('pointerdown', onOutsideEvent, { capture: true });
  }

  return () => {
    doc.removeEventListener('focusin', onOutsideEvent);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.removeEventListener('focusin', onOutsideEvent);
    }
    if (isIframeDocument) {
      doc.removeEventListener('pointerdown', onOutsideEvent, {
        capture: true,
      });
    }
  };
};

const getAnchorKey = (match: ComboboxMatch) =>
  `${selectionRoot(match.range) ?? ''}:${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`;

const subscribeEditableViewport = (
  editable: HTMLElement | null,
  onViewportEvent: (event: Event) => void,
  capture = false
) => {
  const view = editable?.ownerDocument.defaultView;

  if (!editable || !view) return undefined;

  const shadowRoots = getShadowRoots(editable, view);
  const handle = (event: Event) => {
    if (
      event.type === 'scroll' &&
      event.target !== event.currentTarget &&
      !isScrollAffectingEditable(event.target, editable)
    ) {
      return;
    }

    onViewportEvent(event);
  };
  const listenerOptions = { capture, passive: true };
  const scrollOptions = { capture: true, passive: true };

  view.addEventListener('resize', handle, listenerOptions);
  view.addEventListener('scroll', handle, scrollOptions);
  for (const shadowRoot of shadowRoots) {
    shadowRoot.addEventListener('scroll', handle, scrollOptions);
  }
  view.visualViewport?.addEventListener('resize', handle, listenerOptions);
  view.visualViewport?.addEventListener('scroll', handle, listenerOptions);

  return () => {
    view.removeEventListener('resize', handle, capture);
    view.removeEventListener('scroll', handle, true);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.removeEventListener('scroll', handle, true);
    }
    view.visualViewport?.removeEventListener('resize', handle, capture);
    view.visualViewport?.removeEventListener('scroll', handle, capture);
  };
};

const useComboboxAnchorCache = ({
  editableRef,
  editor,
  match,
  openStore,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: ReturnType<typeof useEditor>;
  match: ComboboxMatch | null;
  openStore: ValueStore<boolean>;
}): ComboboxAnchorCache => {
  const anchorKey = match ? getAnchorKey(match) : null;
  const cacheRef = React.useRef<AnchorRectCache | null>(null);
  const invalidatedRef = React.useRef(false);
  const matchRef = React.useRef(match);

  const anchor = React.useMemo<ComboboxAnchorCache>(
    () => ({
      invalidate: () => {
        cacheRef.current = null;
        invalidatedRef.current = true;
      },
      isInvalidated: () => invalidatedRef.current,
      resolve: (currentMatch, fallbackToCache = true) => {
        const editable = editableRef.current;
        const key = currentMatch ? getAnchorKey(currentMatch) : null;

        if (
          cacheRef.current &&
          (cacheRef.current.editable !== editable ||
            cacheRef.current.key !== key)
        ) {
          cacheRef.current = null;
          invalidatedRef.current = false;
        }
        if (!currentMatch || !key) return null;

        const start = currentMatch.range.anchor;
        const liveRect = resolveRangeRect(editor, {
          anchor: start,
          focus: start,
        });

        if (liveRect) {
          cacheRef.current = { editable, key, rect: liveRect };

          return liveRect;
        }

        return fallbackToCache && cacheRef.current?.key === key
          ? cacheRef.current.rect
          : null;
      },
    }),
    [editableRef, editor]
  );

  React.useLayoutEffect(() => {
    matchRef.current = match;
    if (!openStore.get()) invalidatedRef.current = false;
  });

  React.useLayoutEffect(() => {
    anchor.resolve(matchRef.current, false);
  }, [anchor, anchorKey]);

  React.useEffect(() => {
    if (!anchorKey) return undefined;

    let stopViewport: (() => void) | undefined;
    const syncViewport = () => {
      if (openStore.get()) {
        stopViewport?.();
        stopViewport = undefined;

        return;
      }

      invalidatedRef.current = false;
      if (!stopViewport) {
        stopViewport = subscribeEditableViewport(editableRef.current, () => {
          cacheRef.current = null;
          anchor.resolve(matchRef.current, false);
        });
      }
    };

    syncViewport();
    const unsubscribe = openStore.subscribe(syncViewport);

    return () => {
      unsubscribe();
      stopViewport?.();
    };
  }, [anchor, anchorKey, editableRef, openStore]);

  return anchor;
};

const InlineComboboxContext =
  React.createContext<InlineComboboxContextValue | null>(null);

const useInlineComboboxContext = () => {
  const context = React.useContext(InlineComboboxContext);

  if (!context) {
    throw new Error('Inline combobox components require InlineCombobox');
  }

  return context;
};

/**
 * Where combobox menus portal: the editable's `body` by default, or a
 * container that moves with the editor, such as a transformed canvas. `null`
 * holds the menu until that container mounts.
 */
const InlineComboboxPortalRootContext = React.createContext<
  HTMLElement | null | undefined
>(undefined);

const InlineComboboxPortalRoot = InlineComboboxPortalRootContext.Provider;

/** The text typed after the trigger, or `''` when no trigger is active. */
const useInlineComboboxQuery = () =>
  useInlineComboboxContext().match?.query ?? '';

// The popup's DOM holds the option order, because `rankOptions` can reorder
// already-mounted keyed items on any query without remounting them.
const POINTER_MOVE_DELTA_PX = 4;

const getOptions = (contentElement: HTMLElement | null) =>
  Array.from(
    contentElement?.querySelectorAll<HTMLElement>(
      '[role="option"]:not([aria-disabled="true"])'
    ) ?? []
  );

const InlineCombobox = ({
  children,
  editableRef,
  hideWhenNoValue = false,
  label,
  loading = false,
  maxQueryLength,
  onKeyDown: onKeyDownProp,
  queryPattern,
  trigger,
  triggerPreviousCharPattern,
  triggerQuery,
}: {
  children: React.ReactNode;
  editableRef: UseComboboxOptions['editableRef'];
  trigger: UseComboboxOptions['trigger'];
  hideWhenNoValue?: boolean;
  label?: UseComboboxOptions['label'];
  /** Options are still loading: Enter and Tab do nothing. */
  loading?: boolean;
  maxQueryLength?: UseComboboxOptions['maxQueryLength'];
  /** Runs before the default list key handler; return true to claim the key (e.g. Escape to pop a submenu). */
  onKeyDown?: UseComboboxOptions['onKeyDown'];
  queryPattern?: UseComboboxOptions['queryPattern'];
  triggerPreviousCharPattern?: UseComboboxOptions['triggerPreviousCharPattern'];
  triggerQuery?: UseComboboxOptions['triggerQuery'];
}) => {
  const activeIdStore = React.useMemo(
    () => createValueStore<string | null>(null),
    []
  );
  const itemCountStore = React.useMemo(() => createValueStore(0), []);
  const openStore = React.useMemo(() => createValueStore(false), []);
  const itemCountRef = React.useRef(0);
  const itemValuesRef = React.useRef(new Map<string, string>());
  const loadingRef = React.useRef(loading);
  const hasEmptyRef = React.useRef(false);
  const contentBusyRef = React.useRef(false);
  const clippedRef = React.useRef(false);
  const activeRef = React.useRef(false);
  const trailingSpaceRef = React.useRef(false);
  const syncPendingRef = React.useRef(false);
  const syncScheduledRef = React.useRef(false);
  const dismissRef = React.useRef<() => void>(() => {});
  const syncPopupRef = React.useRef<UseComboboxReturn['syncPopup']>(() => {});
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const followFirstOption = React.useRef(true);
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  // Locked while the keyboard drives the active option, so a resting or
  // jittering mouse cannot steal it back until it really moves.
  const pointerLocked = React.useRef(true);
  const prevQuery = React.useRef('');

  const syncAriaPopup = React.useCallback(() => {
    const visibleOpen = openStore.get() && !clippedRef.current;
    const activeId = visibleOpen ? activeIdStore.get() : null;

    syncPopupRef.current({
      activeOptionId: activeId,
      activeValue:
        activeId !== null
          ? (itemValuesRef.current.get(activeId) ?? null)
          : null,
      busy: loadingRef.current || contentBusyRef.current,
      hasOptions: itemCountRef.current > 0,
      open: visibleOpen,
    });
  }, [activeIdStore, openStore]);

  const setActiveOptionId = React.useCallback(
    (nextId: string | null) => {
      if (activeIdStore.get() !== nextId) {
        activeIdStore.set(nextId);
        syncAriaPopup();
      }
    },
    [activeIdStore, syncAriaPopup]
  );

  const activateOption = React.useCallback(
    (option: HTMLElement, scroll: boolean) => {
      setActiveOptionId(option.id);
      if (scroll) {
        option.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
        });
      }
    },
    [setActiveOptionId]
  );

  const checkTrailingSpaceDismiss = React.useCallback(() => {
    if (!trailingSpaceRef.current || contentBusyRef.current) return;

    const content = contentRef.current;

    if (!content || content.getAttribute('aria-busy') === 'true') return;
    if (getOptions(content).length === 0) dismissRef.current();
  }, []);

  const syncOpenState = React.useCallback(() => {
    const nextOpen =
      activeRef.current && (itemCountRef.current > 0 || hasEmptyRef.current);

    if (!nextOpen) clippedRef.current = false;
    openStore.set(nextOpen);
    syncAriaPopup();

    return nextOpen;
  }, [openStore, syncAriaPopup]);

  const syncOptions = React.useCallback(
    (queryChanged: boolean) => {
      syncPendingRef.current = false;
      const open = syncOpenState();

      if (!open) {
        setActiveOptionId(null);
        followFirstOption.current = true;
        lastPointer.current = null;
        pointerLocked.current = true;
        contentRef.current?.scrollTo({ top: 0 });

        return;
      }
      if (queryChanged) {
        followFirstOption.current = true;
      }

      const options = getOptions(contentRef.current);
      const first = options[0];

      if (!first) {
        setActiveOptionId(null);

        return;
      }

      const id = activeIdStore.get();

      if (!id) {
        activateOption(first, false);
      } else if (id === first.id) {
        if (queryChanged) activateOption(first, true);
      } else if (
        followFirstOption.current ||
        !options.some((option) => option.id === id)
      ) {
        activateOption(first, true);
      }
    },
    [activateOption, activeIdStore, setActiveOptionId, syncOpenState]
  );

  const scheduleOptionSync = React.useCallback(() => {
    syncPendingRef.current = true;
    if (syncScheduledRef.current) return;

    syncScheduledRef.current = true;
    queueMicrotask(() => {
      syncScheduledRef.current = false;
      if (syncPendingRef.current) {
        syncOptions(false);
        checkTrailingSpaceDismiss();
      }
    });
  }, [checkTrailingSpaceDismiss, syncOptions]);

  const registerItem = React.useCallback(
    (id: string, value?: string) => {
      if (value !== undefined) {
        itemValuesRef.current.set(id, value);
      } else {
        itemValuesRef.current.delete(id);
      }
      itemCountRef.current += 1;
      itemCountStore.set(itemCountRef.current);
      syncOpenState();
      scheduleOptionSync();

      return () => {
        itemValuesRef.current.delete(id);
        itemCountRef.current = Math.max(0, itemCountRef.current - 1);
        itemCountStore.set(itemCountRef.current);
        syncOpenState();
        scheduleOptionSync();
      };
    },
    [itemCountStore, scheduleOptionSync, syncOpenState]
  );

  const setHasEmpty = React.useCallback(
    (next: boolean) => {
      if (hasEmptyRef.current === next) return;

      hasEmptyRef.current = next;
      syncOpenState();
      scheduleOptionSync();
    },
    [scheduleOptionSync, syncOpenState]
  );

  const setClipped = React.useCallback(
    (next: boolean) => {
      if (clippedRef.current === next) return;

      clippedRef.current = next;
      syncAriaPopup();
    },
    [syncAriaPopup]
  );

  const setContentBusy = React.useCallback(
    (next: boolean) => {
      if (contentBusyRef.current === next) return;

      contentBusyRef.current = next;
      syncAriaPopup();
      if (!next) scheduleOptionSync();
    },
    [scheduleOptionSync, syncAriaPopup]
  );

  const registerContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      if (node && trailingSpaceRef.current) {
        scheduleOptionSync();
      }
    },
    [scheduleOptionSync]
  );

  const onUserScroll = React.useCallback(() => {
    followFirstOption.current = false;
  }, []);

  const onOptionPointerMove = React.useCallback(
    (id: string, event: React.PointerEvent<HTMLDivElement>) => {
      if (!id || event.pointerType === 'touch') return;

      const { clientX: x, clientY: y } = event;
      const prev = lastPointer.current;

      // The first move only records where a resting cursor sits.
      if (!prev) {
        lastPointer.current = { x, y };

        return;
      }

      const dx = x - prev.x;
      const dy = y - prev.y;

      if (pointerLocked.current) {
        if (dx * dx + dy * dy < POINTER_MOVE_DELTA_PX * POINTER_MOVE_DELTA_PX) {
          return;
        }

        pointerLocked.current = false;
      } else if (dx === 0 && dy === 0) {
        // Content scrolling under a still cursor fires moves in place.
        return;
      }

      lastPointer.current = { x, y };

      followFirstOption.current = false;
      activateOption(event.currentTarget, false);
    },
    [activateOption]
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (onKeyDownProp?.(event)) return true;
      if (loading || contentRef.current?.getAttribute('aria-busy') === 'true') {
        return event.key === 'Enter' || event.key === 'Tab';
      }

      const options = getOptions(contentRef.current);

      if (options.length === 0) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const currentId = activeIdStore.get();
        const index = options.findIndex((option) => option.id === currentId);
        const next =
          event.key === 'ArrowDown'
            ? (options[index + 1] ?? options[0])
            : (options[index - 1] ?? options.at(-1));

        followFirstOption.current = false;
        pointerLocked.current = true;
        if (next) activateOption(next, true);

        return true;
      }
      if (event.key !== 'Enter' && event.key !== 'Tab') return false;

      const currentId = activeIdStore.get();

      (options.find((option) => option.id === currentId) ?? options[0]).click();

      return true;
    },
    [activateOption, activeIdStore, loading, onKeyDownProp]
  );

  const editor = useEditor();
  const box = useCombobox({
    editableRef,
    label,
    maxQueryLength,
    onKeyDown,
    queryPattern,
    trigger,
    triggerPreviousCharPattern,
    triggerQuery,
  });
  const { dismiss, match, syncPopup } = box;
  const query = match?.query ?? '';
  const active = !!match && (!hideWhenNoValue || query.length > 0);
  const trailingSpace =
    !!match && !match.composing && !loading && /\s$/.test(query);

  const anchor = useComboboxAnchorCache({
    editableRef,
    editor,
    match,
    openStore,
  });

  React.useLayoutEffect(() => {
    loadingRef.current = loading;
    dismissRef.current = dismiss;
    syncPopupRef.current = syncPopup;
    activeRef.current = active;
    trailingSpaceRef.current = trailingSpace;

    const queryChanged = prevQuery.current !== query;

    prevQuery.current = query;
    syncOptions(queryChanged);
  }, [active, dismiss, loading, query, syncOptions, syncPopup, trailingSpace]);

  React.useEffect(() => {
    if (trailingSpace) checkTrailingSpaceDismiss();
  }, [checkTrailingSpaceDismiss, query, trailingSpace]);

  const contextValue = React.useMemo<InlineComboboxContextValue>(
    () => ({
      activeIdStore,
      anchor,
      box,
      editableRef,
      itemCountStore,
      loading,
      match,
      onOptionPointerMove,
      onUserScroll,
      openStore,
      registerContent,
      registerItem,
      setClipped,
      setContentBusy,
      setHasEmpty,
    }),
    [
      activeIdStore,
      anchor,
      box,
      editableRef,
      itemCountStore,
      loading,
      match,
      onOptionPointerMove,
      onUserScroll,
      openStore,
      registerContent,
      registerItem,
      setClipped,
      setContentBusy,
      setHasEmpty,
    ]
  );

  return (
    <InlineComboboxContext value={contextValue}>
      {active ? children : null}
    </InlineComboboxContext>
  );
};

const noAnchorRect = () => false;

const InlineComboboxContent = ({
  className,
  footer,
  placement = 'bottom-start',
  sideOffset = 4,
  onMouseDown,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  /** Pinned below the scrolling list, so it never covers an option. */
  footer?: React.ReactNode;
  /** Preferred Floating UI placement for the popover. Defaults to `'bottom-start'`. */
  placement?: Placement;
  /** Gap in px between the trigger text and the popover. */
  sideOffset?: number;
}) => {
  const editor = useEditor();
  const {
    anchor: anchorCache,
    box,
    editableRef,
    loading,
    match,
    onUserScroll,
    openStore,
    registerContent,
    setClipped,
    setContentBusy,
  } = useInlineComboboxContext();
  const open = React.useSyncExternalStore(
    openStore.subscribe,
    openStore.get,
    getFalse
  );
  const contentBusyProp =
    props['aria-busy'] === true || props['aria-busy'] === 'true';
  const hasFooter = footer != null;

  useIsomorphicLayoutEffect(() => {
    setContentBusy(contentBusyProp);

    return () => {
      setContentBusy(false);
    };
  }, [contentBusyProp, setContentBusy]);
  const listboxRef = React.useRef<HTMLDivElement | null>(null);
  // The element whose presses and focus count as inside the menu: the card
  // when a footer sits beside the list, the list otherwise.
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);
  const matchRef = React.useRef(match);
  const openRef = React.useRef(open);
  const updateRef = React.useRef<() => void>(() => {});
  const hasAnchorRectStore = React.useMemo(() => createValueStore(false), []);
  const hasAnchorRect = React.useSyncExternalStore(
    hasAnchorRectStore.subscribe,
    hasAnchorRectStore.get,
    noAnchorRect
  );
  const [hasMoreBelow, setHasMoreBelow] = React.useState(false);

  useIsomorphicLayoutEffect(() => {
    if (!open || !hasFooter) {
      setHasMoreBelow(false);

      return undefined;
    }

    const scroller = listboxRef.current;

    if (!scroller) return undefined;

    const sync = () => {
      const remaining =
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;

      setHasMoreBelow(remaining > 2);
    };

    sync();
    scroller.addEventListener('scroll', sync, { passive: true });

    const stopResize = observeResize(scroller, sync);
    const view = scroller.ownerDocument.defaultView;
    const MutationObserverCtor =
      view?.MutationObserver ?? globalThis.MutationObserver;
    const mutationObserver = MutationObserverCtor
      ? new MutationObserverCtor(sync)
      : null;

    mutationObserver?.observe(scroller, {
      childList: true,
      subtree: true,
    });

    return () => {
      scroller.removeEventListener('scroll', sync);
      stopResize();
      mutationObserver?.disconnect();
    };
  }, [hasFooter, open]);

  React.useLayoutEffect(() => {
    matchRef.current = match;
    openRef.current = open;
    if (!open) hasAnchorRectStore.set(false);
  });

  useEditorOverlay(open);
  useYieldFloatingToolbar(open, { mode: 'all' });

  // Register before `useFloating` so scroll/resize invalidate the cached rect
  // before Floating UI's `autoUpdate` calls `getBoundingClientRect`.
  useIsomorphicLayoutEffect(() => {
    if (!open) return undefined;

    const editable = editableRef.current;
    const ownerDoc = editable?.ownerDocument;
    const viewport = ownerDoc?.defaultView?.visualViewport;
    const stopWatchViewport = ownerDoc ? watchViewport(ownerDoc) : undefined;
    const stopSubscribe = subscribeEditableViewport(
      editable,
      (event) => {
        anchorCache.invalidate();
        if (
          viewport &&
          event.target === viewport &&
          (event.type === 'resize' || event.type === 'scroll')
        ) {
          updateRef.current();
        }
      },
      true
    );

    return () => {
      stopSubscribe?.();
      stopWatchViewport?.();
    };
  }, [anchorCache, editableRef, open]);

  const measureAnchor = React.useCallback((): readonly DOMRectReadOnly[] => {
    if (!openRef.current) return [];

    const rect = anchorCache.resolve(matchRef.current, true);

    hasAnchorRectStore.set(Boolean(rect));

    return rect ? [rect] : [];
  }, [anchorCache, hasAnchorRectStore]);

  // Keep unmeasured first-open ticks logically open (parked off-screen) while
  // scroll-invalidated null ticks flip `clipped` so Enter stops activating.
  const keepUnmeasuredShown = React.useCallback(
    () => !hasAnchorRectStore.get() && !anchorCache.isInvalidated(),
    [anchorCache, hasAnchorRectStore]
  );

  const { anchor, hidden: clipped } = useVisibleAnchor({
    editableRef,
    keepShown: keepUnmeasuredShown,
    measure: open ? measureAnchor : null,
  });

  useIsomorphicLayoutEffect(() => {
    setClipped(clipped);
  }, [clipped, setClipped]);

  const whileElementsMounted = React.useCallback(
    (
      reference: VirtualElement,
      floating: HTMLElement,
      onUpdate: () => void
    ) => {
      const stopReference = autoUpdate(reference, floating, onUpdate);
      const editable = editableRef.current;

      if (!editable) return stopReference;

      let initialized = false;
      const stopEditable = autoUpdate(
        editable,
        floating,
        () => {
          if (!initialized) return;
          anchorCache.invalidate();
          onUpdate();
        },
        {
          ancestorResize: false,
          ancestorScroll: false,
          elementResize: true,
          layoutShift: true,
        }
      );

      const view = editable.ownerDocument.defaultView;
      const MutationObserverCtor =
        view?.MutationObserver ?? globalThis.MutationObserver;
      const styleObserver = MutationObserverCtor
        ? new MutationObserverCtor(() => {
            anchorCache.invalidate();
            onUpdate();
          })
        : null;

      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Floating UI whileElementsMounted returns the cleanup calling styleObserver.disconnect()
      styleObserver?.observe(editable, {
        attributeFilter: ['class', 'style'],
        attributes: true,
      });

      initialized = true;

      return () => {
        styleObserver?.disconnect();
        stopEditable();
        stopReference();
      };
    },
    [anchorCache, editableRef]
  );

  const [anchorEl, setAnchorEl] = React.useState<HTMLDivElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const next = editableRef.current;

    if (next !== anchorEl) setAnchorEl(next);
  });

  const {
    context,
    floatingStyles,
    isPositioned,
    placement: resolvedPlacement,
    refs,
    update,
  } = useFloating<VirtualElement>({
    middleware: [
      offset(sideOffset),
      ...createCanvasPopoverMiddleware({
        anchor: anchorEl,
        padding: 8,
        sizeApply({ availableHeight, elements }) {
          const doc = elements.floating.ownerDocument;
          const mobileInsetBottom = readEditorMobileInsetBottom(doc);
          const rawViewportHeight =
            doc.defaultView?.visualViewport?.height ??
            doc.defaultView?.innerHeight;
          const viewportHeight = rawViewportHeight
            ? Math.max(0, rawViewportHeight - mobileInsetBottom)
            : 0;
          const visualMax = viewportHeight
            ? Math.max(
                120,
                Math.floor(viewportHeight - VISUAL_VIEWPORT_PADDING_PX)
              )
            : 0;
          const resolvedHeight =
            visualMax > 0 && (softKeyboardUp(doc) || mobileInsetBottom > 0)
              ? availableHeight > 0
                ? Math.min(availableHeight, visualMax)
                : visualMax
              : availableHeight;

          elements.floating.style.setProperty(
            '--popover-available-height',
            `${Math.max(0, resolvedHeight)}px`
          );
        },
      }),
    ],
    open,
    placement,
    whileElementsMounted,
    onOpenChange: (nextOpen) => {
      if (!nextOpen) box.dismiss();
    },
  });

  useIsomorphicLayoutEffect(() => {
    updateRef.current = update;
    refs.setPositionReference(anchor);
  }, [anchor, refs, update]);

  React.useLayoutEffect(() => {
    if (open) update();
  }, [match, open, update]);

  React.useEffect(() => {
    if (!open || hasAnchorRect) return undefined;

    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView ?? window;
    let frame = 0;
    let attempts = 0;
    const maxAttempts = 10;

    const recover = () => {
      if (
        !refs.floating.current ||
        !anchorCache.resolve(matchRef.current, false)
      ) {
        return false;
      }

      update();

      return true;
    };

    const retry = () => {
      if (recover()) return;

      attempts += 1;
      if (attempts < maxAttempts) {
        frame = view.requestAnimationFrame(retry);
      }
    };

    frame = view.requestAnimationFrame(retry);

    const MutationObserverCtor =
      view.MutationObserver ?? globalThis.MutationObserver;
    const observer =
      editable && MutationObserverCtor
        ? new MutationObserverCtor(() => {
            recover();
          })
        : null;

    if (editable) {
      observer?.observe(editable, {
        characterData: true,
        childList: true,
        subtree: true,
      });
    }

    const unsubscribe = editor.subscribeCommit(() => {
      recover();
    });

    return () => {
      view.cancelAnimationFrame(frame);
      observer?.disconnect();
      unsubscribe();
    };
  }, [anchorCache, editableRef, editor, hasAnchorRect, open, refs, update]);

  React.useEffect(() => {
    if (!open) return undefined;

    return subscribeOutsideFocusDismiss(editableRef, surfaceRef, box.dismiss);
  }, [box, editableRef, open]);

  const onUserScrollRef = React.useRef(onUserScroll);
  const scrollCleanupRef = React.useRef<(() => void) | null>(null);

  React.useLayoutEffect(() => {
    onUserScrollRef.current = onUserScroll;
  });

  React.useEffect(
    () => () => {
      scrollCleanupRef.current?.();
      scrollCleanupRef.current = null;
    },
    []
  );

  const dismissInteraction = useDismiss(context, {
    escapeKey: false,
    outsidePress: (event) =>
      !isEventInside(event, editableRef.current, surfaceRef.current),
  });
  const { getFloatingProps } = useInteractions([dismissInteraction]);
  const floatingRef = useComposedRef(refs.setFloating);
  const setListboxRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (listboxRef.current !== node) {
        scrollCleanupRef.current?.();
        scrollCleanupRef.current = null;
        if (node) {
          const options = { capture: true, passive: true };
          const handleScroll = () => onUserScrollRef.current();

          node.addEventListener('wheel', handleScroll, options);
          node.addEventListener('touchmove', handleScroll, options);
          scrollCleanupRef.current = () => {
            node.removeEventListener('wheel', handleScroll, options);
            node.removeEventListener('touchmove', handleScroll, options);
          };
        }
      }
      listboxRef.current = node;
      if (!hasFooter) surfaceRef.current = node;
      registerContent(node);
    },
    [hasFooter, registerContent]
  );
  const setCardRef = React.useCallback((node: HTMLDivElement | null) => {
    surfaceRef.current = node;
  }, []);

  const isAnchored = open && isPositioned && hasAnchorRect;
  const dataLoading = loading || contentBusyProp ? 'true' : undefined;
  const side = resolvedPlacement.split('-')[0];

  const portalRootOverride = React.useContext(InlineComboboxPortalRootContext);
  const portalRoot = React.useSyncExternalStore(
    noopPortalSubscribe,
    () =>
      resolveOverlayPortalContainer(
        editableRef.current ?? getEditableElement(editor)
      ),
    getServerPortalRoot
  );

  const effectivePortalRoot =
    portalRootOverride === undefined ? portalRoot : portalRootOverride;
  const portalView = effectivePortalRoot?.ownerDocument?.defaultView;
  const htmlPortalRoot =
    effectivePortalRoot &&
    portalView &&
    effectivePortalRoot instanceof portalView.HTMLElement
      ? effectivePortalRoot
      : undefined;

  const menuNode = (
    <div
      ref={floatingRef}
      className={cn(
        'z-500 print:hidden',
        clipped && 'transition-none **:transition-none!'
      )}
      hidden={!open}
      style={{
        ...floatingStyles,
        minWidth: 'max-content',
        pointerEvents: clipped ? 'none' : undefined,
        transform: isAnchored
          ? floatingStyles.transform
          : 'translate(0, -200%)',
        visibility: clipped ? 'hidden' : undefined,
      }}
      {...getFloatingProps()}
    >
      {hasFooter ? (
        <div
          ref={setCardRef}
          className={cn(
            'cn-menu-target cn-menu-translucent flex max-h-[min(25rem,var(--popover-available-height,25rem))] w-[300px] flex-col overflow-hidden rounded-xl bg-popover p-0 text-popover-foreground shadow-md ring-1 ring-foreground/10',
            className
          )}
          role="presentation"
          // Keep the editor focused unless an IME is composing: the blur ends it.
          onMouseDown={(event) => {
            if (!match?.composing) event.preventDefault();
            onMouseDown?.(event);
          }}
        >
          <div
            {...props}
            id={box.listboxId}
            ref={setListboxRef}
            aria-busy={loading || props['aria-busy'] || undefined}
            className={cn(
              'no-scrollbar min-h-0 flex-1 scroll-pt-8 scroll-pb-8 overflow-x-hidden overflow-y-auto px-1 pb-1.5 outline-none',
              hasMoreBelow &&
                'mask-[linear-gradient(to_bottom,black_calc(100%-28px),transparent)]'
            )}
            data-has-more-below={hasMoreBelow ? 'true' : undefined}
            data-loading={dataLoading}
            data-side={side}
            role="listbox"
            tabIndex={-1}
          />
          {footer}
        </div>
      ) : (
        <div
          {...props}
          id={box.listboxId}
          ref={setListboxRef}
          aria-busy={loading || props['aria-busy'] || undefined}
          className={cn(
            'cn-menu-target cn-menu-translucent no-scrollbar max-h-[min(24rem,var(--popover-available-height,24rem))] w-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none',
            className
          )}
          data-loading={dataLoading}
          data-side={side}
          role="listbox"
          tabIndex={-1}
          // Keep the editor focused unless an IME is composing: the blur ends it.
          onMouseDown={(event) => {
            if (!match?.composing) event.preventDefault();
            onMouseDown?.(event);
          }}
        />
      )}
    </div>
  );

  if (effectivePortalRoot && !htmlPortalRoot) {
    return createPortal(menuNode, effectivePortalRoot);
  }

  return (
    <FloatingPortal preserveTabOrder={false} root={htmlPortalRoot}>
      {menuNode}
    </FloatingPortal>
  );
};

const comboboxItemVariants = cva(
  "relative mx-1 flex h-auto min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm text-foreground outline-hidden select-none data-[active-item=true]:bg-accent data-[active-item=true]:text-accent-foreground [&_svg:not([class*='size-'])]:size-4"
);

const InlineComboboxItem = ({
  className,
  complete = true,
  focusEditor = true,
  id: providedId,
  onClick,
  onPointerMove,
  onSelect,
  value,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
  /**
   * When false, clicking or pressing Enter invokes `onClick` without deleting
   * the trigger/query or closing the combobox (for submenu drill-down or
   * deferred anchor-backed actions). Defaults to `true`.
   */
  complete?: boolean;
  focusEditor?: boolean;
  /** Insert the completion. Return false to refuse and keep the query. */
  onSelect?: ComboboxCompletion;
  /** Optional typed identifier mirrored to `getActiveCombobox(editor).activeValue` while active. */
  value?: string;
}) => {
  const editor = useEditor();
  const generatedId = React.useId();
  const id = providedId ?? generatedId;
  const { activeIdStore, box, match, onOptionPointerMove, registerItem } =
    useInlineComboboxContext();
  const hasMatch = Boolean(match);
  const isActive = React.useSyncExternalStore(
    activeIdStore.subscribe,
    () => activeIdStore.get() === id,
    getFalse
  );

  React.useLayoutEffect(() => {
    if (!hasMatch) return undefined;

    return registerItem(id, value);
  }, [hasMatch, id, registerItem, value]);

  if (!match) return null;

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the combobox editor root via aria-activedescendant.
    <div
      {...props}
      id={id}
      aria-selected={isActive}
      className={cn(comboboxItemVariants(), className)}
      data-active-item={isActive ? 'true' : undefined}
      role="option"
      tabIndex={-1}
      onClick={(event) => {
        if (complete) {
          if (!box.complete(match, (tx) => onSelect?.(tx))) return;
          if (focusEditor) plateFocusEditor(editor);
        }
        onClick?.(event);
      }}
      onPointerMove={(event) => {
        onOptionPointerMove(id, event);
        onPointerMove?.(event);
      }}
    />
  );
};

const InlineComboboxEmpty = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const { itemCountStore, setHasEmpty } = useInlineComboboxContext();
  const hasItems = React.useSyncExternalStore(
    itemCountStore.subscribe,
    () => itemCountStore.get() > 0,
    getFalse
  );

  React.useLayoutEffect(() => {
    setHasEmpty(true);

    return () => {
      setHasEmpty(false);
    };
  }, [setHasEmpty]);

  if (hasItems) return null;

  return (
    <div
      className={cn(
        'py-6 text-center text-sm text-muted-foreground',
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
};

type InlineComboboxGroupContextValue = {
  labelId: string;
  setHasLabel: (hasLabel: boolean) => void;
};

const InlineComboboxGroupContext =
  React.createContext<InlineComboboxGroupContextValue | null>(null);

function InlineComboboxGroup({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  ref?: React.Ref<HTMLDivElement>;
}) {
  const labelId = React.useId();
  const groupRef = React.useRef<HTMLDivElement | null>(null);
  const hasLabelRef = React.useRef(false);
  const syncLabel = React.useCallback(() => {
    const node = groupRef.current;

    if (!node) return;
    if (hasLabelRef.current) node.setAttribute('aria-labelledby', labelId);
    else node.removeAttribute('aria-labelledby');
  }, [labelId]);
  const assignGroupRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      groupRef.current = node;
      syncLabel();
    },
    [syncLabel]
  );
  const setGroupRef = useComposedRef(assignGroupRef, ref);
  const value = React.useMemo(
    () => ({
      labelId,
      setHasLabel: (hasLabel: boolean) => {
        hasLabelRef.current = hasLabel;
        syncLabel();
      },
    }),
    [labelId, syncLabel]
  );

  return (
    <InlineComboboxGroupContext value={value}>
      <div
        {...props}
        ref={setGroupRef}
        className={cn(
          'hidden space-y-0.5 overflow-x-clip p-1 text-foreground [&:has([role=option])]:block [[role=group]:has([role=option])~&]:border-t [[role=group]:has([role=option])~&]:border-border/70',
          className
        )}
        role="group"
      />
    </InlineComboboxGroupContext>
  );
}

function InlineComboboxGroupLabel({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const group = React.useContext(InlineComboboxGroupContext);

  React.useLayoutEffect(() => {
    group?.setHasLabel(true);

    return () => {
      group?.setHasLabel(false);
    };
  }, [group]);

  return (
    <div
      {...props}
      id={group?.labelId}
      className={cn(
        'sticky top-0 z-10 -mx-1 bg-popover px-3.5 py-1.5 text-xs font-medium text-muted-foreground',
        className
      )}
    />
  );
}

const useInlineComboboxMatch = () => useInlineComboboxContext().match;

const useInlineComboboxDismiss = () => useInlineComboboxContext().box.dismiss;

export {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  InlineComboboxPortalRoot,
  type RankedOption,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
};
