'use client';

import { cn } from 'cn';
import { getActiveElement, isComposingKeyEvent } from 'platejs/dom';
import * as React from 'react';

import {
  isToolbarSwipe,
  listen,
  watchViewport,
} from '@/registry/components/editor/keyboard-bar';
import {
  contextOf,
  elementOf,
  hasOtherOverlay,
  holds,
  isNode,
  type OverlayAnchor,
  OverlayHost,
  type OverlayHostProps,
  overlayLayerOf,
  resolveOverlayPortalContainer,
  runWithOutsideFocusRestore,
  useComposedRef,
} from '@/registry/components/editor/overlay-host';
import { useToolbarScrollDismiss } from '@/registry/components/editor/toolbar-overlay';

export { runWithOutsideFocusRestore };

/** Tracks whether focus currently sits inside `popoverRef` across capture-phase focus transitions. */
export function usePopoverFocused(
  popoverRef: React.RefObject<HTMLElement | null>,
  host: HTMLElement | null
): boolean {
  const focusedRef = React.useRef(false);
  const subscribe = React.useCallback(
    (notify: () => void) => {
      const doc =
        host?.ownerDocument ??
        popoverRef.current?.ownerDocument ??
        (typeof document !== 'undefined' ? document : null);
      if (!doc) return () => undefined;

      const sync = (next: boolean) => {
        if (focusedRef.current === next) return;
        focusedRef.current = next;
        notify();
      };
      const onFocusIn = (event: FocusEvent) => {
        const el = popoverRef.current;
        sync(
          Boolean(
            el?.isConnected &&
            event.target instanceof Node &&
            el.contains(event.target)
          )
        );
      };
      const onFocusOut = (event: FocusEvent) => {
        const el = popoverRef.current;
        const next = event.relatedTarget;
        sync(
          Boolean(el?.isConnected && next instanceof Node && el.contains(next))
        );
      };

      doc.addEventListener('focusin', onFocusIn, true);
      doc.addEventListener('focusout', onFocusOut, true);
      return () => {
        doc.removeEventListener('focusin', onFocusIn, true);
        doc.removeEventListener('focusout', onFocusOut, true);
      };
    },
    [host, popoverRef]
  );
  const getSnapshot = React.useCallback(() => {
    const el = popoverRef.current;
    if (!el?.isConnected) return false;
    const active = el.ownerDocument.activeElement;
    return focusedRef.current || (active !== null && el.contains(active));
  }, [popoverRef]);

  return React.useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Cancels a pending hover open/close timer for an anchored diagnostic popover. */
export const clearPopoverHoverTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>
): void => {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
  kindRef.current = null;
};

/** Restarts a hover open/close timer for an anchored diagnostic popover. */
export const restartPopoverHoverTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>,
  kind: 'close' | 'open',
  delayMs: number,
  callback: () => void
): void => {
  clearPopoverHoverTimer(ref, kindRef);
  kindRef.current = kind;
  ref.current = window.setTimeout(() => {
    ref.current = null;
    kindRef.current = null;
    callback();
  }, delayMs);
};

/** Whether a keyboard shortcut should reopen a dismissed diagnostic popover. */
export const isDiagnosticPopoverReopenKey = (event: KeyboardEvent): boolean =>
  event.key === 'F8' ||
  (event.altKey && (event.key?.toLowerCase() === 'c' || event.code === 'KeyC'));

/** Runs `restore` when keyboard focus currently sits inside `popoverRef`. */
export const restoreFocusFromPopover = (
  popoverRef: React.RefObject<HTMLElement | null>,
  restore: () => void
): void => {
  const el = popoverRef.current;
  if (el?.contains(el.ownerDocument.activeElement)) restore();
};

type ContentCallbacks = {
  /** Return false to ignore Escape without closing or preventing default. */
  onEscapeKeyDown?: (event: KeyboardEvent) => boolean | void;
  onFinalFocus?: (event: Event) => void;
  onInitialFocus?: (event: Event) => void;
};
type CloseReason = { outsidePress?: boolean; suppressFinalFocus?: boolean };

const FloatingPopoverContext = React.createContext<ReturnType<
  typeof useFloatingPopover
> | null>(null);

function useFloatingPopoverContext() {
  const context = React.useContext(FloatingPopoverContext);
  if (!context) {
    throw new Error('FloatingPopover parts must be inside FloatingPopover.');
  }

  return context;
}

/** Open popovers, with the last one on top. */
const openPopovers: symbol[] = [];
const handledEscapes = new WeakSet<Event>();

type FloatingPopoverOptions = {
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
};

