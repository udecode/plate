'use client';

import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import {
  getOwnerWindow,
  softKeyboardUp,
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

export function isOwnMenuEvent(
  container: Element,
  target: EventTarget | null
): boolean {
  const element = resolveEventElement(target);

  return !!element && container.contains(element);
}

export function isInteractiveMenuTarget(
  container: Element,
  target: EventTarget | null,
  { includeLabel = false } = {}
): boolean {
  const element = resolveEventElement(target);

  if (!element || !container.contains(element)) return false;

  const match = element.closest(
    includeLabel ? EDITABLE_OR_LABEL_SELECTOR : EDITABLE_CONTROL_SELECTOR
  );

  return !!match && container.contains(match);
}

export type FinalFocus = false | (() => void);
export type FinalFocusRef = React.RefObject<FinalFocus | undefined>;
export type MenuRoot = {
  decideKeepEditorFocus: () => void;
  finalFocusRef: FinalFocusRef;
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
      : !!targetElement && owner.contains(targetElement));

  if (ownPress) return undefined;

  return modal ? undefined : false;
}

export function focusClaimed(trigger: HTMLElement | null, doc?: Document) {
  const ownerDoc =
    doc ??
    trigger?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  if (!ownerDoc) return false;

  let active = ownerDoc.activeElement;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return !!active && active !== ownerDoc.body && !trigger?.contains(active);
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
    event.currentTarget.contains(fromElement)
  ) {
    return false;
  }

  (fromElement as HTMLElement).focus({ preventScroll: true });

  return true;
}

export function useMenuRoot(modal: boolean, open: boolean, close: () => void) {
  const editor = useOptionalEditor();
  const finalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const touchPressRef = React.useRef(false);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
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

  useToolbarOverlayHold(open);
  const toolbar = useToolbarScrollDismiss(open, triggerRef, () => {
    close();
    finalFocusRef.current = false;
  });

  React.useEffect(() => {
    if (open) finalFocusRef.current = undefined;
  }, [open]);

  const { keepEditorFocus } = focusRule;

  return React.useMemo<MenuRoot>(
    () => ({
      decideKeepEditorFocus: () => {
        setFocusRule({
          keepEditorFocus:
            touchPressRef.current &&
            !!toolbar &&
            !!editor?.api.dom.isFocused() &&
            softKeyboardUp(
              toolbar.ownerDocument ?? triggerRef.current?.ownerDocument
            ),
          open: true,
        });
        touchPressRef.current = false;
      },
      finalFocusRef,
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
    [editor, keepEditorFocus, modal, open, toolbar]
  );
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
      root.triggerRef.current?.ownerDocument ??
      root.toolbar?.ownerDocument ??
      document;

    ownerDoc.addEventListener('pointerdown', onPointerDown, true);

    return () =>
      ownerDoc.removeEventListener('pointerdown', onPointerDown, true);
  }, [finalFocusRef, open, root]);

  return null;
}
