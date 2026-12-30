'use client';

import {
  autoUpdate,
  detectOverflow,
  flip,
  FloatingPortal,
  limitShift,
  type MiddlewareState,
  offset,
  shift,
  size,
  useFloating,
} from '@floating-ui/react';
import { cn } from 'cn';
import { isComposingKeyEvent } from 'platejs/dom';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  isToolbarSwipe,
  resolveOverlayPortalContainer,
  softKeyboardUp,
  TOUCH_SWIPE_SLOP_PX,
  useToolbarScrollDismiss,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import {
  VISUAL_VIEWPORT_PADDING_PX,
  visualViewportClampMiddleware,
} from '@/registry/hooks/use-floating-rect';

function useComposedRef<T>(
  refA?: React.Ref<T>,
  refB?: React.Ref<T>,
  refC?: React.Ref<T>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      const cleanups: Array<() => void> = [];
      for (const ref of [refA, refB, refC]) {
        if (!ref) continue;
        if (typeof ref === 'function') {
          const cleanup = ref(node);
          cleanups.push(
            typeof cleanup === 'function' ? cleanup : () => ref(null)
          );
        } else {
          ref.current = node;
          cleanups.push(() => {
            ref.current = null;
          });
        }
      }
      if (cleanups.length > 0) {
        return () => {
          for (const cleanup of cleanups) cleanup();
        };
      }
      return undefined;
    },
    [refA, refB, refC]
  );
}

type FloatingAnchor =
  | Element
  | React.ReactElement
  | {
      contextElement?: Element;
      getBoundingClientRect: () => DOMRect | DOMRectReadOnly;
    }
  | null;

type FloatingAnchorTarget = Exclude<FloatingAnchor, React.ReactElement>;

type FloatingContentCallbacks = {
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onFinalFocus?: (event: Event) => void;
  onInitialFocus?: (event: Event) => void;
};

type FloatingReactTreeHandlers = {
  onBlurCapture: () => void;
  onFocusCapture: (event: React.FocusEvent) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onKeyDownCapture: (event: React.KeyboardEvent) => void;
  onPointerDownCapture: () => void;
  onTouchStartCapture: () => void;
};

type FloatingPopoverContextValue = {
  anchor: FloatingAnchorTarget;
  contentCallbacksRef: React.RefObject<FloatingContentCallbacks>;
  escapeHandlerRef: React.RefObject<((event: KeyboardEvent) => void) | null>;
  floatingRef: React.RefObject<HTMLDivElement | null>;
  hostElement: Element | null;
  hostRef: React.RefObject<Element | null>;
  inToolbar: boolean;
  open: boolean;
  pinned: boolean;
  reactTreeHandlers: FloatingReactTreeHandlers;
  setAnchor: React.Dispatch<React.SetStateAction<FloatingAnchorTarget>>;
  setFloatingElement: (node: HTMLDivElement | null) => void;
  setHost: (host: Element | null) => void;
  setOpen: (
    nextOpen: boolean,
    options?: { outsidePress?: boolean; suppressFinalFocus?: boolean }
  ) => void;
};

const openPopoverStack: symbol[] = [];
const handledEscapeEvents = new WeakSet<KeyboardEvent>();

const FloatingPopoverContext = React.createContext<
  FloatingPopoverContextValue | undefined
>(undefined);

function resolveTargetElement(target: EventTarget | null) {
  if (!target || typeof target !== 'object' || !('ownerDocument' in target)) {
    return null;
  }

  const node = target as Node;
  const view = node.ownerDocument?.defaultView;

  if (!view) return null;
  if (node instanceof view.Element) return node;

  return node.parentElement;
}

function matchesInside(
  element: Element | null | undefined,
  predicate: ((target: Element) => boolean) | undefined,
  target: EventTarget | null
) {
  if (element) {
    const NodeClass = element.ownerDocument.defaultView?.Node;

    if (
      !!NodeClass &&
      target instanceof NodeClass &&
      element.contains(target)
    ) {
      return true;
    }
  }

  if (!predicate) return false;

  const targetElement = resolveTargetElement(target);

  return !!targetElement && predicate(targetElement);
}

// Safari with an input method such as WeType can send a tap's click to the
// common ancestor of the previous press and this release, so the element under
// the pointer names the pressed one.
// https://bugs.webkit.org/show_bug.cgi?id=219670
function isPressInside(
  element: Element | null | undefined,
  predicate: ((target: Element) => boolean) | undefined,
  ownerDocument: Document | null | undefined,
  event: Event
) {
  if (!element && !predicate) return false;
  if (matchesInside(element, predicate, event.target)) return true;

  const doc = element?.ownerDocument ?? ownerDocument;
  const defaultView = doc?.defaultView;

  return (
    !!doc &&
    !!defaultView &&
    event instanceof defaultView.MouseEvent &&
    matchesInside(
      element,
      predicate,
      doc.elementFromPoint(event.clientX, event.clientY)
    )
  );
}

function isNodeContained(
  container: Element | null | undefined,
  target: EventTarget | null
) {
  if (!container || !target) return false;

  const NodeClass = container.ownerDocument.defaultView?.Node ?? Node;

  return target instanceof NodeClass && container.contains(target);
}

const INTERACTIVE_CHILD_LAYER_SELECTOR =
  '[role="menu"], [role="listbox"], [role="alertdialog"]';

function hasOtherInteractiveOverlay(
  doc: Document,
  floatingEl: Element | null,
  anchorEl: Element | null
) {
  const isAncestorOverlay = (overlay: Element) =>
    !!anchorEl && isNodeContained(overlay, anchorEl);

  return (
    Array.from(doc.querySelectorAll(INTERACTIVE_CHILD_LAYER_SELECTOR)).some(
      (layer) =>
        layer !== floatingEl &&
        !layer.hasAttribute('hidden') &&
        !isAncestorOverlay(layer)
    ) ||
    Array.from(doc.querySelectorAll('[role="dialog"]')).some(
      (dialog) =>
        dialog !== floatingEl &&
        !dialog.hasAttribute('hidden') &&
        !isNodeContained(floatingEl, dialog) &&
        !isAncestorOverlay(dialog)
    )
  );
}

