'use client';

import type { MenuOpenChangeReason } from '@ui-sdk/react/menu';
import { cn } from 'cn';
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
  handleUiSdkCheckboxChange,
  InMenuGroupContext,
  MenuAnchorContext,
  MenuAnchorElementContext,
  MenuPortalProvider,
  type MenuSelectEventHandler,
  OpenRefContext,
  outsideFinalFocus,
  type PopupContainer,
  RadioGroupBridgeContext,
  UiSdkMenuCloseFocus,
  useMenuPortalContainer,
  useMenuRadioGroupBridge,
  useMenuRadioItemBridge,
} from '@/registry/components/editor/menu-close-focus';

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
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
} from '@/registry/bases/ui-sdk/ui/context-menu';

const ContextMenuDisabledContext = React.createContext(false);

export function ContextMenuPortal({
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
  const [anchorEl, setAnchorEl] = React.useState<HTMLElement | null>(null);

  return (
    <MenuAnchorContext.Provider value={setAnchorEl}>
      <MenuAnchorElementContext.Provider value={anchorEl}>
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
      </MenuAnchorElementContext.Provider>
    </MenuAnchorContext.Provider>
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

export function ContextMenuRadioGroup({
  children,
  defaultValue,
  onValueChange,
  value,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuRadioGroup>) {
  const { bridge, handleValueChange } = useMenuRadioGroupBridge({
    defaultValue,
    onValueChange,
    value,
  });

  return (
    <InMenuGroupContext.Provider value={true}>
      <RadioGroupBridgeContext.Provider value={bridge}>
        <ShadcnContextMenuRadioGroup
          {...props}
          defaultValue={defaultValue}
          value={value}
          onValueChange={handleValueChange}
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
  const { handleAlreadySelected, resolvedCloseOnSelect } =
    useMenuRadioItemBridge({
      closeOnClick,
      closeOnSelect,
      finalFocus,
      onSelect,
      value,
    });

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
  const resolvedContainer = useMenuPortalContainer(container);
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
        <UiSdkMenuCloseFocus
          contentRef={contentRef}
          finalFocusRef={finalFocusRef}
          onFinalFocus={onFinalFocus}
          openRef={openRef}
          shouldCheckClaimed={true}
        />
        {children}
      </ShadcnContextMenuContent>
    </FinalFocusContext.Provider>
  );
}

export function ContextMenuSubContent({
  className,
  container,
  ...props
}: React.ComponentProps<typeof ShadcnContextMenuSubContent>) {
  const resolvedContainer = useMenuPortalContainer(container);

  return (
    <ShadcnContextMenuSubContent
      {...props}
      className={cn('data-closed:animate-none!', className)}
      container={resolvedContainer}
    />
  );
}

export function ContextMenuTrigger({
  children,
  disabled,
  ref,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & {
  children: React.ReactElement;
  disabled?: boolean;
}) {
  const rootDisabled = React.useContext(ContextMenuDisabledContext);
  const setAnchorEl = React.useContext(MenuAnchorContext);
  const composedRef = useComposedRef(ref, setAnchorEl);

  return (
    <ShadcnContextMenuTrigger
      {...props}
      ref={composedRef}
      disabled={disabled ?? rootDisabled}
      render={children}
    />
  );
}
