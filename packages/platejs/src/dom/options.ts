import {
  claimViewCaret,
  hasPeerViews,
  holdsViewCaret,
  registerMountedView,
  resolveParkedViewCaret,
} from '../core/view-carets';
import { attachDragRuntime } from './drag-runtime';
import { attachDrawCursorLayer, type DrawCursorOptions } from './drawcursor';
import { createHighlightDecorationDriver } from './highlights';
import { runtimeDecoratorOps } from './mount-decorators';
import { attachCrossRootController } from './roots/coordinator';
import { ViewSelectionClaims } from './roots/peers';
import { createToroidalSlotView } from './toroidal';

/** Mount a measured, recyclable viewport for large documents. */
export function toroidal() {
  return {
    toroidal: createToroidalSlotView,
    virtualize: true,
  } as const;
}

/** Paint decoration ranges using CSS highlights. */
export function highlights() {
  return { highlights: createHighlightDecorationDriver };
}

/** Coordinate selection claims on sibling views of one editor. */
export function peerViews() {
  return {
    peerViews: {
      ViewSelectionClaims,
      claimViewCaret,
      hasPeerViews,
      holdsViewCaret,
      registerMountedView,
      resolveParkedViewCaret,
    },
  };
}

/** Attach the block and file drag controller before the first pointer event. */
export function dragRuntime() {
  return { dragRuntime: attachDragRuntime };
}

/** Coordinate keyboard, pointer, clipboard and history across mounted content roots. */
export function nestedRoots() {
  return { nestedRoots: attachCrossRootController };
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
