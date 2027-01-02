'use client';

import {
  createMenuController,
  type MenuController,
  type MenuOpenChangeReason,
} from '@ui-sdk/react/menu';
import { cn } from 'cn';
import * as React from 'react';

import {
  DropdownMenu as ShadcnDropdownMenu,
  DropdownMenuCheckboxItem as ShadcnDropdownMenuCheckboxItem,
  DropdownMenuContent as ShadcnDropdownMenuContent,
  DropdownMenuGroup as ShadcnDropdownMenuGroup,
  DropdownMenuItem as ShadcnDropdownMenuItem,
  DropdownMenuLabel as ShadcnDropdownMenuLabel,
  DropdownMenuRadioGroup as ShadcnDropdownMenuRadioGroup,
  DropdownMenuRadioItem as ShadcnDropdownMenuRadioItem,
  DropdownMenuSubContent as ShadcnDropdownMenuSubContent,
  DropdownMenuTrigger as ShadcnDropdownMenuTrigger,
} from '@/registry/bases/ui-sdk/ui/dropdown-menu';
import {
  type FinalFocus,
  FinalFocusContext,
  getChildDisabled,
  handleMenuKeepEditorFocusCapture,
  handleMenuKeepEditorFocusMouseDown,
  handleUiSdkCheckboxChange,
  InMenuGroupContext,
  MenuAnchorContext,
  MenuAnchorElementContext,
  MenuPopupHold,
  MenuPortalProvider,
  MenuRootContext,
  type MenuSelectEventHandler,
  OpenRefContext,
  outsideFinalFocus,
  type PopupContainer,
  RadioGroupBridgeContext,
  secondaryPress,
  UiSdkMenuCloseFocus,
  useMenuPortalContainer,
  useMenuRadioGroupBridge,
  useMenuRadioItemBridge,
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

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable menu API across registry bases.
export {
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
} from '@/registry/bases/ui-sdk/ui/dropdown-menu';

export function DropdownMenuPortal({
  children,
  container,
}: {
  children?: React.ReactNode;
  container?: PopupContainer;
}) {
  return (
    <MenuPortalProvider container={container}>{children}</MenuPortalProvider>
  );
}

export function DropdownMenu({
  controller,
  modal = true,
  onOpenChange,
  triggerRef,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenu>,
  'controller' | 'modal' | 'onOpenChange'
> & {
  controller?: MenuController;
  modal?: boolean;
  onOpenChange?: (
    open: boolean,
    details: {
      cancel: () => void;
      canceled: boolean;
      event?: Event;
      reason: MenuOpenChangeReason;
    }
  ) => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(
    props.defaultOpen ?? false
  );
  const [anchorEl, setAnchorEl] = React.useState<HTMLElement | null>(null);
  const [ownController] = React.useState(() => createMenuController());
  const menuController = controller ?? ownController;
  const open = props.open ?? uncontrolledOpen;
  const openRef = React.useRef(open);

  React.useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);

  const root = useMenuRoot(
    modal,
    open,
    () => {
      menuController.close();
    },
    triggerRef
  );
  const { finalFocusRef } = root;

  return (
    <MenuAnchorContext.Provider value={setAnchorEl}>
      <MenuAnchorElementContext.Provider value={anchorEl}>
        <MenuRootContext.Provider value={root}>
          <OpenRefContext.Provider value={openRef}>
            <ShadcnDropdownMenu
              {...props}
              controller={menuController}
              modal={root.modal ? 'pointer' : false}
              onOpenChange={(nextOpen, details) => {
                if (
                  !nextOpen &&
                  details.event &&
                  isToolbarSwipe(root.toolbar, details.event)
                ) {
                  details.cancel();

                  return;
                }
                if (
                  (details.reason === 'outside-press' ||
                    details.reason === 'focus-out') &&
                  details.event
                ) {
                  finalFocusRef.current = outsideFinalFocus(
                    details.event,
                    root
                  );
                } else if (
                  details.reason === 'trigger-press' &&
                  details.event
                ) {
                  finalFocusRef.current = secondaryPress(details.event)
                    ? false
                    : undefined;
                } else if (details.reason !== 'item-press') {
                  finalFocusRef.current = undefined;
                }
                onOpenChange?.(nextOpen, details);
                if (details.canceled) return;
                if (nextOpen) root.decideKeepEditorFocus();
                openRef.current = nextOpen;
                setUncontrolledOpen(nextOpen);
              }}
            />
          </OpenRefContext.Provider>
        </MenuRootContext.Provider>
      </MenuAnchorElementContext.Provider>
    </MenuAnchorContext.Provider>
  );
}

export function DropdownMenuGroup({
  children,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuGroup>) {
  return (
    <InMenuGroupContext.Provider value={true}>
      <ShadcnDropdownMenuGroup {...props}>{children}</ShadcnDropdownMenuGroup>
    </InMenuGroupContext.Provider>
  );
}

export function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentPropsWithoutRef<'div'> & { inset?: boolean }) {
  const inGroup = React.useContext(InMenuGroupContext);

  if (!inGroup) {
    return (
      <div
        className={cn(
          'px-2 py-1.5 text-xs font-medium text-muted-foreground data-[inset]:ps-8',
          className
        )}
        data-inset={inset}
        data-slot="dropdown-menu-label"
        {...props}
      />
    );
  }

  return (
    <ShadcnDropdownMenuLabel className={className} inset={inset} {...props} />
  );
}

export function DropdownMenuItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onSelect,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnDropdownMenuItem>, 'onSelect'> & {
  closeOnClick?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const resolvedCloseOnSelect = closeOnSelect ?? closeOnClick;

  return (
    <ShadcnDropdownMenuItem
      {...props}
      closeOnSelect={resolvedCloseOnSelect}
      onSelect={(event) => {
        onSelect?.(event);

        if (resolvedCloseOnSelect && !event.defaultPrevented && finalFocusRef) {
          finalFocusRef.current = finalFocus;
        }
      }}
    />
  );
}

export function DropdownMenuCheckboxItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onCheckedChange,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuCheckboxItem> & {
  closeOnClick?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const resolvedCloseOnSelect = closeOnSelect ?? closeOnClick;

  return (
    <ShadcnDropdownMenuCheckboxItem
      {...props}
      closeOnSelect={resolvedCloseOnSelect}
      onCheckedChange={(checked, details) => {
        handleUiSdkCheckboxChange(checked, details, {
          finalFocus,
          finalFocusRef,
          onCheckedChange,
          onSelect,
          resolvedCloseOnSelect,
        });
      }}
    />
  );
}

export function DropdownMenuRadioGroup({
  children,
  defaultValue,
  onValueChange,
  value,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuRadioGroup>) {
  const { bridge, handleValueChange } = useMenuRadioGroupBridge({
    defaultValue,
    onValueChange,
    value,
  });

  return (
    <InMenuGroupContext.Provider value={true}>
      <RadioGroupBridgeContext.Provider value={bridge}>
        <ShadcnDropdownMenuRadioGroup
          {...props}
          defaultValue={defaultValue}
          value={value}
          onValueChange={handleValueChange}
        >
          {children}
        </ShadcnDropdownMenuRadioGroup>
      </RadioGroupBridgeContext.Provider>
    </InMenuGroupContext.Provider>
  );
}

export function DropdownMenuRadioItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onClick,
  onKeyDown,
  onSelect,
  value,
  ...props
}: React.ComponentProps<typeof ShadcnDropdownMenuRadioItem> & {
  closeOnClick?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
}) {
  const { handleAlreadySelected, resolvedCloseOnSelect } =
    useMenuRadioItemBridge({
      closeOnClick,
      closeOnSelect,
      finalFocus,
      onSelect,
      value,
    });

  return (
    <ShadcnDropdownMenuRadioItem
      {...props}
      closeOnSelect={resolvedCloseOnSelect}
      value={value}
      onClick={(event) => {
        handleAlreadySelected(event);
        onClick?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          handleAlreadySelected(event);
        }
        onKeyDown?.(event);
      }}
    />
  );
}

