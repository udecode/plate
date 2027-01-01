'use client';

import type { Menu as BaseMenuPrimitive } from '@base-ui/react/menu';
import { cn } from 'cn';
import * as React from 'react';

import {
  DropdownMenu as ShadcnDropdownMenu,
  DropdownMenuCheckboxItem as ShadcnDropdownMenuCheckboxItem,
  DropdownMenuContent as ShadcnDropdownMenuContent,
  DropdownMenuItem as ShadcnDropdownMenuItem,
  DropdownMenuPortal as ShadcnDropdownMenuPortal,
  DropdownMenuRadioItem as ShadcnDropdownMenuRadioItem,
  DropdownMenuSubContent as ShadcnDropdownMenuSubContent,
  DropdownMenuTrigger as ShadcnDropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  type FinalFocus,
  FinalFocusContext,
  getChildDisabled,
  handleBaseMenuItemClick,
  handleMenuKeepEditorFocusCapture,
  handleMenuKeepEditorFocusMouseDown,
  MenuPopupHold,
  MenuRootContext,
  type MenuSelectEventHandler,
  outsideFinalFocus,
  type PopupContainer,
  resolveBaseMenuFinalFocus,
  secondaryPress,
  useMenuPortalContainer,
  useMenuRoot,
  useMenuTriggerDisabled,
} from '@/registry/components/editor/menu-close-focus';
import {
  isToolbarSwipe,
  useIsKeyboardToolbar,
  useKeyboardToolbarMenuSide,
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

type BaseDropdownMenuContentProps = BaseMenuPrimitive.Popup.Props &
  Pick<
    BaseMenuPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset'
  >;

const BaseDropdownMenu =
  ShadcnDropdownMenu as React.ComponentType<BaseMenuPrimitive.Root.Props>;
const BaseDropdownMenuContent =
  ShadcnDropdownMenuContent as React.ComponentType<BaseDropdownMenuContentProps>;
const BaseDropdownMenuItem = ShadcnDropdownMenuItem as React.ComponentType<
  BaseMenuPrimitive.Item.Props & {
    inset?: boolean;
    ref?: React.Ref<HTMLElement>;
    variant?: 'default' | 'destructive';
  }
>;
const BaseDropdownMenuCheckboxItem =
  ShadcnDropdownMenuCheckboxItem as React.ComponentType<
    BaseMenuPrimitive.CheckboxItem.Props & {
      ref?: React.Ref<HTMLElement>;
    }
  >;
const BaseDropdownMenuRadioItem =
  ShadcnDropdownMenuRadioItem as React.ComponentType<
    BaseMenuPrimitive.RadioItem.Props & {
      ref?: React.Ref<HTMLElement>;
    }
  >;
const BaseDropdownMenuTrigger =
  ShadcnDropdownMenuTrigger as React.ComponentType<BaseMenuPrimitive.Trigger.Props>;

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable menu API across registry bases.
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

export function DropdownMenu({
  actionsRef,
  modal = true,
  onOpenChange,
  triggerRef,
  ...props
}: BaseMenuPrimitive.Root.Props & {
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(
    props.defaultOpen ?? false
  );
  const ownActionsRef = React.useRef<BaseMenuPrimitive.Root.Actions>(null);
  const menuActionsRef = actionsRef ?? ownActionsRef;
  const root = useMenuRoot(
    modal,
    props.open ?? uncontrolledOpen,
    () => menuActionsRef.current?.close(),
    triggerRef
  );
  const { finalFocusRef } = root;

  return (
    <MenuRootContext.Provider value={root}>
      <BaseDropdownMenu
        {...props}
        actionsRef={menuActionsRef}
        modal={root.modal}
        onOpenChange={(open, details) => {
          if (!open && isToolbarSwipe(root.toolbar, details.event)) {
            details.cancel();

            return;
          }
          if (
            details.reason === 'outside-press' ||
            details.reason === 'focus-out'
          ) {
            finalFocusRef.current = outsideFinalFocus(details.event, root);
          } else if (details.reason === 'trigger-press') {
            finalFocusRef.current = secondaryPress(details.event)
              ? false
              : undefined;
          } else if (details.reason !== 'item-press') {
            finalFocusRef.current = undefined;
          }
          onOpenChange?.(open, details);
          if (details.isCanceled) return;
          if (open) root.decideKeepEditorFocus();
          setUncontrolledOpen(open);
        }}
      />
    </MenuRootContext.Provider>
  );
}

export function DropdownMenuItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuItem>,
  'onClick' | 'onSelect'
> &
  Pick<BaseMenuPrimitive.Item.Props, 'closeOnClick' | 'onClick'> & {
    finalFocus?: FinalFocus;
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseDropdownMenuItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleBaseMenuItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

export function DropdownMenuCheckboxItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuCheckboxItem>,
  'checked' | 'closeOnClick' | 'onClick' | 'onSelect'
> &
  Pick<
    BaseMenuPrimitive.CheckboxItem.Props,
    'checked' | 'closeOnClick' | 'onClick'
  > & {
    finalFocus?: FinalFocus;
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseDropdownMenuCheckboxItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleBaseMenuItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

export function DropdownMenuRadioItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuRadioItem>,
  'closeOnClick' | 'onClick' | 'onSelect'
> &
  Pick<BaseMenuPrimitive.RadioItem.Props, 'closeOnClick' | 'onClick'> & {
    finalFocus?: FinalFocus;
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseDropdownMenuRadioItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleBaseMenuItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

function resolveBasePortalContainer(
  container: Element | DocumentFragment | null
): HTMLElement | ShadowRoot | null {
  if (!container) return null;
  if (container.nodeType === 11 && 'host' in container) {
    return container as ShadowRoot;
  }
  if (container.nodeType === 1 && 'style' in container) {
    return container as HTMLElement;
  }

  return null;
}

export function DropdownMenuContent({
  avoidCollisions,
  children,
  className,
  container,
  onBlurCapture,
  onFinalFocus,
  onFocusCapture,
  onMouseDown,
  ref,
  side,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  avoidCollisions?: boolean;
  container?: PopupContainer;
  onFinalFocus?: (event: Event) => void;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const root = React.useContext(MenuRootContext);
  const resolvedContainer = useMenuPortalContainer(
    container,
    root?.focusTriggerRef.current ?? root?.toolbar
  );
  const portalContainer: BaseMenuPrimitive.Portal.Props['container'] =
    resolveBasePortalContainer(resolvedContainer);
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const keyboardMenuSide = useKeyboardToolbarMenuSide();
  const resolvedSide =
    side ?? (isKeyboardToolbar ? keyboardMenuSide : undefined);
  const lockSide =
    avoidCollisions === false || (isKeyboardToolbar && resolvedSide === 'top');
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = root?.finalFocusRef ?? contentFinalFocusRef;
  // React focus events propagate out of a submenu's portal, so focus in a submenu still counts as inside the menu.
  const focusInside = React.useRef(false);

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <ShadcnDropdownMenuPortal container={portalContainer}>
        <BaseDropdownMenuContent
          data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
          {...props}
          ref={composedRef}
          data-no-flip={lockSide ? '' : undefined}
          side={resolvedSide}
          // shadcn styles size the menu to its trigger and clip the rest; editor menus size to their items.
          className={cn(
            'w-auto data-closed:animate-none!',
            isKeyboardToolbar &&
              'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))]',
            className
          )}
          onBlurCapture={(event) => {
            focusInside.current = false;
            onBlurCapture?.(event);
          }}
          onFocusCapture={(event) => {
            // Base UI always focuses its popup as it opens.
            handleMenuKeepEditorFocusCapture(
              root,
              event,
              onFocusCapture,
              () => {
                focusInside.current = true;
              }
            );
          }}
          onMouseDown={(event) => {
            handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
          }}
          finalFocus={() =>
            resolveBaseMenuFinalFocus({
              doc: contentRef.current?.ownerDocument,
              finalFocusRef,
              focusInsideRef: focusInside,
              onFinalFocus,
              shouldCheckClaimed: !!root,
              trigger: root?.focusTriggerRef.current ?? null,
            })
          }
        >
          {root && <MenuPopupHold root={root} />}
          {children}
        </BaseDropdownMenuContent>
      </ShadcnDropdownMenuPortal>
    </FinalFocusContext.Provider>
  );
}

export function DropdownMenuSubContent({
  children,
  className,
  onFocusCapture,
  onMouseDown,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuSubContent>) {
  const root = React.useContext(MenuRootContext);

  return (
    <ShadcnDropdownMenuSubContent
      data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
      {...props}
      className={cn('data-closed:animate-none!', className)}
      onFocusCapture={(event) => {
        handleMenuKeepEditorFocusCapture(root, event, onFocusCapture);
      }}
      onMouseDown={(event) => {
        handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
      }}
    >
      {root && <MenuPopupHold root={root} />}
      {children}
    </ShadcnDropdownMenuSubContent>
  );
}

export function DropdownMenuTrigger({
  children,
  disabled,
  onKeyDown,
  onPointerDown,
  ref,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children'> & {
  children: React.ReactElement;
}) {
  const root = React.useContext(MenuRootContext);
  const triggerRef = useComposedRef(ref, root?.triggerRef);
  const resolvedDisabled = disabled ?? getChildDisabled(children);

  useMenuTriggerDisabled(root, resolvedDisabled);

  return (
    <BaseDropdownMenuTrigger
      {...props}
      ref={triggerRef}
      disabled={resolvedDisabled}
      onKeyDown={(event) => {
        root?.pressed(false);
        onKeyDown?.(event);
      }}
      onPointerDown={(event) => {
        root?.pressed(event.pointerType === 'touch');
        onPointerDown?.(event);
      }}
      nativeButton={
        typeof children.type !== 'string' || children.type === 'button'
      }
      render={children}
    />
  );
}
