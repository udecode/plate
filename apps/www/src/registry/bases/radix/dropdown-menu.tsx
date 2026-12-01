'use client';

import { cn } from 'cn';
import { useComposedRef } from 'platejs/react';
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
  type FinalFocus,
  FinalFocusContext,
  MenuPopupHold,
  type FinalFocusRef,
  focusClaimed,
  handBackFocus,
  isFocusEvent,
  isInteractiveMenuTarget,
  isOwnMenuEvent,
  MenuRootContext,
  outsideFinalFocus,
  takeFinalFocus,
  useMenuRoot,
} from '@/registry/components/editor/menu-close-focus';
import { useToolbarTouchDismiss } from '@/registry/components/editor/toolbar-overlay';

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
  ...props
}: Omit<React.ComponentProps<typeof ShadcnDropdownMenu>, 'onOpenChange'> & {
  onOpenChange?: (open: boolean) => void;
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
  const root = useMenuRoot(modal, open, () => setOpen(false));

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

function armFinalFocus(
  event: Event,
  finalFocus: FinalFocus | undefined,
  finalFocusRef: FinalFocusRef | null
) {
  if (!event.defaultPrevented && finalFocusRef) {
    finalFocusRef.current = finalFocus;
  }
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
        armFinalFocus(event, finalFocus, finalFocusRef);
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
        armFinalFocus(event, finalFocus, finalFocusRef);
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
        armFinalFocus(event, finalFocus, finalFocusRef);
      }}
    />
  );
}

export function DropdownMenuContent({
  children,
  className,
  onFinalFocus,
  onFocusCapture,
  onMouseDown,
  ref,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  onFinalFocus?: (event: Event) => void;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const root = React.useContext(MenuRootContext);
  const setOpen = React.useContext(SetOpenContext);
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
      <RadixDropdownMenuContent
        {...props}
        ref={ref}
        // shadcn styles size the menu to its trigger and clip the rest; editor menus size to their items.
        className={cn('w-auto data-[state=closed]:animate-none!', className)}
        onEscapeKeyDown={() => {
          finalFocusRef.current = undefined;
        }}
        onFocusCapture={(event) => {
          // Radix focuses a submenu trigger on its click.
          if (
            root?.keepEditorFocus &&
            isOwnMenuEvent(event.currentTarget, event.target) &&
            !isInteractiveMenuTarget(event.currentTarget, event.target) &&
            handBackFocus(event)
          ) {
            return;
          }

          onFocusCapture?.(event);
        }}
        onMouseDown={(event) => {
          if (
            root?.keepEditorFocus &&
            isOwnMenuEvent(event.currentTarget, event.target) &&
            !isInteractiveMenuTarget(event.currentTarget, event.target, {
              includeLabel: true,
            })
          ) {
            event.preventDefault();
          }

          onMouseDown?.(event);
        }}
        onOpenAutoFocus={(event) => {
          if (root?.keepEditorFocus) event.preventDefault();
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
          const finalFocus = takeFinalFocus(finalFocusRef);

          if (finalFocus) {
            event.preventDefault();
            finalFocus();

            return;
          }
          // FocusScope calls this from a timer after the content unmounts, so focus is never still inside the menu here.
          if (
            finalFocus === false ||
            (root && focusClaimed(root.triggerRef.current))
          ) {
            event.preventDefault();

            return;
          }
          onFinalFocus?.(event);
        }}
      >
        {root && <MenuPopupHold root={root} />}
        {children}
      </RadixDropdownMenuContent>
    </FinalFocusContext.Provider>
  );
}

export function DropdownMenuSubContent({
  className,
  onFocusCapture,
  onInteractOutside,
  onMouseDown,
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof RadixDropdownMenuSubContent>) {
  const root = React.useContext(MenuRootContext);

  return (
    <RadixDropdownMenuSubContent
      {...props}
      className={cn('data-[state=closed]:animate-none!', className)}
      onFocusCapture={(event) => {
        if (
          root?.keepEditorFocus &&
          isOwnMenuEvent(event.currentTarget, event.target) &&
          !isInteractiveMenuTarget(event.currentTarget, event.target) &&
          handBackFocus(event)
        ) {
          return;
        }

        onFocusCapture?.(event);
      }}
      onInteractOutside={(event) => {
        if (root?.keepEditorFocus && isFocusEvent(event.detail.originalEvent)) {
          event.preventDefault();

          return;
        }
        onInteractOutside?.(event);
      }}
      onMouseDown={(event) => {
        if (
          root?.keepEditorFocus &&
          isOwnMenuEvent(event.currentTarget, event.target) &&
          !isInteractiveMenuTarget(event.currentTarget, event.target, {
            includeLabel: true,
          })
        ) {
          event.preventDefault();
        }

        onMouseDown?.(event);
      }}
      onOpenAutoFocus={(event) => {
        if (root?.keepEditorFocus) event.preventDefault();
        onOpenAutoFocus?.(event);
      }}
    />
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

  return (
    <ShadcnDropdownMenuTrigger
      {...props}
      ref={triggerRef}
      disabled={disabled}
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

        if (!root || !setOpen || event.pointerType === 'mouse') return;
        if (
          !event.defaultPrevented &&
          !disabled &&
          event.button === 0 &&
          !event.ctrlKey
        ) {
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
