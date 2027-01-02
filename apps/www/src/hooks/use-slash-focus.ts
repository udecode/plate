'use client';

import * as React from 'react';

import { isEditableEventTarget } from '@/lib/is-editable-target';

/** Makes `/` focus the page's own filter while that filter is on screen. */
export function useSlashFocus(
  inputRef: React.RefObject<HTMLInputElement | null>
) {
  // The site command menu also opens on `/` from a document listener, so the
  // page claims the key in the capture phase. Docs search keeps Cmd/Ctrl+K.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const input = inputRef.current;

      if (
        !input ||
        event.key !== '/' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isEditableEventTarget(event) ||
        (event.target instanceof Element &&
          event.target.closest('[role="dialog"]'))
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      input.focus();
      input.select();
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });

    return () =>
      window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [inputRef]);
}
