import {
  claimViewCaret,
  hasPeerViews,
  holdsViewCaret,
  registerMountedView,
  resolveParkedViewCaret,
} from '../core/view-carets';
import { attachDragRuntime } from './drag-runtime';
import { createHighlightDecorationDriver } from './highlights';
import { attachCrossRootController } from './input/roots';
import { ViewSelectionClaims } from './selection-claims';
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
