'use client';

import * as React from 'react';

/**
 * Returns focus to the opener of a dialog that opens from state instead of a
 * Radix trigger, because Radix then has no trigger to focus on close.
 */
export function useRestoreFocus() {
  const opener = React.useRef<HTMLElement | null>(null);

  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      opener.current?.focus();
    },
    onOpenAutoFocus: () => {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    },
  };
}