function getTransformOrigin(placedSide: string, placedAlign: string) {
  const along =
    placedAlign === 'start' ? '0%' : placedAlign === 'end' ? '100%' : '50%';

  if (placedSide === 'top') return `${along} 100%`;
  if (placedSide === 'left') return `100% ${along}`;
  if (placedSide === 'right') return `0% ${along}`;

  return `${along} 0%`;
}

function getDeepActiveElement(doc: Document): Element | null {
  let active = doc.activeElement;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
}

function resolvePortalRoot(
  anchor: FloatingAnchorTarget,
  host: Element | null
): Element | DocumentFragment | null {
  return resolveOverlayPortalContainer(resolveAnchorElement(anchor, host));
}

function focusFirstInside(container: HTMLElement) {
  const doc = container.ownerDocument;
  const active = getDeepActiveElement(doc);

  if (active && container.contains(active)) return;

  const focusable = container.querySelector<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );

  (focusable ?? container).focus({ preventScroll: true });
}

export function runWithOutsideFocusRestore(
  rootEl: Element | null | undefined,
  callback: () => void
) {
  if (!rootEl) {
    callback();
    return;
  }

  rootEl.setAttribute('data-editor-outside-focus-restore', '');
  try {
    callback();
  } finally {
    rootEl.removeAttribute('data-editor-outside-focus-restore');
  }
}

function useFloatingPopoverContext() {
  const context = React.useContext(FloatingPopoverContext);

  if (!context) {
    throw new Error('FloatingPopover parts must be inside FloatingPopover.');
  }

  return context;
}

