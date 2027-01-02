'use client';

import * as React from 'react';

import {
  Command as ShadcnCommand,
  CommandEmpty as ShadcnCommandEmpty,
  CommandGroup,
  CommandInput as ShadcnCommandInput,
  CommandItem as ShadcnCommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/registry/bases/base/ui/command';

const CommandQueryContext = React.createContext<{
  onQueryChange?: (query: string) => void;
  query?: string;
}>({});

export function Command({
  children,
  filter,
  onQueryChange,
  onValueChange,
  query,
  value,
  ...props
}: Omit<
  React.ComponentProps<typeof ShadcnCommand>,
  'filter' | 'onValueChange' | 'shouldFilter' | 'value'
> & {
  /** Set to `false` when the caller renders only the matching items. */
  filter?: false;
  onQueryChange?: (query: string) => void;
  onValueChange?: (value: string | null) => void;
  query?: string;
  /** The highlighted item. `null` highlights none. */
  value?: string | null;
}) {
  const search = React.useMemo(
    () => ({ onQueryChange, query }),
    [onQueryChange, query]
  );

  return (
    <CommandQueryContext value={search}>
      <ShadcnCommand
        loop
        shouldFilter={filter}
        value={value === null ? '' : value}
        onValueChange={(next) => onValueChange?.(next || null)}
        {...props}
      >
        <div
          className="contents"
          role="presentation"
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            const { target } = event;
            if (
              target instanceof Element &&
              target.closest('button, a[href], [role="button"]') &&
              !target.closest('[cmdk-item], [cmdk-input]')
            ) {
              event.stopPropagation();
            }
          }}
        >
          {children}
        </div>
      </ShadcnCommand>
    </CommandQueryContext>
  );
}

export function CommandInput(
  props: Omit<
    React.ComponentProps<typeof ShadcnCommandInput>,
    'onValueChange' | 'value'
  >
) {
  const { onQueryChange, query } = React.use(CommandQueryContext);

  return (
    <ShadcnCommandInput
      aria-label={props['aria-label'] ?? props.placeholder ?? 'Search'}
      value={query}
      onValueChange={onQueryChange}
      {...props}
    />
  );
}

/** The search field alone, without the icon and border of `CommandInput`. */
export function CommandPlainInput(
  props: React.ComponentProps<typeof CommandInput>
) {
  return (
    <div className="contents [&_[data-slot=command-input-wrapper]]:contents [&_[data-slot=input-group-addon]]:hidden [&_[data-slot=input-group]]:contents [&_svg]:hidden">
      <CommandInput {...props} />
    </div>
  );
}

export function CommandItem({
  keywords,
  label,
  onMouseDown,
  ...props
}: React.ComponentProps<typeof ShadcnCommandItem> & {
  /** Searched along with `value` and `keywords`. */
  label?: string;
}) {
  return (
    <ShadcnCommandItem
      keywords={label ? [label, ...(keywords ?? [])] : keywords}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        // Pressing an item must not take focus from the search field.
        event.preventDefault();
      }}
      {...props}
    />
  );
}

export function CommandEmpty({
  children,
  ...props
}: React.ComponentProps<typeof ShadcnCommandEmpty>) {
  return (
    <ShadcnCommandEmpty {...props}>
      <span aria-atomic="true" aria-live="polite" role="status">
        {children}
      </span>
    </ShadcnCommandEmpty>
  );
}

export { CommandGroup, CommandList, CommandSeparator, CommandShortcut };
