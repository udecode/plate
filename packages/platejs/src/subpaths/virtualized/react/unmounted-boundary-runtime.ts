import { createHiddenBoundaryRegistry } from '../../../react/plate-view-shared';
import { registerFullPlateView } from '../../../react/view-facet-kind';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { createToroidalSlotView } from './toroidal';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';

const NOOP_MOUNT = () => () => {};

/** Track selection across hidden children and supply the viewport slot view when virtualized. */
export function hiddenBoundaries(): ViewFeature {
  registerFullPlateView();
  return {
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      boundaryController: attachLazyUnmountedBoundaryController,
      interactions: attachViewInteractions,
      slotView: createToroidalSlotView,
      toroidal: createToroidalSlotView,
    },
    name: 'hiddenBoundaries',
    optionsKey: 'default',
  };
}
