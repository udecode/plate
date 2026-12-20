import { highlights, peerViews, toroidal } from '../../dom/options';
import {
  EditableExternalText,
  ExternalTextRuntime,
  ExternalTextRuntimeContext,
} from '../../react/external-text-host';
import type { PlateViewProps } from '../../react/plate-view-shared';
import { attachUnmountedBoundaryController } from '../../react/unmounted-boundary-runtime';
import { editing } from './input-features';

export const browserInput = {
  externalTextHost: {
    EditableExternalText,
    ExternalTextRuntime,
    ExternalTextRuntimeContext,
  },
  boundaryController: attachUnmountedBoundaryController,
  ...highlights(),
  ...peerViews(),
  toroidal: toroidal().toroidal,
  input: editing,
} satisfies PlateViewProps;
