'use client';

import { breakExit, editOnlyFacet, keymap, provide } from 'platejs';
import { definePlugin } from 'platejs/react';

export const ExitBreakKit = [
  definePlugin({
    key: 'exitBreak',
    build() {
      return [
        provide(editOnlyFacet, { key: 'exitBreak', policy: true }),
        keymap('exitBreak', {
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
        }),
      ];
    },
  }),
];
