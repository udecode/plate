'use client';

import {
  Toolbar as ToolbarPrimitiveRoot,
  ToolbarButton as ToolbarPrimitiveButton,
  ToolbarInput as ToolbarPrimitiveInput,
} from '@ui-sdk/react/toolbar';
import { type VariantProps, cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ChevronDown } from 'lucide-react';
import { useComposedRef } from 'platejs/react';
import * as React from 'react';

import { toggleVariants } from '@/registry/bases/ui-sdk/ui/toggle';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/registry/bases/ui-sdk/ui/tooltip';
import {
  ToolbarOverlayProvider,
  useOverlayPortalContainer,
  useToolbarOverlayButtonProps,
} from '@/registry/components/editor/toolbar-overlay';

type TooltipSide = React.ComponentProps<typeof TooltipContent>['side'];

const ToolbarTooltipSideContext = React.createContext<TooltipSide>(undefined);

export function Toolbar({
  className,
  onOverlayOpenChange,
  ref,
  tooltipSide,
  ...props
}: React.ComponentProps<typeof ToolbarPrimitiveRoot> & {
  onOverlayOpenChange?: (open: boolean) => void;
  ref?: React.Ref<HTMLDivElement>;
  tooltipSide?: TooltipSide;
}) {
  const [element, setElement] = React.useState<HTMLDivElement | null>(null);
  const rootRef = useComposedRef(ref, setElement);

  return (
    <ToolbarTooltipSideContext.Provider value={tooltipSide}>
      <ToolbarOverlayProvider
        element={element}
        onOpenChange={onOverlayOpenChange}
      >
        <ToolbarPrimitiveRoot
          ref={rootRef}
          className={cn('relative flex select-none items-center', className)}
          {...props}
        />
      </ToolbarOverlayProvider>
    </ToolbarTooltipSideContext.Provider>
  );
}

const dropdownArrowVariants = cva(
  'min-w-0 rounded-s-none px-0 text-foreground',
  {
    variants: {
      size: {
        default: 'w-6',
        lg: 'w-8',
        sm: 'w-4',
      },
    },
  }
);

