'use client';

import { isEditorFocused } from 'platejs/dom';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import {
  getOwnerWindow,
  softKeyboardUp,
  useOverlayPortalContainer,
  useToolbarOverlayHold,
  useToolbarOverlayHoldPastUnmount,
  useToolbarScrollDismiss,
} from '@/registry/components/editor/toolbar-overlay';

const EDITABLE_CONTROL_SELECTOR =
  'input, textarea, select, [contenteditable="true"]';
const EDITABLE_OR_LABEL_SELECTOR = `${EDITABLE_CONTROL_SELECTOR}, label[for]`;

function resolveEventElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }

  const node = target as Node;

  if (node.nodeType === 1) return node as Element;

  return node.parentElement;
}

export function isFocusEvent(event: Event): boolean {
  const view = getOwnerWindow(resolveEventElement(event.target));

  if (view && event instanceof view.FocusEvent) return true;

  return (
    event.type === 'focus' ||
    event.type === 'blur' ||
    event.type === 'focusin' ||
    event.type === 'focusout'
  );
}

function getDeepActiveElement(
  doc: Document | null | undefined
): Element | null {
  let active = doc?.activeElement ?? null;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
}

function containsInTree(
  container: Node | null | undefined,
  node: Node | null | undefined
): boolean {
  if (!container || !node) return false;

  let current: Node | null = node;

  while (current) {
    if (current === container) return true;
    if (current.parentNode) {
      current = current.parentNode;
    } else if (current.nodeType === 11 && 'host' in current) {
      current = (current as ShadowRoot).host;
    } else {
      return false;
    }
  }

  return false;
}

export function isOwnMenuEvent(
  container: Element,
  target: EventTarget | null
): boolean {
  const element = resolveEventElement(target);

  return !!element && containsInTree(container, element);
}

export function isInteractiveMenuTarget(
  container: Element,
  target: EventTarget | null,
  { includeLabel = false } = {}
): boolean {
  const element = resolveEventElement(target);

  if (!element || !containsInTree(container, element)) return false;

  const match = element.closest(
    includeLabel ? EDITABLE_OR_LABEL_SELECTOR : EDITABLE_CONTROL_SELECTOR
  );

  return !!match && containsInTree(container, match);
}

export type FinalFocus = false | (() => void);
export type FinalFocusRef = React.RefObject<FinalFocus | undefined>;
export type MenuSelectEventHandler = (event: Event) => void;
export type PopupContainer = Element | DocumentFragment | null | undefined;
export type RadioItemBridge = {
  closeOnClick: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
};
export type RadioGroupBridge = {
  currentValue: string | null | undefined;
  register: (value: string, bridge: RadioItemBridge) => () => void;
};
export type BaseMenuClickEvent = React.MouseEvent<HTMLElement> & {
  preventBaseUIHandler?: () => void;
};
export type MenuRoot = {
  closeWithoutFocus: () => void;
  decideKeepEditorFocus: () => void;
  finalFocusRef: FinalFocusRef;
  focusTriggerRef: React.RefObject<HTMLElement | null>;
  keepEditorFocus: boolean;
  modal: boolean;
  open: boolean;
  pressed: (touch: boolean) => void;
  toolbar: HTMLElement | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
};

export const FinalFocusContext = React.createContext<FinalFocusRef | null>(
  null
);
export const MenuRootContext = React.createContext<MenuRoot | null>(null);
export const PortalContainerContext =
  React.createContext<PopupContainer>(undefined);
export const InMenuGroupContext = React.createContext(false);
export const RadioGroupBridgeContext =
  React.createContext<RadioGroupBridge | null>(null);
export const OpenRefContext =
  React.createContext<React.RefObject<boolean> | null>(null);
export const MenuAnchorContext = React.createContext<
  ((node: HTMLElement | null) => void) | null
>(null);
export const MenuAnchorElementContext = React.createContext<HTMLElement | null>(
  null
);

export function MenuPortalProvider({
  children,
  container,
}: {
  children?: React.ReactNode;
  container?: PopupContainer;
}) {
  return (
    <PortalContainerContext.Provider value={container}>
      {children}
    </PortalContainerContext.Provider>
  );
}

