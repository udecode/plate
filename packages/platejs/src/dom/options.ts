import { createHighlightDecorationDriver } from './decorations';
import { attachDrawCursorLayer, type DrawCursorOptions } from './drawcursor';
import { peerViewsOption } from './peer-views';

/** Paint decoration ranges using CSS highlights. */
export function highlights() {
  return { highlights: createHighlightDecorationDriver };
}

/** Coordinate selection claims on sibling views of one editor. */
export function peerViews() {
  return { peerViews: peerViewsOption };
}

/** Attach the optional library-drawn cursor layer with focus-scoped transparency, scale division, and blockImg separators. */
export function drawCursor(options?: DrawCursorOptions) {
  return {
    drawCursor: attachDrawCursorLayer,
    ...(options ? { drawCursorOptions: options } : {}),
  } as const;
}