export function FloatingPopover({
  children,
  defaultOpen = false,
  insideElement,
  isInside,
  onBeforeClose,
  onOpenChange,
  open,
}: React.PropsWithChildren<{
  defaultOpen?: boolean;
  /** Presses on this element or with the pointer over it, and focus moving into it, never dismiss the popover. */
  insideElement?: Element | null;
  /** Return true for targets whose presses and focus never dismiss the popover. */
  isInside?: (target: Element) => boolean;
  modal?: boolean;
  /** Return false to refuse a close from Escape or an outside press. */
  onBeforeClose?: () => boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [anchor, setAnchor] = React.useState<FloatingAnchorTarget>(null);
  const [floatingElement, setFloatingElement] =
    React.useState<HTMLDivElement | null>(null);
  const [hostElement, setHostElement] = React.useState<Element | null>(null);
  const floatingRef = React.useRef<HTMLDivElement | null>(null);
  const hostRef = React.useRef<Element | null>(null);
  const contentCallbacksRef = React.useRef<FloatingContentCallbacks>({});
  const escapeHandlerRef = React.useRef<
    ((event: KeyboardEvent) => void) | null
  >(null);
  const pointerInsideReactTreeRef = React.useRef(false);
  const focusInsideReactTreeRef = React.useRef(false);
  const focusInsideEventsRef = React.useRef(new WeakSet<Event>());
  const focusWasInsideReactTreeRef = React.useRef(false);
  const escapePreventedBeforeReactTreeRef = React.useRef(false);
  const escapePreventedInReactTreeRef = React.useRef(false);
  const suppressFinalFocusRef = React.useRef(false);
  const outsidePressCloseRef = React.useRef(false);
  const ownerDocRef = React.useRef<Document | null>(null);
  const wasOpenRef = React.useRef(false);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);
  const livePropsRef = React.useRef({
    anchor,
    insideElement,
    isInside,
    onBeforeClose,
    onOpenChange,
  });

  React.useInsertionEffect(() => {
    livePropsRef.current = {
      anchor,
      insideElement,
      isInside,
      onBeforeClose,
      onOpenChange,
    };
  });

  const resolvedOpen = open ?? uncontrolledOpen;
  const pinned = open !== undefined && !onOpenChange;

  const setFloating = React.useCallback((node: HTMLDivElement | null) => {
    floatingRef.current = node;
    setFloatingElement(node);
  }, []);

  const setHost = React.useCallback((host: Element | null) => {
    hostRef.current = host;
    setHostElement(host);
  }, []);

  const setOpen = React.useCallback(
    (
      nextOpen: boolean,
      options?: { outsidePress?: boolean; suppressFinalFocus?: boolean }
    ) => {
      if (!nextOpen && livePropsRef.current.onBeforeClose?.() === false) {
        return;
      }

      suppressFinalFocusRef.current =
        !nextOpen && !!options?.suppressFinalFocus;
      outsidePressCloseRef.current = !nextOpen && !!options?.outsidePress;
      setUncontrolledOpen(nextOpen);
      livePropsRef.current.onOpenChange?.(nextOpen);
    },
    []
  );

  const toolbar = useToolbarScrollDismiss(resolvedOpen, hostRef, () => {
    setOpen(false, { suppressFinalFocus: true });
  });

  // Manage open/close focus transitions in useEffect (after parent
  // useLayoutEffect hooks such as openRef updates have committed) without
  // FloatingFocusManager (which injects DOM focus guards inside contenteditable).
  React.useEffect(() => {
    if (pinned) {
      wasOpenRef.current = resolvedOpen;
      return;
    }

    if (!wasOpenRef.current && resolvedOpen && floatingElement) {
      wasOpenRef.current = true;
      suppressFinalFocusRef.current = false;
      outsidePressCloseRef.current = false;

      const doc = floatingElement.ownerDocument;
      const view = doc.defaultView;
      const active = getDeepActiveElement(doc);

      ownerDocRef.current = doc;

      previousFocusRef.current =
        view && active instanceof view.HTMLElement ? active : null;

      const event = new Event('openAutoFocus', { cancelable: true });

      contentCallbacksRef.current.onInitialFocus?.(event);
      if (!event.defaultPrevented) {
        focusFirstInside(floatingElement);
      }
    }
  }, [floatingElement, pinned, resolvedOpen]);

  React.useEffect(() => {
    if (pinned || resolvedOpen || !wasOpenRef.current) return undefined;

    wasOpenRef.current = false;

    const suppress = suppressFinalFocusRef.current;

    suppressFinalFocusRef.current = false;

    const fromOutsidePress = outsidePressCloseRef.current;

    outsidePressCloseRef.current = false;

    const previousFocus = previousFocusRef.current;

    previousFocusRef.current = null;

    if (suppress) return undefined;

    // Defer past the closing pointerdown's default mousedown blur (matching
    // Radix FocusScope) so focus restoration on non-focusable outside clicks
    // and unmount-driven closes sticks.
    const timer = setTimeout(() => {
      const host = hostRef.current;
      const doc =
        host?.ownerDocument ??
        previousFocus?.ownerDocument ??
        ownerDocRef.current ??
        (typeof document !== 'undefined' ? document : null);
      const rootEl = fromOutsidePress ? doc?.documentElement : null;

      runWithOutsideFocusRestore(rootEl, () => {
        const event = new Event('closeAutoFocus', { cancelable: true });

        contentCallbacksRef.current.onFinalFocus?.(event);

        if (!event.defaultPrevented) {
          const active = doc ? getDeepActiveElement(doc) : null;

          if (
            active &&
            active !== doc?.body &&
            !isNodeContained(floatingRef.current, active)
          ) {
            return;
          }

          const target =
            host &&
            host.ownerDocument.defaultView &&
            host instanceof host.ownerDocument.defaultView.HTMLElement &&
            host.isConnected
              ? host
              : previousFocus?.isConnected
                ? previousFocus
                : null;

          target?.focus({ preventScroll: true });
        }
      });
    }, 0);

    return () => clearTimeout(timer);
  }, [pinned, resolvedOpen]);

  React.useEffect(() => {
    if (pinned || !resolvedOpen) {
      pointerInsideReactTreeRef.current = false;
      focusInsideReactTreeRef.current = false;
      focusWasInsideReactTreeRef.current = false;
      return undefined;
    }

    const doc =
      floatingRef.current?.ownerDocument ??
      hostRef.current?.ownerDocument ??
      (typeof document !== 'undefined' ? document : null);

    if (!doc) return undefined;

    const win = doc.defaultView;
    const token = Symbol('floating-popover');

    openPopoverStack.push(token);

    const isInsideAll = (event: Event, target: EventTarget | null) => {
      const { insideElement: insideEl, isInside: insidePred } =
        livePropsRef.current;

      return (
        isNodeContained(floatingRef.current, target) ||
        isNodeContained(hostRef.current, target) ||
        isPressInside(insideEl, insidePred, doc, event)
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      const insideReactTree = pointerInsideReactTreeRef.current;

      pointerInsideReactTreeRef.current = false;

      if (event.pointerType === 'touch') return;
      if (insideReactTree || isInsideAll(event, event.target)) return;

      setOpen(false, { outsidePress: true, suppressFinalFocus: !!toolbar });
    };

    let touchState: {
      inToolbar: boolean;
      moved: boolean;
      startScrollLeft: number;
      startX: number;
      startY: number;
    } | null = null;

    const onTouchStart = (event: TouchEvent) => {
      const insideReactTree = pointerInsideReactTreeRef.current;

      pointerInsideReactTreeRef.current = false;

      if (insideReactTree || isInsideAll(event, event.target)) {
        touchState = null;
        return;
      }

      const touch = event.touches[0];

      touchState = {
        inToolbar: isNodeContained(toolbar, event.target),
        moved: false,
        startScrollLeft: toolbar?.scrollLeft ?? 0,
        startX: touch?.clientX ?? 0,
        startY: touch?.clientY ?? 0,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (isToolbarSwipe(toolbar, event)) {
        if (touchState) touchState.moved = true;
        return;
      }

      if (!touchState) return;

      const touch = event.touches[0] ?? event.changedTouches[0];

      if (
        touch &&
        Math.hypot(
          touch.clientX - touchState.startX,
          touch.clientY - touchState.startY
        ) > TOUCH_SWIPE_SLOP_PX
      ) {
        touchState.moved = true;
      }

      if (touchState.inToolbar) return;

      if (isInsideAll(event, event.target)) {
        touchState = null;
        return;
      }

      touchState = null;
      setOpen(false, { outsidePress: true, suppressFinalFocus: !!toolbar });
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = touchState;

      touchState = null;

      if (!current) return;
      if (current.inToolbar) {
        const scrolled =
          !!toolbar && toolbar.scrollLeft !== current.startScrollLeft;

        if (current.moved || scrolled) return;
        if (isInsideAll(event, event.target)) return;

        setOpen(false, { suppressFinalFocus: true });

        return;
      }

      if (isInsideAll(event, event.target)) return;

      setOpen(false, {
        outsidePress: true,
        suppressFinalFocus: current.moved && !!toolbar,
      });
    };

    const onTouchCancel = () => {
      touchState = null;
    };

    // Listen on window so document-level Escape handlers on portaled child menus run first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        handledEscapeEvents.has(event) ||
        event.key !== 'Escape' ||
        isComposingKeyEvent(event)
      ) {
        return;
      }

      const preventedInReactTree = escapePreventedInReactTreeRef.current;

      escapePreventedInReactTreeRef.current = false;

      if (openPopoverStack.at(-1) !== token) return;

      // A background Radix Tooltip DismissableLayer runs in document capture
      // phase, calls preventDefault() on Escape, and unmounts synchronously
      // before window bubble phase. Yield to pre-existing defaultPrevented
      // only when our React tree or another interactive overlay handled it.
      if (event.defaultPrevented) {
        const targetElement = resolveTargetElement(event.target);
        const targetChildLayer = targetElement?.closest(
          INTERACTIVE_CHILD_LAYER_SELECTOR
        );
        const targetDialog = targetElement?.closest('[role="dialog"]');
        const anchorElement = resolveAnchorElement(
          livePropsRef.current.anchor,
          hostRef.current
        );
        const isAncestorOverlay = (overlay: Element) =>
          !!anchorElement && isNodeContained(overlay, anchorElement);
        const inChildLayer =
          (!!targetChildLayer && targetChildLayer !== floatingRef.current) ||
          (!!targetDialog &&
            !isNodeContained(floatingRef.current, targetElement) &&
            !isAncestorOverlay(targetDialog));
        const otherOverlayOpen = hasOtherInteractiveOverlay(
          doc,
          floatingRef.current,
          anchorElement
        );

        if (preventedInReactTree || inChildLayer || otherOverlayOpen) return;
      }

      handledEscapeEvents.add(event);

      let vetoed = false;
      const { onEscapeKeyDown } = contentCallbacksRef.current;

      if (onEscapeKeyDown) {
        if (event.defaultPrevented) {
          const originalPreventDefault = event.preventDefault.bind(event);

          event.preventDefault = () => {
            vetoed = true;
            originalPreventDefault();
          };
          try {
            onEscapeKeyDown(event);
          } finally {
            delete (event as { preventDefault?: unknown }).preventDefault;
          }
        } else {
          onEscapeKeyDown(event);
          vetoed = event.defaultPrevented;
        }
      }
      if (vetoed) return;

      setOpen(false, { suppressFinalFocus: false });
    };

    const onFocusInCapture = () => {
      focusInsideReactTreeRef.current = false;
    };

    const onFocusIn = (event: FocusEvent) => {
      if (
        focusInsideReactTreeRef.current ||
        focusInsideEventsRef.current.has(event)
      ) {
        return;
      }

      const { insideElement: insideEl, isInside: insidePred } =
        livePropsRef.current;

      const targetEl = resolveTargetElement(event.target);
      const anchorEl = resolveAnchorElement(
        livePropsRef.current.anchor,
        hostRef.current
      );
      const targetEditorContainer = targetEl?.closest(
        '[data-slot="editor-container"]'
      );
      const isHostEditor =
        targetEl?.getAttribute('contenteditable') === 'true' &&
        (isNodeContained(targetEl, anchorEl) ||
          (anchorEl !== null &&
            targetEditorContainer !== null &&
            targetEditorContainer ===
              anchorEl.closest('[data-slot="editor-container"]')));

      if (
        !floatingRef.current ||
        isNodeContained(floatingRef.current, event.target) ||
        isNodeContained(hostRef.current, event.target) ||
        isHostEditor ||
        matchesInside(insideEl, insidePred, event.target)
      ) {
        return;
      }

      if (
        focusWasInsideReactTreeRef.current ||
        (event.relatedTarget &&
          isNodeContained(floatingRef.current, event.relatedTarget))
      ) {
        focusWasInsideReactTreeRef.current = false;
        setOpen(false, { suppressFinalFocus: false });
      }
    };

    const keyTarget = win ?? doc;

    escapeHandlerRef.current = onKeyDown;
    // Bubble phase lets React capture handlers mark portaled descendants first.
    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('touchstart', onTouchStart, { passive: true });
    doc.addEventListener('touchmove', onTouchMove, {
      capture: true,
      passive: true,
    });
    doc.addEventListener('touchend', onTouchEnd, true);
    doc.addEventListener('touchcancel', onTouchCancel, true);
    keyTarget.addEventListener('keydown', onKeyDown as EventListener);
    doc.addEventListener('focusin', onFocusInCapture, true);
    doc.addEventListener('focusin', onFocusIn);

    return () => {
      escapeHandlerRef.current = null;
      const index = openPopoverStack.lastIndexOf(token);

      if (index !== -1) openPopoverStack.splice(index, 1);
      doc.removeEventListener('pointerdown', onPointerDown);
      doc.removeEventListener('touchstart', onTouchStart);
      doc.removeEventListener('touchmove', onTouchMove, true);
      doc.removeEventListener('touchend', onTouchEnd, true);
      doc.removeEventListener('touchcancel', onTouchCancel, true);
      keyTarget.removeEventListener('keydown', onKeyDown as EventListener);
      doc.removeEventListener('focusin', onFocusInCapture, true);
      doc.removeEventListener('focusin', onFocusIn);
    };
  }, [pinned, resolvedOpen, setOpen, toolbar]);

  const reactTreeHandlers = React.useMemo<FloatingReactTreeHandlers>(
    () => ({
      onBlurCapture: () => {
        focusInsideReactTreeRef.current = false;
      },
      onFocusCapture: (event) => {
        focusInsideReactTreeRef.current = true;
        focusInsideEventsRef.current.add(event.nativeEvent);
        focusWasInsideReactTreeRef.current = true;
      },
      onKeyDown: (event) => {
        if (event.key !== 'Escape') return;

        if (
          event.defaultPrevented &&
          !escapePreventedBeforeReactTreeRef.current
        ) {
          escapePreventedInReactTreeRef.current = true;

          return;
        }

        // Handle Escape in React bubble phase (after child inputs, before
        // ancestor React stopPropagation boundaries or document-level overlays)
        // when nested in an ancestor overlay or when the event originated inside
        // this popover with no child interactive overlay open.
        const anchorElement = resolveAnchorElement(
          livePropsRef.current.anchor,
          hostRef.current
        );
        const overlayLayer = getAnchorOverlayLayer(anchorElement);
        const floatingEl = floatingRef.current;
        const doc = floatingEl?.ownerDocument;
        const canHandleInReactTree =
          overlayLayer !== 'none' ||
          (isNodeContained(floatingEl, event.target) &&
            (!doc ||
              !hasOtherInteractiveOverlay(doc, floatingEl, anchorElement)));

        if (
          canHandleInReactTree &&
          (!event.defaultPrevented ||
            escapePreventedBeforeReactTreeRef.current) &&
          !isComposingKeyEvent(event.nativeEvent) &&
          !handledEscapeEvents.has(event.nativeEvent)
        ) {
          escapeHandlerRef.current?.(event.nativeEvent);

          if (handledEscapeEvents.has(event.nativeEvent)) {
            if (overlayLayer !== 'none') {
              event.nativeEvent.stopPropagation();
            }
            event.stopPropagation();
          }
        }
      },
      onKeyDownCapture: (event) => {
        if (event.key === 'Escape') {
          escapePreventedBeforeReactTreeRef.current = event.defaultPrevented;
        }
      },
      onPointerDownCapture: () => {
        pointerInsideReactTreeRef.current = true;
      },
      onTouchStartCapture: () => {
        pointerInsideReactTreeRef.current = true;
      },
    }),
    []
  );

  const context = React.useMemo<FloatingPopoverContextValue>(
    () => ({
      anchor,
      contentCallbacksRef,
      escapeHandlerRef,
      floatingRef,
      hostElement,
      hostRef,
      inToolbar: Boolean(toolbar),
      open: resolvedOpen,
      pinned,
      reactTreeHandlers,
      setAnchor,
      setFloatingElement: setFloating,
      setHost,
      setOpen,
    }),
    [
      anchor,
      hostElement,
      pinned,
      reactTreeHandlers,
      resolvedOpen,
      setFloating,
      setHost,
      setOpen,
      toolbar,
    ]
  );

  return (
    <FloatingPopoverContext.Provider value={context}>
      {children}
    </FloatingPopoverContext.Provider>
  );
}

