'use client';

import {
  focusEditor,
  getEditableElement,
  isEditorFocused as plateIsEditorFocused,
  isHotkey,
} from 'platejs/dom';
import {
  type Editor,
  Plate,
  useEditorFocused,
  useEditorReadOnly,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import {
  createTimer,
  listen,
  watchViewport,
} from '@/registry/components/editor/keyboard-bar';
import {
  clipBox,
  type FloatingToolbarSurface,
  holds,
  overlaysOf,
  pageBoxOf,
  surroundingsOf,
  useFloatingToolbarYielded,
} from '@/registry/components/editor/overlay-host';

export {
  isToolbarSwipe,
  isToolbarTouchPointerDown,
  KeyboardToolbarContext,
  KeyboardToolbarMenuSideContext,
  readSelectionEndRect,
  softKeyboardUp,
  TOUCH_SWIPE_SLOP_PX,
  useCoarsePointer,
  useHorizontalTouchSwipeScroll,
  useIsKeyboardToolbar,
  useKeyboardToolbarMenuSide,
  useToolbarTouchDismiss,
  watchViewport,
} from '@/registry/components/editor/keyboard-bar';
export {
  type FloatingToolbarSurface,
  type FloatingToolbarYieldMode,
  type FloatingToolbarYieldSnapshot,
  resolveOverlayPortalContainer,
  useEditorOverlay,
  useEditorOverlayOpen,
  useFloatingToolbarYielded,
  useOverlayPortalContainer,
  useYieldFloatingToolbar,
} from '@/registry/components/editor/overlay-host';
export {
  type FixedToolbarOverflow,
  FixedToolbarOverflowContext,
  ToolbarGroup,
  ToolbarMenuGroup,
  ToolbarSplitButton,
  useIsInFixedToolbarOverflow,
} from '@/registry/components/editor/toolbar-group';

export const TOOLBAR_DISABLED_CLASS =
  'aria-disabled:pointer-events-none aria-disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50';

export function getOwnerWindow(
  node?: Node | null
): (Window & typeof globalThis) | null {
  const doc = node?.nodeType === 9 ? (node as Document) : node?.ownerDocument;

  return doc?.defaultView ?? (typeof window === 'undefined' ? null : window);
}

export function useFocusWithin(
  ref: React.RefObject<HTMLElement | null>,
  options?: { doc?: Document | null; enabled?: boolean }
): boolean {
  const { doc: docOverride, enabled = true } = options ?? {};
  const [focused, setFocused] = React.useState(false);

  React.useEffect(() => {
    if (!enabled) return undefined;

    const doc = docOverride ?? ref.current?.ownerDocument ?? document;
    // When focus moves into a portaled toolbar, React renders the editor blur before the button focus arrives. Capture-phase document listeners see relatedTarget first.
    const stop = listen(
      [doc],
      'focusin focusout',
      ({ relatedTarget, target, type }: FocusEvent) =>
        setFocused(
          holds(ref.current, type === 'focusin' ? target : relatedTarget)
        ),
      { capture: true }
    );

    return () => {
      stop();
      setFocused(false);
    };
  }, [docOverride, enabled, ref]);

  return enabled && focused;
}

export function useFloatingToolbarVisibility<
  T extends HTMLElement = HTMLDivElement,
>({
  active = true,
  allowReadOnly = false,
  holdOnBarFocusWhenYielded = false,
  holdOpen = false,
  surface = 'desktop',
}: {
  active?: boolean;
  allowReadOnly?: boolean;
  focusMode?: 'focused' | 'focusedLast';
  holdOnBarFocusWhenYielded?: boolean;
  holdOpen?: boolean;
  surface?: FloatingToolbarSurface;
} = {}) {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const editorFocused = useEditorFocused();
  const { yielded } = useFloatingToolbarYielded(surface);
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const barRef = React.useRef<T | null>(null);
  const eligible = active && (allowReadOnly || !readOnly);
  const barFocused = useFocusWithin(barRef, {
    doc: editor && getEditableElement(editor)?.ownerDocument,
    enabled: eligible,
  });
  const inBar = barFocused || ownedOverlayOpen;
  const hasFocus = editorFocused || inBar;

  return {
    barFocused,
    barRef,
    editorFocused,
    hasFocus,
    onOverlayOpenChange: setOwnedOverlayOpen,
    open:
      eligible &&
      (holdOpen ||
        (holdOnBarFocusWhenYielded && inBar) ||
        (!yielded && hasFocus)),
    ownedOverlayOpen,
    readOnly,
    yielded,
  };
}

const ToolbarOverlayContext = React.createContext<
  (id: symbol, open: boolean) => void
>(() => {});
const ToolbarElementContext = React.createContext<HTMLElement | null>(null);
export type ToolbarTooltipSide = 'bottom' | 'left' | 'right' | 'top';
const ToolbarTooltipSideContext = React.createContext<
  ToolbarTooltipSide | undefined
>(undefined);
export const useToolbarTooltipSide = () =>
  React.useContext(ToolbarTooltipSideContext);

/** Closes an overlay of a toolbar once a scroll hides more than half of its trigger. */
export function useToolbarScrollDismiss(
  open: boolean,
  hostRef: React.RefObject<Element | null>,
  closeWithoutFocus: () => void
) {
  const toolbar = React.useContext(ToolbarElementContext);
  const close = React.useEffectEvent(closeWithoutFocus);

  React.useEffect(() => {
    if (!open || !toolbar) return undefined;

    const host = hostRef.current;
    const clippers = [
      ...(host ? surroundingsOf(host, toolbar).clippers : []),
      { element: toolbar, x: true },
      ...surroundingsOf(toolbar).clippers,
    ].map(({ element, x }) => ({ element, x, y: false }));
    const readShare = (scrolled = toolbar as Element) => {
      const box = hostRef.current?.getBoundingClientRect();
      if (!box?.width) return 1;
      const all = [...clippers, { element: scrolled, x: true, y: false }];
      const { left, right } = clipBox(pageBoxOf(toolbar.ownerDocument), all);
      const shown = Math.min(box.right, right) - Math.max(box.left, left);

      return Math.max(shown, 0) / box.width;
    };
    let lastShare = readShare();
    const stop = listen(
      [toolbar],
      'scroll',
      ({ target }) => {
        if (!holds(target as Node, hostRef.current)) return;
        const share = readShare(target as Element);
        if (share < 0.5 && share < lastShare) {
          stop();
          close();
        }
        lastShare = share;
      },
      { capture: true, passive: true }
    );

    return stop;
  }, [hostRef, open, toolbar]);

  return toolbar;
}

function useReportOverlay() {
  const [id] = React.useState(() => Symbol('toolbar-overlay'));
  const report = React.useContext(ToolbarOverlayContext);

  return React.useCallback((open: boolean) => report(id, open), [id, report]);
}

export function useToolbarOverlayTrigger(
  props: Pick<React.AriaAttributes, 'aria-expanded' | 'aria-haspopup'>
) {
  const report = useReportOverlay();
  const ownsOverlay = !!(props['aria-haspopup'] ?? false);
  const open = `${props['aria-expanded']}` === 'true';
  const openRef = React.useRef(open);
  const stopRef = React.useRef<(() => void) | null>(null);

  React.useInsertionEffect(() => {
    openRef.current = open;
  });
  React.useEffect(() => {
    stopRef.current?.();
    if (ownsOverlay) report(open);
  }, [open, ownsOverlay, report]);
  React.useEffect(
    () => () => {
      stopRef.current?.();
      if (ownsOverlay) report(false);
    },
    [ownsOverlay, report]
  );

  const release = () => {
    stopRef.current?.();
    if (ownsOverlay && !openRef.current) report(false);
  };

  return {
    cancelled: release,
    /** Holds the toolbar open from the press on, and lets go when the press opened nothing. */
    opening: (view?: Window | null) => {
      if (!ownsOverlay || openRef.current) return;

      report(true);
      stopRef.current?.();
      const timer = createTimer();
      timer.start(release, 600);
      const stop = listen(
        [view ?? getOwnerWindow()],
        'pointerup pointercancel',
        // iOS Safari dispatches touch `click` asynchronously after `pointerup` while the editor has already blurred; hold the toolbar open long enough for `click` to open the menu.
        ({ pointerType, type }: PointerEvent) =>
          timer.start(
            release,
            type === 'pointerup' && pointerType === 'touch' ? 450 : 0
          ),
        { capture: true }
      );
      stopRef.current = () => {
        stop();
        timer.stop();
      };
    },
  };
}

export function useToolbarOverlayButtonProps<
  TKey extends React.KeyboardEvent = React.KeyboardEvent,
  TMouse extends React.MouseEvent = React.MouseEvent,
  TPointer extends React.PointerEvent = React.PointerEvent,
>({
  disabled,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
  ...aria
}: Pick<React.AriaAttributes, 'aria-expanded' | 'aria-haspopup'> & {
  disabled?: boolean;
  onKeyDown?: (event: TKey) => void;
  onMouseDown?: (event: TMouse) => void;
  onPointerCancel?: (event: TPointer) => void;
  onPointerDown?: (event: TPointer) => void;
}) {
  const trigger = useToolbarOverlayTrigger(aria);

  return {
    onKeyDown: (event: TKey) => {
      if (!disabled && ['Enter', ' ', 'ArrowDown'].includes(event.key)) {
        trigger.opening(getOwnerWindow(event.currentTarget));
      }
      onKeyDown?.(event);
    },
    onMouseDown: (event: TMouse) => {
      event.preventDefault();
      onMouseDown?.(event);
    },
    onPointerCancel: (event: TPointer) => {
      trigger.cancelled();
      onPointerCancel?.(event);
    },
    onPointerDown: (event: TPointer) => {
      if (!disabled && event.button === 0 && !event.ctrlKey) {
        trigger.opening(getOwnerWindow(event.currentTarget));
      }
      onPointerDown?.(event);
    },
  };
}

export function useToolbarOverlayHold(open: boolean) {
  const report = useReportOverlay();

  React.useEffect(() => {
    if (!open) return undefined;
    report(true);

    return () => report(false);
  }, [open, report]);
}

export function useToolbarOverlayHoldPastUnmount() {
  const report = useReportOverlay();
  const mountedRef = React.useRef(false);

  React.useEffect(() => {
    mountedRef.current = true;
    report(true);

    return () => {
      mountedRef.current = false;
      // Radix runs a menu's close focus from a timer it starts at unmount, so the hold outlasts that timer.
      const release = () => mountedRef.current || report(false);
      setTimeout(() => setTimeout(release, 0), 0);
    };
  }, [report]);
}

export function ToolbarOverlayProvider({
  children,
  element,
  onOpenChange,
  tooltipSide,
}: {
  children: React.ReactNode;
  element: HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  tooltipSide?: ToolbarTooltipSide;
}) {
  const editor = useOptionalEditor();
  const liveRef = React.useRef({ editor, onOpenChange });
  const openIdsRef = React.useRef(new Set<symbol>());
  // An open overlay keeps the editor that it opened for.
  const [captured, setCaptured] = React.useState<Editor | null>(null);

  React.useInsertionEffect(() => {
    liveRef.current = { editor, onOpenChange };
  }, [editor, onOpenChange]);
  React.useEffect(() => watchViewport(element?.ownerDocument), [element]);

  const report = React.useCallback((id: symbol, open: boolean) => {
    const ids = openIdsRef.current;
    const wasOpen = ids.size > 0;
    if (open) ids.add(id);
    else ids.delete(id);

    const isOpen = ids.size > 0;
    if (isOpen === wasOpen) return;
    setCaptured((isOpen && liveRef.current.editor) || null);
    liveRef.current.onOpenChange?.(isOpen);
  }, []);

  return (
    <ToolbarTooltipSideContext.Provider value={tooltipSide}>
      <ToolbarOverlayContext.Provider value={report}>
        <ToolbarElementContext.Provider value={element}>
          {captured && captured !== editor ? (
            <Plate editor={captured}>{children}</Plate>
          ) : (
            children
          )}
        </ToolbarElementContext.Provider>
      </ToolbarOverlayContext.Provider>
    </ToolbarTooltipSideContext.Provider>
  );
}

function isToolbarControlVisible(element: HTMLElement): boolean {
  if (element.closest('[hidden], [aria-hidden="true"]')) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);

  return style?.display !== 'none' && style?.visibility !== 'hidden';
}

