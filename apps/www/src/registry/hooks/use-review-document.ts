'use client';

import type { Editor } from 'platejs';
import * as React from 'react';

/** Rejections have no steps. Only explicit selection steps can skip a review. */
function createReviewStore(editor: Editor) {
  let current = editor.state;
  return {
    read: () => current,
    subscribe: (notify: () => void) => {
      current = editor.state;
      return editor.subscribe(({ changes }) => {
        if (
          changes.length &&
          changes.every(
            ({ steps }) =>
              steps.length && steps.every((step) => step.kind === 'selection')
          )
        ) {
          return;
        }
        current = editor.state;
        notify();
      });
    },
  };
}

export function useReviewDocument(editor: Editor) {
  const store = React.useMemo(() => createReviewStore(editor), [editor]);
  return React.useSyncExternalStore(store.subscribe, store.read, store.read);
}
