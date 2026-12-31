import type * as React from 'react';

/**
 * Keyboard handler for a `role="listbox"` whose options take DOM focus. Arrow
 * keys, Home and End move between options, and `columns` lays them out as a
 * grid. The keys a listbox owns never reach a menu around it.
 */
export function handleOptionKeyDown(
  event: React.KeyboardEvent<HTMLElement>,
  columns = 1
) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation();
    return;
  }

  const options = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  const index = options.indexOf(event.target as HTMLElement);
  const inline =
    getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
  const next: Record<string, number> = {
    ArrowDown: index + columns,
    ArrowUp: index - columns,
    End: options.length - 1,
    Home: 0,
    ...(columns > 1 && {
      ArrowLeft: index - inline,
      ArrowRight: index + inline,
    }),
  };

  if (index === -1 || !(event.key in next)) return;

  event.preventDefault();
  event.stopPropagation();
  options[next[event.key]]?.focus();
}
