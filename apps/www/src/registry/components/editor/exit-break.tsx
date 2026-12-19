'use client';

import { definePlugin } from 'platejs/react';

export const ExitBreakKit = [
  definePlugin('exitBreak', {
    editOnly: true,
    shortcuts: {
      insert: {
        handler: ({ editor }) => {
          let exited = false;
          editor.update((tx) => {
            exited = tx.break.exit();
          });
          return exited;
        },
        keys: 'mod+enter',
      },
      insertBefore: {
        handler: ({ editor }) => {
          let exited = false;
          editor.update((tx) => {
            exited = tx.break.exit({ before: true });
          });
          return exited;
        },
        keys: 'mod+shift+enter',
      },
    },
  }),
];