function useFloatingPopover(options: FloatingPopoverOptions) {
  const { insideElement, isInside, onBeforeClose, onOpenChange } = options;
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(
    options.defaultOpen ?? false
  );
  const [anchor, setAnchor] = React.useState<OverlayAnchor | null>(null);
  const [content, setContent] = React.useState<HTMLElement | null>(null);
  const [token] = React.useState(() => Symbol('floating-popover'));
  const open = options.open ?? uncontrolledOpen;
  // Nobody hears about a close, so nothing here closes it.
  const pinned = options.open !== undefined && !onOpenChange;
  const context = contextOf(anchor);
  const host = isNode(anchor) ? anchor : null;

  const callbacksRef = React.useRef<ContentCallbacks>({});
  const closeReasonRef = React.useRef<CloseReason>({});
  const hostRef = React.useRef<Element | null>(null);
  /** Events that went through the React tree of the popover, which holds the menus that open from it. */
  const treeEventsRef = React.useRef(new WeakSet<Event>());
  const focusWasInsideRef = React.useRef(false);
  const escapeWasPreventedRef = React.useRef(false);
  const openedFromRef = React.useRef<Element | null | undefined>(undefined);

  React.useInsertionEffect(() => {
    hostRef.current = host;
  });

  const setOpen = (next: boolean, reason: CloseReason = {}) => {
    if (!next && onBeforeClose?.() === false) return false;
    closeReasonRef.current = reason;
    setUncontrolledOpen(next);
    onOpenChange?.(next);
    return true;
  };
  const toolbar = useToolbarScrollDismiss(open, hostRef, () =>
    setOpen(false, { suppressFinalFocus: true })
  );

  const closeOnEscape = (event: KeyboardEvent) => {
    if (
      pinned ||
      !open ||
      event.key !== 'Escape' ||
      handledEscapes.has(event) ||
      openPopovers.at(-1) !== token ||
      isComposingKeyEvent(event) ||
      // A tooltip in the background prevents the default and unmounts, so only an overlay that is still there counts.
      (event.defaultPrevented && hasOtherOverlay(content, context))
    ) {
      return false;
    }
    handledEscapes.add(event);

    let isVetoed = false;
    let isIgnored = false;
    const prevent = event.preventDefault.bind(event);
    event.preventDefault = () => {
      isVetoed = true;
      prevent();
    };
    try {
      isIgnored = callbacksRef.current.onEscapeKeyDown?.(event) === false;
    } finally {
      delete (event as Partial<KeyboardEvent>).preventDefault;
    }
    if (isVetoed) return true;
    if (isIgnored || !setOpen(false)) return false;
    prevent();
    return true;
  };

  const isOwnTarget = (target: EventTarget | null) => {
    const element = elementOf(target);

    return (
      [content, host, insideElement].some((each) => holds(each, target)) ||
      (!!element && !!isInside?.(element))
    );
  };
  const isOwnPress = (event: MouseEvent | TouchEvent) => {
    if (treeEventsRef.current.has(event) || isOwnTarget(event.target)) {
      return true;
    }
    // Safari with an input method such as WeType can send a tap's click to the
    // common ancestor of the previous press and this release, so the element
    // under the pointer names the pressed one.
    // https://bugs.webkit.org/show_bug.cgi?id=219670
    const doc = elementOf(event.target)?.ownerDocument;
    if (!('clientX' in event) || !doc || (!insideElement && !isInside)) {
      return false;
    }
    const hit = doc.elementFromPoint(event.clientX, event.clientY);

    return holds(insideElement, hit) || (!!hit && !!isInside?.(hit));
  };
  const closeOutside = () =>
    setOpen(false, { outsidePress: true, suppressFinalFocus: !!toolbar });

  const touchRef = React.useRef<{ left: number; moved: boolean } | null>(null);
  const onPress = React.useEffectEvent((event: PointerEvent) => {
    if (event.pointerType !== 'touch' && !isOwnPress(event)) closeOutside();
  });
  const onTouch = React.useEffectEvent((event: TouchEvent) => {
    const touch = touchRef.current;
    if (event.type === 'touchstart') {
      const start = { left: toolbar?.scrollLeft ?? 0, moved: false };
      touchRef.current = isOwnPress(event) ? null : start;
      return;
    }
    if (!touch) return;
    // A swipe scrolls the toolbar, and only a tap on it closes the popover.
    if (isToolbarSwipe(toolbar, event)) {
      if (event.type === 'touchmove') touch.moved = true;
      if (event.type === 'touchmove') return;
      touchRef.current = null;
      if (touch.moved || toolbar?.scrollLeft !== touch.left) return;
      if (!isOwnPress(event)) setOpen(false, { suppressFinalFocus: true });
      return;
    }
    touchRef.current = null;
    if (event.type === 'touchcancel' || isOwnPress(event)) return;
    if (event.type === 'touchmove') closeOutside();
    else setOpen(false, { outsidePress: true });
  });
  const onFocusIn = React.useEffectEvent((event: FocusEvent) => {
    if (treeEventsRef.current.has(event) || !content) return;

    const target = elementOf(event.target);
    const container = target?.closest('[data-slot="editor-container"]');
    const isHostEditor =
      target?.getAttribute('contenteditable') === 'true' &&
      (holds(target, context) || (!!container && holds(container, context)));
    const wasInside =
      focusWasInsideRef.current || holds(content, event.relatedTarget);
    if (!wasInside || isHostEditor || isOwnTarget(event.target)) return;
    focusWasInsideRef.current = false;
    setOpen(false);
  });
  const onEscape = React.useEffectEvent(closeOnEscape);

  const contentDocument = content?.ownerDocument;
  React.useEffect(() => {
    if (pinned || !open) return undefined;

    openPopovers.push(token);

    return () => {
      openPopovers.splice(openPopovers.lastIndexOf(token), 1);
    };
  }, [open, pinned, token]);
  React.useEffect(() => {
    if (pinned || !open) return undefined;

    const doc = contentDocument ?? document;
    const early = { capture: true, passive: true };
    focusWasInsideRef.current = false;
    const stops = [
      // The bubble phase lets React mark what comes from the popover's own tree first.
      listen([doc], 'pointerdown', onPress),
      listen([doc], 'touchstart', onTouch, { passive: true }),
      listen([doc], 'touchmove touchend touchcancel', onTouch, early),
      listen([doc], 'focusin', onFocusIn),
      // Escape handlers of child menus on the document run before the window's.
      listen([doc.defaultView ?? doc], 'keydown', onEscape),
    ];

    return () => stops.forEach((stop) => stop());
  }, [contentDocument, open, pinned]);

  // Effects move the focus, because the refs that callers keep in layout effects are current by then.
  React.useEffect(() => {
    if (
      pinned ||
      !open ||
      !content ||
      content.closest('[inert]') ||
      openedFromRef.current !== undefined
    ) {
      return;
    }
    closeReasonRef.current = {};
    openedFromRef.current = getActiveElement(content.ownerDocument);

    const event = new Event('openAutoFocus', { cancelable: true });
    callbacksRef.current.onInitialFocus?.(event);
    if (event.defaultPrevented) return;
    if (holds(content, getActiveElement(content.ownerDocument))) return;
    const first = content.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    (first ?? content).focus({ preventScroll: true });
  }, [content, open, pinned]);

  const returnFocus = React.useEffectEvent(
    (openedFrom: Element | null, doc: Document) => {
      const event = new Event('closeAutoFocus', { cancelable: true });
      callbacksRef.current.onFinalFocus?.(event);
      if (event.defaultPrevented) return;
      const active = getActiveElement(doc);
      if (active && active !== doc.body && !holds(content, active)) return;
      const target = [host, openedFrom].find((each) => each?.isConnected);
      (target as HTMLElement | undefined)?.focus({ preventScroll: true });
    }
  );
  React.useEffect(() => {
    const openedFrom = openedFromRef.current;
    if (pinned || open || openedFrom === undefined) return undefined;

    const reason = closeReasonRef.current;
    openedFromRef.current = undefined;
    closeReasonRef.current = {};
    if (reason.suppressFinalFocus) return undefined;

    const doc = (hostRef.current ?? openedFrom)?.ownerDocument ?? document;
    const root = reason.outsidePress ? doc.documentElement : null;
    const run = () =>
      runWithOutsideFocusRestore(root, () => returnFocus(openedFrom, doc));
    // The press that closed it still has to blur what it lands on.
    const timer = setTimeout(run, 0);

    return () => clearTimeout(timer);
  }, [open, pinned]);

  const mark = ({ nativeEvent }: React.SyntheticEvent) =>
    treeEventsRef.current.add(nativeEvent);
  const treeProps: React.DOMAttributes<HTMLElement> = {
    onFocusCapture: (event) => {
      mark(event);
      focusWasInsideRef.current = true;
    },
    onKeyDown: (event) => {
      if (pinned || event.key !== 'Escape') return;
      if (event.defaultPrevented && !escapeWasPreventedRef.current) {
        handledEscapes.add(event.nativeEvent);
        return;
      }
      // React's bubble phase comes after the inputs inside, and before the
      // overlay that the anchor is in would close on the same key.
      const isNested = overlayLayerOf(context) !== 'none';
      const isAlone = !hasOtherOverlay(content, context);
      if (!isNested && !(isAlone && holds(content, event.target))) return;
      if (closeOnEscape(event.nativeEvent)) event.stopPropagation();
    },
    onKeyDownCapture: (event) => {
      escapeWasPreventedRef.current = event.defaultPrevented;
    },
    onPointerDownCapture: mark,
    onTouchStartCapture: mark,
  };

  return {
    ...{ anchor, callbacksRef, closeOnEscape, inToolbar: !!toolbar, open },
    ...{ pinned, setAnchor, setContent, setOpen, treeProps },
  };
}

