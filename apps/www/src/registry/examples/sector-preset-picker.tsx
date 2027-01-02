'use client';

import { cn } from 'cn';
import * as React from 'react';

export type SectorPresetOption<T extends string = string> = Readonly<{
  id: T;
  label: string;
}>;

const subscribeToNothing = () => () => {};

export function useSectorPreset<T extends string>(
  options: ReadonlyArray<SectorPresetOption<T>>,
  defaultId: T
) {
  const [selectedId, setSelectedId] = React.useState<T | null>(null);
  // The server snapshot is null, so hydration renders the default and the
  // `?preset=` deep link applies on the client pass.
  const requested = React.useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.search).get('preset'),
    () => null
  );
  const presetId =
    selectedId ??
    options.find((option) => option.id === requested)?.id ??
    defaultId;

  const selectPreset = (id: T) => {
    setSelectedId(id);

    // Only standalone block pages own their URL; docs pages embed many demos.
    if (!window.location.pathname.startsWith('/blocks/')) return;

    const url = new URL(window.location.href);
    url.searchParams.set('preset', id);
    window.history.replaceState(window.history.state, '', url);
  };

  return [presetId, selectPreset] as const;
}

export function SectorPresetPicker<T extends string>({
  className,
  onValueChange,
  options,
  value,
}: {
  className?: string;
  onValueChange: (id: T) => void;
  options: ReadonlyArray<SectorPresetOption<T>>;
  value: T;
}) {
  return (
    <div
      aria-label="Sector presets"
      className={cn(
        'inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border/60 bg-muted/50 p-0.5',
        className
      )}
      data-preset={value}
      data-slot="sector-preset-picker"
      role="group"
    >
      {options.map((option) => {
        const selected = option.id === value;

        return (
          <button
            key={option.id}
            aria-pressed={selected}
            className={cn(
              'h-6 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors',
              selected
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-preset-option={option.id}
            data-state={selected ? 'active' : 'inactive'}
            type="button"
            onClick={() => onValueChange(option.id)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
