'use client';

import { definePlugin } from 'platejs/react';

export const ExitBreakKit = [
  definePlugin('exitBreak', {
    editOnly: true,
    shortcuts: {
      insert: {
        handler: ({ editor }) => {
          if (editor.read.view.isReadOnly()) return false;

          return editor.update((tx) => tx.break.exit()) !== false;
        },
        keys: 'mod+enter',
      },
      insertBefore: {
        handler: ({ editor }) => {
          if (editor.read.view.isReadOnly()) return false;

          return (
            editor.update((tx) => tx.break.exit({ before: true })) !== false
          );
        },
        keys: 'mod+shift+enter',
      },
    },
  }),
];
