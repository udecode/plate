'use client';

import {
  createMenuController,
  type MenuController,
  type MenuOpenChangeReason,
} from '@ui-sdk/react/menu';
import { cn } from 'cn';
import { useComposedRef } from 'platejs/react';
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
  MenuPopupHold,
  MenuRootContext,
  type MenuSelectEventHandler,
  outsideFinalFocus,
  runUiSdkMenuCloseFocus,
  secondaryPress,
  useMenuRoot,
} from '@/registry/components/editor/menu-close-focus';
import { isToolbarSwipe } from '@/registry/components/editor/toolbar-overlay';

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable menu API across registry bases.
export {
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
} from '@/registry/bases/ui-sdk/ui/dropdown-menu';

type PopupContainer = Element | DocumentFragment | null | undefined;

type RadioItemBridge = {
  closeOnClick: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
};

type RadioGroupBridge = {
  currentValue: string | null | undefined;
  register: (value: string, bridge: RadioItemBridge) => () => void;
};

const PortalContainerContext = React.createContext<PopupContainer>(undefined);
const InMenuGroupContext = React.createContext(false);
const RadioGroupBridgeContext = React.createContext<RadioGroupBridge | null>(
  null
);
const OpenRefContext = React.createContext<React.RefObject<boolean> | null>(
  null
);

const noopSubscribe = () => () => {};
const getBody = () => document.body;
const getServerBody = () => null;

function useDefaultBodyContainer(container?: PopupContainer) {
  const portalContainer = React.useContext(PortalContainerContext);
  const body = React.useSyncExternalStore(
    noopSubscribe,
    getBody,
    getServerBody
  );

  return container ?? portalContainer ?? body;
}

export function DropdownMenuPortal({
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
    <MenuRootContext.Provider value={root}>
      <OpenRefContext.Provider value={openRef}>
        <ShadcnDropdownMenu
          {...props}
          controller={menuController}
          modal={root.modal ? 'pointer' : false}
          onOpenChange={(nextOpen, details) => {
            if (details.event && isToolbarSwipe(root.toolbar, details.event)) {
              details.cancel();

              return;
            }
            if (
              (details.reason === 'outside-press' ||
                details.reason === 'focus-out') &&
              details.event
            ) {
              finalFocusRef.current = outsideFinalFocus(details.event, root);
            } else if (details.reason === 'trigger-press' && details.event) {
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

  return (
    <InMenuGroupContext.Provider value={true}>
      <RadioGroupBridgeContext.Provider value={bridge}>
        <ShadcnDropdownMenuRadioGroup
          {...props}
          defaultValue={defaultValue}
          value={value}
          onValueChange={(nextValue, details) => {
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
          }}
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

function scheduleDropdownCloseFocus(
  content: HTMLDivElement | null,
  ownerDoc: Document | undefined,
  finalFocusRef: React.RefObject<FinalFocus | undefined>,
  latestRef: React.RefObject<{
    onFinalFocus?: (event: Event) => void;
    root: ReturnType<typeof useMenuRoot> | null;
  }>,
  openRef: React.RefObject<boolean> | null
) {
  queueMicrotask(() => {
    if (openRef?.current) return;

    const { onFinalFocus, root } = latestRef.current;

    runUiSdkMenuCloseFocus({
      content,
      doc: ownerDoc,
      finalFocusRef,
      onFinalFocus,
      shouldCheckClaimed: !!root,
      trigger: root?.focusTriggerRef.current ?? null,
    });
  });
}

function DropdownMenuCloseFocus({
  contentRef,
  finalFocusRef,
  onFinalFocus,
  openRef,
  root,
}: {
  contentRef: React.RefObject<HTMLDivElement | null>;
  finalFocusRef: React.RefObject<FinalFocus | undefined>;
  onFinalFocus?: (event: Event) => void;
  openRef: React.RefObject<boolean> | null;
  root: ReturnType<typeof useMenuRoot> | null;
}) {
  const latestRef = React.useRef({ onFinalFocus, root });

  React.useLayoutEffect(() => {
    latestRef.current = { onFinalFocus, root };
  });

  React.useLayoutEffect(() => {
    const content = contentRef.current;
    const ownerDoc = content?.ownerDocument;

    return () => {
      scheduleDropdownCloseFocus(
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

export function DropdownMenuContent({
  children,
  className,
  container,
  onFinalFocus,
  onFocusCapture,
  onMouseDown,
  ref,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnDropdownMenuContent>,
  'children' | 'finalFocus'
> & {
  children?: React.ReactNode;
  onFinalFocus?: (event: Event) => void;
}) {
  const root = React.useContext(MenuRootContext);
  const openRef = React.useContext(OpenRefContext);
  const resolvedContainer = useDefaultBodyContainer(container);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = root?.finalFocusRef ?? contentFinalFocusRef;

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <ShadcnDropdownMenuContent
        {...props}
        ref={composedRef}
        container={resolvedContainer}
        finalFocus="none"
        // shadcn styles size the menu to its trigger and clip the rest; editor menus size to their items.
        className={cn('w-auto data-closed:animate-none!', className)}
        onFocusCapture={(event) => {
          handleMenuKeepEditorFocusCapture(root, event, onFocusCapture);
        }}
        onMouseDown={(event) => {
          handleMenuKeepEditorFocusMouseDown(root, event, onMouseDown);
        }}
      >
        <DropdownMenuCloseFocus
          contentRef={contentRef}
          finalFocusRef={finalFocusRef}
          onFinalFocus={onFinalFocus}
          openRef={openRef}
          root={root}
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

  return (
    <ShadcnDropdownMenuSubContent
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
