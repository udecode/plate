import { editableChromeAdapter } from '../../../react/editable-chrome';
import {
  createHiddenBoundaryRegistry,
  type PlateViewStage,
  type RegistryWidgetAdapterOptions,
} from '../../../react/plate-view-shared';
import { attachViewInteractions } from '../../roots/react/view-interactions';
import { registryHost } from './adapter';

/** Adapt kit components and explicit component maps to keyed widget portals. */
export function registryWidgetAdapter(
  options?: RegistryWidgetAdapterOptions
): PlateViewStage {
  return {
    view: {
      ...options,
      createHiddenBoundaryRegistry,
      editableChrome: editableChromeAdapter,
      interactions: attachViewInteractions,
      registry: registryHost,
    },
  };
}
