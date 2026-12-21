import { attachDrawCursorLayer, type DrawCursorOptions } from './drawcursor';
import { createHighlightDecorationDriver } from './highlights';
import { runtimeDecoratorOps } from './mount-decorators';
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

/** Return the DOM runtime decorator operations for plugins declaring live text or node decorators. */
export function runtimeDecorators() {
  return runtimeDecoratorOps;
}
