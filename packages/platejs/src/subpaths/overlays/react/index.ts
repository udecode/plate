import { highlights } from '../../../dom/options';
import { editableChromeAdapter } from '../../../react/editable-chrome';
import {
  createHiddenBoundaryRegistry,
  type PlateViewStage,
} from '../../../react/plate-view-shared';
import { attachViewInteractions } from '../../roots/react/view-interactions';
import { overlayHost } from './view-overlays';

/** Paint structural decorations, inactive selections and view-local UI. */
export function overlays(): PlateViewStage {
  return {
    view: {
      createHiddenBoundaryRegistry,
      editableChrome: editableChromeAdapter,
      ...highlights(),
      interactions: attachViewInteractions,
      overlayHost,
    },
  };
}