export function DropdownMenuContent({
  avoidCollisions,
  children,
  className,
  container,
  onFinalFocus,
  onFocusCapture,
  onMouseDown,
  ref,
  side,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuContent>,
  'children' | 'finalFocus'
> & {
  avoidCollisions?: boolean;
  children?: React.ReactNode;
  onFinalFocus?: (event: Event) => void;
}) {
  const root = React.useContext(MenuRootContext);
  const openRef = React.useContext(OpenRefContext);
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const keyboardMenuSide = useKeyboardToolbarMenuSide();
  const resolvedSide =
    side ?? (isKeyboardToolbar ? keyboardMenuSide : undefined);
  const lockSide =
    avoidCollisions === false || (isKeyboardToolbar && resolvedSide === 'top');
  const resolvedContainer = useMenuPortalContainer(
    container,
    root?.focusTriggerRef.current ?? root?.toolbar
  );
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = root?.finalFocusRef ?? contentFinalFocusRef;

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <ShadcnDropdownMenuContent
        data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
        {...props}
        ref={composedRef}
        container={resolvedContainer}
        data-no-flip={lockSide ? '' : undefined}
        finalFocus="none"
        side={resolvedSide}
        // shadcn styles size the menu to its trigger and clip the rest; editor menus size to their items.
        className={cn(
          'w-auto data-closed:animate-none!',
          isKeyboardToolbar &&
            'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))]',
          className
        )}
        onFocusCapture={(event) => {
          handleMenuKeepEditorFocusCapture(root, event, onFocusCapture);
        }}
        onMouseDown={(event) => {
          handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
        }}
      >
        <UiSdkMenuCloseFocus
          contentRef={contentRef}
          finalFocusRef={finalFocusRef}
          onFinalFocus={onFinalFocus}
          openRef={openRef}
          shouldCheckClaimed={!!root}
          triggerRef={root?.focusTriggerRef}
        />
        {root && <MenuPopupHold root={root} />}
        {children}
      </ShadcnDropdownMenuContent>
    </FinalFocusContext.Provider>
  );
}

export function DropdownMenuSubContent({
  children,
  className,
  container,
  onFocusCapture,
  onMouseDown,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuSubContent>,
  'children'
> & {
  children?: React.ReactNode;
}) {
  const root = React.useContext(MenuRootContext);
  const resolvedContainer = useMenuPortalContainer(
    container,
    root?.focusTriggerRef.current ?? root?.toolbar
  );

  return (
    <ShadcnDropdownMenuSubContent
      data-editor-keep-selection-visible={root?.toolbar ? '' : undefined}
      {...props}
      className={cn('data-closed:animate-none!', className)}
      container={resolvedContainer}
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
  const setAnchorEl = React.useContext(MenuAnchorContext);
  const triggerRef = useComposedRef(ref, root?.triggerRef, setAnchorEl);
  const resolvedDisabled = disabled ?? getChildDisabled(children);

  useMenuTriggerDisabled(root, resolvedDisabled);

  return (
    <ShadcnDropdownMenuTrigger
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
      render={children}
    />
  );
}
