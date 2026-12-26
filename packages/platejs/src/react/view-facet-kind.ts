import type { Editor, Facet } from '../core';
import { PlateViewCore } from './plate-view-core';
import {
  FULL_VIEW_HOOK,
  type NativeViewFacetCtx,
  VIEW_FACET_KIND,
  VIEW_HOST_FACET,
} from './plate-view-shared';

export const registerFullPlateView = (): void => {
  FULL_VIEW_HOOK.core = PlateViewCore;
};

export const withViewHost = <T extends Facet<any, any>>(base: T): T =>
  Object.freeze({
    ...base,
    [VIEW_HOST_FACET]: PlateViewCore,
  });

export const withViewFacetKind = <T extends Facet<any, any>>(
  base: T,
  handler: (val: any, ctx: NativeViewFacetCtx, editor: Editor) => void
): T =>
  Object.freeze({
    ...base,
    [VIEW_FACET_KIND]: handler,
    [VIEW_HOST_FACET]: PlateViewCore,
  });