export function useMenuPortalContainer(
  container?: PopupContainer,
  fallbackNode?: Node | null
): Element | DocumentFragment | null {
  const portalContainer = React.useContext(PortalContainerContext);
  const anchorEl = React.useContext(MenuAnchorElementContext);

  return useOverlayPortalContainer(
    anchorEl,
    container ?? portalContainer,
    fallbackNode
  );
}

export function useMenuRadioGroupBridge<
  TDetails extends { canceled: boolean; cancel: () => void },
>({
  defaultValue,
  onValueChange,
  value,
}: {
  defaultValue?: string | null;
  onValueChange?: (value: string, details: TDetails) => void;
  value?: string | null;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const [uncontrolledValue, setUncontrolledValue] = React.useState<
    string | null | undefined
  >(defaultValue);
  const currentValue = value !== undefined ? value : uncontrolledValue;
  const handlersRef = React.useRef(new Map<string, RadioItemBridge>());

  const bridge = React.useMemo<RadioGroupBridge>(
    () => ({
      currentValue,
      register: (itemValue, entry) => {
        handlersRef.current.set(itemValue, entry);

        return () => {
          if (handlersRef.current.get(itemValue) === entry) {
            handlersRef.current.delete(itemValue);
          }
        };
      },
    }),
    [currentValue]
  );

  const handleValueChange = (nextValue: string, details: TDetails) => {
    const entry = handlersRef.current.get(nextValue);

    if (entry?.onSelect) {
      const selectEvent = new Event('select', { cancelable: true });
      entry.onSelect(selectEvent);

      if (selectEvent.defaultPrevented) {
        details.cancel();

        return;
      }
    }

    onValueChange?.(nextValue, details);

    if (!details.canceled) {
      if (value === undefined) setUncontrolledValue(nextValue);
      if (entry?.closeOnClick && finalFocusRef) {
        finalFocusRef.current = entry.finalFocus;
      }
    }
  };

  return { bridge, handleValueChange };
}

export function useMenuRadioItemBridge({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onSelect,
  value,
}: {
  closeOnClick?: boolean;
  closeOnSelect?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
  value: string;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const radioGroup = React.useContext(RadioGroupBridgeContext);
  const resolvedCloseOnSelect = closeOnSelect ?? closeOnClick;

  React.useEffect(() => {
    if (!radioGroup) return undefined;

    return radioGroup.register(value, {
      closeOnClick: resolvedCloseOnSelect,
      finalFocus,
      onSelect,
    });
  }, [finalFocus, onSelect, radioGroup, resolvedCloseOnSelect, value]);

  const handleAlreadySelected = (event: React.SyntheticEvent) => {
    if (!radioGroup || radioGroup.currentValue !== value) return;

    if (onSelect) {
      const selectEvent = new Event('select', { cancelable: true });
      onSelect(selectEvent);

      if (selectEvent.defaultPrevented) {
        event.preventDefault();

        return;
      }
    }

    if (resolvedCloseOnSelect && !event.defaultPrevented && finalFocusRef) {
      finalFocusRef.current = finalFocus;
    }
  };

  return { handleAlreadySelected, resolvedCloseOnSelect };
}

export function handleUiSdkCheckboxChange<
  TDetails extends { canceled: boolean; cancel: () => void },
>(
  checked: boolean,
  details: TDetails,
  {
    finalFocus,
    finalFocusRef,
    onCheckedChange,
    onSelect,
    resolvedCloseOnSelect,
  }: {
    finalFocus?: FinalFocus;
    finalFocusRef: FinalFocusRef | null;
    onCheckedChange?: (checked: boolean, details: TDetails) => void;
    onSelect?: MenuSelectEventHandler;
    resolvedCloseOnSelect: boolean;
  }
) {
  if (onSelect) {
    const selectEvent = new Event('select', { cancelable: true });
    onSelect(selectEvent);

    if (selectEvent.defaultPrevented) {
      details.cancel();

      return;
    }
  }

  onCheckedChange?.(checked, details);

  if (resolvedCloseOnSelect && !details.canceled && finalFocusRef) {
    finalFocusRef.current = finalFocus;
  }
}

function scheduleUiSdkCloseFocus(
  content: HTMLDivElement | null,
  ownerDoc: Document | undefined,
  finalFocusRef: FinalFocusRef,
  latestRef: React.RefObject<{
    onFinalFocus?: (event: Event) => void;
    shouldCheckClaimed: boolean;
    triggerRef?: React.RefObject<HTMLElement | null> | null;
  }>,
  openRef: React.RefObject<boolean> | null
) {
  queueMicrotask(() => {
    if (openRef?.current) return;

    const latest = latestRef.current;

    runUiSdkMenuCloseFocus({
      content,
      doc: ownerDoc,
      finalFocusRef,
      onFinalFocus: latest.onFinalFocus,
      shouldCheckClaimed: latest.shouldCheckClaimed,
      trigger: latest.triggerRef?.current ?? null,
    });
  });
}

export function UiSdkMenuCloseFocus({
  contentRef,
  finalFocusRef,
  onFinalFocus,
  openRef,
  shouldCheckClaimed,
  triggerRef,
}: {
  contentRef: React.RefObject<HTMLDivElement | null>;
  finalFocusRef: FinalFocusRef;
  onFinalFocus?: (event: Event) => void;
  openRef: React.RefObject<boolean> | null;
  shouldCheckClaimed: boolean;
  triggerRef?: React.RefObject<HTMLElement | null> | null;
}) {
  const latestRef = React.useRef({
    onFinalFocus,
    shouldCheckClaimed,
    triggerRef,
  });

  React.useLayoutEffect(() => {
    latestRef.current = { onFinalFocus, shouldCheckClaimed, triggerRef };
  });

  React.useLayoutEffect(() => {
    const content = contentRef.current;
    const ownerDoc = content?.ownerDocument;

    return () => {
      scheduleUiSdkCloseFocus(
        content,
        ownerDoc,
        finalFocusRef,
        latestRef,
        openRef
      );
    };
  }, [contentRef, finalFocusRef, openRef]);

  return null;
}

export function getChildDisabled(
  children: React.ReactElement
): boolean | undefined {
  const props = children.props as { disabled?: boolean } | null | undefined;

  return props?.disabled;
}

export function armMenuItemFinalFocus(
  event: Event,
  finalFocus: FinalFocus | undefined,
  finalFocusRef: FinalFocusRef | null
) {
  if (!event.defaultPrevented && finalFocusRef) {
    finalFocusRef.current = finalFocus;
  }
}

export function handleBaseMenuItemClick(
  event: BaseMenuClickEvent,
  {
    closeOnClick,
    finalFocus,
    onClick,
    onSelect,
  }: {
    closeOnClick: boolean;
    finalFocus: FinalFocus | undefined;
    onClick: ((event: never) => void) | undefined;
    onSelect: MenuSelectEventHandler | undefined;
  },
  finalFocusRef: FinalFocusRef | null
) {
  let baseHandlerPrevented = false;
  const { preventBaseUIHandler } = event;

  if (preventBaseUIHandler) {
    event.preventBaseUIHandler = () => {
      baseHandlerPrevented = true;
      preventBaseUIHandler();
    };
  }

  let selectAllowed = true;

  if (onSelect) {
    const selectEvent = new Event('select', { cancelable: true });
    onSelect(selectEvent);

    if (selectEvent.defaultPrevented) {
      event.preventBaseUIHandler?.();
      selectAllowed = false;
    }
  }

  onClick?.(event as never);

  if (
    closeOnClick &&
    selectAllowed &&
    !baseHandlerPrevented &&
    !event.defaultPrevented &&
    finalFocusRef
  ) {
    finalFocusRef.current = finalFocus;
  }
}

export function handleMenuKeepEditorFocusCapture(
  root: MenuRoot | null,
  event: React.FocusEvent<HTMLElement>,
  onFocusCapture?: React.FocusEventHandler<HTMLDivElement>,
  onFocusInside?: () => void
) {
  if (
    root?.keepEditorFocus &&
    isOwnMenuEvent(event.currentTarget, event.target) &&
    !isInteractiveMenuTarget(event.currentTarget, event.target) &&
    handBackFocus(event)
  ) {
    return;
  }

  onFocusInside?.();
  onFocusCapture?.(event as React.FocusEvent<HTMLDivElement>);
}

export function handleMenuKeepEditorFocusMouseDown(
  root: MenuRoot | null,
  event: React.MouseEvent<HTMLElement>,
  onMouseDown?: React.MouseEventHandler<HTMLDivElement>
) {
  if (
    root?.keepEditorFocus &&
    isOwnMenuEvent(event.currentTarget, event.target) &&
    !isInteractiveMenuTarget(event.currentTarget, event.target, {
      includeLabel: true,
    })
  ) {
    event.preventDefault();
  }

  onMouseDown?.(event as React.MouseEvent<HTMLDivElement>);
}

function resolveMenuCloseFocus({
  activeInsideMenu,
  doc,
  event,
  finalFocusRef,
  onFinalFocus,
  shouldCheckClaimed,
  trigger,
}: {
  activeInsideMenu: boolean;
  doc?: Document;
  event?: Event;
  finalFocusRef: FinalFocusRef;
  onFinalFocus?: (event: Event) => void;
  shouldCheckClaimed: boolean;
  trigger: HTMLElement | null;
}) {
  const finalFocus = takeFinalFocus(finalFocusRef);

  if (finalFocus) {
    event?.preventDefault();
    finalFocus();

    return false;
  }

  if (
    finalFocus === false ||
    (shouldCheckClaimed && !activeInsideMenu && focusClaimed(trigger, doc))
  ) {
    event?.preventDefault();

    return false;
  }

  if (onFinalFocus) {
    const closeEvent =
      event ?? new Event('closeAutoFocus', { cancelable: true });
    onFinalFocus(closeEvent);

    return !closeEvent.defaultPrevented;
  }

  return true;
}

export function handleRadixMenuCloseAutoFocus({
  doc,
  event,
  finalFocusRef,
  onFinalFocus,
  shouldCheckClaimed,
  trigger,
}: {
  doc?: Document;
  event: Event;
  finalFocusRef: FinalFocusRef;
  onFinalFocus?: (event: Event) => void;
  shouldCheckClaimed: boolean;
  trigger: HTMLElement | null;
}) {
  // FocusScope calls this from a timer after the content unmounts, so focus is never still inside the menu here.
  resolveMenuCloseFocus({
    activeInsideMenu: false,
    doc,
    event,
    finalFocusRef,
    onFinalFocus,
    shouldCheckClaimed,
    trigger,
  });
}

export function resolveBaseMenuFinalFocus({
  doc,
  finalFocusRef,
  focusInsideRef,
  onFinalFocus,
  shouldCheckClaimed,
  trigger,
}: {
  doc?: Document;
  finalFocusRef: FinalFocusRef;
  focusInsideRef: React.RefObject<boolean>;
  onFinalFocus?: (event: Event) => void;
  shouldCheckClaimed: boolean;
  trigger: HTMLElement | null;
}) {
  const inside = focusInsideRef.current;

  focusInsideRef.current = false;

  // Base UI skips its moved-focus check when finalFocus is a function, so the adapter makes that check itself.
  return resolveMenuCloseFocus({
    activeInsideMenu: inside,
    doc,
    finalFocusRef,
    onFinalFocus,
    shouldCheckClaimed,
    trigger,
  });
}

export function runUiSdkMenuCloseFocus({
  content,
  doc,
  finalFocusRef,
  onFinalFocus,
  shouldCheckClaimed,
  trigger,
}: {
  content?: HTMLElement | null;
  doc?: Document;
  finalFocusRef: FinalFocusRef;
  onFinalFocus?: (event: Event) => void;
  shouldCheckClaimed: boolean;
  trigger: HTMLElement | null;
}) {
  const ownerDoc = doc ?? trigger?.ownerDocument;
  const active = getDeepActiveElement(ownerDoc);
  const shouldFocusTrigger = resolveMenuCloseFocus({
    activeInsideMenu: !!content?.isConnected && containsInTree(content, active),
    doc: ownerDoc,
    finalFocusRef,
    onFinalFocus,
    shouldCheckClaimed,
    trigger,
  });

  if (shouldFocusTrigger && trigger?.isConnected) {
    trigger.focus({ preventScroll: true });
  }
}

export function secondaryPress(event: Event) {
  const view = getOwnerWindow(resolveEventElement(event.target));
  const isMouse =
    (view && event instanceof view.MouseEvent) ||
    ('button' in event && typeof (event as MouseEvent).button === 'number');

  if (!isMouse) return false;

  const mouseEvent = event as MouseEvent;

  return (
    mouseEvent.button === 2 || (mouseEvent.button === 0 && mouseEvent.ctrlKey)
  );
}

export function outsideFinalFocus(
  event: Event,
  {
    modal,
    triggerRef,
  }: {
    modal: boolean;
    triggerRef?: React.RefObject<HTMLButtonElement | null>;
  }
): false | undefined {
  const targetElement = resolveEventElement(event.target);
  const view = getOwnerWindow(targetElement ?? triggerRef?.current);
  const isKeyboard =
    (view && event instanceof view.KeyboardEvent) ||
    event.type === 'keydown' ||
    event.type === 'keyup' ||
    event.type === 'keypress';

  if (
    isFocusEvent(event) ||
    isKeyboard ||
    event.type === 'touchmove' ||
    event.type === 'touchend' ||
    secondaryPress(event)
  ) {
    return false;
  }

  const trigger = triggerRef?.current ?? null;
  const owner = trigger?.closest('[role="toolbar"]') ?? trigger;
  const path = event.composedPath();
  // A deferred or re-dispatched press may arrive after its original composedPath has emptied.
  const ownPress =
    !!owner &&
    (path.length > 0
      ? path.includes(owner)
      : !!targetElement && containsInTree(owner, targetElement));

  if (ownPress) return undefined;

  return modal ? undefined : false;
}

export function focusClaimed(trigger: HTMLElement | null, doc?: Document) {
  const ownerDoc =
    doc ??
    trigger?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  if (!ownerDoc) return false;

  const active = getDeepActiveElement(ownerDoc);

  return (
    !!active && active !== ownerDoc.body && !containsInTree(trigger, active)
  );
}

export function takeFinalFocus(finalFocusRef: FinalFocusRef) {
  const finalFocus = finalFocusRef.current;

  finalFocusRef.current = undefined;

  return finalFocus;
}

/** Handing focus back in the same task keeps the on-screen keyboard from seeing it leave the editor. */
export function handBackFocus(event: React.FocusEvent<HTMLElement>) {
  const from = event.relatedTarget;
  const fromElement = resolveEventElement(from);
  const view = getOwnerWindow(fromElement ?? event.currentTarget);

  if (
    !fromElement ||
    (view && !(fromElement instanceof view.HTMLElement)) ||
    typeof (fromElement as HTMLElement).focus !== 'function' ||
    containsInTree(event.currentTarget, fromElement)
  ) {
    return false;
  }

  (fromElement as HTMLElement).focus({ preventScroll: true });

  return true;
}

export function useMenuRoot(
  modal: boolean,
  open: boolean,
  close: () => void,
  externalTriggerRef?: React.RefObject<HTMLElement | null>
) {
  const editor = useOptionalEditor();
  const finalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const touchPressRef = React.useRef(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const focusTriggerRef = externalTriggerRef ?? triggerRef;
  const [focusRule, setFocusRule] = React.useState({
    keepEditorFocus: false,
    open,
  });

  if (focusRule.open !== open) {
    // A modal flip while the menu closes would remount its content as modal.
    setFocusRule(
      open ? { keepEditorFocus: false, open } : { ...focusRule, open }
    );
  }

  const closeRef = React.useRef(close);

  React.useInsertionEffect(() => {
    closeRef.current = close;
  });

  const closeWithoutFocus = React.useCallback(() => {
    finalFocusRef.current = false;
    closeRef.current();
    // Base UI and ui-sdk reset finalFocusRef inside synchronous onOpenChange for imperative closes, so re-arm false after close().
    finalFocusRef.current = false;
  }, []);

  useToolbarOverlayHold(open);
  const toolbar = useToolbarScrollDismiss(open, triggerRef, closeWithoutFocus);

  React.useEffect(() => {
    if (open) finalFocusRef.current = undefined;
  }, [open]);

  const { keepEditorFocus } = focusRule;

  // Close a touch keyboard-toolbar menu immediately when the editor blurs to body (e.g. iOS Safari Done button), instead of waiting for the soft keyboard animation to finish.
  React.useEffect(() => {
    if (!open || !keepEditorFocus || !toolbar) return undefined;

    const ownerDoc =
      toolbar.ownerDocument ?? triggerRef.current?.ownerDocument ?? null;
    const ownerView = ownerDoc?.defaultView ?? null;

    if (!ownerDoc || !ownerView) return undefined;

    let pendingFrame = 0;
    const checkDismiss = () => {
      if (editor && isEditorFocused(editor)) return;

      const active = getDeepActiveElement(ownerDoc);
      if (active && active !== ownerDoc.body) return;

      closeWithoutFocus();
    };
    const onFocusOut = () => {
      ownerView.cancelAnimationFrame(pendingFrame);
      pendingFrame = ownerView.requestAnimationFrame(() => {
        pendingFrame = 0;
        checkDismiss();
      });
    };

    const vv = ownerView.visualViewport;
    ownerDoc.addEventListener('focusout', onFocusOut, true);
    vv?.addEventListener('resize', checkDismiss);

    return () => {
      ownerView.cancelAnimationFrame(pendingFrame);
      ownerDoc.removeEventListener('focusout', onFocusOut, true);
      vv?.removeEventListener('resize', checkDismiss);
    };
  }, [closeWithoutFocus, editor, keepEditorFocus, open, toolbar]);

  return React.useMemo<MenuRoot>(
    () => ({
      closeWithoutFocus,
      decideKeepEditorFocus: () => {
        setFocusRule({
          keepEditorFocus:
            touchPressRef.current &&
            !!toolbar &&
            !!(editor ? isEditorFocused(editor) : undefined) &&
            softKeyboardUp(
              toolbar.ownerDocument ?? triggerRef.current?.ownerDocument
            ),
          open: true,
        });
        touchPressRef.current = false;
      },
      finalFocusRef,
      focusTriggerRef,
      keepEditorFocus,
      // A modal Radix menu hides the rest of the page, the editor that keeps focus included, from screen readers.
      modal: modal && !keepEditorFocus,
      open,
      pressed: (touch) => {
        touchPressRef.current = touch;
      },
      toolbar,
      triggerRef,
    }),
    [
      closeWithoutFocus,
      editor,
      focusTriggerRef,
      keepEditorFocus,
      modal,
      open,
      toolbar,
    ]
  );
}

export function useMenuTriggerDisabled(
  root: MenuRoot | null,
  disabled: boolean | undefined
) {
  React.useEffect(() => {
    if (disabled && root?.open) {
      root.closeWithoutFocus();
    }
  }, [disabled, root]);
}

export function MenuPopupHold({ root }: { root: MenuRoot }) {
  const { finalFocusRef, open } = root;

  // Holding the toolbar until the close focus runs keeps a floating toolbar mounted under a press that closes the menu, so that press still reaches its button.
  useToolbarOverlayHoldPastUnmount();

  // Base UI's useDismiss stops reporting presses once the menu closes, while its popup stays mounted for a frame or more.
  React.useLayoutEffect(() => {
    if (open) return undefined;

    const onPointerDown = (event: PointerEvent) => {
      if (
        finalFocusRef.current === undefined &&
        outsideFinalFocus(event, root) === false
      ) {
        finalFocusRef.current = false;
      }
    };

    const ownerDoc =
      root.focusTriggerRef.current?.ownerDocument ??
      root.triggerRef.current?.ownerDocument ??
      root.toolbar?.ownerDocument ??
      document;

    ownerDoc.addEventListener('pointerdown', onPointerDown, true);

    return () =>
      ownerDoc.removeEventListener('pointerdown', onPointerDown, true);
  }, [finalFocusRef, open, root]);

  return null;
}
