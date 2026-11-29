'use client';

import { PLUGINS } from 'platejs';
import { TabbablePlugin } from 'platejs/tabbable/react';

export const TabbableKit = [
  TabbablePlugin.configure({
    override: {
      [PLUGINS.indent]: {
        shortcuts: {
          tab: null,
          untab: null,
        },
      },
    },
  }),
];
