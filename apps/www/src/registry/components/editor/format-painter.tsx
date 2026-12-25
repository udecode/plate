'use client';

import { provide } from 'platejs';
import { FormatPainterPlugin, reactRenderFacet } from 'platejs/react';

export const FormatPainterKit = [
  FormatPainterPlugin,
  provide(reactRenderFacet, {
    pluginKey: FormatPainterPlugin.key,
    render: {
      contentAttributes: {
        className: 'data-[editor-format-painter]:cursor-crosshair',
      },
    },
    type: FormatPainterPlugin.key,
  }),
] as const;
