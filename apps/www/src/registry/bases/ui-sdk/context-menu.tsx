'use client';

import type { MenuOpenChangeReason } from '@ui-sdk/react/menu';
import { cn } from 'cn';
import { useComposedRef } from 'platejs/react';
import * as React from 'react';

import {
  ContextMenu as ShadcnContextMenu,
  ContextMenuCheckboxItem as ShadcnContextMenuCheckboxItem,
  ContextMenuContent as ShadcnContextMenuContent,
  ContextMenuGroup as ShadcnContextMenuGroup,
  ContextMenuItem as ShadcnContextMenuItem,
  ContextMenuLabel as ShadcnContextMenuLabel,
  ContextMenuRadioGroup as ShadcnContextMenuRadioGroup,
  ContextMenuRadioItem as ShadcnContextMenuRadioItem,
  ContextMenuSubContent as ShadcnContextMenuSubContent,
  ContextMenuTrigger as ShadcnContextMenuTrigger,
} from '@/registry/bases/ui-sdk/ui/context-menu';
import {
  type FinalFocus,
  FinalFocusContext,
  type MenuSelectEventHandler,
  outsideFinalFocus,
  runUiSdkMenuCloseFocus,
} from '@/registry/components/editor/menu-close-focus';

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable menu API across registry bases.
export {
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
} from '@/registry/bases/ui-sdk/ui/context-menu';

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
const ContextMenuDisabledContext = React.createContext(false);
const OpenRefContext = React.createContext<React.RefObject<boolean> | null>(
  null
);
const RadioGroupBridgeContext = React.createContext<RadioGroupBridge | null>(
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

export function ContextMenuPortal({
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

export function ContextMenu({
  children,
  disabled = false,
  onOpenChange,
  ...props
}: React.PropsWithChildren<{
  disabled?: boolean;
  /** Context menus stay non-modal; accepted as `false` for cross-base parity. */
  modal?: false;
  onOpenChange?: (
    open: boolean,
    details: {
      cancel: () => void;
      canceled: boolean;
      event?: Event;
      reason: MenuOpenChangeReason;
    }
  ) => void;
}>) {
  const finalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const openRef = React.useRef(false);

  return (
    <ContextMenuDisabledContext.Provider value={disabled}>
      <FinalFocusContext.Provider value={finalFocusRef}>
        <OpenRefContext.Provider value={openRef}>
          <ShadcnContextMenu
            {...props}
            modal={false}
            onOpenChange={(open, details) => {
              if (open) {
                finalFocusRef.current = undefined;
              } else if (
                (details.reason === 'outside-press' ||
                  details.reason === 'focus-out') &&
                details.event
              ) {
                finalFocusRef.current = outsideFinalFocus(details.event, {
                  modal: false,
                });
              } else if (details.reason !== 'item-press') {
                finalFocusRef.current = undefined;
              }
              onOpenChange?.(open, details);
              if (!details.canceled) {
                openRef.current = open;
              }
            }}
          >
            {children}
          </ShadcnContextMenu>
        </OpenRefContext.Provider>
      </FinalFocusContext.Provider>
    </ContextMenuDisabledContext.Provider>
  );
}

export function ContextMenuGroup({
  children,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuGroup>) {
  return (
    <InMenuGroupContext.Provider value={true}>
      <ShadcnContextMenuGroup {...props}>{children}</ShadcnContextMenuGroup>
    </InMenuGroupContext.Provider>
  );
}

export function ContextMenuLabel({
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
        data-slot="context-menu-label"
        {...props}
      />
    );
  }

  return (
    <ShadcnContextMenuLabel className={className} inset={inset} {...props} />
  );
}

export function ContextMenuItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onSelect,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnContextMenuItem>, 'onSelect'> & {
  closeOnClick?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const resolvedCloseOnSelect = closeOnSelect ?? closeOnClick;

  return (
    <ShadcnContextMenuItem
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

export function ContextMenuCheckboxItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onCheckedChange,
  onSelect,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuCheckboxItem> & {
  closeOnClick?: boolean;
  finalFocus?: FinalFocus;
  onSelect?: MenuSelectEventHandler;
}) {
  const finalFocusRef = React.useContext(FinalFocusContext);
  const resolvedCloseOnSelect = closeOnSelect ?? closeOnClick;

  return (
    <ShadcnContextMenuCheckboxItem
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

export function ContextMenuRadioGroup({
  children,
  defaultValue,
  onValueChange,
  value,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuRadioGroup>) {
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
        <ShadcnContextMenuRadioGroup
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
        </ShadcnContextMenuRadioGroup>
      </RadioGroupBridgeContext.Provider>
    </InMenuGroupContext.Provider>
  );
}

export function ContextMenuRadioItem({
  closeOnClick = true,
  closeOnSelect,
  finalFocus,
  onClick,
  onKeyDown,
  onSelect,
  value,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuRadioItem> & {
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
    <ShadcnContextMenuRadioItem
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

function scheduleContextCloseFocus(
  content: HTMLDivElement | null,
  ownerDoc: Document | undefined,
  finalFocusRef: React.RefObject<FinalFocus | undefined>,
  latestRef: React.RefObject<((event: Event) => void) | undefined>,
  openRef: React.RefObject<boolean> | null
) {
  queueMicrotask(() => {
    if (openRef?.current) return;

    runUiSdkMenuCloseFocus({
      content,
      doc: ownerDoc,
      finalFocusRef,
      onFinalFocus: latestRef.current,
      shouldCheckClaimed: true,
      trigger: null,
    });
  });
}

function ContextMenuCloseFocus({
  contentRef,
  finalFocusRef,
  onFinalFocus,
  openRef,
}: {
  contentRef: React.RefObject<HTMLDivElement | null>;
  finalFocusRef: React.RefObject<FinalFocus | undefined>;
  onFinalFocus?: (event: Event) => void;
  openRef: React.RefObject<boolean> | null;
}) {
  const latestRef = React.useRef(onFinalFocus);

  React.useLayoutEffect(() => {
    latestRef.current = onFinalFocus;
  });

  React.useLayoutEffect(() => {
    const content = contentRef.current;
    const ownerDoc = content?.ownerDocument;

    return () => {
      scheduleContextCloseFocus(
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

export function ContextMenuContent({
  children,
  className,
  container,
  onFinalFocus,
  ref,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnContextMenuContent>,
  'children' | 'finalFocus'
> & {
  children?: React.ReactNode;
  onFinalFocus?: (event: Event) => void;
}) {
  const rootFinalFocusRef = React.useContext(FinalFocusContext);
  const openRef = React.useContext(OpenRefContext);
  const resolvedContainer = useDefaultBodyContainer(container);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = rootFinalFocusRef ?? contentFinalFocusRef;
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <ShadcnContextMenuContent
        {...props}
        ref={composedRef}
        className={cn('data-closed:animate-none!', className)}
        container={resolvedContainer}
        finalFocus="none"
      >
        <ContextMenuCloseFocus
          contentRef={contentRef}
          finalFocusRef={finalFocusRef}
          onFinalFocus={onFinalFocus}
          openRef={openRef}
        />
        {children}
      </ShadcnContextMenuContent>
    </FinalFocusContext.Provider>
  );
}

export function ContextMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuSubContent>) {
  return (
    <ShadcnContextMenuSubContent
      {...props}
      className={cn('data-closed:animate-none!', className)}
    />
  );
}

export function ContextMenuTrigger({
  children,
  disabled,
  ...props
}: Omit<React.ComponentPropsWithoutRef<'div'>, 'children'> & {
  children: React.ReactElement;
  disabled?: boolean;
}) {
  const rootDisabled = React.useContext(ContextMenuDisabledContext);

  return (
    <ShadcnContextMenuTrigger
      {...props}
      disabled={disabled ?? rootDisabled}
      render={children}
    />
  );
}
