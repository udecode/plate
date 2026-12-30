'use client';

import type { ContextMenu as BaseContextMenuPrimitive } from '@base-ui/react/context-menu';
import { cn } from 'cn';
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
  handleBaseMenuItemClick,
  type MenuSelectEventHandler,
  outsideFinalFocus,
  resolveBaseMenuFinalFocus,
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
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuItem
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
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuCheckboxItem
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
    onSelect?: MenuSelectEventHandler;
  }) {
  const finalFocusRef = React.useContext(FinalFocusContext);

  return (
    <BaseContextMenuRadioItem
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

export function ContextMenu({
  children,
  disabled,
  onOpenChange,
}: React.PropsWithChildren<{
  disabled?: boolean;
  /** Base UI ContextMenu.Root is always non-modal; accepted as `false` for cross-base parity with Radix. */
  modal?: false;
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
        finalFocus={() =>
          resolveBaseMenuFinalFocus({
            doc: contentRef.current?.ownerDocument,
            finalFocusRef,
            focusInsideRef: focusInside,
            onFinalFocus,
            shouldCheckClaimed: true,
            trigger: null,
          })
        }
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
      // Upstream shadcn Base UI ContextMenuSubContent spreads props after its default className, so preserve its base menu classes here.
      className={cn(
        'cn-context-menu-subcontent cn-menu-target cn-menu-translucent data-closed:animate-none!',
        className
      )}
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
