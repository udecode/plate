'use client';

import { keymap, PLUGINS } from 'platejs';
import { TabbablePlugin } from 'platejs/tabbable/react';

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
