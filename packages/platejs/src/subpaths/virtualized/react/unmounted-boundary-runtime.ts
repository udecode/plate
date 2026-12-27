import { createHiddenBoundaryRegistry } from '../../../react/plate-view-shared';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';

const NOOP_MOUNT = () => () => {};

/** Track selection across hidden children and DOMCoverage block folds. */
export function hiddenBoundaries(): ViewFeature {
  return {
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      boundaryController: attachLazyUnmountedBoundaryController,
      interactions: attachViewInteractions,
    },
    name: 'hiddenBoundaries',
    optionsKey: 'default',
  };
}