export function FloatingPopoverAnchor({
  element,
}: {
  element: FloatingAnchor;
}) {
  const { escapeHandlerRef, setAnchor, setHost } = useFloatingPopoverContext();
  const reactElement = React.isValidElement(element)
    ? (element as React.ReactElement<{
        onKeyDown?: React.KeyboardEventHandler;
        ref?: React.Ref<Element>;
      }>)
    : null;
  const ref = useComposedRef(reactElement?.props.ref, setAnchor, setHost);

  React.useLayoutEffect(() => {
    if (React.isValidElement(element)) return undefined;

    setAnchor(element);
    setHost(
      element && 'ownerDocument' in element && element.nodeType === 1
        ? element
        : null
    );

    return () => {
      setAnchor(null);
      setHost(null);
    };
  }, [element, setAnchor, setHost]);

  return reactElement
    ? React.cloneElement(reactElement, {
        onKeyDown: (event: React.KeyboardEvent) => {
          const wasPreventedBefore = event.defaultPrevented;
          reactElement.props.onKeyDown?.(event);
          if (event.key !== 'Escape') return;
          if (event.defaultPrevented && !wasPreventedBefore) {
            handledEscapeEvents.add(event.nativeEvent);
            return;
          }
          escapeHandlerRef.current?.(event.nativeEvent);
        },
        ref,
      })
    : null;
}

