'use client';

import * as MenuPrimitive from '@ui-sdk/react/menu';
import { CheckIcon } from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

// ui-sdk writes its own `menu-*` data-slot over author props; `render` props
// win the merge, so each part keeps its `dropdown-menu-*` slot.
type PartProps<T extends React.JSXElementConstructor<any>> = Omit<
  React.ComponentProps<T>,
  'className' | 'render'
> & { className?: string };

const itemClassName =
  "relative flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium text-neutral-200 outline-hidden select-none focus:bg-white/12 focus:text-white data-disabled:pointer-events-none data-disabled:opacity-40 data-highlighted:bg-white/12 data-highlighted:text-white pointer-coarse:gap-3 pointer-coarse:py-2.5 pointer-coarse:pl-3 pointer-coarse:text-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export function Picker(props: React.ComponentProps<typeof MenuPrimitive.Menu>) {
  return <MenuPrimitive.Menu {...props} />;
}

export function PickerTrigger({
  className,
  ...props
}: PartProps<typeof MenuPrimitive.MenuTrigger>) {
  return (
    <MenuPrimitive.MenuTrigger
      className={cn(
        'relative w-36 shrink-0 cursor-pointer touch-manipulation rounded-xl p-3 ring-1 ring-white/12 transition-[background-color,box-shadow] select-none hover:bg-white/6 hover:ring-white/20 focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:outline-none focus-visible:ring-inset disabled:cursor-default disabled:opacity-50 data-open:bg-white/10 data-open:ring-white/25 md:w-full md:rounded-lg md:px-2.5 md:py-1.75',
        className
      )}
      render={(triggerProps) => (
        <button
          {...triggerProps}
          data-slot="dropdown-menu-trigger"
          type="button"
        />
      )}
      {...props}
    />
  );
}

export function PickerContent({
  className,
  collisionPadding = 12,
  sideOffset = 10,
  ...props
}: PartProps<typeof MenuPrimitive.MenuContent>) {
  return (
    <MenuPrimitive.MenuContent
      className={cn(
        'cn-menu-target no-scrollbar max-h-(--available-height) w-[calc(var(--available-width)-(--spacing(6)))] min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-neutral-950/92 p-1.5 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-xl outline-none md:w-56 dark:bg-neutral-900/95',
        className
      )}
      collisionPadding={collisionPadding}
      render={<div data-slot="dropdown-menu-content" />}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export function PickerGroup(props: PartProps<typeof MenuPrimitive.MenuGroup>) {
  return (
    <MenuPrimitive.MenuGroup
      render={<div data-slot="dropdown-menu-group" />}
      {...props}
    />
  );
}

export function PickerLabel({
  className,
  ...props
}: PartProps<typeof MenuPrimitive.MenuGroupLabel>) {
  return (
    <MenuPrimitive.MenuGroupLabel
      className={cn(
        'px-2 pt-1.5 pb-1 text-xs font-medium text-neutral-400',
        className
      )}
      render={<div data-slot="dropdown-menu-label" />}
      {...props}
    />
  );
}

export function PickerItem({
  className,
  ...props
}: PartProps<typeof MenuPrimitive.MenuItem>) {
  return (
    <MenuPrimitive.MenuItem
      className={cn('group/dropdown-menu-item', itemClassName, className)}
      render={<div data-slot="dropdown-menu-item" />}
      {...props}
    />
  );
}

export function PickerShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'ml-auto font-mono text-xs tracking-wider text-neutral-400 group-focus/dropdown-menu-item:text-neutral-300 group-data-highlighted/dropdown-menu-item:text-neutral-300',
        className
      )}
      data-slot="dropdown-menu-shortcut"
      {...props}
    />
  );
}

const PickerPreviewContext = React.createContext<
  ((value: string) => void) | null
>(null);

export function PickerRadioGroup({
  onItemPreview,
  ...props
}: Omit<PartProps<typeof MenuPrimitive.MenuRadioGroup>, 'onValueChange'> & {
  value: string;
  onItemPreview?: (value: string) => void;
  onValueChange: (value: string) => void;
}) {
  return (
    <PickerPreviewContext value={onItemPreview ?? null}>
      <MenuPrimitive.MenuRadioGroup
        render={<div data-slot="dropdown-menu-radio-group" />}
        {...props}
      />
    </PickerPreviewContext>
  );
}

export function PickerRadioItem({
  children,
  className,
  onFocus,
  onMouseMove,
  sample,
  value,
  ...props
}: Omit<PartProps<typeof MenuPrimitive.MenuRadioItem>, 'children'> & {
  children?: React.ReactNode;
  sample?: React.ReactNode;
}) {
  const onItemPreview = React.useContext(PickerPreviewContext);

  return (
    <MenuPrimitive.MenuRadioItem
      className={cn(itemClassName, 'pr-8', className)}
      render={<div data-slot="dropdown-menu-radio-item" />}
      value={value}
      onFocus={(event) => {
        onFocus?.(event);
        onItemPreview?.(value);
      }}
      onMouseMove={(event) => {
        onMouseMove?.(event);
        onItemPreview?.(value);
      }}
      {...props}
    >
      {sample && (
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center text-neutral-300 *:[svg]:size-4"
        >
          {sample}
        </span>
      )}
      <span className="min-w-0 truncate">{children}</span>
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.MenuItemIndicator>
          <CheckIcon className="size-4 pointer-coarse:size-5" />
        </MenuPrimitive.MenuItemIndicator>
      </span>
    </MenuPrimitive.MenuRadioItem>
  );
}

export function PickerSeparator({
  className,
  ...props
}: PartProps<typeof MenuPrimitive.MenuSeparator>) {
  return (
    <MenuPrimitive.MenuSeparator
      className={cn('-mx-1.5 my-1.5 h-px bg-white/10', className)}
      render={<div data-slot="dropdown-menu-separator" />}
      {...props}
    />
  );
}