export function ToolbarButton({
  children,
  className,
  isDropdown,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
  pressed,
  ref,
  size = 'sm',
  tooltip,
  tooltipContentProps,
  tooltipProps,
  tooltipTriggerProps,
  variant,
  ...props
}: {
  children?: React.ReactNode;
  isDropdown?: boolean;
  pressed?: boolean;
  tooltip?: React.ReactNode;
  tooltipContentProps?: Omit<
    React.ComponentProps<typeof TooltipContent>,
    'children'
  >;
  tooltipProps?: Omit<React.ComponentProps<typeof Tooltip>, 'children'>;
  tooltipTriggerProps?: Omit<
    React.ComponentProps<typeof TooltipTrigger>,
    'render' | 'children'
  >;
} & Omit<
  React.ComponentProps<typeof ToolbarPrimitiveButton>,
  'children' | 'render'
> &
  VariantProps<typeof toggleVariants>) {
  const [buttonEl, setButtonEl] = React.useState<HTMLButtonElement | null>(
    null
  );
  const buttonRef = useComposedRef(ref, setButtonEl);
  const defaultTooltipSide = React.useContext(ToolbarTooltipSideContext);
  const body = useOverlayPortalContainer(
    buttonEl,
    tooltipContentProps?.container
  );

  const overlayButtonProps = useToolbarOverlayButtonProps({
    'aria-expanded': props['aria-expanded'],
    'aria-haspopup': props['aria-haspopup'],
    disabled: props.disabled,
    onKeyDown,
    onMouseDown,
    onPointerCancel,
    onPointerDown,
  });

  const button = (
    <ToolbarPrimitiveButton
      ref={buttonRef}
      className={cn(
        toggleVariants({ size, variant }),
        'shrink-0 cursor-pointer',
        isDropdown && 'justify-between gap-1 pe-1',
        className
      )}
      aria-label={typeof tooltip === 'string' ? tooltip : undefined}
      aria-pressed={pressed}
      data-state={pressed === undefined ? undefined : pressed ? 'on' : 'off'}
      {...props}
      {...overlayButtonProps}
    >
      {isDropdown ? (
        <>
          <div className="flex flex-1 items-center gap-2 whitespace-nowrap">
            {children}
          </div>
          <ChevronDown className="size-3.5 text-muted-foreground" data-icon />
        </>
      ) : (
        children
      )}
    </ToolbarPrimitiveButton>
  );

  if (!tooltip) return button;

  return (
    <Tooltip {...tooltipProps}>
      <TooltipTrigger render={button} {...tooltipTriggerProps} />
      <TooltipContent
        container={body}
        side={defaultTooltipSide}
        sideOffset={4}
        {...tooltipContentProps}
        className={cn(
          'pointer-events-none data-closed:invisible data-closed:animate-none! data-instant:animate-none!',
          tooltipContentProps?.className
        )}
      >
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

export function ToolbarSplitButton({
  className,
  pressed,
  ...props
}: React.ComponentPropsWithoutRef<'div'> & { pressed?: boolean }) {
  return (
    <div
      className={cn('group flex gap-0 px-0 hover:bg-transparent', className)}
      data-pressed={pressed || undefined}
      role="group"
      {...props}
    />
  );
}

export function ToolbarSplitButtonPrimary({
  children,
  className,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
  size = 'sm',
  variant,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof ToolbarPrimitiveButton>, 'size'> &
  VariantProps<typeof toggleVariants>) {
  const overlayButtonProps = useToolbarOverlayButtonProps({
    'aria-expanded': props['aria-expanded'],
    'aria-haspopup': props['aria-haspopup'],
    disabled: props.disabled,
    onKeyDown,
    onMouseDown,
    onPointerCancel,
    onPointerDown,
  });

  return (
    <ToolbarPrimitiveButton
      className={cn(
        toggleVariants({ size, variant }),
        'cursor-pointer rounded-e-none',
        'group-data-[pressed=true]:bg-accent group-data-[pressed=true]:text-accent-foreground',
        className
      )}
      type="button"
      {...props}
      {...overlayButtonProps}
    >
      {children}
    </ToolbarPrimitiveButton>
  );
}

export function ToolbarSplitButtonSecondary({
  className,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
  size = 'sm',
  variant,
  ...props
}: React.ComponentPropsWithoutRef<typeof ToolbarPrimitiveButton> &
  VariantProps<typeof toggleVariants>) {
  const overlayButtonProps = useToolbarOverlayButtonProps({
    'aria-expanded': props['aria-expanded'],
    'aria-haspopup': props['aria-haspopup'],
    disabled: props.disabled,
    onKeyDown,
    onMouseDown,
    onPointerCancel,
    onPointerDown,
  });

  return (
    <ToolbarPrimitiveButton
      className={cn(
        toggleVariants({ size, variant }),
        dropdownArrowVariants({ size }),
        variant === 'outline' && 'border-s-0',
        'group-data-[pressed=true]:bg-accent group-data-[pressed=true]:text-accent-foreground',
        className
      )}
      type="button"
      {...props}
      {...overlayButtonProps}
    >
      <ChevronDown className="size-3.5 text-muted-foreground" data-icon />
    </ToolbarPrimitiveButton>
  );
}

export function ToolbarGroup({
  children,
  className,
}: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'group/toolbar-group',
        'relative hidden shrink-0 has-[button]:flex',
        className
      )}
    >
      <div className="flex shrink-0 items-center">{children}</div>

      <div
        className="mx-1.5 h-6 w-px bg-border group-last/toolbar-group:hidden!"
        aria-hidden="true"
      />
    </div>
  );
}

export function ToolbarInput({
  className,
  ...props
}: React.ComponentProps<typeof ToolbarPrimitiveInput>) {
  return (
    <ToolbarPrimitiveInput
      data-slot="toolbar-input"
      className={cn(
        'flex h-full min-w-0 bg-transparent text-sm outline-none disabled:pointer-events-none disabled:opacity-50',
        className
      )}
      {...props}
    />
  );
}

export function ToolbarMenuGroup({
  children,
  className,
  label,
  ...props
}: React.ComponentProps<'div'> & { label?: string }) {
  return (
    <div
      role="group"
      {...props}
      className={cn(
        'hidden',
        'group/menu-group my-1.5 border-border',
        'has-[[role=gridcell]]:block has-[[role=menuitem]]:block has-[[role=menuitemcheckbox]]:block has-[[role=menuitemradio]]:block has-[[role=option]]:block has-[[data-slot=color-picker-swatch-item]]:block',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-t',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:border-solid',
        '[[role=group]:has([role=gridcell],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[data-slot=color-picker-swatch-item])~&]:pt-1.5',
        className
      )}
    >
      {label && (
        <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground select-none">
          {label}
        </div>
      )}
      {children}
    </div>
  );
}
