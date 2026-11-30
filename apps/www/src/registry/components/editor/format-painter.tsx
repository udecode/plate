'use client';

import { FormatPainterPlugin } from 'platejs/format-painter/react';

export const FormatPainterKit = [
  FormatPainterPlugin.configure({
    render: {
      contentAttributes: {
        className: 'data-[editor-format-painter]:cursor-crosshair',
      },
    },
  }),
] as const;
