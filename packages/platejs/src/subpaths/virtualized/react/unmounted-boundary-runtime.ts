import { attachHostRuntime } from '../../../react/plate-view-interactions';
import { createHiddenBoundaryRegistry } from '../../../react/plate-view-shared';
import type { ViewFeature } from '../../../react/view-features';
import { createVirtualizedSlotView } from './block-window';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';

const NOOP_MOUNT = () => () => {};

/** Track selection across hidden children and DOMCoverage block folds. */
export function hiddenBoundaries(): ViewFeature {
  return {
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      attachHostRuntime,
      boundaryController: attachLazyUnmountedBoundaryController,
      slotView: createVirtualizedSlotView,
      useInteractions: true,
    },
    name: 'hiddenBoundaries',
    optionsKey: 'default',
  };
}