export function FloatingPopover({
  children,
  ...options
}: React.PropsWithChildren<FloatingPopoverOptions>) {
  const popover = useFloatingPopover(options);

  return (
    <FloatingPopoverContext value={popover}>{children}</FloatingPopoverContext>
  );
}

type AnchorProps = React.AriaAttributes &
  React.DOMAttributes<Element> & { ref?: React.Ref<Element> };

/** The props that make an element the anchor. Escape on it closes the popover, unless the element takes the key. */
function useAnchorProps(props?: AnchorProps) {
  const { closeOnEscape, setAnchor } = useFloatingPopoverContext();

  return {
    onKeyDown: (event: React.KeyboardEvent) => {
      const wasPrevented = event.defaultPrevented;
      props?.onKeyDown?.(event);
      if (event.defaultPrevented && !wasPrevented) {
        handledEscapes.add(event.nativeEvent);
      }
      closeOnEscape(event.nativeEvent);
    },
    ref: useComposedRef(props?.ref, setAnchor),
  };
}

export function FloatingPopoverAnchor({
  element,
}: {
  element: OverlayAnchor | React.ReactElement | null;
}) {
  const { setAnchor } = useFloatingPopoverContext();
  const child = React.isValidElement<AnchorProps>(element) ? element : null;
  const anchor = child ? null : (element as OverlayAnchor | null);
  const props = useAnchorProps(child?.props);

  React.useLayoutEffect(() => {
    if (!anchor) return undefined;
    setAnchor(anchor);

    return () => setAnchor(null);
  }, [anchor, setAnchor]);

  return child && React.cloneElement(child, props);
}

