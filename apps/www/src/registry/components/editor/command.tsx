'use client';

import * as CommandPrimitive from '@ui-sdk/react/command';
import { cn } from 'cn';
import { SearchIcon } from 'lucide-react';
import * as React from 'react';

export function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Command>) {
  return (
    <CommandPrimitive.Command
      className={cn(
        'flex size-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground',
        className
      )}
      data-slot="command"
      {...props}
    />
  );
}

export function CommandPlainInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandInput>) {
  return (
    <CommandPrimitive.CommandInput
      aria-label={props['aria-label'] ?? props.placeholder ?? 'Search'}
      className={cn(
        'flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
      data-slot="command-input"
      {...props}
    />
  );
}

export function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandInput>) {
  return (
    <div
      className="flex h-9 items-center gap-2 border-b px-3"
      data-slot="command-input-wrapper"
    >
      <SearchIcon className="size-4 shrink-0 opacity-50" />
      <CommandPlainInput className={cn('h-full py-2', className)} {...props} />
    </div>
  );
}

export function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandList>) {
  return (
    <CommandPrimitive.CommandList
      className={cn(
        'max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto',
        className
      )}
      data-slot="command-list"
      {...props}
    />
  );
}

export function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandEmpty>) {
  return (
    <CommandPrimitive.CommandEmpty
      className={cn('py-6 text-center text-sm empty:hidden', className)}
      data-slot="command-empty"
      {...props}
    />
  );
}

export function CommandGroup({
  children,
  className,
  heading,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandGroup>,
  'children'
> & {
  children?: React.ReactNode;
  heading?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandGroup
      className={cn('overflow-hidden p-1 text-foreground', className)}
      data-slot="command-group"
      {...props}
    >
      {heading ? (
        <CommandPrimitive.CommandGroupLabel
          className="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          data-slot="command-group-heading"
        >
          {heading}
        </CommandPrimitive.CommandGroupLabel>
      ) : null}
      {children}
    </CommandPrimitive.CommandGroup>
  );
}

export function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandSeparator>) {
  return (
    <CommandPrimitive.CommandSeparator
      className={cn('-mx-1 h-px bg-border', className)}
      data-slot="command-separator"
      {...props}
    />
  );
}

export function CommandItem({
  children,
  className,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandItem>,
  'children'
> & {
  children?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandItem
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:ring-1 data-highlighted:ring-inset data-highlighted:ring-input [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      data-slot="command-item"
      {...props}
    >
      {children}
    </CommandPrimitive.CommandItem>
  );
}

export function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'ms-auto text-xs tracking-widest text-muted-foreground',
        className
      )}
      data-slot="command-shortcut"
      {...props}
    />
  );
}