export function FloatingPopoverTrigger({
  children,
}: {
  children: React.ReactElement;
}) {
  const { escapeHandlerRef, open, pinned, setAnchor, setHost, setOpen } =
    useFloatingPopoverContext();
  const trigger = children as React.ReactElement<{
    'aria-expanded'?: boolean;
    'aria-haspopup'?: React.AriaAttributes['aria-haspopup'];
    onClick?: React.MouseEventHandler;
    onKeyDown?: React.KeyboardEventHandler;
    ref?: React.Ref<Element>;
  }>;
  const ref = useComposedRef(trigger.props.ref, setAnchor, setHost);

  return React.cloneElement(trigger, {
    'aria-expanded': pinned ? undefined : open,
    'aria-haspopup': pinned ? undefined : 'dialog',
    onClick: (event: React.MouseEvent) => {
      trigger.props.onClick?.(event);
      if (pinned || event.defaultPrevented) return;

      setOpen(!open);
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      const wasPreventedBefore = event.defaultPrevented;
      trigger.props.onKeyDown?.(event);
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !wasPreventedBefore) {
        handledEscapeEvents.add(event.nativeEvent);
        return;
      }
      escapeHandlerRef.current?.(event.nativeEvent);
    },
    ref,
  });
}

const anchorTokens = new WeakMap<object, number>();
let nextAnchorToken = 1;

const getAnchorToken = (target: object): number => {
  let token = anchorTokens.get(target);
  if (token === undefined) {
    nextAnchorToken += 1;
    token = nextAnchorToken;
    anchorTokens.set(target, token);
  }
  return token;
};

const SOFT_KEYBOARD_REVEAL_DELAY_MS = 200;

function getAnchorOverlayLayer(
  element: Element | null
): 'none' | 'popover' | 'top-layer' {
  if (!element) return 'none';

  try {
    if (element.closest(':popover-open')) return 'top-layer';
  } catch {
    // Ignore engines without :popover-open selector support.
  }

  if (element.closest('[data-slot="popover-content"]')) return 'popover';

  return 'none';
}

function resolveAnchorElement(
  anchor: FloatingAnchorTarget,
  host: Element | null
): Element | null {
  if (anchor && 'ownerDocument' in anchor && anchor.nodeType === 1) {
    return anchor;
  }

  if (anchor && 'contextElement' in anchor && anchor.contextElement) {
    return anchor.contextElement;
  }

  return host;
}

