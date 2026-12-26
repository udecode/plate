import type { PageLayoutSnapshot } from '../../../pagination';
import {
  type CachedHostClassification,
  classifyPageBoxHost,
  computeBoxForSubscriber,
  type HostFrameCache,
  isSamePageBox,
  measureClipRectFromCache,
  type PageBoxSubscriber,
  type PageBoxSyncReason,
} from './page-box-geometry';
import { createSharedPaginationResizeHandle } from './resize-pool';
import type { PageBox } from './types';

export { isSamePageBox, type PageBoxSubscriber };

type SharedResizeHandle = ReturnType<typeof createSharedPaginationResizeHandle>;

export type HostPageBoxStore = {
  cachedLayoutRef: PageLayoutSnapshot | null;
  cachedSurfaceWidth: number;
  cachedTotalHeight: number;
  classification: CachedHostClassification | null;
  cleanup: () => void;
  editable: HTMLElement;
  layout: PageLayoutSnapshot | null;
  mutationObserver: MutationObserver | null;
  observedMutationTargets: Set<HTMLElement>;
  observedResizeTargets: Set<HTMLElement>;
  observedSurfacesContainer: HTMLElement | null;
  resizeHandle: SharedResizeHandle | null;
  subscribers: Set<PageBoxSubscriber>;
  sync: (reason: PageBoxSyncReason) => void;
};

export const HOST_PAGE_BOX_STORES = new WeakMap<
  HTMLElement,
  HostPageBoxStore
>();

const reconcilePageBoxResizeTargets = (
  store: HostPageBoxStore,
  desired: ReadonlySet<HTMLElement>
) => {
  const handle = store.resizeHandle;
  if (!handle) return;

  for (const existing of store.observedResizeTargets) {
    if (!desired.has(existing)) {
      handle.untrack(existing);
      store.observedResizeTargets.delete(existing);
    }
  }

  for (const target of desired) {
    if (!store.observedResizeTargets.has(target)) {
      handle.track(target);
      store.observedResizeTargets.add(target);
    }
  }
};

const syncPageBoxMutationTargets = (
  store: HostPageBoxStore,
  surfacesContainer: HTMLElement | null
) => {
  const observer = store.mutationObserver;
  if (!observer) return;

  const doc = store.editable.ownerDocument;
  const nextTargets = new Set<HTMLElement>([store.editable]);

  for (
    let parent = store.editable.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    nextTargets.add(parent);
  }

  let changed = store.observedSurfacesContainer !== surfacesContainer;
  if (!changed && nextTargets.size === store.observedMutationTargets.size) {
    for (const target of nextTargets) {
      if (!store.observedMutationTargets.has(target)) {
        changed = true;
        break;
      }
    }
  } else {
    changed = true;
  }

  if (!changed) return;

  observer.disconnect();
  store.observedMutationTargets.clear();
  store.observedSurfacesContainer = surfacesContainer;

  for (const target of nextTargets) {
    observer.observe(target, {
      attributeFilter: ['class', 'data-editor-zoom', 'data-page-zoom', 'style'],
      attributes: true,
    });
    store.observedMutationTargets.add(target);
  }

  if (surfacesContainer) {
    observer.observe(surfacesContainer, { childList: true });
  }
};

