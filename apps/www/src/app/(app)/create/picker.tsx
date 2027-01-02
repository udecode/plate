'use client';

import * as MenuPrimitive from '@ui-sdk/react/menu';
import { CheckIcon, ChevronRightIcon } from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

// ui-sdk writes its own `menu-*` data-slot over author props; `render` props
// win the merge, so each part keeps its `dropdown-menu-*` slot.
type PartProps<T extends React.JSXElementConstructor<any>> = Omit<
  React.ComponentProps<T>,
  'className' | 'render'
> & { className?: string };

const itemClassName =
  "relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm text-popover-foreground outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-40 data-highlighted:bg-accent data-highlighted:text-accent-foreground pointer-coarse:min-h-11 pointer-coarse:gap-3 pointer-coarse:pl-3 pointer-coarse:text-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const contentClassName =
  'cn-menu-target dark no-scrollbar fixed max-h-[min(var(--available-height,100dvh),26rem)] w-56 max-w-[calc(var(--available-width)-(--spacing(3)))] min-w-40 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-popover/95 p-1 text-popover-foreground shadow-2xl ring-1 ring-input backdrop-blur-xl outline-none';

/** Opens a list taller than its cap at the current choice instead of the top. */
function showSelected(content: HTMLDivElement | null) {
  const selected = content?.querySelector<HTMLElement>('[aria-checked="true"]');

  if (!content || !selected) return;

  content.scrollTop =
    selected.offsetTop - (content.clientHeight - selected.offsetHeight) / 2;
}

export function Picker({
  modal = false,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Menu>) {
  return <MenuPrimitive.Menu modal={modal} {...props} />;
}

export function PickerTrigger({
  className,
  ...props
}: PartProps<typeof MenuPrimitive.MenuTrigger>) {
  return (
    <MenuPrimitive.MenuTrigger
      className={cn(
        'relative w-full min-w-0 cursor-pointer touch-manipulation rounded-lg bg-foreground/6 px-2.5 py-1.5 text-left ring-1 ring-input transition-[background-color,box-shadow] outline-none select-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 data-open:bg-accent pointer-coarse:min-h-11',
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
  collisionPadding = 16,
  sideOffset = 20,
  ...props
}: PartProps<typeof MenuPrimitive.MenuContent>) {
  return (
    <MenuPrimitive.MenuContent
      ref={showSelected}
      className={cn(contentClassName, className)}
      collisionPadding={collisionPadding}
      render={<div data-slot="dropdown-menu-content" />}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export function PickerSub(
  props: React.ComponentProps<typeof MenuPrimitive.MenuSub>
) {
  return <MenuPrimitive.MenuSub {...props} />;
}

export function PickerSubTrigger({
  children,
  className,
  ...props
}: Omit<PartProps<typeof MenuPrimitive.MenuSubTrigger>, 'children'> & {
  children?: React.ReactNode;
}) {
  return (
    <MenuPrimitive.MenuSubTrigger
      className={cn(itemClassName, 'data-open:bg-accent', className)}
      render={<div data-slot="dropdown-menu-sub-trigger" />}
      {...props}
    >
      {children}
      <ChevronRightIcon
        aria-hidden="true"
        className="ml-1 size-4 text-foreground/70 rtl:rotate-180"
      />
    </MenuPrimitive.MenuSubTrigger>
  );
}

export function PickerSubContent({
  className,
  collisionPadding = 16,
  ...props
}: PartProps<typeof MenuPrimitive.MenuSubContent>) {
  return (
    <MenuPrimitive.MenuSubContent
      ref={showSelected}
      className={cn(contentClassName, className)}
      collisionPadding={collisionPadding}
      render={<div data-slot="dropdown-menu-sub-content" />}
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
        'px-2 pt-1.5 pb-1 text-xs font-medium text-foreground/70',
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

export function PickerCheckboxItem({
  children,
  className,
  ...props
}: Omit<PartProps<typeof MenuPrimitive.MenuCheckboxItem>, 'children'> & {
  children?: React.ReactNode;
}) {
  return (
    <MenuPrimitive.MenuCheckboxItem
      className={cn(itemClassName, 'pr-9', className)}
      render={<div data-slot="dropdown-menu-checkbox-item" />}
      {...props}
    >
      {children}
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <MenuPrimitive.MenuItemIndicator>
          <CheckIcon className="size-4 pointer-coarse:size-5" />
        </MenuPrimitive.MenuItemIndicator>
      </span>
    </MenuPrimitive.MenuCheckboxItem>
  );
}

export function PickerShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'ml-auto font-mono text-xs tracking-wider text-foreground/70',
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
          className="flex size-4 shrink-0 items-center justify-center text-foreground/80 *:[svg]:size-4"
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
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      render={<div data-slot="dropdown-menu-separator" />}
      {...props}
    />
  );
}