function scrollAnchorIntoVisualViewport(
  anchor: Element | null,
  view: Window,
  deltaY: number
) {
  let remaining = deltaY;
  let current = anchor?.parentElement ?? null;

  while (current && Math.abs(remaining) > 1) {
    const { overflowY } = view.getComputedStyle(current);

    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      current.scrollHeight > current.clientHeight
    ) {
      const before = current.scrollTop;

      current.scrollTop += remaining;
      remaining -= current.scrollTop - before;
    }

    current = current.parentElement;
  }

  if (Math.abs(remaining) > 1) {
    view.scrollBy({ behavior: 'instant', top: remaining });
  }
}

const POPOVER_EDGE_PADDING_PX = 8;
const DOCK_VIEWPORT_MIN_HEIGHT_PX = 240;

function findVerticalDockBoundary(
  anchorEl: Element | null,
  explicitBoundary: Element | null | undefined
): Element | undefined {
  const view = (explicitBoundary ?? anchorEl)?.ownerDocument?.defaultView;
  if (!view) return explicitBoundary ?? undefined;

  if (explicitBoundary) {
    const { overflowY } = view.getComputedStyle(explicitBoundary);
    if (
      overflowY === 'auto' ||
      overflowY === 'scroll' ||
      overflowY === 'overlay'
    ) {
      return explicitBoundary;
    }
  }

  const editorContainer =
    explicitBoundary ?? anchorEl?.closest('[data-slot="editor-container"]');
  let current = editorContainer ?? anchorEl?.parentElement ?? null;
  let bestEl: Element | undefined;
  let bestBottom = view.innerHeight;

  while (
    current &&
    current !== view.document.body &&
    current !== view.document.documentElement
  ) {
    if (current.getAttribute('data-table-scroll') !== 'true') {
      const { overflowY } = view.getComputedStyle(current);
      const scrollsY =
        overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay';

      if (scrollsY) {
        const rect = current.getBoundingClientRect();
        const isScrollViewport =
          current.scrollHeight > current.clientHeight + 1 ||
          (current !== editorContainer &&
            rect.height >= DOCK_VIEWPORT_MIN_HEIGHT_PX &&
            rect.bottom > 0 &&
            rect.bottom <= view.innerHeight);

        if (isScrollViewport && rect.bottom > 0 && rect.bottom <= bestBottom) {
          bestBottom = rect.bottom;
          bestEl = current;
        }
      }
    }

    current = current.parentElement;
  }

  return bestEl ?? explicitBoundary ?? undefined;
}

/**
 * Keeps popovers inside a padded boundary's content column (such as an editor's
 * horizontal text padding) without overflowing narrow panes.
 */
function resolveBoundaryShiftPadding(
  boundary: Element | null | undefined,
  floatingWidth: number
): number | { bottom: number; left: number; right: number; top: number } {
  if (!boundary || floatingWidth <= 0) return POPOVER_EDGE_PADDING_PX;

  const view = boundary.ownerDocument?.defaultView;
  if (!view) return POPOVER_EDGE_PADDING_PX;

  const style = view.getComputedStyle(boundary);
  const desiredLeft = Math.max(
    POPOVER_EDGE_PADDING_PX,
    Number.parseFloat(style.paddingLeft) || 0
  );
  const desiredRight = Math.max(
    POPOVER_EDGE_PADDING_PX,
    Number.parseFloat(style.paddingRight) || 0
  );

  if (
    desiredLeft === POPOVER_EDGE_PADDING_PX &&
    desiredRight === POPOVER_EDGE_PADDING_PX
  ) {
    return POPOVER_EDGE_PADDING_PX;
  }

  const rect = boundary.getBoundingClientRect();
  if (rect.width <= 0) return POPOVER_EDGE_PADDING_PX;

  const visibleWidth = Math.min(
    rect.width,
    Math.max(0, Math.min(view.innerWidth, rect.right) - Math.max(0, rect.left))
  );
  const availableExtra = Math.max(0, visibleWidth - floatingWidth);

  if (desiredLeft + desiredRight <= availableExtra) {
    return {
      bottom: POPOVER_EDGE_PADDING_PX,
      left: desiredLeft,
      right: desiredRight,
      top: POPOVER_EDGE_PADDING_PX,
    };
  }

  if (availableExtra <= POPOVER_EDGE_PADDING_PX * 2) {
    const pad = Math.floor(availableExtra / 2);

    return {
      bottom: POPOVER_EDGE_PADDING_PX,
      left: pad,
      right: pad,
      top: POPOVER_EDGE_PADDING_PX,
    };
  }

  const extraAboveMin = availableExtra - POPOVER_EDGE_PADDING_PX * 2;
  const desiredExtraLeft = desiredLeft - POPOVER_EDGE_PADDING_PX;
  const desiredExtraRight = desiredRight - POPOVER_EDGE_PADDING_PX;
  const scale = extraAboveMin / (desiredExtraLeft + desiredExtraRight);

  return {
    bottom: POPOVER_EDGE_PADDING_PX,
    left: Math.floor(POPOVER_EDGE_PADDING_PX + desiredExtraLeft * scale),
    right: Math.floor(POPOVER_EDGE_PADDING_PX + desiredExtraRight * scale),
    top: POPOVER_EDGE_PADDING_PX,
  };
}

