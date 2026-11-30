'use client';

import type { ContextMenu as BaseContextMenuPrimitive } from '@base-ui/react/context-menu';
import { cn } from 'cn';
import { useComposedRef } from 'platejs/react';
import * as React from 'react';

import {
  ContextMenu as ShadcnContextMenu,
  ContextMenuCheckboxItem as ShadcnContextMenuCheckboxItem,
  ContextMenuContent as ShadcnContextMenuContent,
  ContextMenuItem as ShadcnContextMenuItem,
  ContextMenuRadioItem as ShadcnContextMenuRadioItem,
  ContextMenuSubContent as ShadcnContextMenuSubContent,
  ContextMenuTrigger as ShadcnContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  type FinalFocus,
  FinalFocusContext,
  type FinalFocusRef,
  focusClaimed,
  outsideFinalFocus,
  takeFinalFocus,
} from '@/registry/components/editor/menu-close-focus';

type BaseContextMenuContentProps = BaseContextMenuPrimitive.Popup.Props &
  Pick<
    BaseContextMenuPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset'
  >;

const BaseContextMenuContent =
  ShadcnContextMenuContent as React.ComponentType<BaseContextMenuContentProps>;
const BaseContextMenuItem = ShadcnContextMenuItem as React.ComponentType<
  BaseContextMenuPrimitive.Item.Props & {
    inset?: boolean;
    ref?: React.Ref<HTMLElement>;
    variant?: 'default' | 'destructive';
  }
>;
const BaseContextMenuCheckboxItem =
  ShadcnContextMenuCheckboxItem as React.ComponentType<
    BaseContextMenuPrimitive.CheckboxItem.Props & {
      ref?: React.Ref<HTMLElement>;
    }
  >;
const BaseContextMenuRadioItem =
  ShadcnContextMenuRadioItem as React.ComponentType<
    BaseContextMenuPrimitive.RadioItem.Props & {
      ref?: React.Ref<HTMLElement>;
    }
  >;
const BaseContextMenuTrigger =
  ShadcnContextMenuTrigger as React.ComponentType<BaseContextMenuPrimitive.Trigger.Props>;
const BaseContextMenu =
  ShadcnContextMenu as React.ComponentType<BaseContextMenuPrimitive.Root.Props>;

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable menu API across registry bases.
export {
  ContextMenuGroup,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';

type SelectEventHandler = (event: Event) => void;
type BaseUIEvent = React.MouseEvent<HTMLElement> & {
  preventBaseUIHandler?: () => void;
};

function dispatchSelect(
  onSelect: SelectEventHandler | undefined,
  event: BaseUIEvent
) {
  if (!onSelect) return true;

  const selectEvent = new Event('select', { cancelable: true });
  onSelect(selectEvent);

  if (selectEvent.defaultPrevented) event.preventBaseUIHandler?.();

  return !selectEvent.defaultPrevented;
}

function handleItemClick(
  event: BaseUIEvent,
  {
    closeOnClick,
    finalFocus,
    onClick,
    onSelect,
  }: {
    closeOnClick: boolean;
    finalFocus: FinalFocus | undefined;
    onClick: BaseContextMenuPrimitive.Item.Props['onClick'];
    onSelect: SelectEventHandler | undefined;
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

  const selectAllowed = dispatchSelect(onSelect, event);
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

export function ContextMenuItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnContextMenuItem>,
  'closeOnClick' | 'onClick' | 'onSelect'
> &
  Pick<BaseContextMenuPrimitive.Item.Props, 'closeOnClick' | 'onClick'> & {
    finalFocus?: FinalFocus;
    onSelect?: SelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

export function ContextMenuCheckboxItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnContextMenuCheckboxItem>,
  'checked' | 'closeOnClick' | 'onClick' | 'onSelect'
> &
  Pick<
    BaseContextMenuPrimitive.CheckboxItem.Props,
    'checked' | 'closeOnClick' | 'onClick'
  > & {
    finalFocus?: FinalFocus;
    onSelect?: SelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuCheckboxItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

export function ContextMenuRadioItem({
  closeOnClick = true,
  finalFocus,
  onClick,
  onSelect,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnContextMenuRadioItem>,
  'closeOnClick' | 'onClick' | 'onSelect'
> &
  Pick<BaseContextMenuPrimitive.RadioItem.Props, 'closeOnClick' | 'onClick'> & {
    finalFocus?: FinalFocus;
    onSelect?: SelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuRadioItem
      {...props}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        handleItemClick(
          event,
          { closeOnClick, finalFocus, onClick, onSelect },
          finalFocusRef
        );
      }}
    />
  );
}

export function ContextMenu({
  children,
  disabled,
  onOpenChange,
}: React.PropsWithChildren<{
  disabled?: boolean;
  modal?: boolean;
  onOpenChange?: BaseContextMenuPrimitive.Root.Props['onOpenChange'];
}>) {
  const finalFocusRef = React.useRef<FinalFocus | undefined>(undefined);

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <BaseContextMenu
        disabled={disabled}
        onOpenChange={(open, details) => {
          if (open) {
            finalFocusRef.current = undefined;
          } else if (
            details.reason === 'outside-press' ||
            details.reason === 'focus-out'
          ) {
            finalFocusRef.current = outsideFinalFocus(details.event, {
              modal: false,
            });
          } else if (details.reason !== 'item-press') {
            finalFocusRef.current = undefined;
          }
          onOpenChange?.(open, details);
        }}
      >
        {children}
      </BaseContextMenu>
    </FinalFocusContext.Provider>
  );
}

export function ContextMenuContent({
  className,
  onBlurCapture,
  onFinalFocus,
  onFocusCapture,
  ref,
  ...props
}: Omit<React.ComponentPropsWithoutRef<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  alignOffset?: number;
  onFinalFocus?: (event: Event) => void;
  ref?: React.Ref<HTMLDivElement>;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const rootFinalFocusRef = React.useContext(FinalFocusContext);
  const contentFinalFocusRef = React.useRef<FinalFocus | undefined>(undefined);
  const finalFocusRef = rootFinalFocusRef ?? contentFinalFocusRef;
  const focusInside = React.useRef(false);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const composedRef = useComposedRef(ref, contentRef);

  return (
    <FinalFocusContext.Provider value={finalFocusRef}>
      <BaseContextMenuContent
        {...props}
        ref={composedRef}
        className={cn('data-closed:animate-none!', className)}
        onBlurCapture={(event) => {
          focusInside.current = false;
          onBlurCapture?.(event);
        }}
        onFocusCapture={(event) => {
          focusInside.current = true;
          onFocusCapture?.(event);
        }}
        finalFocus={() => {
          const finalFocus = takeFinalFocus(finalFocusRef);
          const inside = focusInside.current;

          focusInside.current = false;
          if (finalFocus) {
            finalFocus();

            return false;
          }
          if (
            finalFocus === false ||
            (!inside && focusClaimed(null, contentRef.current?.ownerDocument))
          ) {
            return false;
          }
          if (onFinalFocus) {
            const event = new Event('closeAutoFocus', { cancelable: true });
            onFinalFocus(event);

            return !event.defaultPrevented;
          }
          return true;
        }}
      />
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
  ...props
}: Omit<React.ComponentPropsWithoutRef<'div'>, 'children'> & {
  children: React.ReactElement;
}) {
  return <BaseContextMenuTrigger {...props} render={children} />;
}
