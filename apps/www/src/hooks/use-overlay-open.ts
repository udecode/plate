'use client';

import * as React from 'react';

/**
 * Open state for a page overlay that contains links. Cache Components keeps a
 * page's state after navigation, so without the reset an overlay left open
 * through one of its links is still open when the page is shown again.
 */
export function useOverlayOpen() {
  const [open, setOpen] = React.useState(false);

  React.useLayoutEffect(() => () => setOpen(false), []);

  return [open, setOpen] as const;
}
