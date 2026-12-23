import {
  createHiddenBoundaryRegistry,
  type PlateViewStage,
} from '../../../react/plate-view-shared';
import {
  attachLazyUnmountedBoundaryController,
  type UnmountedBoundaryController,
} from '../../../react/unmounted-boundary-controller';
import { attachViewInteractions } from '../../../react/view-interactions';
import { createToroidalSlotView } from '../../virtualized/react/toroidal';

export type { UnmountedBoundaryController };

/** Track selection across hidden children and supply the viewport slot view when virtualized. */
export function hiddenBoundaries(): PlateViewStage {
  return {
    view: {
      boundaryController: attachLazyUnmountedBoundaryController,
      createHiddenBoundaryRegistry,
      interactions: attachViewInteractions,
      slotView: createToroidalSlotView,
      toroidal: createToroidalSlotView,
    },
  };
}
