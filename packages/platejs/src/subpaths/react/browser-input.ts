import {
  highlights,
  nestedRoots,
  peerViews,
  toroidal,
} from '../../dom/options';
import {
  EditableExternalText,
  ExternalTextRuntime,
  ExternalTextRuntimeContext,
} from '../../react/external-text-host';
import type { PlateViewProps } from '../../react/plate-view-shared';
import { attachUnmountedBoundaryController } from '../../react/unmounted-boundary-runtime';

export const browserInput = {
  externalTextHost: {
    EditableExternalText,
    ExternalTextRuntime,
    ExternalTextRuntimeContext,
  },
  boundaryController: attachUnmountedBoundaryController,
  ...highlights(),
  ...nestedRoots(),
  ...peerViews(),
  toroidal: toroidal().toroidal,
} satisfies PlateViewProps;
