'use client';

import { breakExit } from 'platejs';
import { definePlugin } from 'platejs/react';

export const ExitBreakKit = [
  definePlugin('exitBreak', {
    editOnly: true,
    shortcuts: {
      insert: {
        handler: ({ editor }) => {
          let exited = false;
          editor.update((tx) => {
            exited = breakExit(tx);
          });
          return exited;
        },
        keys: 'mod+enter',
      },
      insertBefore: {
        handler: ({ editor }) => {
          let exited = false;
          editor.update((tx) => {
            exited = breakExit(tx, { before: true });
          });
          return exited;
        },
        keys: 'mod+shift+enter',
      },
    },
  }),
];
