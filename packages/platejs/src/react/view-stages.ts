import type { nestedRoots as rootInput, toroidal } from '../dom/options';
import type { InputStage } from '../dom/stages';
import type { NestedContentRootSlot } from '../view-stages/cross-root-runtime';
import type * as registry from '../view-stages/registry-widget-adapter';
import type { attachLazyUnmountedBoundaryController } from '../view-stages/unmounted-boundary-runtime';
import type { attachViewInteractions } from '../view-stages/view-interactions';
import type * as overlayHost from '../view-stages/view-overlays';
import type * as externalTextHost from './external-text-host';
import type { PlateViewProps } from './plate-view-shared';

/** Explicit React components keyed by element type. Native nodes use DOMSpec. */
export interface RegistryWidgetAdapterOptions {
  /** Empty accessible hosts for declared external text widgets during SSR. */
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly components?: Readonly<Record<string, React.ComponentType<any>>>;
}

interface ViewProviders extends RegistryWidgetAdapterOptions {
  readonly createHiddenBoundaryRegistry?: typeof import('./plate-view-shared').createHiddenBoundaryRegistry;
  readonly highlights?: PlateViewProps['highlights'];
  readonly peerViews?: PlateViewProps['peerViews'];
  readonly interactions?: typeof attachViewInteractions;
  readonly registry?: typeof registry;
  readonly overlayHost?: typeof overlayHost;
  readonly externalTextHost?: typeof externalTextHost;
  readonly boundaryController?: typeof attachLazyUnmountedBoundaryController;
  readonly nestedRoots?: ReturnType<typeof rootInput>['nestedRoots'];
  readonly rootComponent?: typeof NestedContentRootSlot;
  readonly toroidal?: ReturnType<typeof toroidal>['toroidal'];
}

/** Input handlers and synchronous React providers installed for a view and its nested roots. */
export type PlateViewStage = InputStage | { readonly view: ViewProviders };

export interface ResolvedViewProps extends PlateViewProps, ViewProviders {
  readonly stages?: readonly InputStage[];
  readonly viewStages?: readonly PlateViewStage[];
}

export function resolveViewStages(input: PlateViewProps['stages']) {
  const stages: InputStage[] = [];
  const providers: ViewProviders = {};
  for (const stage of input ?? []) {
    if ('view' in stage) Object.assign(providers, stage.view);
    else stages.push(stage);
  }
  return { providers, stages };
}