function findFirstFocusableToolbarControl(
  toolbar: HTMLElement
): HTMLElement | null {
  const [...buttons] = toolbar.querySelectorAll<HTMLElement>(
    'button:not([disabled]):not([aria-disabled="true"]):not([data-disabled]), [role="button"]:not([aria-disabled="true"]):not([data-disabled])'
  );
  const [...inputs] = toolbar.querySelectorAll<HTMLElement>(
    'input:not([disabled]):not([aria-disabled="true"]):not([data-disabled])'
  );
  const visible = buttons.filter(isToolbarControlVisible);
  const inTabOrder = visible.find((button) => button.tabIndex === 0);

  return (
    inTabOrder ?? visible[0] ?? inputs.find(isToolbarControlVisible) ?? null
  );
}

function getPreferredToolbar(editor: Editor) {
  const { toolbars } = overlaysOf(editor);
  const mounted = toolbars.filter(({ element }) => element.isConnected);
  const floating = mounted.find(({ kind }) => kind === 'floating');

  return (floating ?? mounted[0])?.element;
}

/** Alt+F10 moves focus from the editor to its toolbar, and Escape moves it back. */
export function useToolbarKeyboardShortcut(
  element: HTMLElement | null,
  kind: 'fixed' | 'floating',
  options?: { onEscape?: () => void; overlayOpen?: boolean }
) {
  const editor = useOptionalEditor();

  const onKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !editor || !element) return;

    if (isHotkey('alt+f10', event)) {
      if (getPreferredToolbar(editor) !== element) return;
      if (!plateIsEditorFocused(editor)) return;

      const target = findFirstFocusableToolbarControl(element);
      if (!target) return;
      event.preventDefault();
      target.focus();
      return;
    }

    const active = element.ownerDocument.activeElement;
    const isOwn = holds(element, active) && !active?.matches('input, textarea');
    if (event.key !== 'Escape' || options?.overlayOpen || !isOwn) return;
    event.preventDefault();
    options?.onEscape?.();
    focusEditor(editor);
  });

  React.useEffect(() => {
    if (!editor || !element) return undefined;

    const { toolbars } = overlaysOf(editor);
    const toolbar = { element, kind };
    toolbars.push(toolbar);
    const stop = listen([element.ownerDocument], 'keydown', onKeyDown);

    return () => {
      stop();
      toolbars.splice(toolbars.indexOf(toolbar), 1);
    };
  }, [editor, element, kind]);
}
