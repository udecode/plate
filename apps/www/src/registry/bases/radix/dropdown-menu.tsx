'use client';

import { cn } from 'cn';
import { Portal } from 'radix-ui';
import * as React from 'react';

import {
  DropdownMenu as ShadcnDropdownMenu,
  DropdownMenuCheckboxItem as ShadcnDropdownMenuCheckboxItem,
  DropdownMenuContent as ShadcnDropdownMenuContent,
  DropdownMenuItem as ShadcnDropdownMenuItem,
  DropdownMenuRadioItem as ShadcnDropdownMenuRadioItem,
  DropdownMenuSubContent as ShadcnDropdownMenuSubContent,
  DropdownMenuTrigger as ShadcnDropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  armMenuItemFinalFocus,
  type FinalFocus,
  FinalFocusContext,
  getChildDisabled,
  handleMenuKeepEditorFocusCapture,
  handleMenuKeepEditorFocusMouseDown,
  handleRadixMenuCloseAutoFocus,
  isFocusEvent,
  MenuPopupHold,
  MenuRootContext,
  outsideFinalFocus,
  type PopupContainer,
  useMenuPortalContainer,
  useMenuRoot,
  useMenuTriggerDisabled,
} from '@/registry/components/editor/menu-close-focus';
import {
  useIsKeyboardToolbar,
  useKeyboardToolbarMenuSide,
  useToolbarTouchDismiss,
} from '@/registry/components/editor/toolbar-overlay';

function useComposedRef<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      for (const ref of refs) {
        if (!ref) continue;
        if (typeof ref === 'function') ref(node);
        else ref.current = node;
      }
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- refs tuple matches caller arity
    refs
  );
}

