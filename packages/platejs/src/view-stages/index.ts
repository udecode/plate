import {
  highlights,
  nestedRoots as rootInput,
  peerViews,
  toroidal,
} from '../dom/options';
import * as externalTextHost from '../react/external-text-host';
import {
  createHiddenBoundaryRegistry,
  resolveNodeSelectionFocusElement,
} from '../react/plate-view-shared';
import type {
  PlateViewStage,
  RegistryWidgetAdapterOptions,
} from '../react/view-stages';
import { NestedContentRootSlot } from './cross-root-runtime';
import * as registry from './registry-widget-adapter';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-runtime';
import {
  attachViewInteractions,
  createIsTargetWithinEditable,
} from './view-interactions';
import * as overlayHost from './view-overlays';

/** Adapt kit components and explicit component maps to keyed widget portals. */
export function registryWidgetAdapter(
  options?: RegistryWidgetAdapterOptions
): PlateViewStage {
  return {
    view: {
      ...options,
      createHiddenBoundaryRegistry,
      interactions: attachViewInteractions,
      registry,
    },
  };
}

/** Mount child documents and coordinate native input across their editable roots. */
export function nestedRoots(): PlateViewStage {
  const baseNestedRoots = rootInput().nestedRoots;
  return {
    view: {
      interactions: attachViewInteractions,
      nestedRoots: (ctx) =>
        baseNestedRoots({
          ...ctx,
          isTargetWithinThisEditable:
            ctx.isTargetWithinThisEditable ??
            createIsTargetWithinEditable(ctx.handle.dom, () =>
              resolveNodeSelectionFocusElement(
                (ctx as { nodeSelectionFocus?: any }).nodeSelectionFocus
              )
            ),
        }),
      ...peerViews(),
      rootComponent: NestedContentRootSlot,
    },
  };
}

/** Paint structural decorations, inactive selections and view-local UI. */
export function overlays(): PlateViewStage {
  return {
    view: {
      createHiddenBoundaryRegistry,
      ...highlights(),
      interactions: attachViewInteractions,
      overlayHost,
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
      boundaryController: attachLazyUnmountedBoundaryController,
      createHiddenBoundaryRegistry,
      interactions: attachViewInteractions,
      toroidal: toroidal().toroidal,
    },
  };
}
