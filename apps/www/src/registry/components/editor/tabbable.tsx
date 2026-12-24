'use client';

import { keymap, PLUGINS } from 'platejs';
import { TabbablePlugin } from 'platejs/tabbable/react';

export const TabbableKit = [
  TabbablePlugin,
  keymap(
    PLUGINS.indent,
    {
      tab: null,
      untab: null,
    },
    { precedence: 'lowest' }
  ),
];