export function FloatingPopoverTrigger({
  children,
}: {
  children: React.ReactElement;
}) {
  const { open, pinned, setOpen } = useFloatingPopoverContext();
  const trigger = children as React.ReactElement<AnchorProps>;

  return React.cloneElement(trigger, {
    ...useAnchorProps(trigger.props),
    'aria-expanded': pinned ? undefined : open,
    'aria-haspopup': pinned ? undefined : 'dialog',
    onClick: (event) => {
      trigger.props.onClick?.(event);
      if (!pinned && !event.defaultPrevented) setOpen(!open);
    },
  });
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
}: Omit<React.ComponentProps<'div'>, 'onAbort'> &
  ContentCallbacks &
  Pick<
    OverlayHostProps,
    'align' | 'alignOffset' | 'boundary' | 'onPlaced' | 'repositionKey' | 'side'
  > & {
    /** Hides the open popover and lets clicks through, without closing it. */
    anchorHidden?: boolean;
    /** Keep the popover on its preferred side and dock at the visible edge instead of flipping onto the opposite side. */
    collisionBehavior?: 'dock' | 'flip';
    /** Keeps the preferred side, and leaves the content the height that is left there. */
    disableFlip?: boolean;
    sideOffset?: number;
  }) {
  const popover = useFloatingPopoverContext();
  const { anchor, callbacksRef, inToolbar, open, pinned } = popover;
  const contentRef = useComposedRef(ref, popover.setContent);
  const context = contextOf(anchor);
  const doc = context?.ownerDocument;

  React.useInsertionEffect(() => {
    callbacksRef.current = { onEscapeKeyDown, onFinalFocus, onInitialFocus };
  });
  // The height without a keyboard has to be known before the popover opens.
  React.useEffect(
    () => (pinned ? undefined : watchViewport(doc)),
    [doc, pinned]
  );

  if (!open || !anchor) return null;

  return (
    <OverlayHost
      align={align}
      alignOffset={alignOffset}
      anchor={anchor}
      boundary={boundary}
      className={cn(
        'isolate bg-transparent print:hidden',
        overlayLayerOf(context) === 'popover' ? 'z-[60]' : 'z-50'
      )}
      collision={
        disableFlip && collisionBehavior === 'flip' ? 'none' : collisionBehavior
      }
      container={resolveOverlayPortalContainer(context) ?? document.body}
      data-slot="floating-popover"
      keyboard={pinned || anchorHidden ? undefined : 'reveal'}
      offset={sideOffset}
      onPlaced={onPlaced}
      repositionKey={repositionKey}
      side={side}
      style={{
        // A modal dialog or drawer below turns off pointer events on the body.
        pointerEvents: anchorHidden ? 'none' : 'auto',
        visibility: anchorHidden ? 'hidden' : undefined,
      }}
      {...popover.treeProps}
    >
      <div
        data-align={align}
        data-editor-keep-selection-visible={inToolbar ? '' : undefined}
        data-open=""
        data-side={side}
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
        style={{ transformOrigin: 'var(--transform-origin)', ...style }}
      />
    </OverlayHost>
  );
}
