'use client';

import { type VariantProps, cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ChevronDown } from 'lucide-react';
import { Toolbar as ToolbarPrimitive } from 'radix-ui';
import * as React from 'react';

import { toggleVariants } from '@/registry/bases/radix/ui/toggle';
import {
  TOOLBAR_DISABLED_CLASS,
  ToolbarGroup,
  ToolbarMenuGroup,
  ToolbarOverlayProvider,
  ToolbarSplitButton,
  type ToolbarTooltipSide,
  useToolbarOverlayButtonProps,
  useToolbarTooltipSide,
} from '@/registry/components/editor/toolbar-overlay';

import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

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

export function Toolbar({
  className,
  onOverlayOpenChange,
  ref,
  tooltipSide,
  ...props
}: React.ComponentProps<typeof ToolbarPrimitive.Root> & {
  onOverlayOpenChange?: (open: boolean) => void;
  tooltipSide?: ToolbarTooltipSide;
}) {
  const [element, setElement] = React.useState<HTMLDivElement | null>(null);
  const rootRef = useComposedRef(ref, setElement);

  return (
    <ToolbarOverlayProvider
      element={element}
      onOpenChange={onOverlayOpenChange}
      tooltipSide={tooltipSide}
    >
      <ToolbarPrimitive.Root
        ref={rootRef}
        className={cn('relative flex select-none items-center', className)}
        {...props}
      />
    </ToolbarOverlayProvider>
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
  size = 'sm',
  tooltip,
  tooltipContentProps,
  tooltipProps,
  tooltipTriggerProps,
  variant,
  ...props
}: {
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
    'asChild' | 'children'
  >;
} & Omit<React.ComponentProps<typeof ToolbarPrimitive.Button>, 'asChild'> &
  VariantProps<typeof toggleVariants>) {
  const defaultTooltipSide = useToolbarTooltipSide();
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
    <ToolbarPrimitive.Button
      className={cn(
        toggleVariants({ size, variant }),
        'shrink-0 cursor-pointer',
        TOOLBAR_DISABLED_CLASS,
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
    </ToolbarPrimitive.Button>
  );

  if (!tooltip) return button;

  return (
    <Tooltip {...tooltipProps}>
      <TooltipTrigger asChild {...tooltipTriggerProps}>
        {button}
      </TooltipTrigger>
      <TooltipContent
        side={defaultTooltipSide}
        sideOffset={4}
        {...tooltipContentProps}
      >
        {tooltip}
      </TooltipContent>
    </Tooltip>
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
}: Omit<
  React.ComponentPropsWithoutRef<typeof ToolbarPrimitive.Button>,
  'size'
> &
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
    <ToolbarPrimitive.Button
      className={cn(
        toggleVariants({ size, variant }),
        'cursor-pointer rounded-e-none',
        TOOLBAR_DISABLED_CLASS,
        'group-data-[pressed=true]:bg-accent group-data-[pressed=true]:text-accent-foreground',
        className
      )}
      type="button"
      {...props}
      {...overlayButtonProps}
    >
      {children}
    </ToolbarPrimitive.Button>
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
}: React.ComponentPropsWithoutRef<typeof ToolbarPrimitive.Button> &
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
    <ToolbarPrimitive.Button
      className={cn(
        toggleVariants({ size, variant }),
        dropdownArrowVariants({ size }),
        variant === 'outline' && 'border-s-0',
        TOOLBAR_DISABLED_CLASS,
        'group-data-[pressed=true]:bg-accent group-data-[pressed=true]:text-accent-foreground',
        className
      )}
      type="button"
      {...props}
      {...overlayButtonProps}
    >
      <ChevronDown className="size-3.5 text-muted-foreground" data-icon />
    </ToolbarPrimitive.Button>
  );
}

export function ToolbarInput({
  className,
  ...props
}: React.ComponentProps<'input'>) {
  return (
    <input
      data-slot="toolbar-input"
      className={cn(
        'flex h-full min-w-0 bg-transparent text-base outline-none disabled:pointer-events-none disabled:opacity-50 sm:text-sm',
        TOOLBAR_DISABLED_CLASS,
        className
      )}
      {...props}
    />
  );
}

export { ToolbarGroup, ToolbarMenuGroup, ToolbarSplitButton };
