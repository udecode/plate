import { createInactiveCaretOverlay } from '../../../dom/clip-rect';
import { attachHostRuntime } from '../../../react/plate-view-interactions';
import { createHiddenBoundaryRegistry } from '../../../react/plate-view-shared';
import type { ViewFeature } from '../../../react/view-features';
import { createVirtualizedSlotView } from './block-window';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';

/** Track selection across hidden children and DOMCoverage block folds. */
export const hiddenBoundaries = (): ViewFeature => ({
  createHiddenBoundaryRegistry,
  mount: () => () => {},
  mountOptions: {
    attachHostRuntime,
    boundaryController: attachLazyUnmountedBoundaryController,
    inactiveCaret: createInactiveCaretOverlay,
    slotView: createVirtualizedSlotView,
    useInteractions: true,
  },
  name: 'hiddenBoundaries',
  optionsKey: 'default',
});