export function FloatingPopoverContent({
  align = 'center',
  alignOffset,
  anchorHidden = false,
  boundary,
  className,
  collisionBehavior = 'flip',
  disableFlip = false,
  onEscapeKeyDown,
  onFinalFocus,
  onInitialFocus,
  onPlaced,
  ref,
  repositionKey,
  side = 'bottom',
  sideOffset = 4,
  style,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  /** Hides the open popover and lets clicks through, without closing it. */
  anchorHidden?: boolean;
  /** Optional clipping boundary for shift and flip positioning. */
  boundary?: Element | null;
  /** Keep the popover on its preferred side and dock at the visible edge instead of flipping onto the opposite side. */
  collisionBehavior?: 'dock' | 'flip';
  /** Disables flip middleware so size() clamps content to the remaining viewport height. */
  disableFlip?: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onFinalFocus?: (event: Event) => void;
  onInitialFocus?: (event: Event) => void;
  /** Called after the content has been positioned against its anchor. */
  onPlaced?: () => void;
  /** Recomputes popover placement when anchor layout shifts without resizing. */
  repositionKey?: unknown;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const {
    anchor,
    contentCallbacksRef,
    hostElement,
    hostRef,
    inToolbar,
    open,
    pinned,
    reactTreeHandlers,
    setFloatingElement,
  } = useFloatingPopoverContext();
  const expectedAnchorToken = anchor ? getAnchorToken(anchor) : null;
  const placedTokenRef = React.useRef<number | null>(null);
  const onPlacedRef = React.useRef(onPlaced);
  const clampedDeltaRef = React.useRef(0);
  const {
    floatingStyles,
    isPositioned,
    middlewareData,
    placement,
    refs,
    update,
  } = useFloating({
    middleware: [
      offset({ alignmentAxis: alignOffset, mainAxis: sideOffset }),
      collisionBehavior === 'dock'
        ? {
            fn: async (state: MiddlewareState) => {
              const { reference } = state.elements;
              const referenceEl =
                'ownerDocument' in reference && reference.nodeType === 1
                  ? reference
                  : 'contextElement' in reference && reference.contextElement
                    ? reference.contextElement
                    : null;
              const dockBoundary = findVerticalDockBoundary(
                referenceEl,
                boundary
              );
              const overflow = await detectOverflow(state, {
                boundary: dockBoundary,
                padding: POPOVER_EDGE_PADDING_PX,
                rootBoundary: 'viewport',
              });
              const [placed] = state.placement.split('-');

              if (placed === 'bottom' && overflow.bottom > 0) {
                return {
                  y: Math.max(
                    state.rects.reference.y,
                    state.y - overflow.bottom
                  ),
                };
              }
              if (placed === 'top' && overflow.top > 0) {
                return {
                  y: Math.min(
                    state.rects.reference.y +
                      state.rects.reference.height -
                      state.rects.floating.height,
                    state.y + overflow.top
                  ),
                };
              }
              if (placed === 'right' && overflow.right > 0) {
                return {
                  x: Math.max(
                    state.rects.reference.x,
                    state.x - overflow.right
                  ),
                };
              }
              if (placed === 'left' && overflow.left > 0) {
                return {
                  x: Math.min(
                    state.rects.reference.x +
                      state.rects.reference.width -
                      state.rects.floating.width,
                    state.x + overflow.left
                  ),
                };
              }

              return {};
            },
            name: 'dockMainAxis',
            options: { boundary: boundary ?? null, collisionBehavior },
          }
        : !disableFlip && flip({ padding: POPOVER_EDGE_PADDING_PX }),
      {
        fn: (state) =>
          shift({
            boundary: boundary ?? undefined,
            crossAxis: false,
            limiter: limitShift(),
            padding: resolveBoundaryShiftPadding(
              boundary,
              state.rects.floating.width
            ),
          }).fn(state),
        name: 'shift',
        // Plain options let Floating UI's deepEqual detect late-mounted boundary elements.
        options: { boundary: boundary ?? null },
      },
      visualViewportClampMiddleware({
        enabled: !pinned && !anchorHidden,
        padding: VISUAL_VIEWPORT_PADDING_PX,
      }),
      size({
        padding: POPOVER_EDGE_PADDING_PX,
        apply: ({ availableHeight, elements, rects }) => {
          const doc = elements.floating.ownerDocument;
          const viewportHeight = doc.defaultView?.visualViewport?.height;
          const visualMax = viewportHeight
            ? Math.max(
                0,
                Math.floor(viewportHeight - VISUAL_VIEWPORT_PADDING_PX * 2)
              )
            : 0;
          const resolvedAvailableHeight =
            !pinned && !anchorHidden && visualMax > 0 && softKeyboardUp(doc)
              ? availableHeight > 0
                ? Math.min(availableHeight, visualMax)
                : visualMax
              : availableHeight;

          elements.floating.style.setProperty(
            '--floating-popover-anchor-width',
            `${rects.reference.width}px`
          );
          elements.floating.style.setProperty(
            '--floating-popover-available-height',
            `${resolvedAvailableHeight}px`
          );
          if (boundary) {
            const boundaryWidth = Math.max(
              0,
              Math.floor(
                boundary.getBoundingClientRect().width -
                  POPOVER_EDGE_PADDING_PX * 2
              )
            );
            elements.floating.style.setProperty(
              '--floating-popover-boundary-width',
              `${boundaryWidth}px`
            );
          } else {
            elements.floating.style.removeProperty(
              '--floating-popover-boundary-width'
            );
          }
        },
      }),
      {
        fn: ({ elements }) => {
          const refEl = elements.reference;
          const token =
            anchorTokens.get(refEl) ??
            ('contextElement' in refEl && refEl.contextElement
              ? (anchorTokens.get(refEl.contextElement) ?? null)
              : null);

          return { data: { token } };
        },
        name: 'placedAnchor',
      },
    ],
    open: open && !!anchor,
    placement: align === 'center' ? side : `${side}-${align}`,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
  });
  const [placedSide, placedAlign = 'center'] = placement.split('-');
  const [floatingNode, setFloatingNode] = React.useState<HTMLElement | null>(
    null
  );
  const floatingRef = useComposedRef(refs.setFloating, setFloatingNode);
  const contentRef = useComposedRef(ref, setFloatingElement);
  const clampedDeltaY =
    (
      middlewareData.visualViewportClamp as
        | { clampedDeltaY?: number }
        | undefined
    )?.clampedDeltaY ?? 0;

  React.useInsertionEffect(() => {
    clampedDeltaRef.current = clampedDeltaY;
    onPlacedRef.current = onPlaced;
    contentCallbacksRef.current = {
      onEscapeKeyDown,
      onFinalFocus,
      onInitialFocus,
    };
  });

  React.useLayoutEffect(() => {
    refs.setPositionReference(anchor);
  }, [anchor, refs]);

  React.useLayoutEffect(() => {
    if (!open || !anchor || repositionKey === undefined) return;
    update();
  }, [anchor, open, repositionKey, update]);

  const measuredToken =
    (middlewareData.placedAnchor as { token?: number | null } | undefined)
      ?.token ?? null;

  React.useEffect(() => {
    if (expectedAnchorToken === null || !open) {
      placedTokenRef.current = null;
      return;
    }
    if (
      !isPositioned ||
      measuredToken !== expectedAnchorToken ||
      placedTokenRef.current === expectedAnchorToken
    ) {
      return;
    }

    placedTokenRef.current = expectedAnchorToken;
    onPlacedRef.current?.();
  }, [expectedAnchorToken, isPositioned, measuredToken, open]);

  const anchorDoc =
    resolveAnchorElement(anchor, null)?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  React.useEffect(() => {
    if (pinned || !anchorDoc) return undefined;

    return watchViewport(anchorDoc);
  }, [anchorDoc, pinned]);

  React.useEffect(() => {
    if (pinned || !open || !anchor || anchorHidden) return undefined;

    const anchorEl = resolveAnchorElement(anchor, hostRef.current);
    const doc =
      anchorEl?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    const view = doc?.defaultView;
    const viewport = view?.visualViewport;

    if (!doc || !view || !viewport) return undefined;

    let revealTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const reveal = () => {
      revealTimer = undefined;
      if (!softKeyboardUp(doc)) return;

      const delta = clampedDeltaRef.current;

      if (Math.abs(delta) <= 1) return;

      scrollAnchorIntoVisualViewport(anchorEl, view, delta);
      update();
    };
    const scheduleReveal = (delay: number) => {
      globalThis.clearTimeout(revealTimer);
      revealTimer = globalThis.setTimeout(reveal, delay);
    };
    const onViewportChange = () => {
      update();
      if (softKeyboardUp(doc)) {
        scheduleReveal(SOFT_KEYBOARD_REVEAL_DELAY_MS);
      }
    };

    if (isPositioned && softKeyboardUp(doc)) {
      scheduleReveal(0);
    }

    viewport.addEventListener('resize', onViewportChange);
    viewport.addEventListener('scroll', onViewportChange);

    return () => {
      globalThis.clearTimeout(revealTimer);
      viewport.removeEventListener('resize', onViewportChange);
      viewport.removeEventListener('scroll', onViewportChange);
    };
  }, [anchor, anchorHidden, hostRef, isPositioned, open, pinned, update]);

  const hostRoot = resolveOverlayPortalContainer(hostElement);
  const hostLayer = getAnchorOverlayLayer(
    resolveAnchorElement(anchor, hostElement)
  );
  const anchorLayer = getAnchorOverlayLayer(resolveAnchorElement(anchor, null));
  const overlayLayer = anchorLayer !== 'none' ? anchorLayer : hostLayer;
  const useTopLayer = overlayLayer === 'top-layer';

  // Anchors inside a native top-layer popover (e.g. @ui-sdk PopoverContent)
  // paint above document-layer z-index values, so promote this popover too.
  React.useLayoutEffect(() => {
    if (!open || !anchor || !useTopLayer || !floatingNode) return undefined;
    if (typeof floatingNode.showPopover !== 'function') return undefined;

    try {
      if (!floatingNode.matches(':popover-open')) {
        floatingNode.showPopover();
      }
    } catch {
      return undefined;
    }

    update();

    return () => {
      try {
        if (floatingNode.matches(':popover-open')) {
          floatingNode.hidePopover();
        }
      } catch {
        // Already closed or detached.
      }
    };
  }, [anchor, floatingNode, open, update, useTopLayer]);

  if (!open || !anchor) return null;

  const portalRoot = resolvePortalRoot(anchor, null) ?? hostRoot;
  const portalView = portalRoot?.ownerDocument?.defaultView;
  const htmlPortalRoot =
    portalRoot && portalView && portalRoot instanceof portalView.HTMLElement
      ? portalRoot
      : undefined;

  const popoverNode = (
    <div
      ref={floatingRef}
      className={cn(
        'isolate print:hidden',
        overlayLayer === 'popover' ? 'z-[60]' : 'z-50',
        useTopLayer &&
          'inset-auto m-0 overflow-visible border-0 bg-transparent p-0'
      )}
      data-slot="floating-popover"
      popover={useTopLayer ? 'manual' : undefined}
      {...reactTreeHandlers}
      style={{
        ...floatingStyles,
        minWidth: 'max-content',
        transform: isPositioned
          ? floatingStyles.transform
          : 'translate(0, -200%)',
        // A modal dialog or drawer below turns off pointer events on the body.
        ...(anchorHidden
          ? { pointerEvents: 'none', visibility: 'hidden' }
          : { pointerEvents: 'auto' }),
      }}
    >
      <div
        data-align={placedAlign}
        data-editor-keep-selection-visible={inToolbar ? '' : undefined}
        data-open=""
        data-side={placedSide}
        data-state="open"
        role={pinned ? undefined : 'dialog'}
        tabIndex={pinned ? undefined : -1}
        {...props}
        ref={contentRef}
        className={cn(
          'cn-popover-content z-50 w-72 outline-hidden transition-none',
          className,
          // Visibility is transitionable, so each element inside waits out its
          // own transition duration before the inherited hide stops its paint.
          anchorHidden && 'transition-none **:transition-none!'
        )}
        style={{
          transformOrigin: getTransformOrigin(placedSide, placedAlign),
          ...style,
          animation: isPositioned ? undefined : 'none',
        }}
      />
    </div>
  );

  if (portalRoot && !htmlPortalRoot) {
    return createPortal(popoverNode, portalRoot);
  }

  return <FloatingPortal root={htmlPortalRoot}>{popoverNode}</FloatingPortal>;
}