const createHostPageBoxStore = (
  editable: HTMLElement,
  initialLayout: PageLayoutSnapshot | null
): HostPageBoxStore => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  const rootNode = editable.getRootNode();
  const shadowRoot =
    view && rootNode instanceof view.ShadowRoot ? rootNode : null;

  const MutationObserverConstructor =
    view?.MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : null);

  const store: HostPageBoxStore = {
    cachedLayoutRef: null,
    cachedSurfaceWidth: 0,
    cachedTotalHeight: 0,
    classification: null,
    cleanup: () => {},
    editable,
    layout: initialLayout,
    mutationObserver: null,
    observedMutationTargets: new Set(),
    observedResizeTargets: new Set(),
    observedSurfacesContainer: null,
    resizeHandle: null,
    subscribers: new Set(),
    sync: () => {},
  };

  const sync = (reason: PageBoxSyncReason) => {
    if (!editable.isConnected) {
      for (const sub of store.subscribers) {
        if (sub.lastBox !== null) {
          sub.lastBox = null;
          sub.notify(null);
        }
      }
      return;
    }

    if (reason !== 'scroll' || store.classification === null) {
      store.classification = classifyPageBoxHost(editable);
      syncPageBoxMutationTargets(store, store.classification.surfacesContainer);
    }

    const { classification, layout } = store;

    if (layout !== store.cachedLayoutRef) {
      store.cachedLayoutRef = layout;
      let surfaceWidth = 0;
      let totalHeight = 0;

      if (layout && layout.pages.length > 0) {
        const lastPage = layout.pages.at(-1);
        totalHeight = lastPage ? lastPage.top + lastPage.height : 0;
        for (const page of layout.pages) {
          if (page.width > surfaceWidth) surfaceWidth = page.width;
        }
      }

      store.cachedSurfaceWidth = surfaceWidth;
      store.cachedTotalHeight = totalHeight;
    }

    const clipRect = measureClipRectFromCache(classification, doc);
    const containerDomRect =
      classification.surfacesContainer?.getBoundingClientRect() ?? null;
    const editableDomRect = editable.getBoundingClientRect();
    const trapDomRect =
      !layout && classification.trap
        ? classification.trap.getBoundingClientRect()
        : null;

    const frame: HostFrameCache = {
      classification,
      clipRect,
      containerDomRect,
      editableDomRect,
      layout,
      surfaceWidth: store.cachedSurfaceWidth,
      totalHeight: store.cachedTotalHeight,
      trapDomRect,
    };

    const desiredResizeTargets = new Set<HTMLElement>([editable]);
    if (editable.parentElement) {
      desiredResizeTargets.add(editable.parentElement);
    }
    if (classification.surfacesContainer) {
      desiredResizeTargets.add(classification.surfacesContainer);
    }
    if (classification.trap) {
      desiredResizeTargets.add(classification.trap);
      if (classification.trap.parentElement) {
        desiredResizeTargets.add(classification.trap.parentElement);
      }
    }
    for (const clip of classification.clipAncestors) {
      desiredResizeTargets.add(clip.el);
    }

    const tickCache = new Map<
      string,
      Readonly<{ box: PageBox | null; pageSurface: HTMLElement | null }>
    >();

    for (const sub of store.subscribers) {
      const cacheKey =
        sub.pageIndex === 'visible'
          ? `v:${sub.fallbackPageIndex}`
          : `p:${sub.pageIndex}`;
      let result = tickCache.get(cacheKey);
      if (!result) {
        result = computeBoxForSubscriber(frame, editable, sub);
        tickCache.set(cacheKey, result);
      }

      const { box: nextBox, pageSurface } = result;
      if (pageSurface) {
        desiredResizeTargets.add(pageSurface);
      }
      if (!isSamePageBox(sub.lastBox, nextBox)) {
        sub.lastBox = nextBox;
        sub.notify(nextBox);
      }
    }

    reconcilePageBoxResizeTargets(store, desiredResizeTargets);
  };

  store.sync = sync;

  const NodeCtor = view?.Node ?? (typeof Node === 'function' ? Node : null);
  const isRelevantScrollTarget = (target: EventTarget | null): boolean => {
    if (
      !target ||
      target === view ||
      target === doc ||
      target === shadowRoot ||
      target === doc.documentElement ||
      target === doc.body ||
      target === editable
    ) {
      return true;
    }
    if (NodeCtor && target instanceof NodeCtor) {
      return target.contains(editable);
    }
    return false;
  };

  const onResize = () => sync('resize');
  const onScroll = (event: Event) => {
    if (!isRelevantScrollTarget(event.target)) return;
    sync('scroll');
  };
  const onMutation = () => sync('mutation');
  const onTransition = () => sync('transition');

  store.resizeHandle = createSharedPaginationResizeHandle(onResize);
  store.mutationObserver = MutationObserverConstructor
    ? new MutationObserverConstructor(onMutation)
    : null;

  view?.addEventListener('resize', onResize, { passive: true });
  view?.addEventListener('scroll', onScroll, { capture: true, passive: true });
  shadowRoot?.addEventListener('scroll', onScroll, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('transitionend', onTransition, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('animationend', onTransition, {
    capture: true,
    passive: true,
  });

  store.cleanup = () => {
    store.resizeHandle?.disconnect();
    store.resizeHandle = null;
    store.observedResizeTargets.clear();
    store.mutationObserver?.disconnect();
    store.mutationObserver = null;
    store.observedMutationTargets.clear();
    store.observedSurfacesContainer = null;
    view?.removeEventListener('resize', onResize);
    view?.removeEventListener('scroll', onScroll, true);
    shadowRoot?.removeEventListener('scroll', onScroll, true);
    doc.removeEventListener('transitionend', onTransition, true);
    doc.removeEventListener('animationend', onTransition, true);
  };

  return store;
};

export const acquireHostPageBoxStore = (
  editable: HTMLElement,
  layout: PageLayoutSnapshot | null
): HostPageBoxStore => {
  let store = HOST_PAGE_BOX_STORES.get(editable);
  if (!store) {
    store = createHostPageBoxStore(editable, layout);
    HOST_PAGE_BOX_STORES.set(editable, store);
  } else {
    store.layout = layout;
  }
  return store;
};
