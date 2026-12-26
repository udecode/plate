'use client';

import { keymap, PLUGINS } from 'platejs';
import { TabbablePlugin } from 'platejs/react';

export const TabbableKit = [
  TabbablePlugin,
  keymap(
    PLUGINS.indent,
    {
      'Shift+Tab': null,
      Tab: null,
    },
    { precedence: 'lowest' }
  ),
];