export {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';

// Radix's menu content runs onOpenAutoFocus before it focuses itself, though its types keep the prop private.
const RadixDropdownMenuContent =
  ShadcnDropdownMenuContent as React.ComponentType<
    React.ComponentProps<typeof ShadcnDropdownMenuContent> & {
      onOpenAutoFocus?: (event: Event) => void;
    }
  >;
const RadixDropdownMenuSubContent =
  ShadcnDropdownMenuSubContent as React.ComponentType<
    React.ComponentProps<typeof ShadcnDropdownMenuSubContent> & {
      onOpenAutoFocus?: (event: Event) => void;
    }
  >;

const SetOpenContext = React.createContext<((open: boolean) => void) | null>(
  null
);

export function DropdownMenu({
  modal = true,
  onOpenChange,
  triggerRef,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnDropdownMenu>, 'onOpenChange'> & {
  onOpenChange?: (open: boolean) => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(
    props.defaultOpen ?? false
  );
  const controlled = props.open !== undefined;
  const open = props.open ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (next === open) return;
      if (!controlled) setUncontrolledOpen(next);

      onOpenChange?.(next);
    },
    [controlled, onOpenChange, open]
  );
  const root = useMenuRoot(modal, open, () => setOpen(false), triggerRef);

  return (
    <MenuRootContext.Provider value={root}>
      <SetOpenContext.Provider value={setOpen}>
        <ShadcnDropdownMenu
          {...props}
          modal={root.modal}
          open={open}
          onOpenChange={setOpen}
        />
      </SetOpenContext.Provider>
    </MenuRootContext.Provider>
  );
}

export function DropdownMenuItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnDropdownMenuItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function DropdownMenuCheckboxItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuCheckboxItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnDropdownMenuCheckboxItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function DropdownMenuRadioItem({
  finalFocus,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuRadioItem> & {
  finalFocus?: FinalFocus;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <ShadcnDropdownMenuRadioItem
      {...props}
      onSelect={(event) => {
        onSelect?.(event);
        armMenuItemFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function DropdownMenuContent({
  avoidCollisions,
  children,
  className,
  collisionPadding = 8,
  container,
  onFinalFocus,
  onFocusCapture,
  onMouseDown,
  onOpenAutoFocus,
  ref,
  side,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  avoidCollisions?: boolean;
  collisionPadding?:
    | number
    | Partial<Record<'bottom' | 'left' | 'right' | 'top', number>>;
  container?: PopupContainer;
  onFinalFocus?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const root = React.useContext(MenuRootContext);
  const resolvedContainer = useMenuPortalContainer(
    container,
    root?.focusTriggerRef.current ?? root?.toolbar
  );
  const setOpen = React.useContext(SetOpenContext);
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const keyboardMenuSide = useKeyboardToolbarMenuSide();
  const resolvedSide =
    side ?? (isKeyboardToolbar ? keyboardMenuSide : undefined);
  const lockSide =
    avoidCollisions === false || (isKeyboardToolbar && resolvedSide === 'top');
  const lockUpwardSide =
    avoidCollisions !== false && isKeyboardToolbar && resolvedSide === 'top';
  const resolvedCollisionPadding = lockUpwardSide
    ? typeof collisionPadding === 'number'
      ? {
          bottom: 10_000,
          left: collisionPadding,
          right: collisionPadding,
          top: collisionPadding,
        }
      : { ...collisionPadding, bottom: 10_000 }
    : collisionPadding;
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);
  const emptyHostRef = React.useRef<Element | null>(null);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = root?.finalFocusRef ?? contentFinalFocusRef;
  const deferToolbarTouch = useToolbarTouchDismiss(
    !!root?.open,
    root?.toolbar ?? null,
    root?.triggerRef ?? emptyHostRef,
    (endEvent) => {
      if (root) {
        finalFocusRef.current = outsideFinalFocus(endEvent, root);
      }
      setOpen?.(false);
    }
  );

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <Portal.Provider container={resolvedContainer}>
        <RadixDropdownMenuContent
          data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
          {...props}
          ref={composedRef}
          avoidCollisions={avoidCollisions}
          // shadcn styles size the menu to its trigger and clip the rest; editor menus size to their items.
          className={cn(
            'w-auto data-[state=closed]:animate-none!',
            isKeyboardToolbar &&
              'max-h-[min(var(--radix-dropdown-menu-content-available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))]',
            className
          )}
          collisionPadding={resolvedCollisionPadding}
          data-no-flip={lockSide ? '' : undefined}
          side={resolvedSide}
          onEscapeKeyDown={() => {
            finalFocusRef.current = undefined;
          }}
          onFocusCapture={(event) => {
            // Radix focuses a submenu trigger on its click.
            handleMenuKeepEditorFocusCapture(root, event, onFocusCapture);
          }}
          onMouseDown={(event) => {
            handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
          }}
          onOpenAutoFocus={(event) => {
            if (root?.keepEditorFocus) {
              event.preventDefault();

              return;
            }
            onOpenAutoFocus?.(event);
            if (event.defaultPrevented) return;

            // Keep scrolled editor containers from jumping to top on open auto-focus.
            event.preventDefault();
            const content = contentRef.current;
            const autoFocusTarget =
              content?.querySelector<HTMLElement>(
                '[data-slot="block-menu-search"] input'
              ) ?? content;
            autoFocusTarget?.focus({ preventScroll: true });
          }}
          onInteractOutside={(event) => {
            // Radix closes on any focus outside the menu.
            if (
              root?.keepEditorFocus &&
              isFocusEvent(event.detail.originalEvent)
            ) {
              event.preventDefault();

              return;
            }
            // @radix-ui/react-dismissable-layer@1.1.13 fires onInteractOutside
            // synchronously on touch pointerdown, so defer toolbar touch presses
            // until the gesture resolves as a tap or a horizontal swipe.
            if (deferToolbarTouch(event.detail.originalEvent)) {
              event.preventDefault();

              return;
            }
            if (root && !event.defaultPrevented) {
              finalFocusRef.current = outsideFinalFocus(
                event.detail.originalEvent,
                root
              );
            }
          }}
          onCloseAutoFocus={(event) => {
            handleRadixMenuCloseAutoFocus({
              event,
              finalFocusRef,
              onFinalFocus,
              shouldCheckClaimed: !!root,
              trigger: root?.focusTriggerRef.current ?? null,
            });
          }}
        >
          {root && <MenuPopupHold root={root} />}
          {children}
        </RadixDropdownMenuContent>
      </Portal.Provider>
    </FinalFocusContext.Provider>
  );
}

export function DropdownMenuSubContent({
  children,
  className,
  collisionPadding = 8,
  container: _container,
  onFocusCapture,
  onInteractOutside,
  onMouseDown,
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof RadixDropdownMenuSubContent> & {
  container?: PopupContainer;
}) {
  const root = React.useContext(MenuRootContext);

  return (
    <RadixDropdownMenuSubContent
      data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
      {...props}
      // Upstream shadcn Radix SubContent uses overflow-hidden with no max-height; clamp tall submenus to available viewport height.
      className={cn(
        'max-h-(--radix-dropdown-menu-content-available-height) overflow-x-hidden overflow-y-auto data-[state=closed]:animate-none! data-[state=closed]:overflow-hidden',
        className
      )}
      collisionPadding={collisionPadding}
      onFocusCapture={(event) => {
        handleMenuKeepEditorFocusCapture(root, event, onFocusCapture);
      }}
      onInteractOutside={(event) => {
        if (root?.keepEditorFocus && isFocusEvent(event.detail.originalEvent)) {
          event.preventDefault();

          return;
        }
        onInteractOutside?.(event);
      }}
      onMouseDown={(event) => {
        handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
      }}
      onOpenAutoFocus={(event) => {
        if (root?.keepEditorFocus) event.preventDefault();
        onOpenAutoFocus?.(event);
      }}
    >
      {root && <MenuPopupHold root={root} />}
      {children}
    </RadixDropdownMenuSubContent>
  );
}

export function DropdownMenuTrigger({
  children,
  disabled,
  onClick,
  onKeyDown,
  onPointerCancel,
  onPointerDown,
  ref,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  children: React.ReactElement;
}) {
  const root = React.useContext(MenuRootContext);
  const setOpen = React.useContext(SetOpenContext);
  const triggerRef = useComposedRef(ref, root?.triggerRef);
  const pendingTapOpenRef = React.useRef<boolean | null>(null);
  const resolvedDisabled = disabled ?? getChildDisabled(children);

  useMenuTriggerDisabled(root, resolvedDisabled);

  return (
    <ShadcnDropdownMenuTrigger
      {...props}
      ref={triggerRef}
      disabled={resolvedDisabled}
      onClick={(event) => {
        const pendingTapOpen = pendingTapOpenRef.current;
        pendingTapOpenRef.current = null;
        onClick?.(event);

        if (pendingTapOpen !== null && !event.defaultPrevented) {
          if (pendingTapOpen) root?.decideKeepEditorFocus();
          setOpen?.(pendingTapOpen);
        }
      }}
      onKeyDown={(event) => {
        pendingTapOpenRef.current = null;
        onKeyDown?.(event);
      }}
      onPointerCancel={(event) => {
        pendingTapOpenRef.current = null;
        onPointerCancel?.(event);
      }}
      onPointerDown={(event) => {
        pendingTapOpenRef.current = null;
        root?.pressed(event.pointerType === 'touch');
        onPointerDown?.(event);

        if (
          !root ||
          !setOpen ||
          resolvedDisabled ||
          event.pointerType === 'mouse'
        ) {
          return;
        }
        if (!event.defaultPrevented && event.button === 0 && !event.ctrlKey) {
          pendingTapOpenRef.current = !root.open;
        }

        // Radix opens on pointerdown, so a swipe that starts on the button would
        // open its menu.
        event.preventDefault();
      }}
      asChild
    >
      {children}
    </ShadcnDropdownMenuTrigger>
  );
}
