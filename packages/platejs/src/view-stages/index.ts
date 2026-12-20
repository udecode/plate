import {
  highlights,
  nestedRoots as rootInput,
  peerViews,
  toroidal,
} from '../dom/options';
import * as externalTextHost from '../react/external-text-host';
import type {
  PlateViewStage,
  RegistryWidgetAdapterOptions,
} from '../react/view-stages';
import { NestedContentRootSlot } from './cross-root-runtime';
import * as registry from './registry-widget-adapter';
import { attachUnmountedBoundaryController } from './unmounted-boundary-runtime';
import { attachViewInteractions } from './view-interactions';
import * as overlayHost from './view-overlays';

/** Adapt kit components and custom render functions to keyed widget portals. */
export function registryWidgetAdapter(
  options?: RegistryWidgetAdapterOptions
): PlateViewStage {
  return {
    view: { ...options, registry, interactions: attachViewInteractions },
  };
}

/** Mount child documents and coordinate native input across their editable roots. */
export function nestedRoots(): PlateViewStage {
  return {
    view: {
      ...rootInput(),
      ...peerViews(),
      rootComponent: NestedContentRootSlot,
      interactions: attachViewInteractions,
    },
  };
}

/** Paint structural decorations, inactive selections and view-local UI. */
export function overlays(): PlateViewStage {
  return {
    view: {
      ...highlights(),
      overlayHost,
      interactions: attachViewInteractions,
    },
  };
}

/** Enable foreign text surfaces in registry components. */
export function externalText(): PlateViewStage {
  return { view: { externalTextHost, interactions: attachViewInteractions } };
}

/** Track selection across hidden children and supply the toroidal viewport when virtualized. */
export function hiddenBoundaries(): PlateViewStage {
  return {
    view: {
      boundaryController: attachUnmountedBoundaryController,
      toroidal: toroidal().toroidal,
      interactions: attachViewInteractions,
    },
  };
}
