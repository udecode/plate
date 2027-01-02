'use client';

import * as React from 'react';

const activeOverlays = new Set<() => void>();

/**
 * Open state for a page overlay that contains links. Cache Components keeps a
 * page's state after navigation, so without the reset an overlay left open
 * through one of its links is still open when the page is shown again.
 *
 * Opening one overlay closes any other active overlay so a non-modal popover
 * cannot stay open behind a modal dialog mounted on the same click.
 */
export function useOverlayOpen() {
  const [open, setOpenState] = React.useState(false);

  const close = React.useCallback(() => {
    setOpenState(false);
  }, []);

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (next) {
        for (const closeOther of [...activeOverlays]) {
          if (closeOther !== close) {
            activeOverlays.delete(closeOther);
            closeOther();
          }
        }
        activeOverlays.add(close);
      } else {
        activeOverlays.delete(close);
      }

      setOpenState(next);
    },
    [close]
  );

  React.useLayoutEffect(
    () => () => {
      activeOverlays.delete(close);
      setOpenState(false);
    },
    [close]
  );

  return [open, setOpen] as const;
}
