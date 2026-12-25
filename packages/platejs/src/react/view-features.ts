import type { ComponentType, ReactNode } from 'react';

import {
  defineFacet,
  type Editor,
  type Facet,
  type Plugin,
  type Precedence,
  provide,
} from '../core';
import type { MountedEditorHandle, MountOptions } from '../dom';
import {
  type HiddenBoundaryRegistry,
  type NativeViewFacetCtx,
  type ResolvedViewProps,
  syncAttrs,
  VIEW_FACET_KIND,
} from './plate-view-shared';

/** Live view descriptor passed to `ViewFeature.mount` and `overlay` renderers. */
export interface MountedView {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly handle: MountedEditorHandle;
  readonly readOnly: boolean;
  readonly root?: string;
}

/**
 * Composable opt-in view feature attached per `<PlateView features={...}>` or via `viewFeature` facet.
 *
 * Built-in factories (`nestedRoots`, `decorations`, `hiddenBoundaries`, `externalText`, and
 * `virtualized` from `platejs/virtualized`) carry stable identities (`name` and `optionsKey`) so
 * they can be constructed inline during render without remounting `<PlateView>` or tearing down
 * the feature.
 */
export interface ViewFeature {
  readonly configure?: (ctx: NativeViewFacetCtx, editor: Editor) => void;
  readonly createHiddenBoundaryRegistry?: () => HiddenBoundaryRegistry;
  readonly mount: (view: MountedView) => () => void;
  readonly mountOptions?: Partial<
    Pick<
      MountOptions,
      | 'estimatedBlockSize'
      | 'highlights'
      | 'nestedRoots'
      | 'overscan'
      | 'peerViews'
      | 'slotView'
      | 'toroidal'
      | 'viewportHeightPx'
      | 'virtualize'
    > &
      Pick<
        ResolvedViewProps,
        | 'boundaryController'
        | 'components'
        | 'editableChrome'
        | 'externalTextHost'
        | 'externalTextLabels'
        | 'interactions'
        | 'overlayHost'
        | 'registry'
        | 'rootComponent'
        | 'tableView'
      >
  >;
  readonly name?: string;
  readonly optionsKey?: string;
  readonly wrap?: ComponentType<{ readonly children?: ReactNode }>;
}

/** Shared opt-in `ViewFeature` list inherited by every `<PlateView>` / `<EditorContent>` in a React subtree. */
export { EditorViewFeatures } from './plate-view-shared';

const NOOP_UNMOUNT = () => {};

const baseViewFeature =
  /*#__PURE__*/
  defineFacet<ViewFeature>('platejs/react:viewFeature');

/** Facet collecting opt-in `ViewFeature` values contributed by plugins. */
export const viewFeature: Facet<ViewFeature> =
  /*#__PURE__*/
  Object.freeze({
    ...baseViewFeature,
    [VIEW_FACET_KIND]: (
      list: readonly ViewFeature[],
      ctx: NativeViewFacetCtx
    ) => {
      for (const f of list) {
        ctx.features.push(f);
        if (f.createHiddenBoundaryRegistry) {
          ctx.createHiddenBoundaryRegistry = f.createHiddenBoundaryRegistry;
        }
      }
    },
  });

/** Owns one overlay host element inside an editable and coalesces geometry reads until the next animation frame. */
export class ManagedSlotHost {
  private _element: HTMLSpanElement | null = null;
  private readonly editable: HTMLElement;
  private readonly insideEditable: boolean;

  constructor(editable: HTMLElement, insideEditable = false) {
    this.editable = editable;
    this.insideEditable = insideEditable;
  }

  get element(): HTMLSpanElement {
    if (!this._element) {
      const el = this.editable.ownerDocument.createElement('span');
      syncAttrs(el, [
        ['aria-hidden', 'true'],
        ['contenteditable', 'false'],
        ['data-editor-decoration-widget', 'true'],
        ['data-editor-overlay-host', 'true'],
        ['data-editor-root-chrome-ignore', 'true'],
      ]);
      el.style.display = 'contents';
      this._element = el;
    }
    return this._element;
  }

  dispose(): void {
    this._element?.remove();
    this._element = null;
  }

  mount(
    measure: () => void,
    subscribe: (refresh: () => void) => () => void
  ): () => void {
    const { editable, element } = this;
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const ac = new AbortController();
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      if (!win?.requestAnimationFrame) {
        measure();
        return;
      }
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const parent =
      !this.insideEditable && editable.parentElement
        ? editable.parentElement
        : editable;
    parent.appendChild(element);
    measure();
    const unsub = subscribe(refresh);
    const ro = win?.ResizeObserver ? new win.ResizeObserver(refresh) : null;
    if (ro) {
      for (let el: HTMLElement | null = editable; el; el = el.parentElement) {
        ro.observe(el);
      }
    }
    const opts = { passive: true, signal: ac.signal };
    doc.addEventListener('scroll', refresh, { ...opts, capture: true });
    win?.addEventListener('resize', refresh, opts);
    return () => {
      unsub();
      ro?.disconnect();
      ac.abort();
      if (frame) win?.cancelAnimationFrame(frame);
      element.remove();
    };
  }
}

/** Callback contributed to the `overlay` facet to render feature-owned overlays into a `ManagedSlotHost`. */
export type OverlayRenderer = (
  host: ManagedSlotHost,
  view: MountedView
) => () => void;

const baseOverlay =
  /*#__PURE__*/
  defineFacet<OverlayRenderer>('platejs/react:overlay');

const mountSingleOverlay = (
  render: OverlayRenderer,
  view: MountedView
): (() => void) => {
  const host = new ManagedSlotHost(view.editable);
  const cleanup = render(host, view);
  return () => {
    cleanup();
    host.dispose();
  };
};

/** Facet collecting feature-owned overlay renderers mounted with a `ManagedSlotHost`. */
export const overlay: Facet<OverlayRenderer> =
  /*#__PURE__*/
  Object.freeze({
    ...baseOverlay,
    [VIEW_FACET_KIND]: (
      renderers: readonly OverlayRenderer[],
      ctx: NativeViewFacetCtx
    ) => {
      for (const renderer of renderers) {
        ctx.features.push({
          mount: (view) => mountSingleOverlay(renderer, view),
          overlayKey: renderer,
        });
      }
    },
  });

/** Creates a plugin contributing a `ViewFeature` to `viewFeature`. */
export function provideViewFeature(
  feature: ViewFeature,
  options?: { readonly precedence?: Precedence }
): Plugin {
  return provide(viewFeature, feature, options);
}

/** Creates a plugin contributing an `OverlayRenderer` to `overlay`. */
export function provideOverlay(
  renderer: OverlayRenderer,
  options?: { readonly precedence?: Precedence }
): Plugin {
  return provide(overlay, renderer, options);
}

/** Mounts a list of `OverlayRenderer`s using `ManagedSlotHost` instances and returns one cleanup function. */
export function mountOverlays(
  renderers: readonly OverlayRenderer[],
  view: MountedView
): () => void {
  if (!renderers.length) return NOOP_UNMOUNT;
  const cleanups = renderers.map((render) => mountSingleOverlay(render, view));
  return () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]();
  };
}
