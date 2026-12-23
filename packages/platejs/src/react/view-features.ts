import type { ComponentType, ReactNode } from 'react';

import {
  defineFacet,
  type Editor,
  type Extension,
  type Facet,
  type Precedence,
  provide,
} from '../core';
import type { MountedEditorHandle, MountOptions } from '../dom';
import { registerMountedRootEditable } from '../dom/roots/state';
import {
  createHiddenBoundaryRegistry,
  type HiddenBoundaryRegistry,
  type NativeViewFacetCtx,
  type ResolvedViewProps,
  syncAttrs,
  VIEW_FACET_KIND,
} from './plate-view-shared';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';
import { attachViewInteractions } from './view-interactions';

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
 * Built-in factories (`nestedRoots`, `hiddenBoundaries`, `externalText`, and `virtualized` from
 * `platejs/virtualized`) carry stable identities (`name` and `optionsKey`) so they can be
 * constructed inline during render without remounting `<PlateView>` or tearing down the feature;
 * callback options such as `nestedRoots({ onMount })` are invoked on mount and remain stable across
 * parent re-renders.
 *
 * Custom `ViewFeature` objects should either be memoized or provide a stable `name` and `optionsKey`
 * when `mount` is recreated per render. Changing a feature's options or identity updates or remounts
 * only that feature without remounting the enclosing editor view.
 */
export interface ViewFeature {
  readonly createHiddenBoundaryRegistry?: () => HiddenBoundaryRegistry;
  readonly mount: (view: MountedView) => () => void;
  readonly mountOptions?: Partial<
    Pick<
      MountOptions,
      | 'estimatedBlockSize'
      | 'overscan'
      | 'slotView'
      | 'toroidal'
      | 'viewportHeightPx'
      | 'virtualize'
    > &
      Pick<ResolvedViewProps, 'boundaryController' | 'interactions'>
  >;
  readonly name?: string;
  readonly optionsKey?: string;
  readonly wrap?: ComponentType<{ readonly children?: ReactNode }>;
}

const NOOP_UNMOUNT = () => {};
const NOOP_MOUNT = () => NOOP_UNMOUNT;

const baseViewFeature =
  /*#__PURE__*/
  defineFacet<ViewFeature>('platejs/react:viewFeature');

/** Facet collecting opt-in `ViewFeature` values contributed by extensions. */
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
  readonly element: HTMLSpanElement;

  private readonly editable: HTMLElement;

  constructor(editable: HTMLElement) {
    this.editable = editable;
    const el = editable.ownerDocument.createElement('span');
    syncAttrs(el, [
      ['aria-hidden', 'true'],
      ['contenteditable', 'false'],
      ['data-editor-inactive-selection-host', 'true'],
      ['data-editor-root-chrome-ignore', 'true'],
    ]);
    el.style.display = 'contents';
    this.element = el;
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
    editable.appendChild(element);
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
    host.element.remove();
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
        ctx.overlays.push({ mount: mountSingleOverlay, renderer });
      }
    },
  });

/** Creates an extension contributing a `ViewFeature` to `viewFeature`. */
export function provideViewFeature(
  feature: ViewFeature,
  options?: { readonly precedence?: Precedence }
): Extension {
  return provide(viewFeature, feature, options);
}

/** Creates an extension contributing an `OverlayRenderer` to `overlay`. */
export function provideOverlay(
  renderer: OverlayRenderer,
  options?: { readonly precedence?: Precedence }
): Extension {
  return provide(overlay, renderer, options);
}

/** Mounts a list of `OverlayRenderer`s using `ManagedSlotHost` instances and returns one cleanup function. */
export function mountOverlays(
  renderers: readonly OverlayRenderer[],
  view: MountedView
): () => void {
  if (!renderers.length) return () => {};
  const cleanups: Array<() => void> = [];
  for (const render of renderers) {
    const host = new ManagedSlotHost(view.editable);
    const cleanup = render(host, view);
    cleanups.push(() => {
      cleanup();
      host.element.remove();
    });
  }
  return () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) cleanups[i]();
  };
}

const mountDefaultNestedRoots = (view: MountedView): (() => void) =>
  registerMountedRootEditable(view.editor, view.root ?? 'main', view.handle);

/** Opt-in `ViewFeature` registering mounted nested roots for cross-root coordination. */
export function nestedRoots(options?: {
  readonly onMount?: (view: MountedView) => (() => void) | void;
}): ViewFeature {
  if (!options?.onMount) {
    return {
      mount: mountDefaultNestedRoots,
      name: 'nestedRoots',
      optionsKey: 'default',
    };
  }
  const { onMount } = options;
  return {
    mount: (view) => {
      const unreg = registerMountedRootEditable(
        view.editor,
        view.root ?? 'main',
        view.handle
      );
      const extra = onMount(view);
      return () => {
        extra?.();
        unreg();
      };
    },
    name: 'nestedRoots',
    optionsKey: 'onMount',
  };
}

/**
 * Opt-in `ViewFeature` supplying a per-view `HiddenBoundaryRegistry` and unmounted-boundary
 * selection/clipboard controller to both the editable host and node-view portals without pulling
 * viewport virtualization code.
 */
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

/** Opt-in `ViewFeature` attaching dynamic foreign-surface coordination for external text widgets (e.g. CodeMirror). */
export function externalText(options?: {
  readonly selector?: string;
}): ViewFeature {
  const selector = options?.selector ?? '[data-editor-external-text]';
  return {
    mount: (view) => {
      const registered = new Map<HTMLElement, () => void>();
      let disposed = false;
      const sync = () => {
        if (disposed) return;
        const next = new Set(
          view.editable.querySelectorAll<HTMLElement>(selector)
        );
        for (const [el, unreg] of [...registered]) {
          if (!next.has(el)) {
            registered.delete(el);
            unreg();
          }
        }
        for (const el of next) {
          if (!registered.has(el)) {
            registered.set(
              el,
              view.handle.foreignSurfaces.register({
                element: el,
                kind: 'external-text',
              })
            );
          }
        }
      };
      sync();
      queueMicrotask(sync);
      const win = view.editable.ownerDocument.defaultView;
      const MO =
        win?.MutationObserver ??
        (typeof MutationObserver !== 'undefined'
          ? MutationObserver
          : undefined);
      const observer = MO ? new MO(sync) : null;
      observer?.observe(view.editable, { childList: true, subtree: true });
      return () => {
        disposed = true;
        observer?.disconnect();
        for (const unreg of registered.values()) unreg();
        registered.clear();
      };
    },
    name: 'externalText',
    optionsKey: selector,
  };
}
