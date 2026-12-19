import React, {
  createContext,
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type Commit,
  definePlugin,
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import {
  type PagedFlowBlockHint,
  type PagedFlowIndex,
  resolveContributedFootnotesRenderer,
  resolveContributedPaginationFlow,
  setPagedFootnoteHostActive,
  setPagedFootnoteOrdinals,
} from '../../../features/footnote';
import {
  type ChromeMarginInsets,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type LayoutIntrospector,
  MAX_LAYOUT_INTROSPECTION_ITERS,
  normalizePageMargins,
  type PageBlockLocation,
  type PageFlowMarker,
  type PageFlowSnapshot,
  type PageFlowSource,
  type PageInsertionBudget,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageMargins,
  type PagePlacedFootnote,
  type PageRect,
  type PageRunningMarkerPolicy,
  type PageSectionSettings,
  type PageSettings,
  type PageSettingsSource,
  type ResolvedPageMetrics,
  resolvePageMetrics,
  resolveSectionPageMetrics,
} from '../../../pagination';
import {
  createPortal,
  type PagedViewportPlan,
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
  type VirtualizedPaginationChildConfig,
} from '../../../react/pagination-bridge';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditableRef,
  useOptionalEditor,
  type ViewportRect,
} from '../../react';

export { normalizePageMargins };

/** Layout introspector accepting string or NodeKey block lookups in React. */
export type ReactLayoutIntrospector = Omit<
  LayoutIntrospector,
  'getPageOfBlock'
> &
  Readonly<{
    getPageOfBlock: (key: NodeKey | string) => PageBlockLocation | null;
  }>;

/** Configurable defaults for `PaginationPlugin` via `.configure({ initialState })`. */
export type PaginationState = Readonly<{
  enabled: boolean;
  page: PageSettings;
  pageGap: number;
}>;

/** Per-view presentation overrides for `PaginationPlugin`. */
export type PaginationViewState = {
  enabled: boolean | null;
  pageGap: number | null;
};

const ReactPaginationBase = definePlugin({
  api: ({ editor, state }) => ({
    getEnabled: (): boolean => state.get('enabled'),
    getPage: (): PageSettings => {
      const records = editor.read.records();
      const shared = records['shared-state'] as
        | Readonly<Record<string, unknown>>
        | undefined;
      const stored = shared?.['layout.page'];
      if (stored && typeof stored === 'object') {
        const unwrapped =
          'value' in stored &&
          (stored as { readonly value?: unknown }).value &&
          typeof (stored as { readonly value?: unknown }).value === 'object'
            ? (stored as { readonly value: PageSettings }).value
            : (stored as PageSettings);
        return unwrapped;
      }
      return state.get('page');
    },
    getPageGap: (): number => state.get('pageGap'),
    isEnabled: (): boolean => state.get('enabled'),
    setEnabled: (enabled: boolean): void => {
      state.set('enabled', enabled);
    },
    setPage: (page: PageSettings): void => {
      editor.tx((tx) => {
        tx.setRecord('shared-state', 'layout.page', { value: page });
      });
      state.set('page', page);
    },
    setPageGap: (pageGap: number): void => {
      state.set('pageGap', pageGap);
    },
    toggle: (): boolean => {
      const next = !state.get('enabled');
      state.set('enabled', next);
      return next;
    },
  }),
  key: 'pagination',
  slots: {
    wrapContent: PaginationContent,
  },
  stateFields: () => ({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  }),
});

/** Configuration options for the React pagination plugin. */
export interface PaginationReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<PaginationState>;
}

/** Typed plugin handle for the React pagination plugin. */
export type PaginationReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactPaginationBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactPaginationBase)['__nodeType'];
  readonly base: typeof ReactPaginationBase;
  readonly configure: (
    config: PaginationReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactPaginationBase>['configure']>;
  readonly defaultOptions: (typeof ReactPaginationBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactPaginationBase>['extend'];
  readonly key: (typeof ReactPaginationBase)['key'];
  readonly name: (typeof ReactPaginationBase)['key'];
  readonly of: (typeof ReactPaginationBase)['of'];
  readonly spec: (typeof ReactPaginationBase)['spec'];
};

/** React plugin enabling multi-page document layout, headers, footers, and zoom. */
export const PaginationPlugin: PaginationReactPluginHandle =
  toReactPlugin(ReactPaginationBase);

/** Rendered margin thickness on each side of a page in viewport CSS pixels. */
export type PageBoxMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

/** Reactive viewport geometry for one page's rendered sheet and content box. */
export type PageBox = Readonly<{
  clipRect: ViewportRect | null;
  contentRect: ViewportRect;
  effectiveScale: number;
  margins: PageBoxMargins;
  mode: 'paged' | 'pageless';
  pageIndex: number;
  pageRect: ViewportRect;
  scaleX: number;
  scaleY: number;
  trapped: boolean;
  visibleContentRect?: ViewportRect | null;
  visiblePageRect?: ViewportRect | null;
}>;

/** Options for `usePageBox`. */
export type UsePageBoxOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
  pageIndex?: number | 'active' | 'visible';
}>;

/** Which measured box a `PageOverlay` aligns and bounds itself to. */
export type PageOverlayAnchor =
  | 'content'
  | 'page'
  | 'visible-content'
  | 'visible-page';

/** Props for `PageOverlay`. */
export type PageOverlayProps = Readonly<{
  anchor?: PageOverlayAnchor;
  children: ReactNode | ((box: PageBox) => ReactNode);
  className?: string;
  dataSlot?: string;
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
  pageIndex?: number | 'active' | 'visible';
  style?: CSSProperties;
}> &
  Readonly<Record<`data-${string}`, string | undefined>>;

/** Props passed to `renderPage`, `renderHeader`, and `renderFooter`. */
export type PaginationRenderPageProps = Readonly<{
  introspector?: ReactLayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  pageIndex?: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props passed to `renderFootnotes` for one page's footnote band above its footer. */
export type PaginationRenderFootnotesProps = Readonly<{
  footnotes: readonly PagePlacedFootnote[];
  introspector: ReactLayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  rect: PageRect;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props for `PaginationSurface`, rendering paged sheet containers around editor content. */
export type PaginationSurfaceProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Readonly<{
    readonly [dataAttr: `data-${string}`]: unknown;
    budget?: PageInsertionBudget;
    children?: ReactNode;
    className?: string;
    editableRef?: RefObject<HTMLElement | null>;
    enabled?: boolean;
    fitToContainer?: boolean;
    flow?: PageFlowSource | PagedFlowIndex;
    page?: PageSettingsSource;
    pageGap?: number;
    renderFooter?: (props: PaginationRenderPageProps) => ReactNode;
    renderFootnotes?: (props: PaginationRenderFootnotesProps) => ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => ReactNode;
    style?: CSSProperties;
  }>;

/** Props for `PaginationContent`, the `slots.wrapContent` wrapper of `PaginationPlugin`. */
export type PaginationContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Readonly<{
    readonly [dataAttr: `data-${string}`]: unknown;
    budget?: PageInsertionBudget;
    children?: ReactNode;
    className?: string;
    enabled?: boolean;
    fitToContainer?: boolean;
    flow?: PageFlowSource | PagedFlowIndex;
    matchRoot?: (root: string) => boolean;
    page?: PageSettingsSource;
    renderFooter?: (props: PaginationRenderPageProps) => ReactNode;
    renderFootnotes?: (props: PaginationRenderFootnotesProps) => ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => ReactNode;
    style?: CSSProperties;
  }>;

/** Options for `usePaginationZoom`. */
export type UsePaginationZoomOptions = Readonly<{
  canvasRef?: RefObject<HTMLDivElement | null>;
  contentRef?: RefObject<HTMLDivElement | null>;
  defaultZoom?: number;
  editableRef?: RefObject<HTMLElement | null>;
  fitHorizontalGutter?: number;
  fitToContainer?: boolean;
  maxZoom?: number;
  minZoom?: number;
  onZoomChange?: (zoom: number) => void;
  zoom?: number;
}>;

/** Live responsive zoom layout and controls for a paginated Plate surface. */
export type PaginationZoomState = Readonly<{
  canvasRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  contentStyle: CSSProperties | undefined;
  effectiveZoom: number;
  fitZoom: number;
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  sizerStyle: CSSProperties | undefined;
  zoom: number;
}>;

/** Options for `useVisiblePageNumber`. */
export type UseVisiblePageNumberOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
}>;

type SharedPaginationResizePool = {
  listeners: Map<Element, Set<(entry: ResizeObserverEntry) => void>>;
  observer: ResizeObserver;
};

const sharedPaginationResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedPaginationResizePool
>();

const resolvePaginationResizeObserverCtor = (
  element: Element
): typeof ResizeObserver | null => {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);
  const ctor =
    view && 'ResizeObserver' in view
      ? view.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;
  return typeof ctor === 'function' ? ctor : null;
};

const acquirePaginationResizePool = (
  ctor: typeof ResizeObserver
): SharedPaginationResizePool => {
  let pool = sharedPaginationResizePools.get(ctor);
  if (!pool) {
    const listeners = new Map<
      Element,
      Set<(entry: ResizeObserverEntry) => void>
    >();
    const observer = new ctor((entries) => {
      const grouped = new Map<
        (entry: ResizeObserverEntry) => void,
        ResizeObserverEntry[]
      >();
      for (const entry of entries) {
        const set = listeners.get(entry.target);
        if (!set) continue;
        for (const cb of set) {
          let list = grouped.get(cb);
          if (!list) {
            list = [];
            grouped.set(cb, list);
          }
          list.push(entry);
        }
      }
      for (const [cb, list] of grouped) {
        for (const entry of list) cb(entry);
      }
    });
    pool = { listeners, observer };
    sharedPaginationResizePools.set(ctor, pool);
  }
  return pool;
};

const createSharedPaginationResizeHandle = (
  onEntries: (entries: readonly ResizeObserverEntry[]) => void
): {
  readonly disconnect: () => void;
  readonly track: (element: Element) => void;
  readonly untrack: (element: Element) => void;
} => {
  const cleanups = new Map<Element, () => void>();
  let pendingEntries: ResizeObserverEntry[] = [];
  let scheduled = false;
  let disconnected = false;
  const flushEntries = () => {
    scheduled = false;
    if (disconnected || pendingEntries.length === 0) return;
    const batch = pendingEntries;
    pendingEntries = [];
    onEntries(batch);
  };
  const onEntry = (entry: ResizeObserverEntry) => {
    if (disconnected) return;
    pendingEntries.push(entry);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flushEntries);
    }
  };
  const track = (element: Element) => {
    if (cleanups.has(element)) return;
    const ctor = resolvePaginationResizeObserverCtor(element);
    if (!ctor) return;
    const pool = acquirePaginationResizePool(ctor);
    let set = pool.listeners.get(element);
    if (!set) {
      set = new Set();
      pool.listeners.set(element, set);
      pool.observer.observe(element);
    }
    set.add(onEntry);
    let active = true;
    cleanups.set(element, () => {
      if (!active) return;
      active = false;
      const currentSet = pool.listeners.get(element);
      if (!currentSet) return;
      currentSet.delete(onEntry);
      if (currentSet.size === 0) {
        pool.listeners.delete(element);
        pool.observer.unobserve(element);
        if (
          pool.listeners.size === 0 &&
          sharedPaginationResizePools.get(ctor) === pool
        ) {
          pool.observer.disconnect();
          sharedPaginationResizePools.delete(ctor);
        }
      }
    });
  };
  const untrack = (element: Element) => {
    const cleanup = cleanups.get(element);
    if (!cleanup) return;
    cleanups.delete(element);
    cleanup();
  };
  const disconnect = () => {
    disconnected = true;
    pendingEntries = [];
    for (const cleanup of cleanups.values()) cleanup();
    cleanups.clear();
  };
  return { disconnect, track, untrack };
};

const observePaginationElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void,
  options?: { readonly immediate?: boolean }
): (() => void) => {
  const handle = createSharedPaginationResizeHandle(() => {
    listener();
  });
  for (const el of targets) {
    if (el) handle.track(el);
  }
  if (options?.immediate) listener();
  return handle.disconnect;
};

const setPaginationScrollTop = (el: HTMLElement, scrollTop: number): void => {
  el.scrollTop = scrollTop;
};

const EPSILON = 0.5;
const MAX_CONVERGENCE_PASSES = 3;
const MAX_INCREMENTAL_DIRTY_INDICES = 256;
const OBSERVED_VIEWPORT_BLOCK_OVERSCAN = 48;
const PAGE_OVERLAY_OVERSCAN = 2;
const PAGE_OVERLAY_WINDOW_THRESHOLD = 24;

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => NOOP;
const GET_ZERO = () => 0;
const GET_NULL = () => null;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function samePageMargins(
  a: PageMargins | undefined,
  b: PageMargins | undefined
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const na = normalizePageMargins(a);
  const nb = normalizePageMargins(b);
  return (
    na.top === nb.top &&
    na.right === nb.right &&
    na.bottom === nb.bottom &&
    na.left === nb.left
  );
}

function samePageSettings(
  left: PageSettings | null | undefined,
  right: PageSettings | null | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.preset !== right.preset ||
    left.orientation !== right.orientation ||
    left.differentFirstPage !== right.differentFirstPage ||
    left.differentOddEven !== right.differentOddEven ||
    !samePageMargins(left.margins, right.margins) ||
    left.size?.widthPx !== right.size?.widthPx ||
    left.size?.heightPx !== right.size?.heightPx ||
    left.columns?.count !== right.columns?.count ||
    left.columns?.fill !== right.columns?.fill ||
    left.columns?.spacePx !== right.columns?.spacePx ||
    left.columns?.separator !== right.columns?.separator ||
    left.pageNumbering?.position !== right.pageNumbering?.position ||
    left.pageNumbering?.showOnFirstPage !==
      right.pageNumbering?.showOnFirstPage ||
    left.pageNumbering?.startAt !== right.pageNumbering?.startAt
  ) {
    return false;
  }
  const lSec = left.sections;
  const rSec = right.sections;
  const lLen = lSec?.length ?? 0;
  const rLen = rSec?.length ?? 0;
  if (lLen !== rLen) return false;
  if (lSec && rSec && lSec !== rSec) {
    for (let i = 0; i < lLen; i += 1) {
      const ls = lSec[i];
      const rs = rSec[i];
      if (
        ls.afterBlockIndex !== rs.afterBlockIndex ||
        ls.breakType !== rs.breakType ||
        ls.preset !== rs.preset ||
        ls.orientation !== rs.orientation ||
        !samePageMargins(ls.margins, rs.margins) ||
        ls.size?.widthPx !== rs.size?.widthPx ||
        ls.size?.heightPx !== rs.size?.heightPx
      ) {
        return false;
      }
    }
  }
  return true;
}

function sameOptionalRect(
  left: PageRect | undefined,
  right: PageRect | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.top === right.top &&
    left.left === right.left &&
    left.width === right.width &&
    left.height === right.height
  );
}

function samePlacedFootnotes(
  left: readonly PagePlacedFootnote[] | undefined,
  right: readonly PagePlacedFootnote[] | undefined
): boolean {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;
  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;
  for (let i = 0; i < lLen; i += 1) {
    const lf = left?.[i];
    const rf = right?.[i];
    if (
      !lf ||
      !rf ||
      lf.id !== rf.id ||
      lf.originBlockKey !== rf.originBlockKey ||
      lf.height !== rf.height
    ) {
      return false;
    }
  }
  return true;
}

function samePageLayoutSnapshot(
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.pageGap !== right.pageGap ||
    left.settled !== right.settled ||
    left.converged !== right.converged ||
    left.iterations !== right.iterations ||
    left.pages.length !== right.pages.length ||
    !samePageSettings(left.settings, right.settings)
  ) {
    return false;
  }
  for (let i = 0; i < left.pages.length; i += 1) {
    const lp = left.pages[i];
    const rp = right.pages[i];
    if (
      lp.index !== rp.index ||
      lp.top !== rp.top ||
      lp.width !== rp.width ||
      lp.height !== rp.height ||
      lp.sectionIndex !== rp.sectionIndex ||
      lp.sectionPageIndex !== rp.sectionPageIndex ||
      lp.contentRect.top !== rp.contentRect.top ||
      lp.contentRect.left !== rp.contentRect.left ||
      lp.contentRect.width !== rp.contentRect.width ||
      lp.contentRect.height !== rp.contentRect.height ||
      !sameOptionalRect(lp.bodyRect, rp.bodyRect) ||
      !sameOptionalRect(lp.footnoteRect, rp.footnoteRect) ||
      !samePlacedFootnotes(lp.footnotes, rp.footnotes)
    ) {
      return false;
    }
  }
  return true;
}

type InternalLayoutIntrospector = ReactLayoutIntrospector &
  Readonly<{
    _blockToPage: ReadonlyMap<string, PageBlockLocation>;
    _markersByPageAndKind: ReadonlyMap<string, readonly string[]>;
  }>;

function sameBlockLocation(
  a: PageBlockLocation | null | undefined,
  b: PageBlockLocation | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pageIndex === b.pageIndex &&
    a.endPageIndex === b.endPageIndex &&
    a.displayPageNumber === b.displayPageNumber &&
    a.endDisplayPageNumber === b.endDisplayPageNumber &&
    a.sectionIndex === b.sectionIndex &&
    a.sectionPageIndex === b.sectionPageIndex
  );
}

function sameLayoutIntrospector(
  left: InternalLayoutIntrospector | null,
  right: InternalLayoutIntrospector | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.converged !== right.converged ||
    left.iterations !== right.iterations ||
    left._blockToPage.size !== right._blockToPage.size ||
    left._markersByPageAndKind.size !== right._markersByPageAndKind.size
  ) {
    return false;
  }
  for (const [key, loc] of left._blockToPage) {
    if (!sameBlockLocation(loc, right._blockToPage.get(key))) return false;
  }
  for (const [key, list] of left._markersByPageAndKind) {
    const other = right._markersByPageAndKind.get(key);
    if (!other || other.length !== list.length) return false;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] !== other[i]) return false;
    }
  }
  return true;
}

type LayoutListener = () => void;

type HostLayoutStore = {
  introspector: InternalLayoutIntrospector | null;
  introspectorListeners: Set<LayoutListener>;
  keyListeners: Map<string, Set<LayoutListener>>;
  listeners: Set<LayoutListener>;
  markerListeners: Set<LayoutListener>;
  snapshot: PageLayoutSnapshot | null;
};

type RefWatcher = {
  key?: string;
  kind: 'introspector' | 'key' | 'marker' | 'snapshot';
  listener: LayoutListener;
  ref: RefObject<HTMLElement | null>;
};

const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
const ALL_REF_WATCHERS = new Set<RefWatcher>();

function getHostLayoutStore(host: HTMLElement): HostLayoutStore {
  let store = HOST_LAYOUT_STORES.get(host);
  if (!store) {
    store = {
      introspector: null,
      introspectorListeners: new Set(),
      keyListeners: new Map(),
      listeners: new Set(),
      markerListeners: new Set(),
      snapshot: null,
    };
    HOST_LAYOUT_STORES.set(host, store);
  }
  return store;
}

function publishHostLayoutState(
  host: HTMLElement,
  nextSnapshot: PageLayoutSnapshot | null,
  nextIntrospector: InternalLayoutIntrospector | null
): void {
  const store = getHostLayoutStore(host);
  const prevSnapshot = store.snapshot;
  const prevIntrospector = store.introspector;

  const snapshotChanged = !samePageLayoutSnapshot(prevSnapshot, nextSnapshot);
  const introspectorChanged = !sameLayoutIntrospector(
    prevIntrospector,
    nextIntrospector
  );

  if (!snapshotChanged && !introspectorChanged) return;

  if (snapshotChanged) {
    store.snapshot = nextSnapshot;
  }
  if (introspectorChanged) {
    store.introspector = nextIntrospector;
  }

  const notified = new Set<LayoutListener>();
  const notifyOnce = (listener: LayoutListener) => {
    if (notified.has(listener)) return;
    notified.add(listener);
    listener();
  };

  if (snapshotChanged) {
    store.listeners.forEach(notifyOnce);
  }
  if (introspectorChanged) {
    store.introspectorListeners.forEach(notifyOnce);
    store.markerListeners.forEach(notifyOnce);
    for (const [key, keySubs] of store.keyListeners) {
      const prevLoc = prevIntrospector?.getPageOfBlock(key) ?? null;
      const nextLoc = nextIntrospector?.getPageOfBlock(key) ?? null;
      if (!sameBlockLocation(prevLoc, nextLoc)) {
        keySubs.forEach(notifyOnce);
      }
    }
  }

  for (const watcher of ALL_REF_WATCHERS) {
    if (nextSnapshot !== null && watcher.ref.current !== host) continue;
    if (watcher.kind === 'snapshot' && snapshotChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'introspector' && introspectorChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'marker' && introspectorChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'key' && introspectorChanged && watcher.key) {
      const prevLoc = prevIntrospector?.getPageOfBlock(watcher.key) ?? null;
      const nextLoc = nextIntrospector?.getPageOfBlock(watcher.key) ?? null;
      if (!sameBlockLocation(prevLoc, nextLoc)) {
        notifyOnce(watcher.listener);
      }
    }
  }
}

type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  hasSubscribers: (key: string) => boolean;
  onKeySubscribed: (listener: (key: string) => void) => () => void;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

function createRowBreakStore(): RowBreakStore {
  const values = new Map<string, number>();
  const listenersByKey = new Map<string, Set<() => void>>();
  const keySubscribedListeners = new Set<(key: string) => void>();

  const notify = (key: string) => {
    listenersByKey.get(key)?.forEach((listener) => listener());
  };

  return {
    clearAll: () => {
      if (values.size === 0) return false;
      const prevKeys = Array.from(values.keys());
      values.clear();
      prevKeys.forEach(notify);
      return true;
    },
    get: (key) => values.get(key) ?? 0,
    hasSubscribers: (key) => (listenersByKey.get(key)?.size ?? 0) > 0,
    onKeySubscribed: (listener) => {
      keySubscribedListeners.add(listener);
      return () => {
        keySubscribedListeners.delete(listener);
      };
    },
    setAll: (next) => {
      const changed = new Set<string>();
      for (const [key, prevVal] of values) {
        const nextVal = next.get(key) ?? 0;
        if (Math.abs(prevVal - nextVal) > 0.5) changed.add(key);
      }
      for (const [key, nextVal] of next) {
        const prevVal = values.get(key) ?? 0;
        if (Math.abs(prevVal - nextVal) > 0.5) changed.add(key);
      }
      if (changed.size === 0) return false;
      values.clear();
      for (const [key, val] of next) {
        if (val > 0.5) values.set(key, val);
      }
      changed.forEach(notify);
      return true;
    },
    subscribe: (key, listener) => {
      let set = listenersByKey.get(key);
      const isFirst = !set || set.size === 0;
      if (!set) {
        set = new Set();
        listenersByKey.set(key, set);
      }
      set.add(listener);
      if (isFirst) {
        keySubscribedListeners.forEach((cb) => cb(key));
      }
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByKey.delete(key);
      };
    },
  };
}

const TableRowPageBreakContext = createContext<RowBreakStore | null>(null);

const isHeaderMirrorRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-header-mirror') === 'true';

const isPageGapRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-gap-row') === 'true';

const isNativePageGapRow = (node: Element | null | undefined): boolean =>
  isPageGapRow(node) &&
  node?.getAttribute('data-editor-page-gap-native') === 'true';

type DesiredBreakRowMirrors = Readonly<{
  breakRowEl: HTMLTableRowElement;
  repeatHeaderCount: number;
}>;

type DesiredTableMirrors = Readonly<{
  breakRows: readonly DesiredBreakRowMirrors[];
  sourceHeaderRows: readonly HTMLTableRowElement[];
  table: HTMLTableElement;
}>;

const MIRROR_STRIPPED_ATTRS = [
  'contenteditable',
  'data-editor-dragging',
  'data-editor-inline',
  'data-editor-leaf',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-path',
  'data-editor-placeholder',
  'data-editor-spacer',
  'data-editor-string',
  'data-editor-void',
  'data-editor-zero-width',
  'data-selected',
  'data-table-cell-selected',
  'data-table-cell-selection-edges',
  'data-table-resizing',
  'data-table-row-selected',
  'draggable',
  'id',
  'tabindex',
] as const;

function sanitizeMirrorCell(cell: HTMLTableCellElement): void {
  if (cell.hasAttribute('data-table-control-col')) {
    cell.replaceChildren();
  } else {
    for (const interactive of cell.querySelectorAll(
      '[data-editor-root-chrome-ignore], button, [role="button"], input, select, textarea'
    )) {
      interactive.remove();
    }
  }

  const stripElement = (el: Element) => {
    for (const attr of MIRROR_STRIPPED_ATTRS) {
      el.removeAttribute(attr);
    }
    if (el.tagName === 'A') {
      el.setAttribute('tabindex', '-1');
    }
  };

  stripElement(cell);
  for (const descendant of cell.querySelectorAll('*')) {
    stripElement(descendant);
  }
}

function syncHeaderMirrorRow(
  mirrorTr: HTMLTableRowElement,
  sourceTr: HTMLTableRowElement
): void {
  mirrorTr.className = sourceTr.className;
  mirrorTr.setAttribute('aria-hidden', 'true');
  mirrorTr.setAttribute('contenteditable', 'false');
  mirrorTr.setAttribute('data-editor-page-header-mirror', 'true');
  mirrorTr.setAttribute('data-editor-root-chrome-ignore', 'true');
  mirrorTr.style.userSelect = 'none';
  mirrorTr.style.setProperty('-webkit-user-select', 'none');

  const rowMinHeight = sourceTr.style.getPropertyValue('--tableRowMinHeight');
  if (rowMinHeight) {
    mirrorTr.style.setProperty('--tableRowMinHeight', rowMinHeight);
  } else {
    mirrorTr.style.removeProperty('--tableRowMinHeight');
  }

  const clonedCells: HTMLTableCellElement[] = [];
  for (const child of sourceTr.children) {
    if (
      typeof HTMLTableCellElement === 'undefined' ||
      !(child instanceof HTMLTableCellElement)
    ) {
      continue;
    }
    const clone = child.cloneNode(true) as HTMLTableCellElement;
    sanitizeMirrorCell(clone);
    clonedCells.push(clone);
  }

  mirrorTr.replaceChildren(...clonedCells);
}

function focusSourceHeaderRowCell(
  editor: Editor,
  editable: HTMLElement,
  sourceTr: HTMLTableRowElement,
  mirrorTr: HTMLTableRowElement,
  target: EventTarget | null
): void {
  const mirrorCell =
    target instanceof Element ? target.closest('td, th') : null;
  const cellIndex = mirrorCell
    ? Array.from(mirrorTr.cells).indexOf(mirrorCell as HTMLTableCellElement)
    : -1;
  const candidate = cellIndex >= 0 ? sourceTr.cells[cellIndex] : undefined;
  const sourceCell =
    candidate?.getAttribute('data-editor-node') === 'element'
      ? candidate
      : Array.from(sourceTr.cells).find(
          (cell) => cell.getAttribute('data-editor-node') === 'element'
        );
  const cellKey = sourceCell?.getAttribute('data-editor-node-key');
  if (!cellKey || !sourceCell) return;

  const entry = editor.read.nodes.get(cellKey as unknown as NodeKey);
  if (entry) {
    const endPoint = editor.read.points.end(entry[1]);
    if (endPoint) {
      editor.tx((tx) => {
        tx.setSelection({ anchor: endPoint, focus: endPoint, kind: 'text' });
      });
    }
  }
  editable.focus();
  sourceCell.scrollIntoView?.({ block: 'nearest' });
}

type TableHeaderMirrorManager = Readonly<{
  clearAll: () => void;
  reconcile: () => boolean;
  sync: (next: ReadonlyMap<HTMLTableElement, DesiredTableMirrors>) => boolean;
}>;

function createTableHeaderMirrorManager(
  editor: Editor | null,
  editable: HTMLElement
): TableHeaderMirrorManager {
  let desiredTables = new Map<HTMLTableElement, DesiredTableMirrors>();
  const mountedByBreakRow = new Map<
    HTMLTableRowElement,
    {
      mirrors: HTMLTableRowElement[];
      sourceRows: readonly HTMLTableRowElement[];
    }
  >();
  const mirrorSourceMap = new WeakMap<
    HTMLTableRowElement,
    HTMLTableRowElement
  >();
  const tableObservers = new Map<HTMLTableSectionElement, MutationObserver>();
  const sourceObservers = new Map<HTMLTableRowElement, MutationObserver>();

  const findPrecedingGapRow = (
    breakRowEl: HTMLTableRowElement
  ): HTMLTableRowElement | null => {
    let cursor = breakRowEl.previousElementSibling;
    while (cursor && isHeaderMirrorRow(cursor)) {
      cursor = cursor.previousElementSibling;
    }
    return isPageGapRow(cursor) ? (cursor as HTMLTableRowElement) : null;
  };

  const removeMirrorsForBreakRow = (
    breakRowEl: HTMLTableRowElement
  ): boolean => {
    const existing = mountedByBreakRow.get(breakRowEl);
    if (!existing) return false;
    for (const mirror of existing.mirrors) {
      mirror.remove();
    }
    mountedByBreakRow.delete(breakRowEl);
    return true;
  };

  const createMirrorRow = (
    doc: Document,
    sourceTr: HTMLTableRowElement
  ): HTMLTableRowElement => {
    const mirrorTr = doc.createElement('tr');
    mirrorSourceMap.set(mirrorTr, sourceTr);
    mirrorTr.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      // native-override: continuation header mirror is non-editable view chrome so primary click routes selection to the real first-page header cell instead of placing a broken caret
      event.preventDefault();
      event.stopPropagation();
      if (!editor || editor.read.view.isReadOnly()) return;
      const currentSource = mirrorSourceMap.get(mirrorTr);
      if (currentSource?.isConnected) {
        focusSourceHeaderRowCell(
          editor,
          editable,
          currentSource,
          mirrorTr,
          event.target
        );
      }
    });
    syncHeaderMirrorRow(mirrorTr, sourceTr);
    return mirrorTr;
  };

  const syncSourceMirrors = (sourceTr: HTMLTableRowElement) => {
    for (const entry of mountedByBreakRow.values()) {
      for (let i = 0; i < entry.mirrors.length; i += 1) {
        if (entry.sourceRows[i] === sourceTr) {
          const mirror = entry.mirrors[i];
          if (mirror) syncHeaderMirrorRow(mirror, sourceTr);
        }
      }
    }
  };

  const syncObservers = () => {
    const activeBodies = new Set<HTMLTableSectionElement>();
    const activeSources = new Set<HTMLTableRowElement>();

    for (const [table, spec] of desiredTables) {
      if (table.isConnected && spec.breakRows.length > 0) {
        for (const tbody of table.tBodies) {
          activeBodies.add(tbody);
        }
        for (const sourceRow of spec.sourceHeaderRows) {
          if (sourceRow.isConnected) activeSources.add(sourceRow);
        }
      }
    }

    for (const [tbody, observer] of Array.from(tableObservers)) {
      if (!activeBodies.has(tbody)) {
        observer.disconnect();
        tableObservers.delete(tbody);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      for (const tbody of activeBodies) {
        if (tableObservers.has(tbody)) continue;
        const observer = new MutationObserver((records) => {
          let relevant = false;
          for (const record of records) {
            for (const node of [...record.addedNodes, ...record.removedNodes]) {
              if (
                !(node instanceof Element) ||
                (!isHeaderMirrorRow(node) && !isNativePageGapRow(node))
              ) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
          }
          if (relevant) reconcile();
        });
        observer.observe(tbody, { childList: true });
        tableObservers.set(tbody, observer);
      }
    }

    for (const [sourceRow, observer] of Array.from(sourceObservers)) {
      if (!activeSources.has(sourceRow)) {
        observer.disconnect();
        sourceObservers.delete(sourceRow);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      for (const sourceRow of activeSources) {
        if (sourceObservers.has(sourceRow)) continue;
        const observer = new MutationObserver(() => {
          if (sourceRow.isConnected) {
            syncSourceMirrors(sourceRow);
          }
        });
        observer.observe(sourceRow, {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
        sourceObservers.set(sourceRow, observer);
      }
    }
  };

  const reconcile = (): boolean => {
    let changed = false;
    const desiredBreakSet = new Set<HTMLTableRowElement>();

    for (const spec of desiredTables.values()) {
      for (const item of spec.breakRows) {
        if (item.repeatHeaderCount > 0) {
          desiredBreakSet.add(item.breakRowEl);
        }
      }
    }

    for (const breakRowEl of Array.from(mountedByBreakRow.keys())) {
      if (
        (!desiredBreakSet.has(breakRowEl) || !breakRowEl.isConnected) &&
        removeMirrorsForBreakRow(breakRowEl)
      ) {
        changed = true;
      }
    }

    for (const spec of desiredTables.values()) {
      if (!spec.table.isConnected) continue;
      const doc = spec.table.ownerDocument;

      for (const { breakRowEl, repeatHeaderCount } of spec.breakRows) {
        if (!breakRowEl.isConnected) continue;
        const parent = breakRowEl.parentElement;
        if (!parent) continue;
        const gapRow = findPrecedingGapRow(breakRowEl);
        if (!gapRow) {
          if (removeMirrorsForBreakRow(breakRowEl)) changed = true;
          continue;
        }

        const count = Math.min(repeatHeaderCount, spec.sourceHeaderRows.length);
        if (count <= 0) {
          if (removeMirrorsForBreakRow(breakRowEl)) changed = true;
          continue;
        }

        const existing = mountedByBreakRow.get(breakRowEl);
        const nextMirrors: HTMLTableRowElement[] = [];
        const nextSources = spec.sourceHeaderRows.slice(0, count);

        for (let i = 0; i < count; i += 1) {
          const sourceTr = nextSources[i];
          if (!sourceTr) continue;
          let mirrorTr = existing?.mirrors[i];
          if (!mirrorTr) {
            mirrorTr = createMirrorRow(doc, sourceTr);
            changed = true;
          } else {
            mirrorSourceMap.set(mirrorTr, sourceTr);
            syncHeaderMirrorRow(mirrorTr, sourceTr);
          }
          nextMirrors.push(mirrorTr);
        }

        if (existing) {
          for (let i = count; i < existing.mirrors.length; i += 1) {
            existing.mirrors[i]?.remove();
            changed = true;
          }
        }

        for (let i = nextMirrors.length - 1; i >= 0; i -= 1) {
          const mirrorTr = nextMirrors[i];
          const expectedNext = nextMirrors[i + 1] ?? breakRowEl;
          if (
            mirrorTr &&
            (mirrorTr.parentElement !== parent ||
              mirrorTr.nextElementSibling !== expectedNext)
          ) {
            expectedNext.before(mirrorTr);
            changed = true;
          }
        }

        mountedByBreakRow.set(breakRowEl, {
          mirrors: nextMirrors,
          sourceRows: nextSources,
        });
      }
    }

    syncObservers();
    return changed;
  };

  return {
    clearAll: () => {
      desiredTables = new Map();
      for (const observer of tableObservers.values()) observer.disconnect();
      tableObservers.clear();
      for (const observer of sourceObservers.values()) observer.disconnect();
      sourceObservers.clear();
      for (const entry of mountedByBreakRow.values()) {
        for (const mirror of entry.mirrors) mirror.remove();
      }
      mountedByBreakRow.clear();
    },
    reconcile,
    sync: (next) => {
      desiredTables = new Map(next);
      return reconcile();
    },
  };
}

type TableRowGapManager = Readonly<{
  clearAll: () => void;
  dispose: () => void;
  sync: (nextBreaks: ReadonlyMap<string, number>) => boolean;
}>;

function createTableRowGapManager(
  editable: HTMLElement,
  rowBreakStore: RowBreakStore
): TableRowGapManager {
  const mountedByRow = new Map<
    HTMLTableRowElement,
    { gapRow: HTMLTableRowElement; height: number }
  >();
  let syncing = false;

  const resolveGapAnchor = (rowEl: HTMLTableRowElement): Element => {
    let anchor: Element = rowEl;
    while (
      anchor.previousElementSibling &&
      isHeaderMirrorRow(anchor.previousElementSibling)
    ) {
      anchor = anchor.previousElementSibling;
    }
    return anchor;
  };

  const reattachDetachedGaps = () => {
    if (
      syncing ||
      mountedByRow.size === 0 ||
      editable.getAttribute('data-editor-pagination-measuring') === 'true'
    ) {
      return;
    }
    syncing = true;
    try {
      for (const [rowEl, entry] of mountedByRow) {
        const parent = rowEl.parentNode;
        if (!parent || !rowEl.isConnected) continue;
        const anchor = resolveGapAnchor(rowEl);
        if (
          !entry.gapRow.isConnected ||
          entry.gapRow.parentNode !== parent ||
          entry.gapRow.nextElementSibling !== anchor
        ) {
          anchor.before(entry.gapRow);
        }
        if (rowEl.getAttribute('data-editor-page-break-start') !== 'true') {
          rowEl.setAttribute('data-editor-page-break-start', 'true');
          rowEl.setAttribute('data-editor-page-break-start-native', 'true');
        }
      }
    } finally {
      syncing = false;
    }
  };

  const observedParents = new Set<Node>();
  const parentObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          reattachDetachedGaps();
        })
      : null;

  const syncParentObservers = () => {
    if (!parentObserver) return;
    const needed = new Set<Node>();
    for (const rowEl of mountedByRow.keys()) {
      if (rowEl.parentNode && rowEl.isConnected) {
        needed.add(rowEl.parentNode);
      }
    }
    if (needed.size === 0) {
      if (observedParents.size > 0) {
        parentObserver.disconnect();
        observedParents.clear();
      }
      return;
    }
    let needsReset = false;
    for (const prev of observedParents) {
      if (!needed.has(prev)) {
        needsReset = true;
        break;
      }
    }
    if (needsReset) {
      parentObserver.disconnect();
      observedParents.clear();
    }
    for (const parent of needed) {
      if (!observedParents.has(parent)) {
        parentObserver.observe(parent, { childList: true });
        observedParents.add(parent);
      }
    }
  };

  const removeForRow = (rowEl: HTMLTableRowElement): boolean => {
    const existing = mountedByRow.get(rowEl);
    if (!existing) return false;
    syncing = true;
    try {
      existing.gapRow.remove();
      if (
        rowEl.getAttribute('data-editor-page-break-start-native') === 'true'
      ) {
        rowEl.removeAttribute('data-editor-page-break-start');
        rowEl.removeAttribute('data-editor-page-break-start-native');
      }
      mountedByRow.delete(rowEl);
    } finally {
      syncing = false;
    }
    return true;
  };

  const unsubSubscribed = rowBreakStore.onKeySubscribed((key) => {
    let removed = false;
    for (const rowEl of Array.from(mountedByRow.keys())) {
      if (
        rowEl.getAttribute('data-editor-node-key') === key &&
        removeForRow(rowEl)
      ) {
        removed = true;
      }
    }
    if (removed) syncParentObservers();
  });

  const clearAll = () => {
    for (const rowEl of Array.from(mountedByRow.keys())) {
      removeForRow(rowEl);
    }
    syncParentObservers();
  };

  return {
    clearAll,
    dispose: () => {
      unsubSubscribed();
      clearAll();
      parentObserver?.disconnect();
      observedParents.clear();
    },
    sync: (nextBreaks) => {
      let changed = false;
      const desired = new Map<HTMLTableRowElement, number>();

      if (nextBreaks.size > 0) {
        const rows = editable.querySelectorAll<HTMLTableRowElement>(
          'tr[data-editor-node-key]'
        );
        for (const rowEl of rows) {
          const key = rowEl.getAttribute('data-editor-node-key');
          if (!key) continue;
          const height = nextBreaks.get(key) ?? 0;
          if (height > 0.5 && !rowBreakStore.hasSubscribers(key)) {
            desired.set(rowEl, height);
          }
        }
      }

      syncing = true;
      try {
        for (const rowEl of Array.from(mountedByRow.keys())) {
          if (
            (!desired.has(rowEl) || !rowEl.isConnected) &&
            removeForRow(rowEl)
          ) {
            changed = true;
          }
        }

        const doc = editable.ownerDocument;
        for (const [rowEl, height] of desired) {
          const parent = rowEl.parentNode;
          if (!parent) continue;

          const anchor = resolveGapAnchor(rowEl);
          const existing = mountedByRow.get(rowEl);
          const heightPx = `${height}px`;

          if (existing) {
            if (Math.abs(existing.height - height) > 0.5) {
              existing.gapRow.style.height = heightPx;
              const cell = existing.gapRow
                .firstElementChild as HTMLElement | null;
              if (cell) cell.style.height = heightPx;
              existing.height = height;
              changed = true;
            }
            if (
              !existing.gapRow.isConnected ||
              existing.gapRow.parentNode !== parent ||
              existing.gapRow.nextElementSibling !== anchor
            ) {
              anchor.before(existing.gapRow);
              changed = true;
            }
          } else {
            const gapRow = doc.createElement('tr');
            const gapCell = doc.createElement('td');

            gapRow.setAttribute('aria-hidden', 'true');
            gapRow.setAttribute('contenteditable', 'false');
            gapRow.setAttribute('data-editor-page-gap-row', 'true');
            gapRow.setAttribute('data-editor-page-gap-native', 'true');
            gapRow.setAttribute('data-editor-root-chrome-ignore', 'true');
            gapRow.style.height = heightPx;
            gapRow.style.pointerEvents = 'none';
            gapCell.setAttribute('aria-hidden', 'true');
            gapCell.style.height = heightPx;
            gapCell.style.padding = '0';
            gapCell.style.border = '0';
            gapCell.style.background = 'transparent';
            gapCell.style.boxShadow = 'none';
            gapCell.style.pointerEvents = 'none';
            gapRow.append(gapCell);
            anchor.before(gapRow);
            mountedByRow.set(rowEl, { gapRow, height });
            changed = true;
          }

          if (rowEl.getAttribute('data-editor-page-break-start') !== 'true') {
            rowEl.setAttribute('data-editor-page-break-start', 'true');
            rowEl.setAttribute('data-editor-page-break-start-native', 'true');
          }
        }
      } finally {
        syncing = false;
      }

      syncParentObservers();
      return changed;
    },
  };
}

type StyleRoot = Document | ShadowRoot;

const BASE_SHEETS = new WeakMap<
  StyleRoot,
  { count: number; sheet: CSSStyleSheet }
>();

const BASE_PAGINATION_CSS = `@media screen {
  [data-editor-paged-id] {
    position: relative !important;
    box-sizing: border-box !important;
    width: var(--editor-page-width) !important;
    max-width: none !important;
    height: auto !important;
    min-height: var(--editor-paged-height, var(--editor-page-height)) !important;
    padding-top: var(--editor-page-margin-top) !important;
    padding-right: var(--editor-page-margin-right) !important;
    padding-bottom: var(--editor-page-margin-bottom) !important;
    padding-left: var(--editor-page-margin-left) !important;
    margin-inline: auto !important;
    background-color: transparent !important;
  }
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-gap-row="true"],
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-header-mirror="true"] {
    display: none !important;
  }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-placed-insertion="true"] {
    display: none !important;
  }
  [data-editor-page-header-mirror="true"] {
    user-select: none !important;
    -webkit-user-select: none !important;
  }
  [data-editor-page-header-mirror="true"] :is(th, td) {
    position: relative !important;
    top: auto !important;
  }
  [data-editor-paged-id][data-editor-paged-virtualized="true"] > [data-virtual-slot="true"] {
    position: relative !important;
    left: auto !important;
    right: auto !important;
    top: auto !important;
    transform: none !important;
  }
  [data-editor-paged-id][data-editor-paged-virtualized="true"] > [data-editor-viewport-boundary="true"] {
    display: none !important;
  }
}
@media print {
  [data-editor-pagination-shell="true"] {
    min-height: 0 !important;
    height: auto !important;
    overflow: visible !important;
  }
  [data-editor-paged-id] {
    width: auto !important;
    height: auto !important;
    min-height: 0 !important;
    padding: 0 !important;
  }
  [data-editor-page-surfaces="true"],
  [data-editor-page-breaks="true"],
  [data-editor-page-gap-row="true"],
  [data-editor-page-header-mirror="true"] {
    display: none !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] {
    display: block !important;
    left: 0 !important;
    width: 100% !important;
    height: auto !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] > :not([data-editor-page-footnotes]) {
    display: none !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-footnotes] {
    left: 0 !important;
    width: 100% !important;
    top: var(--editor-fn-print-top) !important;
    height: var(--editor-fn-print-height) !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-placed-insertion="true"] {
    display: none !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-gap]:not([data-editor-page-col]) {
    break-before: page !important;
    page-break-before: always !important;
  }
  [data-editor-paged-id] table[data-editor-repeat-header-rows] > thead {
    display: table-header-group !important;
  }
}`;

function getStyleSheetCtor(root: Node): typeof CSSStyleSheet | null {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const realmCtor = doc?.defaultView?.CSSStyleSheet;
  if (typeof realmCtor === 'function') return realmCtor;
  if (typeof CSSStyleSheet === 'function') return CSSStyleSheet;
  return null;
}

function supportsAdoptedStyleSheets(root: Node): root is StyleRoot {
  const SheetCtor = getStyleSheetCtor(root);
  if (!SheetCtor || typeof SheetCtor.prototype?.replaceSync !== 'function') {
    return false;
  }
  const candidate = root as Partial<StyleRoot>;
  return Array.isArray(candidate.adoptedStyleSheets);
}

function acquireBaseSheet(root: StyleRoot): () => void {
  let entry = BASE_SHEETS.get(root);
  if (!entry) {
    const SheetCtor = getStyleSheetCtor(root);
    if (!SheetCtor) return NOOP;
    const sheet = new SheetCtor();
    sheet.replaceSync(BASE_PAGINATION_CSS);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    entry = { count: 0, sheet };
    BASE_SHEETS.set(root, entry);
  }
  entry.count += 1;

  return () => {
    const current = BASE_SHEETS.get(root);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
        (s) => s !== current.sheet
      );
      BASE_SHEETS.delete(root);
    }
  };
}

type InstanceGapSheet = {
  detach: () => void;
  setRootMetrics: (
    pagedId: string,
    metrics: ResolvedPageMetrics,
    totalHeight: number
  ) => void;
  syncBreaks: (
    pagedId: string,
    breaks: ReadonlyMap<string, number>,
    resolveBlockEl: (key: string, index: number) => HTMLElement | undefined,
    indexByKey: ReadonlyMap<string, number>
  ) => void;
  updateBreakMargins: (
    pagedId: string,
    updates: ReadonlyArray<Readonly<{ key: string; marginTopPx: number }>>
  ) => void;
};

function formatRootVars(
  pagedId: string,
  metrics: ResolvedPageMetrics,
  totalHeight: number
): string {
  return (
    `[data-editor-paged-id="${pagedId}"] {` +
    ` --editor-page-width: ${metrics.pageWidth}px;` +
    ` --editor-page-height: ${metrics.pageHeight}px;` +
    ` --editor-paged-height: ${totalHeight}px;` +
    ` --editor-page-margin-top: ${metrics.margins.top}px;` +
    ` --editor-page-margin-right: ${metrics.margins.right}px;` +
    ` --editor-page-margin-bottom: ${metrics.margins.bottom}px;` +
    ` --editor-page-margin-left: ${metrics.margins.left}px;` +
    ` }`
  );
}

function createInstanceGapSheet(
  root: StyleRoot | null,
  fallbackDoc: Document | null
): InstanceGapSheet {
  const SheetCtor = root ? getStyleSheetCtor(root) : null;
  const sheet =
    root && SheetCtor && supportsAdoptedStyleSheets(root)
      ? new SheetCtor()
      : null;

  let fallbackStyleEl: HTMLStyleElement | null = null;
  if (root && sheet) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } else if (!sheet && fallbackDoc?.head) {
    fallbackStyleEl = fallbackDoc.createElement('style');
    fallbackStyleEl.setAttribute('data-editor-pagination-fallback', 'true');
    fallbackDoc.head.append(fallbackStyleEl);
  }

  const activeTokens = new Map<
    string,
    {
      el: HTMLElement;
      marginTop: number;
      rule: CSSStyleRule | null;
      token: string;
    }
  >();
  let rootMetricsRule: CSSStyleRule | null = null;
  let lastRootSpec: {
    metrics: ResolvedPageMetrics;
    pagedId: string;
    totalHeight: number;
  } | null = null;
  let tokenSeq = 0;

  const rebuildRules = (pagedId: string) => {
    const lines: string[] = [];
    if (lastRootSpec) {
      lines.push(
        formatRootVars(pagedId, lastRootSpec.metrics, lastRootSpec.totalHeight)
      );
    }
    for (const entry of activeTokens.values()) {
      lines.push(
        `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-gap="${entry.token}"] { margin-top: ${entry.marginTop}px !important; }`
      );
    }

    const screenBlock =
      lines.length > 0 ? `@media screen {\n${lines.join('\n')}\n}` : '';

    if (sheet) {
      sheet.replaceSync(screenBlock);
      const mediaRule = sheet.cssRules[0] as CSSMediaRule | undefined;
      let idx = 0;
      if (lastRootSpec) {
        rootMetricsRule =
          (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
        idx += 1;
      } else {
        rootMetricsRule = null;
      }
      for (const entry of activeTokens.values()) {
        entry.rule =
          (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
        idx += 1;
      }
    } else if (fallbackStyleEl) {
      fallbackStyleEl.textContent = `${BASE_PAGINATION_CSS}\n${screenBlock}`;
    }
  };

  return {
    detach: () => {
      for (const entry of activeTokens.values()) {
        entry.el.removeAttribute('data-editor-page-gap');
      }
      activeTokens.clear();
      rootMetricsRule = null;
      lastRootSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
      if (fallbackStyleEl) {
        fallbackStyleEl.remove();
        fallbackStyleEl = null;
      }
    },
    setRootMetrics: (pagedId, metrics, totalHeight) => {
      const sameSpec =
        lastRootSpec !== null &&
        lastRootSpec.pagedId === pagedId &&
        lastRootSpec.totalHeight === totalHeight &&
        lastRootSpec.metrics === metrics;
      if (sameSpec && (rootMetricsRule || fallbackStyleEl)) return;

      lastRootSpec = { metrics, pagedId, totalHeight };
      if (rootMetricsRule) {
        rootMetricsRule.style.setProperty(
          '--editor-page-width',
          `${metrics.pageWidth}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-height',
          `${metrics.pageHeight}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-paged-height',
          `${totalHeight}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-top',
          `${metrics.margins.top}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-right',
          `${metrics.margins.right}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-bottom',
          `${metrics.margins.bottom}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-left',
          `${metrics.margins.left}px`
        );
      } else {
        rebuildRules(pagedId);
      }
    },
    syncBreaks: (pagedId, breaks, resolveBlockEl, indexByKey) => {
      let structuralChange = false;

      for (const [key, entry] of Array.from(activeTokens)) {
        const targetIdx = indexByKey.get(key);
        const targetEl =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;
        if (!breaks.has(key) || !targetEl || targetEl !== entry.el) {
          entry.el.removeAttribute('data-editor-page-gap');
          activeTokens.delete(key);
          structuralChange = true;
        }
      }

      const pendingRuleUpdates: Array<{
        marginTop: number;
        rule: CSSStyleRule;
      }> = [];

      for (const [key, marginTop] of breaks) {
        const targetIdx = indexByKey.get(key);
        const el =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;
        if (!el) continue;

        const existing = activeTokens.get(key);
        if (existing) {
          if (Math.abs(existing.marginTop - marginTop) > 0.25) {
            existing.marginTop = marginTop;
            if (existing.rule) {
              pendingRuleUpdates.push({ marginTop, rule: existing.rule });
            } else {
              structuralChange = true;
            }
          }
        } else {
          tokenSeq += 1;
          const token = `g${tokenSeq}`;
          el.setAttribute('data-editor-page-gap', token);
          activeTokens.set(key, { el, marginTop, rule: null, token });
          structuralChange = true;
        }
      }

      if (structuralChange || pendingRuleUpdates.length > 1) {
        rebuildRules(pagedId);
      } else if (pendingRuleUpdates.length === 1) {
        const single = pendingRuleUpdates[0];
        single?.rule.style.setProperty(
          'margin-top',
          `${single.marginTop}px`,
          'important'
        );
      }
    },
    updateBreakMargins: (pagedId, updates) => {
      if (updates.length === 0) return;
      if (updates.length > 1) {
        let changed = false;
        for (const { key, marginTopPx } of updates) {
          const entry = activeTokens.get(key);
          if (!entry) continue;
          entry.marginTop = marginTopPx;
          changed = true;
        }
        if (changed) {
          rebuildRules(pagedId);
        }
        return;
      }

      const first = updates[0];
      if (!first) return;
      const entry = activeTokens.get(first.key);
      if (!entry) return;
      entry.marginTop = first.marginTopPx;
      if (entry.rule) {
        entry.rule.style.setProperty(
          'margin-top',
          `${first.marginTopPx}px`,
          'important'
        );
      } else {
        rebuildRules(pagedId);
      }
    },
  };
}

function resolveZoomFromRect(
  editable: HTMLElement,
  editableRect: DOMRect
): number {
  const offsetW = editable.offsetWidth;
  if (offsetW <= 0) return 1;
  const ratio = editableRect.width / offsetW;
  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
}

function resolveZoom(editable: HTMLElement): number {
  if (editable.offsetWidth <= 0) return 1;
  return resolveZoomFromRect(editable, editable.getBoundingClientRect());
}

function getDirectBlockKey(el: HTMLElement, index: number): string {
  const direct =
    el.getAttribute('data-editor-node-key') ??
    el.getAttribute('data-widget-key');
  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key], :scope [data-widget-key]'
  );
  return (
    nested?.getAttribute('data-editor-node-key') ??
    nested?.getAttribute('data-widget-key') ??
    `idx:${index}`
  );
}

type BlockFlowHints = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakBefore?: boolean;
}>;

function blockFlowFlags(hints: BlockFlowHints): number {
  return (
    (hints.pageBreakBefore ? 1 : 0) |
    (hints.keepWithNext ? 2 : 0) |
    (hints.keepLinesTogether ? 4 : 0)
  );
}

function flowHintsFromFlags(flags: number): BlockFlowHints {
  return {
    ...(flags & 1 ? { pageBreakBefore: true } : {}),
    ...(flags & 2 ? { keepWithNext: true } : {}),
    ...(flags & 4 ? { keepLinesTogether: true } : {}),
  };
}

function readBlockFlowHints(el: HTMLElement): BlockFlowHints {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const hasAttr = (name: string) =>
    el.getAttribute(name) === 'true' ||
    (target !== el && target.getAttribute(name) === 'true');
  const pageBreakBefore = hasAttr('data-editor-page-break-before');
  const keepWithNext = hasAttr('data-editor-keep-with-next');
  const keepLinesTogether = hasAttr('data-editor-keep-lines-together');
  return {
    ...(keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(keepWithNext ? { keepWithNext: true } : {}),
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
}

function isVirtualSpacerElement(el: Element): boolean {
  return (
    el.hasAttribute('data-editor-viewport-spacer') ||
    el.hasAttribute('data-virtual-spacer')
  );
}

function collectDirectBlocks(editable: HTMLElement): Readonly<{
  blockByKey: Map<string, HTMLElement>;
  elements: HTMLElement[];
  keys: string[];
}> {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();

  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(child)
    ) {
      continue;
    }
    const key = getDirectBlockKey(child, elements.length);
    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }

  return { blockByKey, elements, keys };
}

function findOwnedTable(blockEl: HTMLElement): HTMLTableElement | null {
  const table =
    typeof HTMLTableElement !== 'undefined' &&
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');
  if (!table) return null;

  const closestEditor = table.closest('[data-editor]');
  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }

  const blockKey =
    blockEl.getAttribute('data-editor-node-key') ??
    blockEl.getAttribute('data-widget-key');
  const blockNodeType = blockEl.getAttribute('data-node-type');
  const blockIsTableHost =
    blockNodeType === 'table' ||
    (blockNodeType === null &&
      (blockEl.getAttribute('data-editor-widget') === 'element' ||
        blockEl.hasAttribute('data-editor-widget-host')));

  let cur: HTMLElement | null = table;
  let seenTableElement = false;
  while (cur && cur !== blockEl) {
    if (
      cur.hasAttribute('data-editor-widget-host') ||
      cur.hasAttribute('data-widget-portal') ||
      cur.hasAttribute('data-widget-content')
    ) {
      cur = cur.parentElement;
      continue;
    }
    const isElementNode =
      cur.getAttribute('data-editor-node') === 'element' ||
      cur.getAttribute('data-editor-widget') === 'element';
    if (isElementNode) {
      const curKey =
        cur.getAttribute('data-editor-node-key') ??
        cur.getAttribute('data-widget-key');
      if (blockKey && curKey && curKey === blockKey) {
        cur = cur.parentElement;
        continue;
      }
      if (
        blockIsTableHost &&
        cur.getAttribute('data-node-type') === 'table' &&
        !seenTableElement
      ) {
        seenTableElement = true;
        cur = cur.parentElement;
        continue;
      }
      if (seenTableElement) return null;
      seenTableElement = true;
    }
    cur = cur.parentElement;
  }

  if (
    seenTableElement &&
    !blockIsTableHost &&
    blockEl.getAttribute('data-editor-node') === 'element'
  ) {
    return null;
  }
  return table;
}

function readBreakMarginSignature(
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): string {
  return `${el.style.marginTop}|${el.className}|${el.tagName}|${prevEl?.style.marginBottom ?? ''}|${prevEl?.className ?? ''}|${prevEl?.tagName ?? ''}`;
}

function clearEditablePaginationAttrs(editable: HTMLElement): void {
  editable.removeAttribute('data-editor-paged');
  editable.removeAttribute('data-editor-paged-id');
  editable.removeAttribute('data-editor-pagination-measuring');
  for (const child of Array.from(editable.children)) {
    if (child instanceof HTMLElement) {
      if (child.getAttribute('data-editor-paged-spacer') === 'true') {
        child.remove();
        continue;
      }
      child.removeAttribute('data-editor-page-gap');
      child.removeAttribute('data-editor-page-col');
    }
  }
  const placed = editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-placed-insertion="true"]'
  );
  for (const el of placed) {
    el.removeAttribute('data-editor-page-placed-insertion');
  }
}

type BlockMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;

type PendingPagedScrollTo = {
  align: 'auto' | 'center' | 'end' | 'start';
  attemptsRemaining: number;
  index: number;
  key: string;
  scrollMarginTop: number;
};

function sameVirtualizedChildConfig(
  a: VirtualizedPaginationChildConfig | null,
  b: VirtualizedPaginationChildConfig | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.estimatedBlockSize !== b.estimatedBlockSize ||
    a.overscan !== b.overscan ||
    a.printing !== b.printing ||
    a.rootElement !== b.rootElement ||
    a.scrollElement !== b.scrollElement ||
    a.retainedIndexes.length !== b.retainedIndexes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.retainedIndexes.length; i += 1) {
    if (a.retainedIndexes[i] !== b.retainedIndexes[i]) return false;
  }
  return true;
}

function computeMissingIndexRanges(
  mountedIndexSet: ReadonlySet<number>,
  count: number
): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  let rangeStart = -1;
  for (let i = 0; i < count; i += 1) {
    if (mountedIndexSet.has(i)) {
      if (rangeStart >= 0) {
        ranges.push([rangeStart, i - 1]);
        rangeStart = -1;
      }
    } else if (rangeStart < 0) {
      rangeStart = i;
    }
  }
  if (rangeStart >= 0) {
    ranges.push([rangeStart, count - 1]);
  }
  return ranges;
}

function computePagedSpacerHeight(
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  startIndex: number,
  endIndex: number
): number {
  const count = state.keys.length;
  const prevBlockKey = startIndex > 0 ? state.keys[startIndex - 1] : undefined;
  const nextBlockKey =
    endIndex + 1 < count ? state.keys[endIndex + 1] : undefined;
  const prevMarginBottom = prevBlockKey
    ? (blockMargins.get(prevBlockKey)?.marginBottom ?? 0)
    : 0;
  const nextMarginTop = nextBlockKey
    ? (blockMargins.get(nextBlockKey)?.marginTop ?? 0)
    : 0;
  const rangeStartTop =
    startIndex === 0
      ? metrics.margins.top
      : (state.blockTops[startIndex - 1] ?? 0) +
        (state.heights[startIndex - 1] ?? 0) +
        prevMarginBottom;
  const rangeEndTop =
    endIndex + 1 < count
      ? (state.blockTops[endIndex + 1] ?? 0) - nextMarginTop
      : totalPagesHeight(state.pages, metrics) - metrics.margins.bottom;
  return Math.max(0, rangeEndTop - rangeStartTop);
}

function syncPagedViewportSpacers(
  editable: HTMLElement,
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  mountedByIndex: ReadonlyMap<number, HTMLElement>,
  mountedIndexSet: ReadonlySet<number>,
  totalCount: number
): void {
  const doc = editable.ownerDocument;
  const existingById = new Map<string, HTMLElement>();
  for (const child of Array.from(editable.children)) {
    if (
      child instanceof HTMLElement &&
      child.getAttribute('data-editor-paged-spacer') === 'true'
    ) {
      const id = child.getAttribute('data-editor-dom-coverage-boundary') ?? '';
      if (id && !existingById.has(id)) {
        existingById.set(id, child);
      } else {
        child.remove();
      }
    }
  }

  const missingRanges = computeMissingIndexRanges(mountedIndexSet, totalCount);
  const kept = new Set<HTMLElement>();

  for (const [startIndex, endIndex] of missingRanges) {
    const boundaryId = `paged-gap:${startIndex}-${endIndex}`;
    const height = computePagedSpacerHeight(
      state,
      metrics,
      blockMargins,
      startIndex,
      endIndex
    );
    let spacer = existingById.get(boundaryId);
    if (!spacer) {
      spacer = doc.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      spacer.setAttribute('contenteditable', 'false');
      spacer.setAttribute('data-editor-dom-coverage-boundary', boundaryId);
      spacer.setAttribute('data-editor-paged-spacer', 'true');
      spacer.setAttribute('data-editor-root-chrome-ignore', 'true');
      spacer.setAttribute('data-editor-viewport-spacer', 'true');
      spacer.style.pointerEvents = 'none';
      spacer.style.margin = '0';
      spacer.style.padding = '0';
      spacer.style.border = '0';
      spacer.style.width = '100%';
    }
    const heightPx = `${Math.max(0, Math.round(height * 100) / 100)}px`;
    if (spacer.style.height !== heightPx) {
      spacer.style.height = heightPx;
    }

    const nextBlockEl =
      endIndex + 1 < totalCount ? mountedByIndex.get(endIndex + 1) : undefined;
    if (nextBlockEl && nextBlockEl.parentNode === editable) {
      if (
        spacer.parentNode !== editable ||
        spacer.nextSibling !== nextBlockEl
      ) {
        nextBlockEl.before(spacer);
      }
    } else if (spacer.parentNode !== editable || spacer.nextSibling !== null) {
      editable.appendChild(spacer);
    }
    kept.add(spacer);
  }

  for (const spacer of existingById.values()) {
    if (!kept.has(spacer)) {
      spacer.remove();
    }
  }
}

function findPaginationScrollContainer(el: HTMLElement): HTMLElement | null {
  const win = el.ownerDocument.defaultView;
  if (!win) return null;
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== el.ownerDocument.documentElement) {
    if (!cur.hasAttribute('data-editor-pagination-shell')) {
      const style = win.getComputedStyle(cur);
      const oy = style.overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

type ScrollWindowMetrics = Readonly<{
  scrollTop: number;
  viewportHeight: number;
}>;

function readPaginationScrollMetrics(
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollWindowMetrics {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const editableRect = editable.getBoundingClientRect();
  const zoom = resolveZoomFromRect(editable, editableRect);

  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const relativeTop = Math.max(
      0,
      (scrollerRect.top - editableRect.top) / zoom
    );
    const scrollerZoom = resolveZoomFromRect(scroller, scrollerRect);
    const rawViewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight * scrollerZoom
        : scrollerRect.height > 0
          ? scrollerRect.height
          : win?.innerHeight || 900;
    return {
      scrollTop: relativeTop,
      viewportHeight: rawViewportHeight / zoom,
    };
  }

  const relativeTop = Math.max(0, -editableRect.top / zoom);
  const viewportHeight =
    (win?.innerHeight || doc.documentElement.clientHeight || 900) / zoom;
  return { scrollTop: relativeTop, viewportHeight };
}

function findPageRangeInBounds(
  pages: readonly PageLayoutPage[],
  startY: number,
  endY: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };

  const clampedStart = Math.max(0, startY);
  const clampedEnd = Math.max(clampedStart, endY);

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];
    if (page && page.top + page.height < clampedStart) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  lo = firstVisible;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const page = pages[mid];
    if (page && page.top <= clampedEnd) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, firstVisible - overscan),
  };
}

function findVisiblePageRange(
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }
  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);
  return findPageRangeInBounds(pages, startY, endY, overscan);
}

const MAX_REPEATED_HEADER_CONTENT_SHARE = 0.5;

type MeasuredTableMeta = Readonly<{
  firstGroupHeight: number;
  firstRowOffset: number;
  groupStartRow: readonly number[];
  naturalHeight: number;
  pinnedHeaderRowCount: number;
  pinnedOpeningHeight: number;
  rowElements: readonly HTMLTableRowElement[];
  rowHeights: readonly number[];
  rowIndexByKey: ReadonlyMap<string, number>;
  rowKeys: ReadonlyArray<string | null>;
  table: HTMLTableElement;
  trailingPadding: number;
}>;

function countLeadingThRows(rows: readonly HTMLTableRowElement[]): number {
  let count = 0;
  for (const row of rows) {
    const contentCells = Array.from(row.cells).filter(
      (cell) =>
        cell.getAttribute('data-editor-node') === 'element' &&
        !cell.hasAttribute('data-table-control-col')
    );
    if (
      contentCells.length === 0 ||
      contentCells.some((cell) => cell.tagName !== 'TH')
    ) {
      break;
    }
    count += 1;
  }
  return count;
}

function readTablePinnedHeaderRowCount(
  table: HTMLTableElement,
  contentRows: readonly HTMLTableRowElement[],
  theadContentRowCount: number
): number {
  const raw = table.getAttribute('data-editor-repeat-header-rows');
  if (raw === 'false' || raw === '0') return 0;
  if (raw === 'true' || raw === '') {
    return theadContentRowCount > 0
      ? theadContentRowCount
      : countLeadingThRows(contentRows);
  }
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 0
      ? Math.min(parsed, contentRows.length)
      : 0;
  }
  return theadContentRowCount;
}

function resolveEffectivePinnedHeaderRows(
  rowHeights: readonly number[],
  groupStartRow: readonly number[],
  pinnedHeaderRowCount: number,
  contentHeight: number
): Readonly<{
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}> {
  const rowCount = rowHeights.length;
  if (pinnedHeaderRowCount <= 0 || rowCount <= 1 || contentHeight <= 0) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  let candidate = Math.min(Math.floor(pinnedHeaderRowCount), rowCount - 1);
  if (
    candidate < rowCount &&
    (groupStartRow[candidate] ?? candidate) < candidate
  ) {
    candidate = groupStartRow[candidate] ?? 0;
  }
  if (candidate <= 0) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  let headerHeight = 0;
  for (let r = 0; r < candidate; r += 1) {
    headerHeight += Math.max(0, rowHeights[r] ?? 0);
  }
  if (
    headerHeight <= 0 ||
    headerHeight > contentHeight * MAX_REPEATED_HEADER_CONTENT_SHARE + EPSILON
  ) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  return {
    effectivePinnedHeaderRows: candidate,
    repeatedHeaderHeight: headerHeight,
  };
}

function computeTableRowSpanGroups(
  rows: ReadonlyArray<ReadonlyArray<Readonly<{ rowSpan: number }>>>
): number[] {
  const rowCount = rows.length;
  const maxEnd = new Array<number>(rowCount);
  for (let r = 0; r < rowCount; r += 1) {
    let end = r;
    const cells = rows[r];
    if (cells) {
      for (const cell of cells) {
        const span = cell?.rowSpan ?? 1;
        if (span > 1) {
          const spanEnd = Math.min(rowCount - 1, r + span - 1);
          if (spanEnd > end) end = spanEnd;
        }
      }
    }
    maxEnd[r] = end;
  }

  const groupStart = new Array<number>(rowCount);
  let currentStart = 0;
  let currentEnd = -1;
  for (let r = 0; r < rowCount; r += 1) {
    if (r > currentEnd) {
      currentStart = r;
      currentEnd = maxEnd[r];
    } else if (maxEnd[r] > currentEnd) {
      currentEnd = maxEnd[r];
    }
    groupStart[r] = currentStart;
  }
  return groupStart;
}

function measureTableMeta(
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null {
  const table = findOwnedTable(blockEl);
  if (!table) return null;

  const rowContainers: HTMLTableSectionElement[] = [];
  if (table.tHead) rowContainers.push(table.tHead);
  for (const tbody of table.tBodies) {
    rowContainers.push(tbody);
  }
  if (rowContainers.length === 0) return null;

  const contentRows: HTMLTableRowElement[] = [];
  let theadContentRowCount = 0;
  let mountedSpacerHeight = 0;
  let mountedMirrorHeight = 0;

  for (const section of rowContainers) {
    const isThead = section === table.tHead;
    for (const node of section.children) {
      if (
        typeof HTMLTableRowElement === 'undefined' ||
        !(node instanceof HTMLTableRowElement)
      ) {
        continue;
      }
      if (isPageGapRow(node)) {
        mountedSpacerHeight += node.getBoundingClientRect().height / zoom;
        continue;
      }
      if (isHeaderMirrorRow(node)) {
        mountedMirrorHeight += node.getBoundingClientRect().height / zoom;
        continue;
      }
      if (
        node.getAttribute('data-editor-node') === 'element' &&
        !node.hasAttribute('data-editor-root-chrome-ignore') &&
        !isVirtualSpacerElement(node)
      ) {
        contentRows.push(node);
        if (isThead) theadContentRowCount += 1;
      }
    }
  }

  if (contentRows.length <= 1) return null;

  const rowSpans = contentRows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.getAttribute('data-editor-node') === 'element')
      .map((cell) => ({ rowSpan: cell.rowSpan }))
  );
  const groupStartRow = computeTableRowSpanGroups(rowSpans);
  const rowRects = contentRows.map((tr) => tr.getBoundingClientRect());
  const firstRect = rowRects[0];
  if (!firstRect) return null;

  const rowHeights = rowRects.map((rect) => rect.height / zoom);
  let firstGroupHeight = 0;
  for (let r = 0; r < rowHeights.length; r += 1) {
    if (groupStartRow[r] === 0) {
      firstGroupHeight += rowHeights[r] ?? 0;
    } else {
      break;
    }
  }

  const pinnedHeaderRowCount = readTablePinnedHeaderRowCount(
    table,
    contentRows,
    theadContentRowCount
  );
  let pinnedOpeningHeight = firstGroupHeight;
  if (
    pinnedHeaderRowCount > 0 &&
    pinnedHeaderRowCount < rowHeights.length &&
    (groupStartRow[pinnedHeaderRowCount] ?? pinnedHeaderRowCount) ===
      pinnedHeaderRowCount
  ) {
    let combined = 0;
    for (let r = 0; r < pinnedHeaderRowCount; r += 1) {
      combined += rowHeights[r] ?? 0;
    }
    for (let r = pinnedHeaderRowCount; r < rowHeights.length; r += 1) {
      if (groupStartRow[r] === pinnedHeaderRowCount) {
        combined += rowHeights[r] ?? 0;
      } else {
        break;
      }
    }
    pinnedOpeningHeight = Math.max(firstGroupHeight, combined);
  }

  const tableRect = table.getBoundingClientRect();
  const rowKeys = contentRows.map((tr) =>
    tr.getAttribute('data-editor-node-key')
  );
  const rowIndexByKey = new Map<string, number>();
  for (let r = 0; r < rowKeys.length; r += 1) {
    const k = rowKeys[r];
    if (k !== null && k !== undefined) rowIndexByKey.set(k, r);
  }

  return {
    firstGroupHeight,
    firstRowOffset: Math.max(0, (firstRect.top - blockRect.top) / zoom),
    groupStartRow,
    naturalHeight: Math.max(
      0,
      blockRect.height / zoom - mountedSpacerHeight - mountedMirrorHeight
    ),
    pinnedHeaderRowCount,
    pinnedOpeningHeight,
    rowElements: contentRows,
    rowHeights,
    rowIndexByKey,
    rowKeys,
    table,
    trailingPadding: Math.max(0, (blockRect.bottom - tableRect.bottom) / zoom),
  };
}

function computeTableRowBreaks(
  input: Readonly<{
    basePageIndex: number;
    basePageTop: number;
    blockTop: number;
    firstRowOffset: number;
    getPageBodyBottom?: (pageIndex: number) => number;
    groupStartRow: readonly number[];
    pinnedHeaderRowCount?: number;
    rowHeights: readonly number[];
    rowKeys: ReadonlyArray<string | null>;
  }>,
  metrics: ResolvedPageMetrics
): Readonly<{
  addedHeight: number;
  breaks: Map<
    string,
    Readonly<{ gapHeight: number; repeatHeaderCount: number }>
  >;
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}> {
  const {
    basePageIndex,
    basePageTop,
    blockTop,
    firstRowOffset,
    getPageBodyBottom,
    groupStartRow,
    pinnedHeaderRowCount = 0,
    rowHeights,
    rowKeys,
  } = input;
  const breaks = new Map<
    string,
    Readonly<{ gapHeight: number; repeatHeaderCount: number }>
  >();
  const { effectivePinnedHeaderRows, repeatedHeaderHeight } =
    resolveEffectivePinnedHeaderRows(
      rowHeights,
      groupStartRow,
      pinnedHeaderRowCount,
      metrics.contentHeight
    );
  const firstRowTop = blockTop + firstRowOffset;

  const tablePageStart = (p: number) =>
    basePageTop +
    (p - basePageIndex) * metrics.pageStride +
    metrics.margins.top;
  const tablePageEnd = (p: number) =>
    getPageBodyBottom
      ? getPageBodyBottom(p)
      : tablePageStart(p) + metrics.contentHeight;

  let pageIndex =
    basePageIndex +
    Math.max(
      0,
      Math.floor(Math.max(0, firstRowTop - basePageTop) / metrics.pageStride)
    );
  let cursorY = firstRowTop;
  let addedHeight = 0;
  let pageHasRepeatedHeader = false;
  const rowStartY = new Array<number>(rowHeights.length);

  const chooseRepeatHeaderCount = (
    breakRowIdx: number,
    targetTop: number,
    spanHeight: number,
    targetPageIndex: number
  ): number => {
    if (
      effectivePinnedHeaderRows <= 0 ||
      breakRowIdx < effectivePinnedHeaderRows
    ) {
      return 0;
    }
    const pageEnd = tablePageEnd(targetPageIndex);
    const availablePageBody = Math.max(0, pageEnd - targetTop);
    if (
      getPageBodyBottom !== undefined &&
      availablePageBody < metrics.contentHeight - EPSILON &&
      (repeatedHeaderHeight >
        availablePageBody * MAX_REPEATED_HEADER_CONTENT_SHARE + EPSILON ||
        (targetTop + repeatedHeaderHeight + spanHeight > pageEnd + EPSILON &&
          targetTop + spanHeight <= pageEnd + EPSILON))
    ) {
      return 0;
    }
    return effectivePinnedHeaderRows;
  };

  const advanceCursorPages = () => {
    while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
      const prevEnd = tablePageEnd(pageIndex);
      pageIndex += 1;
      pageHasRepeatedHeader = false;
      if (tablePageEnd(pageIndex) <= prevEnd + EPSILON) break;
    }
  };

  for (let r = 0; r < rowHeights.length; r += 1) {
    rowStartY[r] = cursorY;
    const rowH = Math.max(0, rowHeights[r] ?? 0);
    const startOfPage = tablePageStart(pageIndex);
    const limit = tablePageEnd(pageIndex);
    const pageBodyOrigin =
      startOfPage + (pageHasRepeatedHeader ? repeatedHeaderHeight : 0);

    if (
      r > 0 &&
      cursorY < startOfPage - EPSILON &&
      (groupStartRow[r] ?? r) === r
    ) {
      const breakKey = rowKeys[r];
      const gapHeight = Math.max(0, Math.round(startOfPage - cursorY));
      if (breakKey && gapHeight > 0 && !breaks.has(breakKey)) {
        const repeatHeaderCount = chooseRepeatHeaderCount(
          r,
          startOfPage,
          rowH,
          pageIndex
        );
        const headerReserve = repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
        breaks.set(breakKey, { gapHeight, repeatHeaderCount });
        addedHeight += gapHeight + headerReserve;
        rowStartY[r] = startOfPage + headerReserve;
        cursorY = startOfPage + headerReserve + rowH;
        pageHasRepeatedHeader = repeatHeaderCount > 0;
        advanceCursorPages();
        continue;
      }
    }

    if (r > 0 && cursorY + rowH > limit + EPSILON) {
      const breakRowIdx = groupStartRow[r] ?? r;
      const breakRowNaturalTop =
        breakRowIdx === r ? cursorY : (rowStartY[breakRowIdx] ?? cursorY);
      if (breakRowIdx > 0 && breakRowNaturalTop > pageBodyOrigin + EPSILON) {
        const breakKey = rowKeys[breakRowIdx];
        if (breakKey && !breaks.has(breakKey)) {
          pageIndex += 1;
          const targetTop = tablePageStart(pageIndex);
          const gapHeight = Math.max(
            0,
            Math.round(targetTop - breakRowNaturalTop)
          );
          if (gapHeight > 0) {
            let spanHeight = 0;
            for (let k = breakRowIdx; k <= r; k += 1) {
              spanHeight += Math.max(0, rowHeights[k] ?? 0);
            }
            const repeatHeaderCount = chooseRepeatHeaderCount(
              breakRowIdx,
              targetTop,
              spanHeight,
              pageIndex
            );
            const headerReserve =
              repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
            breaks.set(breakKey, { gapHeight, repeatHeaderCount });
            addedHeight += gapHeight + headerReserve;
            let offset = 0;
            for (let k = breakRowIdx; k <= r; k += 1) {
              rowStartY[k] = targetTop + headerReserve + offset;
              offset += Math.max(0, rowHeights[k] ?? 0);
            }
            cursorY = targetTop + headerReserve + spanHeight;
            pageHasRepeatedHeader = repeatHeaderCount > 0;
            advanceCursorPages();
            continue;
          }
        }
      }
    }

    cursorY += rowH;
    advanceCursorPages();
  }

  return {
    addedHeight,
    breaks,
    effectivePinnedHeaderRows,
    repeatedHeaderHeight,
  };
}

type FlowBlockFootnote = Readonly<{
  height: number;
  id: string;
}>;

type FlowBlockItem = BlockFlowHints & {
  collapsedMarginTop: number;
  footnotes?: readonly FlowBlockFootnote[];
  height: number;
  key: string;
  splittable?: boolean;
  trailingPadding?: number;
};

type PageBreakEntry = Readonly<{
  appliedMarginTop: number;
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
}>;

type PageSliceState = {
  blockEndPages: number[];
  blockPages: number[];
  blockTops: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  flowFlags: number[];
  heights: number[];
  keys: string[];
  pages: PageLayoutPage[];
  placedInsertionPages: Map<string, number>;
  trailingPaddings: number[];
};

type NormalizedFootnoteBudget = Readonly<{
  footnoteGapPx: number;
  footnoteSeparatorHeightPx: number;
  maxFootnoteRatio: number;
  minBodyHeightPx: number;
}>;

const DEFAULT_FOOTNOTE_BUDGET: NormalizedFootnoteBudget = Object.freeze({
  footnoteGapPx: 4,
  footnoteSeparatorHeightPx: 12,
  maxFootnoteRatio: 0.65,
  minBodyHeightPx: 72,
});

function normalizeFootnoteBudget(
  budget?: PageInsertionBudget
): NormalizedFootnoteBudget {
  if (!budget) return DEFAULT_FOOTNOTE_BUDGET;
  const raw = budget as Readonly<{
    footnoteGapPx?: number;
    footnoteSeparatorHeightPx?: number;
    maxFootnoteRatio?: number;
    minBodyHeightPx?: number;
  }>;
  const clamp = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : fallback;
  return Object.freeze({
    footnoteGapPx: clamp(
      raw.footnoteGapPx,
      DEFAULT_FOOTNOTE_BUDGET.footnoteGapPx,
      0,
      200
    ),
    footnoteSeparatorHeightPx: clamp(
      raw.footnoteSeparatorHeightPx,
      DEFAULT_FOOTNOTE_BUDGET.footnoteSeparatorHeightPx,
      0,
      200
    ),
    maxFootnoteRatio: clamp(
      raw.maxFootnoteRatio,
      DEFAULT_FOOTNOTE_BUDGET.maxFootnoteRatio,
      0.1,
      0.95
    ),
    minBodyHeightPx: clamp(
      raw.minBodyHeightPx,
      DEFAULT_FOOTNOTE_BUDGET.minBodyHeightPx,
      16,
      1000
    ),
  });
}

type MutablePageInsertions = {
  footnoteHeight: number;
  footnotes: PagePlacedFootnote[];
  pageHasBody: boolean;
};

type PendingFootnoteDeferral = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

function createEmptyPageInsertions(): MutablePageInsertions {
  return {
    footnoteHeight: 0,
    footnotes: [],
    pageHasBody: false,
  };
}

function remainingFootnoteBudget(
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedFootnoteBudget
): number {
  const contentHeight = page.contentRect.height;
  const minBody = Math.min(
    budget.minBodyHeightPx,
    Math.max(1, Math.floor(contentHeight * 0.25))
  );
  const maxFn = Math.min(
    Math.floor(contentHeight * budget.maxFootnoteRatio),
    Math.max(0, contentHeight - minBody)
  );
  return Math.max(0, maxFn - ins.footnoteHeight);
}

function incrementalFootnoteCost(
  existingCount: number,
  addedHeights: readonly number[],
  budget: NormalizedFootnoteBudget
): number {
  let cost = 0;
  let count = existingCount;
  for (const rawHeight of addedHeights) {
    const h = Math.max(0, rawHeight ?? 0);
    cost +=
      count === 0
        ? budget.footnoteSeparatorHeightPx + h
        : budget.footnoteGapPx + h;
    count += 1;
  }
  return cost;
}

function addPlacedFootnote(
  ins: MutablePageInsertions,
  placed: PagePlacedFootnote,
  budget: NormalizedFootnoteBudget
): void {
  const cost =
    ins.footnotes.length === 0
      ? budget.footnoteSeparatorHeightPx + placed.height
      : budget.footnoteGapPx + placed.height;
  ins.footnotes.push(placed);
  ins.footnoteHeight += cost;
}

function expandTransitiveFootnotes(
  directFootnotes: readonly FlowBlockFootnote[] | undefined,
  definitionCitations: ReadonlyMap<string, readonly FlowBlockFootnote[]>,
  alreadyReserved: ReadonlySet<string>,
  originBlockKey: string
): Array<Readonly<{ fn: FlowBlockFootnote; originBlockKey: string }>> {
  if (!directFootnotes || directFootnotes.length === 0) return [];
  const result: Array<
    Readonly<{ fn: FlowBlockFootnote; originBlockKey: string }>
  > = [];
  const seen = new Set<string>(alreadyReserved);
  const queue: FlowBlockFootnote[] = [];

  for (const fn of directFootnotes) {
    if (!fn || seen.has(fn.id)) continue;
    seen.add(fn.id);
    result.push({ fn, originBlockKey });
    queue.push(fn);
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    const nested = definitionCitations.get(current.id);
    if (!nested) continue;
    for (const child of nested) {
      if (!child || seen.has(child.id) || child.id === originBlockKey) continue;
      seen.add(child.id);
      result.push({ fn: child, originBlockKey });
      queue.push(child);
    }
  }
  return result;
}

function finalizePageInsertions(
  page: PageLayoutPage,
  ins: MutablePageInsertions
): PageLayoutPage {
  if (ins.footnotes.length === 0) return page;
  const contentTop = page.contentRect.top;
  const contentHeight = page.contentRect.height;
  const contentBottom = contentTop + contentHeight;
  const clampedFootnoteHeight = Math.min(contentHeight, ins.footnoteHeight);
  const footnoteTop = Math.max(
    contentTop,
    contentBottom - clampedFootnoteHeight
  );
  const bodyRect: PageRect = Object.freeze({
    height: Math.max(0, footnoteTop - contentTop),
    left: page.contentRect.left,
    top: contentTop,
    width: page.contentRect.width,
  });
  const footnoteRect: PageRect = Object.freeze({
    height: clampedFootnoteHeight,
    left: page.contentRect.left,
    top: footnoteTop,
    width: page.contentRect.width,
  });
  return Object.freeze({
    ...page,
    bodyRect,
    footnoteRect,
    footnotes: Object.freeze(ins.footnotes.slice()),
  });
}

function measureFootnoteDefinitionHeights(
  editable: HTMLElement,
  footnoteDefinitionKeys: ReadonlySet<string> | undefined,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number,
  defHeights: Map<string, number>
): void {
  if (!footnoteDefinitionKeys || footnoteDefinitionKeys.size === 0) return;
  const hadMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );
  let toggledMeasuring = false;
  try {
    for (const defKey of footnoteDefinitionKeys) {
      const defEl = blockByKey.get(defKey);
      if (!defEl) continue;
      if (
        !hadMeasuring &&
        !toggledMeasuring &&
        defEl.getAttribute('data-editor-page-placed-insertion') === 'true'
      ) {
        editable.setAttribute('data-editor-pagination-measuring', 'true');
        toggledMeasuring = true;
      }
      const h = defEl.getBoundingClientRect().height / zoom;
      if (h > 0) {
        defHeights.set(defKey, h);
      }
    }
  } finally {
    if (toggledMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }
}

function syncPlacedInsertionAttrs(
  hidePlacedInsertions: boolean,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  placedInsertions: ReadonlyMap<string, number> | undefined
): void {
  for (const [elKey, el] of blockByKey) {
    const shouldHide =
      hidePlacedInsertions && Boolean(placedInsertions?.has(elKey));
    if (shouldHide) {
      if (el.getAttribute('data-editor-page-placed-insertion') !== 'true') {
        el.setAttribute('data-editor-page-placed-insertion', 'true');
      }
    } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
      el.removeAttribute('data-editor-page-placed-insertion');
    }
  }
}

function createPageLayoutPage(
  index: number,
  top: number,
  metrics: ResolvedPageMetrics,
  sectionIndex = 0,
  sectionPageIndex = index
): PageLayoutPage {
  const contentRect: PageRect = Object.freeze({
    height: metrics.contentHeight,
    left: metrics.margins.left,
    top: metrics.margins.top,
    width: metrics.contentWidth,
  });
  return Object.freeze({
    bodyRect: contentRect,
    contentRect,
    height: metrics.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: metrics.pageWidth,
  });
}

function totalPagesHeight(
  pages: readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number {
  const last = pages.at(-1);
  if (!last) return metrics.pageHeight;
  return last.top + last.height;
}

function computeNativePageBreaks(
  items: readonly FlowBlockItem[],
  metrics: ResolvedPageMetrics,
  budgetInput?: PageInsertionBudget
): PageSliceState {
  const budget = normalizeFootnoteBudget(budgetInput);
  const count = items.length;
  const keys = new Array<string>(count);
  const heights = new Array<number>(count);
  const collapsedMargins = new Array<number>(count);
  const flowFlags = new Array<number>(count);
  const trailingPaddings = new Array<number>(count);
  const blockPages = new Array<number>(count);
  const blockEndPages = new Array<number>(count);
  const blockTops = new Array<number>(count);
  const breaksByKey = new Map<string, PageBreakEntry>();
  const pages: PageLayoutPage[] = [createPageLayoutPage(0, 0, metrics, 0, 0)];
  const pageInsertions: MutablePageInsertions[] = [createEmptyPageInsertions()];
  const reservedFootnoteIds = new Set<string>();
  const placedInsertionPages = new Map<string, number>();
  let footnoteDeferralQueue: PendingFootnoteDeferral[] = [];

  const definitionCitations = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (item.footnotes && item.footnotes.length > 0) {
      definitionCitations.set(item.key, item.footnotes);
    }
  }

  const ensurePage = (pIdx: number): PageLayoutPage => {
    while (pages.length <= pIdx) {
      const idx = pages.length;
      const prev = pages[idx - 1];
      const top = prev ? prev.top + prev.height + metrics.pageGap : 0;
      pages.push(createPageLayoutPage(idx, top, metrics, 0, idx));
      pageInsertions.push(createEmptyPageInsertions());
    }
    return pages[pIdx];
  };

  const drainDeferredOnPage = (pIdx: number): void => {
    if (footnoteDeferralQueue.length === 0) return;
    const page = pages[pIdx];
    const ins = pageInsertions[pIdx];
    const remaining: PendingFootnoteDeferral[] = [];
    for (const deferred of footnoteDeferralQueue) {
      const remBudget = remainingFootnoteBudget(page, ins, budget);
      const overhead =
        ins.footnotes.length === 0
          ? budget.footnoteSeparatorHeightPx
          : budget.footnoteGapPx;
      if (
        overhead + deferred.height <= remBudget + EPSILON ||
        ins.footnotes.length === 0
      ) {
        addPlacedFootnote(
          ins,
          Object.freeze({
            height: deferred.height,
            id: deferred.id,
            originBlockKey: deferred.originBlockKey,
          }),
          budget
        );
        placedInsertionPages.set(deferred.id, pIdx);
      } else {
        remaining.push(deferred);
      }
    }
    if (
      ins.footnoteHeight >
      page.contentRect.height -
        Math.min(
          budget.minBodyHeightPx,
          Math.max(1, Math.floor(page.contentRect.height * 0.25))
        ) +
        EPSILON
    ) {
      ins.pageHasBody = true;
    }
    footnoteDeferralQueue = remaining;
  };

  const placeWholeFootnote = (
    targetPageIndex: number,
    fn: FlowBlockFootnote,
    originBlockKey: string,
    bodyBottomPx?: number
  ) => {
    if (reservedFootnoteIds.has(fn.id)) return;
    reservedFootnoteIds.add(fn.id);

    const tPage = pages[targetPageIndex];
    const tIns = pageInsertions[targetPageIndex];
    const remBudget = remainingFootnoteBudget(tPage, tIns, budget);
    const overhead =
      tIns.footnotes.length === 0
        ? budget.footnoteSeparatorHeightPx
        : budget.footnoteGapPx;
    const h = Math.max(0, fn.height);
    const bodyLimit =
      tPage.top +
      tPage.contentRect.top +
      tPage.contentRect.height -
      tIns.footnoteHeight;
    const freeBelowBody =
      bodyBottomPx !== undefined
        ? Math.max(0, bodyLimit - bodyBottomPx)
        : Math.max(0, bodyLimit - (tPage.top + tPage.contentRect.top));

    if (
      overhead + h <= remBudget + EPSILON &&
      overhead + h <= freeBelowBody + EPSILON
    ) {
      addPlacedFootnote(
        tIns,
        Object.freeze({
          height: h,
          id: fn.id,
          originBlockKey,
        }),
        budget
      );
      placedInsertionPages.set(fn.id, targetPageIndex);
    } else {
      footnoteDeferralQueue.push({
        height: h,
        id: fn.id,
        originBlockKey,
      });
    }
  };

  let pageIndex = 0;
  let cursorY = pages[0].top + pages[0].contentRect.top;
  let domFlowBottom = cursorY;

  const advanceAcrossOversized = (visualBottom: number): number => {
    let advanced = false;
    while (
      visualBottom >
      pages[pageIndex].top +
        pages[pageIndex].contentRect.top +
        pages[pageIndex].contentRect.height +
        EPSILON
    ) {
      pageIndex += 1;
      ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      pageInsertions[pageIndex].pageHasBody = true;
      advanced = true;
    }
    if (advanced) {
      const landedPage = pages[pageIndex];
      if (landedPage) {
        const landedBodyStart = landedPage.top + landedPage.contentRect.top;
        if (cursorY < landedBodyStart) {
          cursorY = landedBodyStart;
        }
      }
    }
    return pageIndex;
  };

  for (let i = 0; i < count; i += 1) {
    const item = items[i];

    // Cited endmatter footnote definitions already placed into a page-bottom
    // footnote band leave main body flow (uncited definitions stay visible).
    if (reservedFootnoteIds.has(item.key)) {
      const placedPage = placedInsertionPages.get(item.key) ?? pageIndex;
      keys[i] = item.key;
      heights[i] = 0;
      collapsedMargins[i] = 0;
      flowFlags[i] = blockFlowFlags(item);
      trailingPaddings[i] = 0;
      blockPages[i] = placedPage;
      blockEndPages[i] = placedPage;
      blockTops[i] = pages[placedPage]?.top ?? 0;
      breaksByKey.delete(item.key);
      continue;
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const trailingPadding = Math.max(0, item.trailingPadding ?? 0);

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    trailingPaddings[i] = trailingPadding;

    if (
      i > 0 &&
      item.pageBreakBefore &&
      pageInsertions[pageIndex].pageHasBody
    ) {
      pageIndex += 1;
      const nextPage = ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      cursorY = nextPage.top + nextPage.contentRect.top;
    }

    const currentPage = pages[pageIndex];
    const currentIns = pageInsertions[pageIndex];
    const bodyStart = currentPage.top + currentPage.contentRect.top;
    const bodyEnd =
      bodyStart + currentPage.contentRect.height - currentIns.footnoteHeight;

    const naturalTop =
      i === 0
        ? bodyStart + collapsedMarginTop
        : currentIns.pageHasBody
          ? cursorY + collapsedMarginTop
          : bodyStart;
    const flowBaseBottom = i === 0 ? bodyStart : domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;
    const isSplittable = Boolean(item.splittable) && !item.keepLinesTogether;

    const allBlockNotes = expandTransitiveFootnotes(
      item.footnotes,
      definitionCitations,
      reservedFootnoteIds,
      item.key
    );
    const directNotesCost = incrementalFootnoteCost(
      currentIns.footnotes.length,
      allBlockNotes.map((entry) => entry.fn.height),
      budget
    );
    const remFnBudget = remainingFootnoteBudget(
      currentPage,
      currentIns,
      budget
    );
    const effectiveLimit = bodyEnd - directNotesCost;
    const blockOverflows =
      !isSplittable &&
      (naturalTop + height > effectiveLimit + EPSILON ||
        (allBlockNotes.length > 0 && directNotesCost > remFnBudget + EPSILON));

    if (blockOverflows && currentIns.pageHasBody) {
      pageIndex += 1;
      const nextPage = ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      const nextIns = pageInsertions[pageIndex];
      const targetTop = nextPage.top + nextPage.contentRect.top;
      const extraPush = targetTop - flowNaturalTop;
      const appliedMarginTop = collapsedMarginTop + extraPush;

      breaksByKey.set(item.key, {
        appliedMarginTop,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });

      const startPage = pageIndex;
      blockPages[i] = startPage;
      blockTops[i] = targetTop;
      cursorY = targetTop + height;
      nextIns.pageHasBody = true;

      for (const entry of allBlockNotes) {
        placeWholeFootnote(
          startPage,
          entry.fn,
          entry.originBlockKey,
          targetTop + height
        );
      }

      const actualDomBottom = cursorY;
      const visualBottom = Math.max(targetTop, cursorY - trailingPadding);
      const endPage = advanceAcrossOversized(visualBottom);
      blockEndPages[i] = Math.max(startPage, endPage);
      domFlowBottom = actualDomBottom;
      continue;
    }

    const assignedTop =
      i === 0
        ? naturalTop
        : !currentIns.pageHasBody || naturalTop < bodyStart - EPSILON
          ? bodyStart
          : naturalTop;

    if (i > 0 && Math.abs(assignedTop - flowNaturalTop) > EPSILON) {
      const extraPush = assignedTop - flowNaturalTop;
      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
    } else {
      breaksByKey.delete(item.key);
    }

    const startPage = pageIndex;
    blockPages[i] = startPage;
    blockTops[i] = assignedTop;
    cursorY = assignedTop + height;
    currentIns.pageHasBody = true;

    for (const entry of allBlockNotes) {
      placeWholeFootnote(
        startPage,
        entry.fn,
        entry.originBlockKey,
        isSplittable ? undefined : assignedTop + height
      );
    }

    const actualDomBottom = cursorY;
    const visualBottom = Math.max(assignedTop, cursorY - trailingPadding);
    const endPage = advanceAcrossOversized(visualBottom);
    blockEndPages[i] = Math.max(startPage, endPage);
    domFlowBottom = actualDomBottom;
  }

  while (footnoteDeferralQueue.length > 0) {
    const beforeLen = footnoteDeferralQueue.length;
    pageIndex += 1;
    ensurePage(pageIndex);
    drainDeferredOnPage(pageIndex);
    if (footnoteDeferralQueue.length >= beforeLen) break;
  }

  for (let p = 0; p < pages.length; p += 1) {
    pages[p] = finalizePageInsertions(pages[p], pageInsertions[p]);
  }

  return {
    blockEndPages,
    blockPages,
    blockTops,
    breaksByKey,
    collapsedMargins,
    flowFlags,
    heights,
    keys,
    pages,
    placedInsertionPages,
    trailingPaddings,
  };
}

function solveMeasuredTableBreaks(
  items: FlowBlockItem[],
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta>,
  metrics: ResolvedPageMetrics,
  nextTableBreaks: Map<string, number>,
  budget?: PageInsertionBudget,
  desiredTableMirrors?: Map<HTMLTableElement, DesiredTableMirrors>
): void {
  if (tableMetaByIndex.size === 0) return;

  const sortedIndices = Array.from(tableMetaByIndex.keys()).sort(
    (a, b) => a - b
  );
  for (const tableIndex of sortedIndices) {
    const meta = tableMetaByIndex.get(tableIndex);
    const tableItem = items[tableIndex];
    if (!meta || !tableItem) continue;

    const probeHeight =
      meta.pinnedHeaderRowCount > 0 &&
      meta.firstRowOffset + meta.pinnedOpeningHeight <= metrics.contentHeight
        ? meta.firstRowOffset + meta.pinnedOpeningHeight
        : meta.firstRowOffset + meta.firstGroupHeight;
    const prefix = items.slice(0, tableIndex + 1);
    prefix[tableIndex] = {
      ...tableItem,
      height: probeHeight,
      splittable: false,
    };

    const probeState = computeNativePageBreaks(prefix, metrics, budget);
    const tablePageIndex = probeState.blockPages[tableIndex] ?? 0;
    const prevTablePage =
      tableIndex > 0 ? (probeState.blockPages[tableIndex - 1] ?? 0) : 0;
    const tablePage = probeState.pages[tablePageIndex];
    const tablePageTop = tablePage
      ? tablePage.top
      : tablePageIndex * metrics.pageStride;
    const tableStartY =
      probeState.blockTops[tableIndex] ?? tablePageTop + metrics.margins.top;
    const pushedWhole = tableIndex > 0 && tablePageIndex > prevTablePage;

    const hasFootnotesOnPages = probeState.pages.some(
      (pg) => pg.footnoteRect !== undefined
    );
    const getPageBodyBottom = hasFootnotesOnPages
      ? (p: number): number => {
          const pg = probeState.pages[p];
          if (pg?.bodyRect) {
            return pg.top + pg.bodyRect.top + pg.bodyRect.height;
          }
          if (pg) {
            return pg.top + pg.contentRect.top + pg.contentRect.height;
          }
          return (
            tablePageTop +
            (p - tablePageIndex) * metrics.pageStride +
            metrics.margins.top +
            metrics.contentHeight
          );
        }
      : undefined;

    const { addedHeight, breaks, effectivePinnedHeaderRows } =
      computeTableRowBreaks(
        {
          basePageIndex: tablePageIndex,
          basePageTop: tablePageTop,
          blockTop: tableStartY,
          firstRowOffset: meta.firstRowOffset,
          ...(getPageBodyBottom ? { getPageBodyBottom } : {}),
          groupStartRow: meta.groupStartRow,
          pinnedHeaderRowCount: meta.pinnedHeaderRowCount,
          rowHeights: meta.rowHeights,
          rowKeys: meta.rowKeys,
        },
        metrics
      );

    const breakRows: DesiredBreakRowMirrors[] | null = desiredTableMirrors
      ? []
      : null;

    for (const [rowKey, entry] of breaks) {
      nextTableBreaks.set(rowKey, entry.gapHeight);
      if (breakRows && entry.repeatHeaderCount > 0) {
        const rowIdx = meta.rowIndexByKey.get(rowKey) ?? -1;
        const breakRowEl = rowIdx !== -1 ? meta.rowElements[rowIdx] : undefined;
        if (breakRowEl) {
          breakRows.push({
            breakRowEl,
            repeatHeaderCount: entry.repeatHeaderCount,
          });
        }
      }
    }

    if (
      desiredTableMirrors &&
      breakRows &&
      effectivePinnedHeaderRows > 0 &&
      breakRows.length > 0
    ) {
      desiredTableMirrors.set(meta.table, {
        breakRows,
        sourceHeaderRows: meta.rowElements.slice(0, effectivePinnedHeaderRows),
        table: meta.table,
      });
    }

    items[tableIndex] = {
      ...tableItem,
      height: meta.naturalHeight + addedHeight,
      splittable: !pushedWhole && !tableItem.keepLinesTogether,
      trailingPadding: meta.trailingPadding,
    };
  }
}

function hasBreakMarginChanged(
  breakMarginSig: ReadonlyMap<string, string>,
  key: string,
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): boolean {
  const prevSig = breakMarginSig.get(key);
  if (prevSig === undefined) {
    return Boolean(el.style.marginTop || prevEl?.style.marginBottom);
  }
  return readBreakMarginSignature(el, prevEl) !== prevSig;
}

function resolveDirectBlockGap(
  breakMarginSig: ReadonlyMap<string, string>,
  key: string,
  el: HTMLElement | null | undefined,
  prevEl: HTMLElement | null | undefined,
  rawGap: number,
  prev: PageSliceState | null
): Readonly<{
  collapsedMarginTop: number;
  existingBreak: PageBreakEntry | undefined;
  marginChanged: boolean;
}> {
  const existingBreak =
    el && el.hasAttribute('data-editor-page-gap')
      ? prev?.breaksByKey.get(key)
      : undefined;
  const collapsedMarginTop = existingBreak
    ? rawGap - existingBreak.extraPush
    : rawGap;
  const marginChanged = Boolean(
    existingBreak &&
    el &&
    prevEl &&
    hasBreakMarginChanged(breakMarginSig, key, el, prevEl)
  );
  return { collapsedMarginTop, existingBreak, marginChanged };
}

function tryWarmSingleBlockFastPath(
  editable: HTMLElement,
  editableRect: DOMRect,
  metrics: ResolvedPageMetrics,
  breakMarginSig: ReadonlyMap<string, string>,
  hasChromeChildren: boolean,
  dirtyIndices: readonly number[],
  prev: PageSliceState,
  zoom: number
): boolean {
  if (
    hasChromeChildren ||
    dirtyIndices.length !== 1 ||
    editable.children.length !== prev.keys.length
  ) {
    return false;
  }

  const idx = dirtyIndices[0];
  if (idx === undefined || idx < 0 || idx >= editable.children.length) {
    return false;
  }
  const el = editable.children[idx];
  if (
    !(el instanceof HTMLElement) ||
    el.hasAttribute('data-editor-root-chrome-ignore') ||
    isVirtualSpacerElement(el) ||
    getDirectBlockKey(el, idx) !== prev.keys[idx] ||
    blockFlowFlags(readBlockFlowHints(el)) !== (prev.flowFlags[idx] ?? 0) ||
    findOwnedTable(el) ||
    el.querySelector('table') !== null
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (Math.abs(rect.height / zoom - (prev.heights[idx] ?? 0)) > 0.5) {
    return false;
  }

  if (idx === 0) {
    const firstOffset = Math.max(
      0,
      (rect.top - editableRect.top) / zoom - metrics.margins.top
    );
    if (Math.abs(firstOffset - (prev.collapsedMargins[0] ?? 0)) > 0.5) {
      return false;
    }
  } else {
    const prevEl = editable.children[idx - 1];
    if (prevEl instanceof HTMLElement) {
      const rawGap = (rect.top - prevEl.getBoundingClientRect().bottom) / zoom;
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx] ?? '',
        el,
        prevEl,
        rawGap,
        prev
      );
      if (
        marginChanged ||
        Math.abs(collapsedMarginTop - (prev.collapsedMargins[idx] ?? 0)) > 0.5
      ) {
        return false;
      }
    }
  }

  if (idx + 1 < editable.children.length) {
    const nextEl = editable.children[idx + 1];
    if (nextEl instanceof HTMLElement) {
      const rawGap = (nextEl.getBoundingClientRect().top - rect.bottom) / zoom;
      const { collapsedMarginTop, marginChanged } = resolveDirectBlockGap(
        breakMarginSig,
        prev.keys[idx + 1] ?? '',
        nextEl,
        el,
        rawGap,
        prev
      );
      if (
        marginChanged ||
        Math.abs(collapsedMarginTop - (prev.collapsedMargins[idx + 1] ?? 0)) >
          0.5
      ) {
        return false;
      }
    }
  }

  return true;
}

function extractDirtyTopLevelIndicesFromCommit(
  commit: Commit,
  viewRoot: string
): readonly number[] | null {
  const { steps } = commit;
  if (!steps || steps.length === 0) return null;

  const dirty = new Set<number>();
  for (const step of steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'setMeta' ||
      step.kind === 'recordOp'
    ) {
      continue;
    }
    if ('root' in step && step.root !== undefined && step.root !== viewRoot) {
      continue;
    }
    switch (step.kind) {
      case 'spliceText':
      case 'setLeafMarks':
      case 'setProps':
      case 'spliceChildren': {
        if (step.path.length >= 1) {
          dirty.add(step.path[0]);
        } else {
          return null;
        }
        break;
      }
      case 'splitNode':
      case 'joinNodes': {
        if (step.path.length >= 2) {
          dirty.add(step.path[0]);
        } else {
          return null;
        }
        break;
      }
      case 'moveNode': {
        const fromRoot = step.fromRoot ?? viewRoot;
        const toRoot = step.toRoot ?? viewRoot;
        if (fromRoot !== viewRoot && toRoot !== viewRoot) continue;
        if (step.from.length >= 2 && step.to.length >= 2) {
          if (fromRoot === viewRoot) dirty.add(step.from[0]);
          if (toRoot === viewRoot) dirty.add(step.to[0]);
        } else {
          return null;
        }
        break;
      }
      default: {
        return null;
      }
    }
    if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) return null;
  }

  return Array.from(dirty).sort((a, b) => a - b);
}

function buildSnapshotFromSliceState(
  state: PageSliceState,
  settings: PageSettings,
  metrics: ResolvedPageMetrics,
  flowSnapshot: NormalizedFlowSnapshot | null,
  iterations = 1
): Readonly<{
  introspector: InternalLayoutIntrospector;
  snapshot: PageLayoutSnapshot;
}> {
  const pageCount = Math.max(1, state.pages.length);
  const startAt = settings.pageNumbering?.startAt ?? 1;
  const showOnFirst = settings.pageNumbering?.showOnFirstPage ?? true;

  const displayNumberFor = (pageIndex: number): number | null => {
    if (pageIndex < 0 || pageIndex >= pageCount) return null;
    if (pageIndex === 0 && !showOnFirst) return null;
    return startAt + pageIndex;
  };

  const blockToPage = new Map<string, PageBlockLocation>();
  const locations = new Array<PageBlockLocation>(state.keys.length);
  for (let i = 0; i < state.keys.length; i += 1) {
    const startPage = state.blockPages[i] ?? 0;
    const endPage = state.blockEndPages[i] ?? startPage;
    const loc: PageBlockLocation = Object.freeze({
      displayPageNumber: displayNumberFor(startPage),
      endDisplayPageNumber: displayNumberFor(endPage),
      endPageIndex: endPage,
      pageIndex: startPage,
      sectionIndex: 0,
      sectionPageIndex: startPage,
    });
    locations[i] = loc;
    const key = state.keys[i];
    if (key) blockToPage.set(key, loc);
  }
  for (let i = 0; i < locations.length; i += 1) {
    const idxKey = String(i);
    const loc = locations[i];
    if (loc && !blockToPage.has(idxKey)) {
      blockToPage.set(idxKey, loc);
    }
  }
  if (state.placedInsertionPages) {
    for (const [insKey, placedPage] of state.placedInsertionPages) {
      if (!blockToPage.has(insKey)) {
        blockToPage.set(
          insKey,
          Object.freeze({
            displayPageNumber: displayNumberFor(placedPage),
            endDisplayPageNumber: displayNumberFor(placedPage),
            endPageIndex: placedPage,
            pageIndex: placedPage,
            sectionIndex: 0,
            sectionPageIndex: placedPage,
          })
        );
      }
    }
  }

  const hasPlacedFootnotes = state.pages.some(
    (page) => page.footnotes && page.footnotes.length > 0
  );
  const footnotesByPage = new Map<number, PagePlacedFootnote[]>();
  if (!hasPlacedFootnotes && flowSnapshot?.legacyFootnotes) {
    for (const fn of flowSnapshot.legacyFootnotes) {
      const loc = fn.originBlockKey
        ? blockToPage.get(fn.originBlockKey)
        : undefined;
      const pIdx = loc?.pageIndex ?? 0;
      let list = footnotesByPage.get(pIdx);
      if (!list) {
        list = [];
        footnotesByPage.set(pIdx, list);
      }
      list.push(
        Object.freeze({
          height: fn.height ?? 24,
          id: fn.id,
          originBlockKey: fn.originBlockKey ?? '0',
        })
      );
    }
  }

  const pages: PageLayoutPage[] =
    hasPlacedFootnotes || footnotesByPage.size === 0
      ? state.pages
      : state.pages.map((page) => {
          const pageFootnotes = footnotesByPage.get(page.index);
          if (!pageFootnotes || pageFootnotes.length === 0) return page;
          const footnoteHeight = pageFootnotes.reduce(
            (sum, item) => sum + item.height,
            0
          );
          const footnoteRect: PageRect = Object.freeze({
            height: footnoteHeight,
            left: page.contentRect.left,
            top: page.height - metrics.margins.bottom - footnoteHeight,
            width: page.contentRect.width,
          });
          return Object.freeze({
            ...page,
            footnoteRect,
            footnotes: Object.freeze(pageFootnotes),
          });
        });

  const markersByPageAndKind = new Map<string, string[]>();
  if (flowSnapshot?.markers) {
    for (const marker of flowSnapshot.markers) {
      const loc = blockToPage.get(marker.blockKey);
      const pIdx = loc?.pageIndex ?? 0;
      const mapKey = `${pIdx}:${marker.kind}`;
      let list = markersByPageAndKind.get(mapKey);
      if (!list) {
        list = [];
        markersByPageAndKind.set(mapKey, list);
      }
      list.push(marker.value);
    }
  }

  const introspector: InternalLayoutIntrospector = Object.freeze({
    _blockToPage: blockToPage,
    _markersByPageAndKind: markersByPageAndKind,
    converged: true,
    getDisplayPageNumber: displayNumberFor,
    getPageOfBlock: (key: NodeKey | string) =>
      blockToPage.get(String(key)) ?? null,
    getRunningMarker: (
      pageIndex: number,
      kind: string,
      policy: PageRunningMarkerPolicy = 'last'
    ) => {
      for (let p = pageIndex; p >= 0; p -= 1) {
        const list = markersByPageAndKind.get(`${p}:${kind}`);
        if (list && list.length > 0) {
          return policy === 'first' ? list[0] : (list.at(-1) ?? null);
        }
      }
      return null;
    },
    iterations,
    pageCount,
  });

  const snapshot: PageLayoutSnapshot = Object.freeze({
    converged: true,
    iterations,
    pageCount,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages.slice()),
    settled: true,
    settings,
  });

  return { introspector, snapshot };
}

function buildInitialPageLayoutSnapshot(
  pageCount: number,
  settings: PageSettings,
  pageGap: number
): PageLayoutSnapshot {
  const metrics = resolvePageMetrics(settings, pageGap);
  const count = Math.max(1, pageCount);
  const pages: PageLayoutPage[] = [];
  for (let i = 0; i < count; i += 1) {
    pages.push(createPageLayoutPage(i, i * metrics.pageStride, metrics, 0, i));
  }
  return Object.freeze({
    converged: true,
    iterations: 1,
    pageCount: count,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settled: true,
    settings,
  });
}

interface ComputedPaginationModel {
  readonly enabled: boolean;
  readonly hostRef: RefObject<HTMLElement | null>;
  readonly introspector: InternalLayoutIntrospector | null;
  readonly layout: PageLayoutSnapshot | null;
  readonly metrics: ResolvedPageMetrics;
  readonly settings: PageSettings;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly visiblePageNumber: number;
}

const PaginationContext = createContext<ComputedPaginationModel | null>(null);

type PrimaryEditableRefEntry = {
  listeners: Set<() => void>;
  refs: Array<RefObject<HTMLElement | null>>;
};

const PRIMARY_EDITABLE_REFS = new WeakMap<object, PrimaryEditableRefEntry>();
const EMPTY_EDITABLE_REF: RefObject<HTMLElement | null> = { current: null };
const GET_EMPTY_EDITABLE_REF = () => EMPTY_EDITABLE_REF;

function unwrapPrimaryEditableEditor(editor: object): object {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur as Editor)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

function getPrimaryEditableRefEntry(editor: object): PrimaryEditableRefEntry {
  const key = unwrapPrimaryEditableEditor(editor);
  let entry = PRIMARY_EDITABLE_REFS.get(key);
  if (!entry) {
    entry = { listeners: new Set(), refs: [] };
    PRIMARY_EDITABLE_REFS.set(key, entry);
  }
  return entry;
}

function getActivePrimaryEditableRef(
  editor: object | null
): RefObject<HTMLElement | null> {
  if (!editor) return EMPTY_EDITABLE_REF;
  const refs = PRIMARY_EDITABLE_REFS.get(
    unwrapPrimaryEditableEditor(editor)
  )?.refs;
  return refs && refs.length > 0
    ? (refs.at(-1) ?? EMPTY_EDITABLE_REF)
    : EMPTY_EDITABLE_REF;
}

function registerPrimaryEditableRef(
  editor: object,
  ref: RefObject<HTMLElement | null>
): () => void {
  const entry = getPrimaryEditableRefEntry(editor);
  entry.refs = entry.refs.filter((existing) => existing !== ref);
  entry.refs.push(ref);
  entry.listeners.forEach((listener) => listener());
  return () => {
    const nextRefs = entry.refs.filter((existing) => existing !== ref);
    if (nextRefs.length !== entry.refs.length) {
      entry.refs = nextRefs;
      entry.listeners.forEach((listener) => listener());
    }
  };
}

function notifyPrimaryEditableRefListeners(editor: object | null): void {
  if (!editor) return;
  PRIMARY_EDITABLE_REFS.get(
    unwrapPrimaryEditableEditor(editor)
  )?.listeners.forEach((listener) => listener());
}

function isPageSettingsStateField(
  source: PageSettingsSource | undefined
): source is Readonly<{ initial: () => PageSettings; key: string }> {
  return (
    typeof source === 'object' &&
    source !== null &&
    'key' in source &&
    'initial' in source &&
    typeof source.initial === 'function'
  );
}

type NormalizedFlowCitation = Readonly<{
  definitionKey: string;
  height?: number;
  id: string;
}>;

type NormalizedFlowSnapshot = Readonly<{
  blockFootnotes: ReadonlyMap<string, readonly NormalizedFlowCitation[]>;
  blockHints: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
  legacyFootnotes?: PageFlowSnapshot['footnotes'];
  markers: readonly PageFlowMarker[];
}>;

function isEditorFlowIndex(source: unknown): source is PagedFlowIndex {
  return (
    typeof source === 'object' &&
    source !== null &&
    typeof (source as { readonly compute?: unknown }).compute === 'function'
  );
}

function normalizeFlowSnapshot(raw: unknown): NormalizedFlowSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;

  const blockFootnotes = new Map<string, NormalizedFlowCitation[]>();
  const blockHints = new Map<string, PagedFlowBlockHint>();
  const footnoteDefinitionKeys = new Set<string>();
  const markers: PageFlowMarker[] = [];

  const rec = raw as {
    readonly blocks?:
      | ReadonlyMap<string, PagedFlowBlockHint>
      | PageFlowSnapshot['blocks'];
    readonly footnoteDefinitionKeys?: ReadonlySet<string>;
    readonly footnotes?: PageFlowSnapshot['footnotes'];
    readonly markers?: PageFlowSnapshot['markers'];
  };

  if (rec.footnoteDefinitionKeys) {
    for (const key of rec.footnoteDefinitionKeys) {
      footnoteDefinitionKeys.add(String(key));
    }
  }

  if (rec.blocks instanceof Map) {
    const blocksMap = rec.blocks as ReadonlyMap<string, PagedFlowBlockHint>;
    for (const [rawBlockKey, hint] of blocksMap) {
      const blockKey = String(rawBlockKey);
      blockHints.set(blockKey, hint);
      if (hint.footnotes && hint.footnotes.length > 0) {
        blockFootnotes.set(
          blockKey,
          hint.footnotes.map((fn) => {
            const definitionKey = String(fn.definitionKey);
            return Object.freeze({
              definitionKey,
              id: fn.id != null ? String(fn.id) : definitionKey,
            });
          })
        );
      }
      if (hint.markers && hint.markers.length > 0) {
        for (const m of hint.markers) {
          markers.push({ blockKey, kind: m.kind, value: m.value });
        }
      }
    }
  } else if (Array.isArray(rec.blocks)) {
    const blocksList = rec.blocks as NonNullable<PageFlowSnapshot['blocks']>;
    for (const block of blocksList) {
      if (block.citations && block.citations.length > 0) {
        const blockKey = String(block.blockKey);
        blockFootnotes.set(
          blockKey,
          block.citations.map((c) => {
            const definitionKey = String(c.definitionKey);
            footnoteDefinitionKeys.add(definitionKey);
            return Object.freeze({
              definitionKey,
              ...(c.height !== undefined ? { height: c.height } : {}),
              id: definitionKey,
            });
          })
        );
      }
    }
  }

  if (Array.isArray(rec.markers)) {
    for (const m of rec.markers) {
      markers.push(m);
    }
  }

  return Object.freeze({
    blockFootnotes,
    blockHints,
    footnoteDefinitionKeys,
    ...(rec.footnotes ? { legacyFootnotes: rec.footnotes } : {}),
    markers,
  });
}

function resolveFlowSource(
  source: PageFlowSource | PagedFlowIndex | undefined,
  editor: Editor | null
): NormalizedFlowSnapshot | null {
  if (!source) return null;
  let raw: unknown;
  if (isEditorFlowIndex(source)) {
    raw = editor ? editor.read.index(source) : null;
  } else if (typeof source === 'function') {
    raw = source();
  } else {
    raw = source;
  }
  return normalizeFlowSnapshot(raw);
}

function hasInlineFlowInsertions(
  flowSnap: NormalizedFlowSnapshot | null
): boolean {
  if (!flowSnap) return false;
  if (flowSnap.footnoteDefinitionKeys.size > 0) return true;
  if (flowSnap.blockFootnotes.size > 0) return true;
  if (flowSnap.markers.length > 0) return true;
  if (flowSnap.legacyFootnotes && flowSnap.legacyFootnotes.length > 0) {
    return true;
  }
  return false;
}

function readPaginationPluginState(editor: Editor | null): PaginationState {
  if (!editor) {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
  try {
    const { api } = editor.use(ReactPaginationBase);
    return {
      enabled: api.getEnabled(),
      page: api.getPage(),
      pageGap: api.getPageGap(),
    };
  } catch {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
}

function subscribePaginationPluginStore(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  let unsubStore: (() => void) | null = null;
  try {
    const access = editor.plugin(ReactPaginationBase);
    if (typeof access?.store?.subscribe === 'function') {
      unsubStore = access.store.subscribe(() => listener());
    }
  } catch {
    // Plugin not installed on editor; fall back to commit listener on records/state.
  }
  const unsubCommit = editor.subscribe((commit) => {
    if (commit.changed.hasAny('state', 'records', 'configuration')) {
      listener();
    }
  });
  return () => {
    unsubStore?.();
    unsubCommit();
  };
}

function findEditableInside(
  surface: HTMLDivElement | null,
  editor: Editor | null
): HTMLElement | null {
  if (surface) {
    const candidates = surface.querySelectorAll<HTMLElement>(
      '[data-editor="true"], [contenteditable="true"]'
    );
    for (const candidate of candidates) {
      if (candidate.closest('[data-editor-page-breaks="true"]') !== null) {
        continue;
      }
      return candidate;
    }
  }
  const fromApi = editor?.api?.dom?.editable?.();
  return typeof HTMLElement !== 'undefined' &&
    fromApi instanceof HTMLElement &&
    fromApi.closest('[data-editor-page-breaks="true"]') === null
    ? fromApi
    : null;
}

function attachChromeBandObservers({
  breaksEl,
  editableRef,
  editor,
  epochRef,
  lastInsetsRef,
  mountedHost,
  setChromeInsets,
}: {
  breaksEl: HTMLDivElement;
  editableRef: RefObject<HTMLElement | null> | undefined;
  editor: Editor | null;
  epochRef: RefObject<{ changes: number }>;
  lastInsetsRef: RefObject<ChromeMarginInsets>;
  mountedHost: HTMLElement | null;
  setChromeInsets: React.Dispatch<React.SetStateAction<ChromeMarginInsets>>;
}): () => void {
  if (breaksEl.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
    return NOOP;
  }

  let disposed = false;
  let rafId: number | null = null;
  let measuring = false;
  const mutationObserverRef: { current: MutationObserver | null } = {
    current: null,
  };

  const resetEpoch = () => {
    epochRef.current.changes = 0;
  };

  const measureNow = () => {
    if (disposed || measuring) return;
    if (breaksEl.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
      return;
    }
    if (epochRef.current.changes >= MAX_LAYOUT_INTROSPECTION_ITERS) return;

    const headerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-header]'
    );
    const footerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-footer]'
    );

    if (headerEls.length === 0 && footerEls.length === 0) return;

    const host = editableRef?.current ?? mountedHost;
    const zoom = host ? resolveZoom(host) : 1;
    const saved: Array<readonly [HTMLElement, string, string]> = [];

    measuring = true;
    for (const el of headerEls) {
      saved.push([el, el.style.height, el.style.overflow]);
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }
    for (const el of footerEls) {
      saved.push([el, el.style.height, el.style.overflow]);
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }

    let nextHeader = 0;
    let nextFooter = 0;

    try {
      for (const el of headerEls) {
        const rectH = el.getBoundingClientRect().height / zoom;
        const intrinsic = Math.max(rectH, el.scrollHeight);
        if (Number.isFinite(intrinsic) && intrinsic > nextHeader) {
          nextHeader = Math.ceil(intrinsic);
        }
      }
      for (const el of footerEls) {
        const rectH = el.getBoundingClientRect().height / zoom;
        const intrinsic = Math.max(rectH, el.scrollHeight);
        if (Number.isFinite(intrinsic) && intrinsic > nextFooter) {
          nextFooter = Math.ceil(intrinsic);
        }
      }
    } finally {
      for (const [el, prevHeight, prevOverflow] of saved) {
        el.style.height = prevHeight;
        el.style.overflow = prevOverflow;
      }
      mutationObserverRef.current?.takeRecords();
      measuring = false;
    }

    const prev = lastInsetsRef.current;
    if (
      Math.abs((prev.headerHeight ?? 0) - nextHeader) < 1 &&
      Math.abs((prev.footerHeight ?? 0) - nextFooter) < 1
    ) {
      return;
    }

    const nextInsets: ChromeMarginInsets = {
      footerHeight: nextFooter,
      headerHeight: nextHeader,
    };
    lastInsetsRef.current = nextInsets;
    epochRef.current.changes += 1;
    setChromeInsets(nextInsets);
  };

  const scheduleMeasure = () => {
    if (disposed || measuring || rafId !== null) return;
    const win = breaksEl.ownerDocument.defaultView;
    if (win?.matchMedia?.('print')?.matches) return;
    if (win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        measureNow();
      });
    } else {
      measureNow();
    }
  };

  const resetEpochAndMeasure = () => {
    epochRef.current.changes = 0;
    scheduleMeasure();
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle(() => {
          if (!measuring) scheduleMeasure();
        })
      : null;
  const observedBandChildren = new Set<Element>();
  const syncBandObservers = () => {
    if (!resizeObserver) return;
    const nextTargets = new Set<Element>();
    for (const band of breaksEl.querySelectorAll(
      '[data-editor-page-header], [data-editor-page-footer]'
    )) {
      const child = band.firstElementChild;
      if (child) {
        nextTargets.add(child);
        if (!observedBandChildren.has(child)) {
          resizeObserver.track(child);
          observedBandChildren.add(child);
        }
      }
    }
    for (const prev of Array.from(observedBandChildren)) {
      if (!nextTargets.has(prev)) {
        resizeObserver.untrack(prev);
        observedBandChildren.delete(prev);
      }
    }
  };

  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (measuring) return;
          syncBandObservers();
          scheduleMeasure();
        })
      : null;

  mutationObserverRef.current = mutationObserver;
  mutationObserver?.observe(breaksEl, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  const unsubscribeCommit = editor
    ? editor.subscribe((commit) => {
        if (!commit.docChanged) return;
        resetEpochAndMeasure();
      })
    : NOOP;

  const doc = breaksEl.ownerDocument;
  const win = doc.defaultView;
  breaksEl.addEventListener('input', resetEpoch, true);
  breaksEl.addEventListener('keydown', resetEpoch, true);
  breaksEl.addEventListener('pointerdown', resetEpoch, true);
  win?.addEventListener('resize', resetEpochAndMeasure);

  const fontSet = doc.fonts;
  const onFontsDone = () => {
    resetEpochAndMeasure();
  };
  fontSet?.addEventListener?.('loadingdone', onFontsDone);

  syncBandObservers();
  measureNow();

  return () => {
    disposed = true;
    if (rafId !== null) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = null;
    }
    unsubscribeCommit();
    mutationObserver?.disconnect();
    mutationObserverRef.current = null;
    resizeObserver?.disconnect();
    observedBandChildren.clear();
    breaksEl.removeEventListener('input', resetEpoch, true);
    breaksEl.removeEventListener('keydown', resetEpoch, true);
    breaksEl.removeEventListener('pointerdown', resetEpoch, true);
    win?.removeEventListener('resize', resetEpochAndMeasure);
    fontSet?.removeEventListener?.('loadingdone', onFontsDone);
  };
}

/** Renders the paged document surface, page frames, and margin overlays. */
export function PaginationSurface({
  budget,
  children,
  className,
  editableRef,
  enabled: enabledProp,
  fitToContainer = false,
  flow,
  page: pageProp,
  pageGap: pageGapProp,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
  ...props
}: PaginationSurfaceProps): ReactElement {
  const editor = useOptionalEditor();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const fitContainerRef = useRef<HTMLDivElement | null>(null);
  const fitContentRef = useRef<HTMLDivElement | null>(null);
  const internalHostRef = useRef<HTMLElement | null>(null);
  const [fitContainerWidth, setFitContainerWidth] = useState(0);
  const [fitContentHeight, setFitContentHeight] = useState(0);
  const reactId = useId();
  const pagedId = useMemo(
    () => `p-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactId]
  );

  // Subscribe only to PaginationPlugin state when an explicit prop is omitted.
  const needsPluginState =
    enabledProp === undefined ||
    pageGapProp === undefined ||
    pageProp === undefined;
  const cachedPluginStateRef = useRef<PaginationState>({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  });

  const subscribePluginState = useCallback(
    (onStoreChange: () => void) =>
      needsPluginState
        ? subscribePaginationPluginStore(editor, onStoreChange)
        : NOOP,
    [editor, needsPluginState]
  );

  const readPluginStateSnapshot = useCallback((): PaginationState => {
    if (!needsPluginState) return cachedPluginStateRef.current;
    const next = readPaginationPluginState(editor);
    const prev = cachedPluginStateRef.current;
    if (
      prev.enabled === next.enabled &&
      prev.pageGap === next.pageGap &&
      samePageSettings(prev.page, next.page)
    ) {
      return prev;
    }
    cachedPluginStateRef.current = next;
    return next;
  }, [editor, needsPluginState]);

  const pluginState = useSyncExternalStore(
    subscribePluginState,
    readPluginStateSnapshot,
    readPluginStateSnapshot
  );

  // Subscribe to `pageProp` (EditorStateField / static / getter) without subscribing to document edits.
  const cachedPageSettingsRef = useRef<PageSettings | null>(null);

  const subscribePageSource = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP;
      if (isPageSettingsStateField(pageProp)) {
        return editor.subscribe((commit) => {
          if (
            commit.changed.hasAny('state', 'configuration', 'records') ||
            commit.dirtyStateKeys?.includes(pageProp.key)
          ) {
            onStoreChange();
          }
        });
      }
      return NOOP;
    },
    [editor, pageProp]
  );

  const readPageSettings = useCallback((): PageSettings => {
    let resolved: PageSettings | null | undefined;
    if (isPageSettingsStateField(pageProp)) {
      resolved = editor ? editor.read.getField(pageProp) : pageProp.initial();
    } else if (typeof pageProp === 'function') {
      resolved = pageProp();
    } else {
      resolved = pageProp;
    }
    const next = resolved ?? pluginState.page ?? DEFAULT_PAGE_SETTINGS;
    const cached = cachedPageSettingsRef.current;
    if (cached !== null && samePageSettings(cached, next)) {
      return cached;
    }
    cachedPageSettingsRef.current = next;
    return next;
  }, [editor, pageProp, pluginState.page]);

  const settings = useSyncExternalStore(
    subscribePageSource,
    readPageSettings,
    readPageSettings
  );

  const enabled = enabledProp ?? pluginState.enabled;
  const pageGap = pageGapProp ?? pluginState.pageGap;
  const hasChromeBands = Boolean(renderHeader || renderFooter);
  const hasFootnotesRenderer = Boolean(renderFootnotes);
  const breaksRef = useRef<HTMLDivElement | null>(null);
  const [chromeInsets, setChromeInsets] = useState<ChromeMarginInsets>({
    footerHeight: 0,
    headerHeight: 0,
  });
  const lastChromeInsetsRef = useRef<ChromeMarginInsets>(chromeInsets);
  const chromeEpochRef = useRef<{ changes: number }>({ changes: 0 });
  const prevChromeEpochInputsRef = useRef<{
    enabled: boolean;
    hasChromeBands: boolean;
    mountedHost: HTMLElement | null;
    settings: PageSettings;
  } | null>(null);

  const flowSnapshot = resolveFlowSource(flow, editor);

  const metrics = useMemo(
    () =>
      resolveSectionPageMetrics(
        settings,
        0,
        pageGap,
        enabled && hasChromeBands ? chromeInsets : undefined
      ),
    [chromeInsets, enabled, hasChromeBands, pageGap, settings]
  );

  const rowBreakStore = useMemo(() => createRowBreakStore(), []);

  const flowPropRef = useRef<PageFlowSource | PagedFlowIndex | undefined>(flow);
  const flowSnapshotRef = useRef<NormalizedFlowSnapshot | null>(flowSnapshot);
  const budgetRef = useRef<PageInsertionBudget | undefined>(budget);
  const renderFootnotesRef = useRef(renderFootnotes);
  useIsomorphicLayoutEffect(() => {
    flowPropRef.current = flow;
    flowSnapshotRef.current = flowSnapshot;
    budgetRef.current = budget;
    renderFootnotesRef.current = renderFootnotes;
  }, [budget, flow, flowSnapshot, renderFootnotes]);

  const sliceStateRef = useRef<PageSliceState | null>(null);
  const breakMarginSigRef = useRef<Map<string, string>>(new Map());
  const indexByKeyRef = useRef<Map<string, number>>(new Map());
  const hasTableRef = useRef<boolean>(false);
  const hasChromeChildrenRef = useRef<boolean>(false);

  const [virtualizedChild, setVirtualizedChild] =
    useState<VirtualizedPaginationChildConfig | null>(null);
  const virtualizedChildRef = useRef<VirtualizedPaginationChildConfig | null>(
    null
  );
  const [pagedPlanState, setPagedPlanState] = useState<{
    pendingIndex: number | undefined;
    sliceState: PageSliceState | null;
    version: number;
  }>({ pendingIndex: undefined, sliceState: null, version: 0 });
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const blockMarginsRef = useRef<Map<string, BlockMargins>>(new Map());
  const pendingScrollToRef = useRef<PendingPagedScrollTo | null>(null);
  const virtualizedSyncRef = useRef<(() => void) | null>(null);
  const virtualConvergenceRef = useRef(0);

  const syncPagedPlanSnapshot = useCallback((forceBump = false) => {
    if (!virtualizedChildRef.current || virtualizedChildRef.current.printing) {
      return;
    }
    const nextSlice = sliceStateRef.current;
    const nextPendingIndex = pendingScrollToRef.current?.index;
    setPagedPlanState((prev) => {
      if (
        !forceBump &&
        prev.sliceState === nextSlice &&
        prev.pendingIndex === nextPendingIndex
      ) {
        return prev;
      }
      return {
        pendingIndex: nextPendingIndex,
        sliceState: nextSlice,
        version: prev.version + 1,
      };
    });
  }, []);

  const registerVirtualizedChild = useCallback(
    (config: VirtualizedPaginationChildConfig | null) => {
      if (sameVirtualizedChildConfig(virtualizedChildRef.current, config)) {
        return;
      }
      virtualizedChildRef.current = config;
      setVirtualizedChild(config);
      setPagedPlanState((prev) => ({
        pendingIndex: pendingScrollToRef.current?.index,
        sliceState: sliceStateRef.current,
        version: prev.version + 1,
      }));
    },
    []
  );
  const virtualizedScrollElement =
    virtualizedChild?.scrollElement &&
    !virtualizedChild.scrollElement.hasAttribute('data-editor-pagination-shell')
      ? virtualizedChild.scrollElement
      : null;
  const hasVirtualizedChild = Boolean(
    virtualizedChild && !virtualizedChild.printing
  );

  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);
  const [scrollWindow, setScrollWindow] = useState<ScrollWindowMetrics>({
    scrollTop: 0,
    viewportHeight: 1200,
  });
  const scrollWindowRef = useRef<ScrollWindowMetrics>(scrollWindow);
  useIsomorphicLayoutEffect(() => {
    scrollWindowRef.current = scrollWindow;
  }, [scrollWindow]);

  const [snapshot, setSnapshot] = useState<PageLayoutSnapshot | null>(() =>
    enabled ? buildInitialPageLayoutSnapshot(1, settings, pageGap) : null
  );
  const [introspector, setIntrospector] =
    useState<InternalLayoutIntrospector | null>(null);

  const publish = useCallback(
    (
      host: HTMLElement,
      next: PageLayoutSnapshot | null,
      nextIntrospector: InternalLayoutIntrospector | null = null
    ) => {
      publishHostLayoutState(host, next, nextIntrospector);
      setSnapshot((prev) => (samePageLayoutSnapshot(prev, next) ? prev : next));
      setIntrospector((prev) =>
        sameLayoutIntrospector(prev, nextIntrospector) ? prev : nextIntrospector
      );
    },
    []
  );

  const effectiveHostRef = internalHostRef;

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    return registerPrimaryEditableRef(editor, effectiveHostRef);
  }, [editor, effectiveHostRef]);

  // Track mounted editable host element without remounting children.
  useIsomorphicLayoutEffect(() => {
    const currentHost =
      (editableRef?.current?.isConnected ? editableRef.current : null) ??
      findEditableInside(surfaceRef.current, editor) ??
      editableRef?.current ??
      null;
    const prevRefHost = internalHostRef.current;
    internalHostRef.current = currentHost;
    if (currentHost !== mountedHost || currentHost !== prevRefHost) {
      if (currentHost !== mountedHost) setMountedHost(currentHost);
      notifyPrimaryEditableRefListeners(editor);
    }
  });

  // Watch host parent for host replacement and clean up on host unmount.
  useIsomorphicLayoutEffect(() => {
    const host = mountedHost;
    if (!host) return undefined;

    const parent = host.parentElement;
    const hostObserver =
      parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const nextHost =
              editableRef?.current ??
              findEditableInside(surfaceRef.current, editor);
            internalHostRef.current = nextHost;
            if (nextHost !== host) setMountedHost(nextHost);
          })
        : null;

    if (parent && hostObserver) {
      hostObserver.observe(parent, { childList: true });
    }

    const breakMarginSig = breakMarginSigRef.current;
    const indexByKey = indexByKeyRef.current;

    return () => {
      hostObserver?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      breakMarginSig.clear();
      indexByKey.clear();
      rowBreakStore.clearAll();
      publish(host, null, null);
    };
  }, [editableRef, editor, mountedHost, publish, rowBreakStore]);

  // Main imperative pagination controller.
  useIsomorphicLayoutEffect(() => {
    const editable = mountedHost;
    if (!editable) return undefined;

    if (!enabled) {
      clearEditablePaginationAttrs(editable);
      sliceStateRef.current = null;
      hasTableRef.current = false;
      hasChromeChildrenRef.current = false;
      pendingScrollToRef.current = null;
      breakMarginSigRef.current.clear();
      indexByKeyRef.current.clear();
      rowBreakStore.clearAll();
      publish(editable, null, null);
      return undefined;
    }

    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const rootNode = editable.getRootNode();
    const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
    const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
    const gapSheet = createInstanceGapSheet(styleRoot, doc);
    const rowGapManager = createTableRowGapManager(editable, rowBreakStore);
    const headerMirrorManager = createTableHeaderMirrorManager(
      editor,
      editable
    );
    const scroller =
      virtualizedScrollElement ?? findPaginationScrollContainer(editable);

    const applyRootMetrics = (totalHeight: number) => {
      gapSheet.setRootMetrics(pagedId, metrics, totalHeight);
      if (editable.getAttribute('data-editor-paged') !== 'true') {
        editable.setAttribute('data-editor-paged', 'true');
      }
      if (editable.getAttribute('data-editor-paged-id') !== pagedId) {
        editable.setAttribute('data-editor-paged-id', pagedId);
      }
    };

    applyRootMetrics(
      sliceStateRef.current
        ? totalPagesHeight(sliceStateRef.current.pages, metrics)
        : metrics.pageHeight
    );

    let disposed = false;
    let pendingRafId: number | null = null;
    let residualRafId: number | null = null;
    let pendingMode: 'full' | 'incremental' | null = null;
    const pendingDirty = new Set<number>();

    const commitScrollWindow = (next: ScrollWindowMetrics) => {
      scrollWindowRef.current = next;
      setScrollWindow((prev) =>
        Math.abs(prev.scrollTop - next.scrollTop) < 1 &&
        Math.abs(prev.viewportHeight - next.viewportHeight) < 1
          ? prev
          : next
      );
    };

    const syncBreakSignatures = (
      breaksByKey: ReadonlyMap<string, PageBreakEntry>,
      resolveEl: (key: string, index: number) => HTMLElement | undefined,
      resolvePrevEl: (index: number) => HTMLElement | undefined
    ) => {
      const sigMap = breakMarginSigRef.current;
      sigMap.clear();
      for (const [key, entry] of breaksByKey) {
        const el = resolveEl(key, entry.index);
        if (!el) continue;
        sigMap.set(
          key,
          readBreakMarginSignature(el, resolvePrevEl(entry.index))
        );
      }
    };

    const runResidualCorrection = (
      state: PageSliceState,
      resolveEl: (key: string, index: number) => HTMLElement | undefined
    ) => {
      if (
        state.breaksByKey.size === 0 ||
        disposed ||
        win?.matchMedia?.('print')?.matches
      ) {
        return;
      }
      const orderedBreaks = Array.from(state.breaksByKey.values()).sort(
        (a, b) => a.index - b.index
      );
      for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
        const hostRect = editable.getBoundingClientRect();
        const zoom = resolveZoomFromRect(editable, hostRect);
        let maxResidual = 0;
        let cumulativeShift = 0;
        const updates: Array<{
          entry: PageBreakEntry;
          nextApplied: number;
          nextExtraPush: number;
        }> = [];

        for (const baseEntry of orderedBreaks) {
          const entry = state.breaksByKey.get(baseEntry.key) ?? baseEntry;
          const el = resolveEl(entry.key, entry.index);
          if (!el) continue;
          const targetTop = state.blockTops[entry.index];
          if (targetTop === undefined) continue;
          const actualTop =
            (el.getBoundingClientRect().top - hostRect.top) / zoom +
            cumulativeShift;
          const delta = targetTop - actualTop;
          if (
            Math.abs(delta) > 0.5 &&
            Math.abs(delta) <= metrics.pageStride * 2
          ) {
            if (Math.abs(delta) > maxResidual) maxResidual = Math.abs(delta);
            cumulativeShift += delta;
            updates.push({
              entry,
              nextApplied: entry.appliedMarginTop + delta,
              nextExtraPush: entry.extraPush + delta,
            });
          }
        }

        if (updates.length === 0) break;
        gapSheet.updateBreakMargins(
          pagedId,
          updates.map((u) => ({
            key: u.entry.key,
            marginTopPx: u.nextApplied,
          }))
        );
        for (const u of updates) {
          state.breaksByKey.set(u.entry.key, {
            ...u.entry,
            appliedMarginTop: u.nextApplied,
            extraPush: u.nextExtraPush,
          });
        }
        if (maxResidual <= 0.5) break;
      }
    };

    const scheduleOrRunResidualCorrection = (
      state: PageSliceState,
      resolveEl: (key: string, index: number) => HTMLElement | undefined,
      deferForTableBreaks: boolean
    ) => {
      if (deferForTableBreaks || state.breaksByKey.size > 32) {
        if (typeof requestAnimationFrame === 'function') {
          if (
            residualRafId !== null &&
            typeof cancelAnimationFrame === 'function'
          ) {
            cancelAnimationFrame(residualRafId);
          }
          residualRafId = requestAnimationFrame(() => {
            residualRafId = null;
            runResidualCorrection(state, resolveEl);
          });
        } else if (!deferForTableBreaks) {
          runResidualCorrection(state, resolveEl);
        }
        return;
      }
      runResidualCorrection(state, resolveEl);
    };

    const observedBlockEls = new Set<HTMLElement>();
    let cachedBlockElements: readonly HTMLElement[] = [];
    let cachedAlwaysObservedMedia = new Set<HTMLElement>();
    let lastObservedWindowKey = '';

    const applyObservedWindow = (
      elements: readonly HTMLElement[],
      media: ReadonlySet<HTMLElement>,
      state: PageSliceState | null,
      forceFull: boolean
    ) => {
      if (!childResizeObserver) return;
      const count = elements.length;
      let start = 0;
      let end = count - 1;
      let key = `all:${count}`;

      if (state && count > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2) {
        const winMetrics = scrollWindowRef.current;
        const startY = Math.max(0, winMetrics.scrollTop);
        const endY = startY + Math.max(1, winMetrics.viewportHeight);
        // Binary search blockTops for visible block window
        let lo = 0;
        let hi = count - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (
            (state.blockTops[mid] ?? 0) + (state.heights[mid] ?? 0) <
            startY
          ) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        start = Math.max(0, lo - OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
        lo = start;
        hi = count - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >>> 1;
          if ((state.blockTops[mid] ?? 0) <= endY) {
            lo = mid;
          } else {
            hi = mid - 1;
          }
        }
        end = Math.min(count - 1, lo + OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
        key = `r:${start}:${end}`;
      }

      if (!forceFull && key === lastObservedWindowKey) return;
      lastObservedWindowKey = key;

      const nextObserved = new Set<HTMLElement>(media);
      for (let i = start; i <= end; i += 1) {
        const el = elements[i];
        if (el) nextObserved.add(el);
      }

      for (const el of nextObserved) {
        if (!observedBlockEls.has(el)) {
          childResizeObserver.track(el);
          observedBlockEls.add(el);
        }
      }
      for (const existing of Array.from(observedBlockEls)) {
        if (!nextObserved.has(existing)) {
          childResizeObserver.untrack(existing);
          observedBlockEls.delete(existing);
        }
      }
    };

    const syncObservedBlocks = (
      elements: readonly HTMLElement[],
      state: PageSliceState | null
    ) => {
      cachedBlockElements = elements;
      const media = new Set<HTMLElement>();
      const mediaSelector = 'img, iframe, video, details, table';
      if (
        elements.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2 &&
        editable.querySelector(mediaSelector)
      ) {
        for (const node of editable.querySelectorAll(mediaSelector)) {
          let cur: Element | null = node;
          while (cur && cur.parentElement !== editable) {
            cur = cur.parentElement;
          }
          if (
            cur instanceof HTMLElement &&
            !cur.hasAttribute('data-editor-root-chrome-ignore') &&
            !isVirtualSpacerElement(cur)
          ) {
            media.add(cur);
          }
        }
      }
      cachedAlwaysObservedMedia = media;
      applyObservedWindow(elements, media, state, true);
    };

    const runLayoutPass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
      if (disposed) return;
      if (win?.matchMedia?.('print')?.matches) return;

      if (
        residualRafId !== null &&
        typeof cancelAnimationFrame === 'function'
      ) {
        cancelAnimationFrame(residualRafId);
        residualRafId = null;
      }

      const editableRect = editable.getBoundingClientRect();
      const zoom = resolveZoomFromRect(editable, editableRect);
      const prev = sliceStateRef.current;
      const activeFlow = resolveFlowSource(flowPropRef.current, editor);
      flowSnapshotRef.current = activeFlow;
      const flowActive = hasInlineFlowInsertions(activeFlow);
      const activeVirtualizedChild = virtualizedChildRef.current;
      const isChildVirtualized = Boolean(
        activeVirtualizedChild && !activeVirtualizedChild.printing && editor
      );

      if (isChildVirtualized && activeVirtualizedChild && editor) {
        const activeRoot = editable.getAttribute('data-editor-root') || 'main';
        const normRoot = activeRoot === 'main' ? undefined : activeRoot;
        const totalCount = editor.read.blockCount(normRoot);

        if (totalCount === 0) {
          sliceStateRef.current = null;
          hasTableRef.current = false;
          rowBreakStore.clearAll();
          rowGapManager.clearAll();
          headerMirrorManager.clearAll();
          gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
          syncPagedViewportSpacers(
            editable,
            {
              blockEndPages: [],
              blockPages: [],
              blockTops: [],
              breaksByKey: new Map(),
              collapsedMargins: [],
              flowFlags: [],
              heights: [],
              keys: [],
              pages: [],
              placedInsertionPages: new Map(),
              trailingPaddings: [],
            },
            metrics,
            blockMarginsRef.current,
            new Map(),
            new Set(),
            0
          );
          applyRootMetrics(metrics.pageHeight);
          const emptySnap = buildInitialPageLayoutSnapshot(
            1,
            settings,
            pageGap
          );
          const emptyState: PageSliceState = {
            blockEndPages: [],
            blockPages: [],
            blockTops: [],
            breaksByKey: new Map(),
            collapsedMargins: [],
            flowFlags: [],
            heights: [],
            keys: [],
            pages: emptySnap.pages.slice(),
            placedInsertionPages: new Map(),
            trailingPaddings: [],
          };
          const { introspector: emptyIntro, snapshot: snap } =
            buildSnapshotFromSliceState(
              emptyState,
              settings,
              metrics,
              activeFlow
            );
          publish(editable, snap, emptyIntro);
          return;
        }

        const allKeys = new Array<string>(totalCount);
        const keyToModelIndex = new Map<string, number>();
        for (let i = 0; i < totalCount; i += 1) {
          const rawKey = editor.read.key([i], normRoot);
          const keyStr =
            rawKey !== null && rawKey !== undefined
              ? String(rawKey)
              : String(i);
          allKeys[i] = keyStr;
          keyToModelIndex.set(keyStr, i);
        }

        const { elements } = collectDirectBlocks(editable);
        hasChromeChildrenRef.current =
          elements.length !== editable.children.length;

        const mountedByIndex = new Map<number, HTMLElement>();
        const mountedIndexSet = new Set<number>();
        const blockByKey = new Map<string, HTMLElement>();
        const nextIndexMap = indexByKeyRef.current;
        nextIndexMap.clear();
        for (let i = 0; i < totalCount; i += 1) {
          const key = allKeys[i];
          if (key) nextIndexMap.set(key, i);
        }

        let heightChangedSignificantly = false;
        const measuredHeights = measuredHeightsRef.current;
        const blockMargins = blockMarginsRef.current;
        const mountedRects = new Map<number, DOMRect>();

        for (const el of elements) {
          const idxAttr = el.getAttribute('data-index');
          const keyAttr =
            el.getAttribute('data-editor-node-key') ??
            el.getAttribute('data-widget-key');
          let modelIdx =
            idxAttr !== null ? Number.parseInt(idxAttr, 10) : Number.NaN;
          if (
            !Number.isInteger(modelIdx) ||
            modelIdx < 0 ||
            modelIdx >= totalCount
          ) {
            modelIdx =
              keyAttr !== null ? (keyToModelIndex.get(keyAttr) ?? -1) : -1;
          }
          if (modelIdx < 0 || modelIdx >= totalCount) continue;
          const key = allKeys[modelIdx];
          if (!key) continue;

          mountedByIndex.set(modelIdx, el);
          mountedIndexSet.add(modelIdx);
          blockByKey.set(key, el);

          const rect = el.getBoundingClientRect();
          mountedRects.set(modelIdx, rect);
          const h = rect.height / zoom;
          if (h > 0) {
            const prevH =
              measuredHeights.get(key) ??
              activeVirtualizedChild.estimatedBlockSize;
            if (Math.abs(h - prevH) > 1) {
              heightChangedSignificantly = true;
            }
            measuredHeights.set(key, h);
          }
          if (win?.getComputedStyle) {
            const cs = win.getComputedStyle(el);
            const mt = el.hasAttribute('data-editor-page-gap')
              ? (blockMargins.get(key)?.marginTop ?? 0)
              : Number.parseFloat(cs.marginTop) || 0;
            const mb = Number.parseFloat(cs.marginBottom) || 0;
            blockMargins.set(key, { marginBottom: mb, marginTop: mt });
          }
        }

        const items = new Array<FlowBlockItem>(totalCount);
        for (let i = 0; i < totalCount; i += 1) {
          const key = allKeys[i] ?? String(i);
          const el = mountedByIndex.get(i);
          const rect = mountedRects.get(i);
          const height =
            measuredHeights.get(key) ??
            activeVirtualizedChild.estimatedBlockSize;
          let collapsedMarginTop = 0;

          if (i === 0) {
            if (rect) {
              collapsedMarginTop = Math.max(
                0,
                (rect.top - editableRect.top) / zoom - metrics.margins.top
              );
            } else {
              collapsedMarginTop = blockMargins.get(key)?.marginTop ?? 0;
            }
          } else {
            const prevEl = mountedByIndex.get(i - 1);
            const prevRect = mountedRects.get(i - 1);
            if (el && rect && prevEl && prevRect) {
              const rawGap = (rect.top - prevRect.bottom) / zoom;
              const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
                breakMarginSigRef.current,
                key,
                el,
                prevEl,
                rawGap,
                prev
              );
              collapsedMarginTop = nextGap;
            } else {
              const prevKey = allKeys[i - 1] ?? '';
              const prevMb = blockMargins.get(prevKey)?.marginBottom ?? 0;
              const curMt = blockMargins.get(key)?.marginTop ?? 0;
              collapsedMarginTop = Math.max(prevMb, curMt);
            }
          }

          const hints = el ? readBlockFlowHints(el) : {};
          const flowBlockHint = activeFlow?.blockHints.get(key);
          items[i] = {
            ...hints,
            ...(flowBlockHint?.keepLinesTogether
              ? { keepLinesTogether: true }
              : {}),
            ...(flowBlockHint?.keepWithNext ? { keepWithNext: true } : {}),
            ...(flowBlockHint?.pageBreakBefore
              ? { pageBreakBefore: true }
              : {}),
            collapsedMarginTop,
            height,
            key,
          };
        }

        const nextState = computeNativePageBreaks(
          items,
          metrics,
          budgetRef.current
        );
        sliceStateRef.current = nextState;
        syncPagedPlanSnapshot();

        const nextBreakMargins = new Map<string, number>();
        const breakIndexByKey = new Map<string, number>();
        for (const [key, entry] of nextState.breaksByKey) {
          if (
            mountedIndexSet.has(entry.index) &&
            (entry.index === 0 || mountedIndexSet.has(entry.index - 1))
          ) {
            nextBreakMargins.set(key, entry.appliedMarginTop);
            breakIndexByKey.set(key, entry.index);
          }
        }

        applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
        gapSheet.syncBreaks(
          pagedId,
          nextBreakMargins,
          (key) => blockByKey.get(key),
          breakIndexByKey
        );
        syncBreakSignatures(
          nextState.breaksByKey,
          (key) => blockByKey.get(key),
          (index) => (index > 0 ? mountedByIndex.get(index - 1) : undefined)
        );
        syncPagedViewportSpacers(
          editable,
          nextState,
          metrics,
          blockMargins,
          mountedByIndex,
          mountedIndexSet,
          totalCount
        );

        rowBreakStore.clearAll();
        rowGapManager.clearAll();
        headerMirrorManager.clearAll();
        syncObservedBlocks(elements, nextState);

        const { introspector: nextIntro, snapshot: nextSnap } =
          buildSnapshotFromSliceState(nextState, settings, metrics, activeFlow);
        publish(editable, nextSnap, nextIntro);

        const pending = pendingScrollToRef.current;
        if (pending) {
          const targetEl = mountedByIndex.get(pending.index);
          const activeScroller =
            scroller ?? findPaginationScrollContainer(editable);
          if (targetEl && activeScroller) {
            const scrollerRect = activeScroller.getBoundingClientRect();
            const targetRect = targetEl.getBoundingClientRect();
            const visTop =
              scrollerRect.top +
              activeScroller.clientTop +
              pending.scrollMarginTop;
            const visBot =
              scrollerRect.top +
              activeScroller.clientTop +
              activeScroller.clientHeight;
            let delta = 0;
            if (pending.align === 'center') {
              const targetCenter = targetRect.top + targetRect.height / 2;
              const visCenter = visTop + Math.max(0, visBot - visTop) / 2;
              if (
                targetRect.top < visTop ||
                targetRect.bottom > visBot ||
                Math.abs(targetCenter - visCenter) > 24
              ) {
                delta = targetCenter - visCenter;
              }
            } else if (pending.align === 'start') {
              delta = targetRect.top - visTop - 12;
            } else if (pending.align === 'end') {
              delta = targetRect.bottom - visBot + 12;
            } else if (targetRect.top < visTop) {
              delta = targetRect.top - visTop - 12;
            } else if (targetRect.bottom > visBot) {
              delta = targetRect.bottom - visBot + 12;
            }
            if (Math.abs(delta) > 2 && pending.attemptsRemaining > 0) {
              pending.attemptsRemaining -= 1;
              activeScroller.scrollTop = Math.max(
                0,
                activeScroller.scrollTop + delta
              );
              const nextWin = readPaginationScrollMetrics(
                editable,
                activeScroller
              );
              commitScrollWindow(nextWin);
              syncPagedPlanSnapshot(true);
            } else if (
              measuredHeights.has(pending.key) ||
              pending.attemptsRemaining <= 0
            ) {
              pendingScrollToRef.current = null;
              syncPagedPlanSnapshot();
            }
          } else if (pending.attemptsRemaining > 0) {
            pending.attemptsRemaining -= 1;
            const targetTop =
              nextState.blockTops[pending.index] ??
              metrics.margins.top +
                pending.index * activeVirtualizedChild.estimatedBlockSize;
            const targetHeight =
              nextState.heights[pending.index] ??
              activeVirtualizedChild.estimatedBlockSize;
            if (activeScroller) {
              const vh = activeScroller.clientHeight || 520;
              const scrollerRect = activeScroller.getBoundingClientRect();
              const hostOffsetInScroller =
                activeScroller.scrollTop +
                (editableRect.top - scrollerRect.top);
              const targetOffsetInScroller =
                hostOffsetInScroller + targetTop * zoom;
              const desired = Math.max(
                0,
                Math.round(
                  targetOffsetInScroller -
                    Math.max(
                      pending.scrollMarginTop + 16,
                      (vh - targetHeight * zoom) / 2
                    )
                )
              );
              if (Math.abs(activeScroller.scrollTop - desired) > 2) {
                activeScroller.scrollTop = desired;
              }
              const nextWin = readPaginationScrollMetrics(
                editable,
                activeScroller
              );
              commitScrollWindow(nextWin);
            }
            syncPagedPlanSnapshot(true);
          } else {
            pendingScrollToRef.current = null;
            syncPagedPlanSnapshot();
          }
        } else if (
          heightChangedSignificantly &&
          virtualConvergenceRef.current < 4
        ) {
          virtualConvergenceRef.current += 1;
          syncPagedPlanSnapshot(true);
        } else {
          virtualConvergenceRef.current = 0;
        }
        return;
      }

      // Fast path 1: Warm single-block edit (at most ~3 getBoundingClientRect calls, 0 style calls, 0 mutations).
      if (mode === 'incremental' && prev && !flowActive) {
        if (
          tryWarmSingleBlockFastPath(
            editable,
            editableRect,
            metrics,
            breakMarginSigRef.current,
            hasChromeChildrenRef.current,
            dirtyIndices,
            prev,
            zoom
          )
        ) {
          return;
        }

        // Fast path 2: Sparse incremental pass when block count unchanged and no tables/chrome children.
        if (
          !hasTableRef.current &&
          !hasChromeChildrenRef.current &&
          dirtyIndices.length > 0 &&
          editable.children.length === prev.keys.length
        ) {
          const measuredRects = new Map<number, DOMRect>();
          const dirtySet = new Set<number>();
          let canSparse = true;

          for (const idx of dirtyIndices) {
            if (idx < 0 || idx >= editable.children.length) {
              canSparse = false;
              break;
            }
            const el = editable.children[idx];
            if (
              !(el instanceof HTMLElement) ||
              el.hasAttribute('data-editor-root-chrome-ignore') ||
              isVirtualSpacerElement(el) ||
              getDirectBlockKey(el, idx) !== prev.keys[idx] ||
              findOwnedTable(el)
            ) {
              canSparse = false;
              break;
            }
            dirtySet.add(idx);
            measuredRects.set(idx, el.getBoundingClientRect());
            if (idx > 0 && !measuredRects.has(idx - 1)) {
              const prevEl = editable.children[idx - 1];
              if (prevEl instanceof HTMLElement) {
                measuredRects.set(idx - 1, prevEl.getBoundingClientRect());
              }
            }
            if (
              idx + 1 < editable.children.length &&
              !measuredRects.has(idx + 1)
            ) {
              const nextEl = editable.children[idx + 1];
              if (nextEl instanceof HTMLElement) {
                measuredRects.set(idx + 1, nextEl.getBoundingClientRect());
              }
            }
          }

          if (canSparse) {
            const count = prev.keys.length;
            const sparseItems = new Array<FlowBlockItem>(count);

            for (let i = 0; i < count; i += 1) {
              const key = prev.keys[i] ?? '';
              const isDirty = dirtySet.has(i);
              const prevWasDirty = i > 0 && dirtySet.has(i - 1);
              const height = isDirty
                ? (measuredRects.get(i)?.height ?? 0) / zoom
                : (prev.heights[i] ?? 0);
              let collapsedMarginTop = prev.collapsedMargins[i] ?? 0;

              if (i === 0 && isDirty) {
                const rect = measuredRects.get(0);
                if (rect) {
                  collapsedMarginTop = Math.max(
                    0,
                    (rect.top - editableRect.top) / zoom - metrics.margins.top
                  );
                }
              } else if (i > 0 && (isDirty || prevWasDirty)) {
                const rect = measuredRects.get(i);
                const prevRect = measuredRects.get(i - 1);
                const el = editable.children[i];
                const prevEl = editable.children[i - 1];
                if (rect && prevRect) {
                  const rawGap = (rect.top - prevRect.bottom) / zoom;
                  const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
                    breakMarginSigRef.current,
                    key,
                    el instanceof HTMLElement ? el : null,
                    prevEl instanceof HTMLElement ? prevEl : null,
                    rawGap,
                    prev
                  );
                  collapsedMarginTop = nextGap;
                }
              }

              const dirtyEl = isDirty ? editable.children[i] : undefined;
              const hints =
                dirtyEl instanceof HTMLElement
                  ? readBlockFlowHints(dirtyEl)
                  : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

              sparseItems[i] = { ...hints, collapsedMarginTop, height, key };
            }

            const nextState = computeNativePageBreaks(sparseItems, metrics);
            sliceStateRef.current = nextState;
            syncPagedPlanSnapshot();

            const nextBreakMargins = new Map<string, number>();
            const breakIndexByKey = new Map<string, number>();
            for (const [key, entry] of nextState.breaksByKey) {
              nextBreakMargins.set(key, entry.appliedMarginTop);
              breakIndexByKey.set(key, entry.index);
            }

            const resolveByIndex = (_k: string, index: number) => {
              const ch = editable.children[index];
              return ch instanceof HTMLElement ? ch : undefined;
            };

            applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
            gapSheet.syncBreaks(
              pagedId,
              nextBreakMargins,
              resolveByIndex,
              breakIndexByKey
            );
            syncBreakSignatures(
              nextState.breaksByKey,
              resolveByIndex,
              (index) => {
                const prevCh = index > 0 ? editable.children[index - 1] : null;
                return prevCh instanceof HTMLElement ? prevCh : undefined;
              }
            );
            scheduleOrRunResidualCorrection(nextState, resolveByIndex, false);

            const { introspector: nextIntro, snapshot: nextSnap } =
              buildSnapshotFromSliceState(
                nextState,
                settings,
                metrics,
                flowSnapshotRef.current
              );
            publish(editable, nextSnap, nextIntro);
            return;
          }
        }
      }

      // Full mounted layout pass
      const { blockByKey, elements, keys } = collectDirectBlocks(editable);
      hasChromeChildrenRef.current =
        elements.length !== editable.children.length;

      const nextIndexMap = indexByKeyRef.current;
      nextIndexMap.clear();
      for (let i = 0; i < keys.length; i += 1) {
        nextIndexMap.set(keys[i], i);
      }

      if (elements.length === 0) {
        sliceStateRef.current = null;
        hasTableRef.current = false;
        rowBreakStore.clearAll();
        rowGapManager.clearAll();
        headerMirrorManager.clearAll();
        gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
        applyRootMetrics(metrics.pageHeight);
        const emptySnap = buildInitialPageLayoutSnapshot(1, settings, pageGap);
        const emptyState: PageSliceState = {
          blockEndPages: [],
          blockPages: [],
          blockTops: [],
          breaksByKey: new Map(),
          collapsedMargins: [],
          flowFlags: [],
          heights: [],
          keys: [],
          pages: emptySnap.pages.slice(),
          placedInsertionPages: new Map(),
          trailingPaddings: [],
        };
        const { introspector: emptyIntro, snapshot: snap } =
          buildSnapshotFromSliceState(
            emptyState,
            settings,
            metrics,
            activeFlow
          );
        publish(editable, snap, emptyIntro);
        return;
      }

      const rects = elements.map((el) => el.getBoundingClientRect());
      const defHeights = new Map<string, number>();
      if (activeFlow && activeFlow.footnoteDefinitionKeys.size > 0) {
        measureFootnoteDefinitionHeights(
          editable,
          activeFlow.footnoteDefinitionKeys,
          blockByKey,
          zoom,
          defHeights
        );
      }
      const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
      let hasAnyTable = false;

      if (editable.querySelector('table')) {
        const seenTableBlocks = new Set<HTMLElement>();
        for (const tableEl of editable.querySelectorAll('table')) {
          let blockEl: Element | null = tableEl;
          while (blockEl && blockEl.parentElement !== editable) {
            blockEl = blockEl.parentElement;
          }
          if (
            !(blockEl instanceof HTMLElement) ||
            blockEl.hasAttribute('data-editor-root-chrome-ignore') ||
            isVirtualSpacerElement(blockEl) ||
            seenTableBlocks.has(blockEl)
          ) {
            continue;
          }
          seenTableBlocks.add(blockEl);
          const directKey =
            blockEl.getAttribute('data-editor-node-key') ??
            blockEl.getAttribute('data-widget-key');
          const mappedIdx =
            directKey !== null ? nextIndexMap.get(directKey) : undefined;
          const idx =
            mappedIdx !== undefined && elements[mappedIdx] === blockEl
              ? mappedIdx
              : elements.indexOf(blockEl);
          if (idx < 0) continue;
          const blockRect = rects[idx];
          if (!blockRect) continue;
          const meta = measureTableMeta(blockEl, blockRect, zoom);
          if (meta) {
            hasAnyTable = true;
            tableMetaByIndex.set(idx, meta);
          }
        }
      }
      hasTableRef.current = hasAnyTable;

      const items = new Array<FlowBlockItem>(elements.length);
      for (let i = 0; i < elements.length; i += 1) {
        const key = keys[i] ?? '';
        const blockEl = elements[i];
        const rect = rects[i];
        const height = (rect?.height ?? 0) / zoom;
        let collapsedMarginTop = 0;

        if (i === 0) {
          collapsedMarginTop = rect
            ? Math.max(
                0,
                (rect.top - editableRect.top) / zoom - metrics.margins.top
              )
            : 0;
        } else {
          const prevRect = rects[i - 1];
          const rawGap =
            rect && prevRect ? (rect.top - prevRect.bottom) / zoom : 0;
          const prevBlockEl = elements[i - 1];
          const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
            breakMarginSigRef.current,
            key,
            blockEl,
            prevBlockEl,
            rawGap,
            prev
          );
          collapsedMarginTop = nextGap;
        }

        const hints = blockEl ? readBlockFlowHints(blockEl) : {};
        const flowBlockHint = activeFlow?.blockHints.get(key);
        const blockCitations = activeFlow?.blockFootnotes.get(key);
        const itemFootnotes =
          blockCitations && blockCitations.length > 0
            ? blockCitations.map((citation) =>
                Object.freeze({
                  height:
                    defHeights.get(citation.definitionKey) ??
                    citation.height ??
                    24,
                  id: citation.id,
                })
              )
            : undefined;
        items[i] = {
          ...hints,
          ...(flowBlockHint?.keepLinesTogether
            ? { keepLinesTogether: true }
            : {}),
          ...(flowBlockHint?.keepWithNext ? { keepWithNext: true } : {}),
          ...(flowBlockHint?.pageBreakBefore ? { pageBreakBefore: true } : {}),
          collapsedMarginTop,
          ...(itemFootnotes ? { footnotes: itemFootnotes } : {}),
          height,
          key,
        };
      }

      const nextTableBreaks = new Map<string, number>();
      const desiredTableMirrors = new Map<
        HTMLTableElement,
        DesiredTableMirrors
      >();
      solveMeasuredTableBreaks(
        items,
        tableMetaByIndex,
        metrics,
        nextTableBreaks,
        budgetRef.current,
        desiredTableMirrors
      );

      const nextState = computeNativePageBreaks(
        items,
        metrics,
        budgetRef.current
      );
      sliceStateRef.current = nextState;

      syncPlacedInsertionAttrs(
        Boolean(renderFootnotesRef.current),
        blockByKey,
        nextState.placedInsertionPages
      );

      const nextBreakMargins = new Map<string, number>();
      const breakIndexByKey = new Map<string, number>();
      for (const [key, entry] of nextState.breaksByKey) {
        nextBreakMargins.set(key, entry.appliedMarginTop);
        breakIndexByKey.set(key, entry.index);
      }

      applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
      gapSheet.syncBreaks(
        pagedId,
        nextBreakMargins,
        (key) => blockByKey.get(key),
        breakIndexByKey
      );
      syncBreakSignatures(
        nextState.breaksByKey,
        (key) => blockByKey.get(key),
        (index) => (index > 0 ? elements[index - 1] : undefined)
      );

      const tableBreaksChanged = rowBreakStore.setAll(nextTableBreaks);
      const nativeTableGapsChanged = rowGapManager.sync(nextTableBreaks);
      const headerMirrorsChanged =
        headerMirrorManager.sync(desiredTableMirrors);

      scheduleOrRunResidualCorrection(
        nextState,
        (key) => blockByKey.get(key),
        tableBreaksChanged || nativeTableGapsChanged || headerMirrorsChanged
      );

      syncObservedBlocks(elements, nextState);

      const { introspector: nextIntro, snapshot: nextSnap } =
        buildSnapshotFromSliceState(nextState, settings, metrics, activeFlow);
      publish(editable, nextSnap, nextIntro);
    };

    const schedulePass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
      if (win?.matchMedia?.('print')?.matches) return;
      if (mode === 'full' || dirtyIndices.length === 0) {
        pendingMode = 'full';
        pendingDirty.clear();
      } else if (pendingMode !== 'full') {
        pendingMode = 'incremental';
        for (const idx of dirtyIndices) {
          pendingDirty.add(idx);
          if (pendingDirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
            pendingMode = 'full';
            pendingDirty.clear();
            break;
          }
        }
      }

      if (pendingRafId !== null) return;
      const flush = () => {
        pendingRafId = null;
        if (disposed) return;
        const nextMode = pendingMode ?? 'full';
        const nextDirty =
          nextMode === 'incremental'
            ? Array.from(pendingDirty).sort((a, b) => a - b)
            : [];
        pendingMode = null;
        pendingDirty.clear();
        runLayoutPass(nextMode, nextDirty);
      };
      if (typeof requestAnimationFrame === 'function') {
        pendingRafId = requestAnimationFrame(flush);
      } else {
        flush();
      }
    };

    const childResizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? createSharedPaginationResizeHandle((entries) => {
            if (disposed) return;
            const prevState = sliceStateRef.current;
            if (!prevState) {
              schedulePass('full');
              return;
            }
            const currentZoom = resolveZoom(editable);
            const changedIndices: number[] = [];
            let needsFullPass = hasTableRef.current;

            for (const entry of entries) {
              const { target } = entry;
              if (!(target instanceof HTMLElement) || !target.isConnected) {
                continue;
              }
              const key = getDirectBlockKey(target, -1);
              const idx = indexByKeyRef.current.get(key);
              if (
                idx === undefined ||
                idx < 0 ||
                idx >= prevState.heights.length
              ) {
                continue;
              }
              const nextH = target.getBoundingClientRect().height / currentZoom;
              if (Math.abs(nextH - (prevState.heights[idx] ?? 0)) > 0.5) {
                changedIndices.push(idx);
                if (
                  !needsFullPass &&
                  (findOwnedTable(target) !== null ||
                    target.hasAttribute('data-widget-key'))
                ) {
                  needsFullPass = true;
                }
              }
            }

            if (changedIndices.length === 0) return;
            schedulePass(
              needsFullPass ? 'full' : 'incremental',
              changedIndices
            );
          })
        : null;

    const updateScrollWindow = () => {
      if (disposed) return;
      const next = readPaginationScrollMetrics(editable, scroller);
      commitScrollWindow(next);
      if (sliceStateRef.current && cachedBlockElements.length > 0) {
        applyObservedWindow(
          cachedBlockElements,
          cachedAlwaysObservedMedia,
          sliceStateRef.current,
          false
        );
      }
    };

    const resizeTarget = scroller ?? editable;
    let lastResizeWidth: number | null = resizeTarget.clientWidth;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? createSharedPaginationResizeHandle(() => {
            if (disposed) return;
            const nextWidth = resizeTarget.clientWidth;
            const widthChanged =
              lastResizeWidth !== null && nextWidth !== lastResizeWidth;
            lastResizeWidth = nextWidth;
            if (!widthChanged) return;
            updateScrollWindow();
            schedulePass('full');
          })
        : null;

    resizeObserver?.track(resizeTarget);

    const onWindowResize = () => {
      updateScrollWindow();
      schedulePass('full');
    };

    const cancelPendingScrollTo = () => {
      if (pendingScrollToRef.current !== null) {
        pendingScrollToRef.current = null;
      }
    };

    updateScrollWindow();
    const scrollTarget: EventTarget | null = scroller ?? win;
    scrollTarget?.addEventListener('scroll', updateScrollWindow, {
      passive: true,
    });
    scrollTarget?.addEventListener('wheel', cancelPendingScrollTo, {
      passive: true,
    });
    scrollTarget?.addEventListener('touchstart', cancelPendingScrollTo, {
      passive: true,
    });
    win?.addEventListener('resize', onWindowResize, { passive: true });

    // Defer the initial pass on large docs so first paint and mount stay responsive.
    virtualizedSyncRef.current = () => {
      if (!disposed) runLayoutPass('full');
    };
    if (editable.children.length > 200) {
      schedulePass('full');
    } else {
      runLayoutPass('full');
    }

    const viewRoot = editor?.read.view.root() ?? 'main';
    let lastCommitBlockCount = editor
      ? editor.read.blockCount(viewRoot)
      : editable.children.length;

    const unsubscribeCommit = editor?.subscribe((commit) => {
      if (disposed || !commit.docChanged) return;
      const activeRoot = editor.read.view.root() ?? 'main';
      const nextBlockCount = editor.read.blockCount(activeRoot);
      const lengthChanged = nextBlockCount !== lastCommitBlockCount;
      lastCommitBlockCount = nextBlockCount;

      if (lengthChanged) {
        schedulePass('full');
        return;
      }

      const dirty = extractDirtyTopLevelIndicesFromCommit(commit, activeRoot);
      if (!dirty || dirty.length === 0) {
        schedulePass('full');
      } else {
        schedulePass('incremental', dirty);
      }
    });

    return () => {
      disposed = true;
      if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingRafId);
        pendingRafId = null;
      }
      if (
        residualRafId !== null &&
        typeof cancelAnimationFrame === 'function'
      ) {
        cancelAnimationFrame(residualRafId);
        residualRafId = null;
      }
      unsubscribeCommit?.();
      resizeObserver?.disconnect();
      childResizeObserver?.disconnect();
      observedBlockEls.clear();
      scrollTarget?.removeEventListener('scroll', updateScrollWindow);
      scrollTarget?.removeEventListener('wheel', cancelPendingScrollTo);
      scrollTarget?.removeEventListener('touchstart', cancelPendingScrollTo);
      win?.removeEventListener('resize', onWindowResize);
      gapSheet.detach();
      rowGapManager.dispose();
      headerMirrorManager.clearAll();
      virtualizedSyncRef.current = null;
      releaseBaseSheet?.();
    };
  }, [
    editor,
    enabled,
    flow,
    hasFootnotesRenderer,
    metrics,
    mountedHost,
    pageGap,
    pagedId,
    publish,
    rowBreakStore,
    settings,
    syncPagedPlanSnapshot,
    virtualizedScrollElement,
  ]);

  const pagedViewportPlan = useMemo<PagedViewportPlan | null>(() => {
    const {
      pendingIndex: pendingIdx,
      sliceState,
      version: planVersion,
    } = pagedPlanState;
    void planVersion;
    if (!enabled || !virtualizedChild || virtualizedChild.printing || !editor) {
      return null;
    }
    const activeRoot =
      virtualizedChild.rootElement?.getAttribute('data-editor-root') ||
      editor.read.view.root() ||
      'main';
    const normRoot = activeRoot === 'main' ? undefined : activeRoot;
    const count = editor.read.blockCount(normRoot);

    if (count === 0) {
      return {
        coordinateSpace: 'paged',
        indexes: [],
        reveal: () => false,
        scrollToPath: () => false,
        totalSize: metrics.pageHeight,
      };
    }

    const overscanBlocks = Math.max(2, virtualizedChild.overscan);
    const set = new Set<number>();
    const startY = Math.max(0, scrollWindow.scrollTop);
    const endY = startY + Math.max(1, scrollWindow.viewportHeight);

    if (sliceState && sliceState.blockTops.length === count) {
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const bottom =
          (sliceState.blockTops[mid] ?? 0) +
          (sliceState.heights[mid] ?? virtualizedChild.estimatedBlockSize);
        if (bottom < startY) lo = mid + 1;
        else hi = mid;
      }
      const firstVis = lo;
      let lastVis = firstVis;
      while (
        lastVis + 1 < count &&
        (sliceState.blockTops[lastVis + 1] ?? 0) <= endY
      ) {
        lastVis += 1;
      }
      const rangeStart = Math.max(0, firstVis - overscanBlocks);
      const rangeEnd = Math.min(count - 1, lastVis + overscanBlocks);
      for (let i = rangeStart; i <= rangeEnd; i += 1) {
        set.add(i);
      }
    } else {
      const approxPerPage = Math.max(
        8,
        Math.ceil(
          (scrollWindow.viewportHeight || 900) /
            Math.max(16, virtualizedChild.estimatedBlockSize)
        ) +
          overscanBlocks * 2
      );
      const estStart = Math.max(
        0,
        Math.floor(startY / Math.max(16, virtualizedChild.estimatedBlockSize)) -
          overscanBlocks
      );
      const estEnd = Math.min(count - 1, estStart + approxPerPage);
      for (let i = estStart; i <= estEnd; i += 1) {
        set.add(i);
      }
    }

    for (const idx of virtualizedChild.retainedIndexes) {
      if (idx >= 0 && idx < count) set.add(idx);
    }
    if (pendingIdx !== undefined && pendingIdx >= 0 && pendingIdx < count) {
      const lo = Math.max(0, pendingIdx - 2);
      const hi = Math.min(count - 1, pendingIdx + 4);
      for (let i = lo; i <= hi; i += 1) {
        set.add(i);
      }
    }

    const indexes = Array.from(set).sort((a, b) => a - b);

    const scrollToPath: PagedViewportPlan['scrollToPath'] = (
      path: Path,
      align = 'auto',
      scrollMarginTop = 0
    ) => {
      const index = path[0];
      if (typeof index !== 'number' || index < 0 || index >= count) {
        return false;
      }
      const latestChild = virtualizedChildRef.current;
      if (!latestChild) return false;
      const host =
        latestChild.rootElement ?? editableRef?.current ?? mountedHost;
      if (!host) return false;
      const childScroll = latestChild.scrollElement;
      const container =
        childScroll && !childScroll.hasAttribute('data-editor-pagination-shell')
          ? childScroll
          : findPaginationScrollContainer(host);

      const latestState = sliceStateRef.current;
      const rawKey = editor.read.key([index], normRoot);
      const key =
        latestState?.keys[index] ??
        (rawKey !== null && rawKey !== undefined
          ? String(rawKey)
          : String(index));

      pendingScrollToRef.current = {
        align,
        attemptsRemaining: 6,
        index,
        key,
        scrollMarginTop,
      };

      const targetTop =
        latestState && index < latestState.blockTops.length
          ? (latestState.blockTops[index] ?? 0)
          : metrics.margins.top + index * latestChild.estimatedBlockSize;
      const targetHeight =
        latestState && index < latestState.heights.length
          ? (latestState.heights[index] ?? latestChild.estimatedBlockSize)
          : latestChild.estimatedBlockSize;

      if (container) {
        const vh = container.clientHeight || 520;
        const hostRect = host.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const zoom = resolveZoomFromRect(host, hostRect);
        const hostOffsetInScroller =
          container.scrollTop + (hostRect.top - containerRect.top);
        const targetOffsetInScroller = hostOffsetInScroller + targetTop * zoom;
        const targetBottomInScroller =
          targetOffsetInScroller + targetHeight * zoom;
        const curTop = container.scrollTop;
        const visTop = curTop + scrollMarginTop;
        const visBot = curTop + vh;
        let nextScrollTop: number | null = null;
        if (align === 'center' || !measuredHeightsRef.current.has(key)) {
          nextScrollTop = Math.max(
            0,
            Math.round(
              targetOffsetInScroller -
                Math.max(scrollMarginTop + 16, (vh - targetHeight * zoom) / 2)
            )
          );
        } else if (align === 'start') {
          nextScrollTop = Math.max(
            0,
            Math.round(targetOffsetInScroller - scrollMarginTop - 12)
          );
        } else if (align === 'end') {
          nextScrollTop = Math.max(
            0,
            Math.round(targetBottomInScroller - vh + 12)
          );
        } else if (targetOffsetInScroller < visTop) {
          nextScrollTop = Math.max(
            0,
            Math.round(targetOffsetInScroller - scrollMarginTop - 12)
          );
        } else if (targetBottomInScroller > visBot) {
          nextScrollTop = Math.max(
            0,
            Math.round(targetBottomInScroller - vh + 12)
          );
        }
        if (nextScrollTop !== null && Math.abs(nextScrollTop - curTop) > 1) {
          setPaginationScrollTop(container, nextScrollTop);
        }
        const nextWin = readPaginationScrollMetrics(host, container);
        scrollWindowRef.current = nextWin;
        setScrollWindow((prev) =>
          Math.abs(prev.scrollTop - nextWin.scrollTop) < 1 &&
          Math.abs(prev.viewportHeight - nextWin.viewportHeight) < 1
            ? prev
            : nextWin
        );
      }

      syncPagedPlanSnapshot(true);
      return true;
    };

    return {
      coordinateSpace: 'paged',
      indexes,
      reveal: (path: Path) => scrollToPath(path, 'center', 72),
      scrollToPath,
      totalSize: sliceState
        ? totalPagesHeight(sliceState.pages, metrics)
        : count * virtualizedChild.estimatedBlockSize,
    };
  }, [
    editableRef,
    editor,
    enabled,
    metrics,
    mountedHost,
    pagedPlanState,
    scrollWindow,
    syncPagedPlanSnapshot,
    virtualizedChild,
  ]);

  const notifyMountedBlocksChanged = useCallback(() => {
    virtualizedSyncRef.current?.();
  }, []);

  const editableRootName =
    mountedHost?.getAttribute('data-editor-root') ||
    editor?.read.view.root() ||
    'main';

  const paginationBridge = useMemo<PaginationViewportBridge>(
    () => ({
      editor,
      enabled,
      notifyMountedBlocksChanged,
      pagedViewportPlan,
      registerVirtualizedChild,
      root: editableRootName,
    }),
    [
      editableRootName,
      editor,
      enabled,
      notifyMountedBlocksChanged,
      pagedViewportPlan,
      registerVirtualizedChild,
    ]
  );

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot?.pages]);
  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = useMemo(
    () =>
      pages.reduce(
        (maxWidth, pageItem) => Math.max(maxWidth, pageItem.width),
        metrics.pageWidth
      ),
    [metrics.pageWidth, pages]
  );
  const effectivePageGap = snapshot?.pageGap ?? metrics.pageGap;

  const isPagedForFit = fitToContainer && enabled && snapshot !== null;
  const fitHorizontalGutter = 16;
  const fitZoom =
    isPagedForFit && fitContainerWidth > 0 && fitContainerWidth < surfaceWidth
      ? Math.min(
          1,
          Math.max(
            0.2,
            (fitContainerWidth - fitHorizontalGutter) /
              Math.max(1, surfaceWidth)
          )
        )
      : 1;
  const isFitZoomed = isPagedForFit && Math.abs(fitZoom - 1) > 1e-4;
  const fitUnscaledWidth = isFitZoomed
    ? Math.max(surfaceWidth, Math.floor((fitContainerWidth - 0.5) / fitZoom))
    : surfaceWidth;
  const effectiveFitHeight =
    fitContentHeight > 0 ? fitContentHeight : totalHeight;
  const fitScaledHeight =
    isFitZoomed && effectiveFitHeight > 0
      ? Math.ceil(effectiveFitHeight * fitZoom)
      : 0;

  useIsomorphicLayoutEffect(() => {
    if (!fitToContainer) return undefined;
    const container = fitContainerRef.current;
    if (!container) return undefined;

    const update = () => {
      const next = container.clientWidth;
      setFitContainerWidth((prev) => (prev === next ? prev : next));
    };

    if (typeof ResizeObserver === 'undefined') {
      update();
      return undefined;
    }

    const stopResize = observePaginationElementResize([container], update);
    update();
    return stopResize;
  }, [fitToContainer]);

  useIsomorphicLayoutEffect(() => {
    if (!isFitZoomed) return undefined;
    const content = fitContentRef.current;
    if (!content) return undefined;

    const update = () => {
      const next = content.offsetHeight;
      setFitContentHeight((prev) => (prev === next ? prev : next));
    };

    return observePaginationElementResize([content], update, {
      immediate: true,
    });
  }, [fitUnscaledWidth, isFitZoomed, pageCount, totalHeight]);

  const visiblePageRange = useMemo(
    () =>
      findVisiblePageRange(
        pages,
        scrollWindow.scrollTop,
        scrollWindow.viewportHeight,
        PAGE_OVERLAY_OVERSCAN
      ),
    [pages, scrollWindow.scrollTop, scrollWindow.viewportHeight]
  );

  const visiblePages = useMemo(
    () =>
      visiblePageRange.endIndex < visiblePageRange.startIndex
        ? []
        : pages.slice(
            visiblePageRange.startIndex,
            visiblePageRange.endIndex + 1
          ),
    [pages, visiblePageRange.endIndex, visiblePageRange.startIndex]
  );

  const visiblePageNumber = useMemo(() => {
    if (!enabled) return 1;
    const idx = Math.min(
      Math.max(0, pageCount - 1),
      Math.max(
        0,
        Math.floor(
          Math.max(0, scrollWindow.scrollTop) / Math.max(1, metrics.pageStride)
        )
      )
    );
    return introspector?.getDisplayPageNumber(idx) ?? idx + 1;
  }, [
    enabled,
    introspector,
    metrics.pageStride,
    pageCount,
    scrollWindow.scrollTop,
  ]);

  const printPageTops = useMemo(() => {
    const tops: number[] = new Array(pages.length);
    let cursor = 0;
    for (let i = 0; i < pages.length; i += 1) {
      tops[i] = cursor;
      cursor += pages[i]?.contentRect.height ?? 0;
    }
    return tops;
  }, [pages]);

  const hasRenderedFootnotes = Boolean(
    enabled &&
    renderFootnotes &&
    pages.some((p) => p.footnotes && p.footnotes.length > 0)
  );

  useIsomorphicLayoutEffect(() => {
    if (enabled && hasChromeBands) return;
    if (
      (lastChromeInsetsRef.current.headerHeight ?? 0) !== 0 ||
      (lastChromeInsetsRef.current.footerHeight ?? 0) !== 0
    ) {
      const zero: ChromeMarginInsets = { footerHeight: 0, headerHeight: 0 };
      lastChromeInsetsRef.current = zero;
      setChromeInsets(zero);
    }
  }, [enabled, hasChromeBands]);

  // Measure dynamic header/footer intrinsic height and expand effective top/bottom margins.
  useIsomorphicLayoutEffect(() => {
    const prev = prevChromeEpochInputsRef.current;
    if (
      !prev ||
      prev.enabled !== enabled ||
      prev.hasChromeBands !== hasChromeBands ||
      prev.mountedHost !== mountedHost ||
      prev.settings !== settings
    ) {
      chromeEpochRef.current.changes = 0;
      prevChromeEpochInputsRef.current = {
        enabled,
        hasChromeBands,
        mountedHost,
        settings,
      };
    }

    if (!enabled || !hasChromeBands) {
      return undefined;
    }

    const breaksEl = breaksRef.current;
    if (!breaksEl) return undefined;

    return attachChromeBandObservers({
      breaksEl,
      editableRef,
      editor,
      epochRef: chromeEpochRef,
      lastInsetsRef: lastChromeInsetsRef,
      mountedHost,
      setChromeInsets,
    });
  }, [
    editableRef,
    editor,
    enabled,
    hasChromeBands,
    mountedHost,
    settings,
    visiblePages,
  ]);

  const contextValue = useMemo<ComputedPaginationModel>(
    () => ({
      enabled,
      hostRef: effectiveHostRef,
      introspector,
      layout: snapshot,
      metrics,
      settings,
      surfaceRef,
      visiblePageNumber,
    }),
    [
      effectiveHostRef,
      enabled,
      introspector,
      metrics,
      settings,
      snapshot,
      visiblePageNumber,
    ]
  );

  const shellStyle: CSSProperties = enabled
    ? {
        minHeight: totalHeight,
        ...(hasVirtualizedChild ? { overflowAnchor: 'none' as const } : {}),
        overflowX: fitToContainer ? 'clip' : 'auto',
        position: 'relative',
        width: '100%',
        ...style,
      }
    : {
        display: 'contents',
        ...style,
      };

  const pageSurfacesOverlay = enabled
    ? React.createElement(
        'div',
        {
          'aria-hidden': 'true',
          'data-editor-page-surfaces': 'true',
          style: {
            height: totalHeight,
            left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
            pointerEvents: 'none',
            position: 'absolute',
            top: 0,
            width: surfaceWidth,
            zIndex: 0,
          },
        },
        visiblePages.map((pageItem) => {
          const pageLeft = (surfaceWidth - pageItem.width) / 2;
          const section = settings.sections?.[pageItem.sectionIndex];
          const renderProps: PaginationRenderPageProps = {
            ...(introspector ? { introspector } : {}),
            page: pageItem,
            pageCount,
            pageIndex: pageItem.index,
            ...(section !== undefined ? { section } : {}),
            sectionIndex: pageItem.sectionIndex,
            sectionPageIndex: pageItem.sectionPageIndex,
            settings,
          };
          const pageMarginTop = Math.round(pageItem.contentRect.top);
          const pageMarginBottom = Math.round(
            Math.max(
              0,
              pageItem.height -
                pageItem.contentRect.top -
                pageItem.contentRect.height
            )
          );

          return React.createElement(
            'div',
            {
              'data-editor-page-index': pageItem.index,
              'data-editor-page-margin-bottom': pageMarginBottom,
              'data-editor-page-margin-top': pageMarginTop,
              'data-editor-page-surface': 'true',
              key: pageItem.index,
              style: {
                height: pageItem.height,
                left: pageLeft,
                position: 'absolute',
                top: pageItem.top,
                width: pageItem.width,
              },
            },
            renderPage
              ? renderPage(renderProps)
              : React.createElement('div', {
                  style: {
                    backgroundColor:
                      'var(--editor-page-surface, var(--background, #ffffff))',
                    boxShadow:
                      'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                    height: '100%',
                    width: '100%',
                  },
                })
          );
        })
      )
    : null;

  const pageBreaksOverlay = enabled
    ? React.createElement(
        'div',
        {
          'data-editor-page-breaks': 'true',
          ref: breaksRef,
          style: {
            height: totalHeight,
            left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
            pointerEvents: 'none',
            position: 'absolute',
            top: 0,
            width: surfaceWidth,
            zIndex: 1,
          },
        },
        visiblePages.map((pageItem) => {
          const pageLeft = (surfaceWidth - pageItem.width) / 2;
          const headerHeight = pageItem.contentRect.top;
          const footerHeight = Math.max(
            0,
            pageItem.height -
              pageItem.contentRect.top -
              pageItem.contentRect.height
          );
          const section = settings.sections?.[pageItem.sectionIndex];
          const renderProps: PaginationRenderPageProps = {
            ...(introspector ? { introspector } : {}),
            page: pageItem,
            pageCount,
            pageIndex: pageItem.index,
            ...(section !== undefined ? { section } : {}),
            sectionIndex: pageItem.sectionIndex,
            sectionPageIndex: pageItem.sectionPageIndex,
            settings,
          };

          return React.createElement(
            React.Fragment,
            { key: pageItem.index },
            renderHeader
              ? React.createElement(
                  'div',
                  {
                    'data-editor-page-header': pageItem.index,
                    style: {
                      height: headerHeight,
                      left: pageLeft,
                      overflow: 'hidden',
                      pointerEvents: 'auto',
                      position: 'absolute',
                      top: pageItem.top,
                      width: pageItem.width,
                    },
                  },
                  renderHeader(renderProps)
                )
              : null,
            renderFootnotes &&
              introspector &&
              pageItem.footnoteRect &&
              pageItem.footnotes &&
              pageItem.footnotes.length > 0
              ? React.createElement(
                  'div',
                  {
                    'data-editor-page-footnotes': pageItem.index,
                    style: {
                      '--editor-fn-print-height': `${pageItem.footnoteRect.height}px`,
                      '--editor-fn-print-top': `${(printPageTops[pageItem.index] ?? 0) + (pageItem.footnoteRect.top - pageItem.contentRect.top)}px`,
                      height: pageItem.footnoteRect.height,
                      left: pageLeft + pageItem.footnoteRect.left,
                      overflow:
                        pageItem.footnotes.reduce(
                          (sum, fn) => sum + fn.height,
                          0
                        ) >
                        pageItem.footnoteRect.height + 1
                          ? 'auto'
                          : 'hidden',
                      pointerEvents: 'auto',
                      position: 'absolute',
                      top: pageItem.top + pageItem.footnoteRect.top,
                      width: pageItem.footnoteRect.width,
                    } as CSSProperties,
                  },
                  renderFootnotes({
                    footnotes: pageItem.footnotes,
                    introspector,
                    page: pageItem,
                    pageCount,
                    rect: pageItem.footnoteRect,
                    ...(section !== undefined ? { section } : {}),
                    sectionIndex: pageItem.sectionIndex,
                    sectionPageIndex: pageItem.sectionPageIndex,
                    settings,
                  })
                )
              : null,
            renderFooter
              ? React.createElement(
                  'div',
                  {
                    'data-editor-page-footer': pageItem.index,
                    style: {
                      height: footerHeight,
                      left: pageLeft,
                      overflow: 'hidden',
                      pointerEvents: 'auto',
                      position: 'absolute',
                      top: pageItem.top + pageItem.height - footerHeight,
                      width: pageItem.width,
                    },
                  },
                  renderFooter(renderProps)
                )
              : null,
            pageItem.index < pageCount - 1
              ? React.createElement('div', {
                  'aria-hidden': 'true',
                  'data-editor-page-gutter': pageItem.index,
                  style: {
                    backgroundColor: 'var(--editor-page-gutter, transparent)',
                    height: effectivePageGap,
                    left: pageLeft,
                    pointerEvents: 'none',
                    position: 'absolute',
                    top: pageItem.top + pageItem.height,
                    width: pageItem.width,
                  },
                })
              : null
          );
        })
      )
    : null;

  const shellElement = React.createElement(
    'div',
    {
      ...props,
      className,
      'data-editor-has-footnotes': hasRenderedFootnotes ? 'true' : undefined,
      'data-editor-paged': enabled ? 'true' : undefined,
      'data-editor-pagination-shell': 'true',
      ref: surfaceRef,
      style: shellStyle,
    },
    pageSurfacesOverlay,
    React.createElement(
      PaginationViewportBridgeContext.Provider,
      { value: paginationBridge },
      children
    ),
    pageBreaksOverlay
  );

  const bodyElement = fitToContainer
    ? React.createElement(
        'div',
        {
          ref: fitContainerRef,
          style: {
            marginInline: 'auto',
            minWidth: 0,
            position: 'relative',
            width: '100%',
          },
        },
        React.createElement(
          'div',
          {
            'data-page-fit-sizer': '',
            style: isFitZoomed
              ? {
                  height:
                    fitScaledHeight > 0 ? `${fitScaledHeight}px` : undefined,
                  position: 'relative',
                  width: '100%',
                }
              : { position: 'relative' },
          },
          React.createElement(
            'div',
            {
              'data-page-fit-content': '',
              'data-page-zoom': String(fitZoom),
              ref: fitContentRef,
              style: isFitZoomed
                ? {
                    left: '50%',
                    position: 'absolute',
                    top: 0,
                    transform: `translateX(-50%) scale(${fitZoom})`,
                    transformOrigin: 'top center',
                    width: `${fitUnscaledWidth}px`,
                  }
                : undefined,
            },
            shellElement
          )
        )
      )
    : shellElement;

  return React.createElement(
    TableRowPageBreakContext.Provider,
    { value: rowBreakStore },
    React.createElement(
      PaginationContext.Provider,
      { value: contextValue },
      bodyElement
    )
  );
}

const PaginationContentNestingContext = createContext(false);

function resolveWrappedRootKey(
  children: ReactNode,
  editor: Editor | null,
  depth = 0
): string {
  if (depth < 8) {
    let found: string | null = null;
    React.Children.forEach(children, (child) => {
      if (found !== null || !React.isValidElement(child)) return;
      const props = child.props as Readonly<Record<string, unknown>> | null;
      if (props && typeof props['data-editor-root'] === 'string') {
        found = props['data-editor-root'];
        return;
      }
      if (props && 'children' in props && props.children !== undefined) {
        const nested = resolveWrappedRootKey(
          props.children as ReactNode,
          null,
          depth + 1
        );
        if (nested) found = nested;
      }
    });
    if (found !== null) return found;
  }
  return editor ? (editor.read.view.root() ?? 'main') : '';
}

function PaginationFootnoteOrdinalsBridge({
  editableRef,
  enabled,
}: Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}>): null {
  const editor = useOptionalEditor();
  const layout = usePageLayout(editableRef);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    if (!enabled || !layout) {
      setPagedFootnoteOrdinals(editor, null);
      return undefined;
    }
    const ordinals = new Map<string, number>();
    for (const page of layout.pages) {
      let pageOrdinal = 1;
      for (const item of page.footnotes ?? []) {
        ordinals.set(item.id, pageOrdinal);
        pageOrdinal += 1;
      }
    }
    setPagedFootnoteOrdinals(editor, ordinals);
    return undefined;
  }, [editor, enabled, layout]);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    return () => {
      setPagedFootnoteOrdinals(editor, null);
    };
  }, [editor]);

  return null;
}

/** Wraps editor content inside a paginated layout host and manages page slicing. */
export function PaginationContent({
  budget,
  children,
  className,
  enabled,
  fitToContainer = false,
  flow,
  matchRoot,
  page,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
  ...props
}: PaginationContentProps): ReactElement {
  const editor = useOptionalEditor();
  const editableRef = useEditableRef();
  const alreadyNested = useContext(PaginationContentNestingContext);
  const currentRoot = resolveWrappedRootKey(children, editor) || 'main';
  const isPaginatedRoot =
    !alreadyNested &&
    (matchRoot ? matchRoot(currentRoot) : currentRoot === 'main');

  const needsEnabledStore = enabled === undefined && isPaginatedRoot;
  const subscribeEnabledStore = useCallback(
    (onStoreChange: () => void) =>
      needsEnabledStore
        ? subscribePaginationPluginStore(editor, onStoreChange)
        : NOOP,
    [editor, needsEnabledStore]
  );
  const readEnabledSnapshot = useCallback(
    () =>
      needsEnabledStore ? readPaginationPluginState(editor).enabled : true,
    [editor, needsEnabledStore]
  );
  const storeEnabled = useSyncExternalStore(
    subscribeEnabledStore,
    readEnabledSnapshot,
    readEnabledSnapshot
  );
  const effectiveEnabled = enabled ?? storeEnabled;

  useIsomorphicLayoutEffect(() => {
    if (!editor || !isPaginatedRoot) return undefined;
    setPagedFootnoteHostActive(editor, effectiveEnabled);
    return () => {
      setPagedFootnoteHostActive(editor, false);
    };
  }, [editor, effectiveEnabled, isPaginatedRoot]);

  if (!isPaginatedRoot) {
    return React.createElement(React.Fragment, null, children);
  }

  const effectiveFlow =
    flow ?? (editor ? resolveContributedPaginationFlow(editor) : undefined);
  const contributedFootnotesRenderer =
    renderFootnotes === undefined && editor
      ? resolveContributedFootnotesRenderer(editor)
      : undefined;
  const effectiveRenderFootnotes =
    renderFootnotes ??
    (contributedFootnotesRenderer
      ? (fnProps: PaginationRenderFootnotesProps) =>
          contributedFootnotesRenderer({
            footnotes: fnProps.footnotes,
            pageCount: fnProps.pageCount,
            pageIndex: fnProps.page.index,
            rect: fnProps.rect,
            sectionIndex: fnProps.sectionIndex,
            sectionPageIndex: fnProps.sectionPageIndex,
          }) as ReactNode
      : undefined);

  return React.createElement(
    PaginationContentNestingContext.Provider,
    { value: true },
    React.createElement(PaginationFootnoteOrdinalsBridge, {
      editableRef,
      enabled: effectiveEnabled,
    }),
    React.createElement(
      PaginationSurface,
      {
        ...props,
        budget,
        className,
        'data-pagination-content': 'true',
        editableRef,
        enabled,
        fitToContainer,
        flow: effectiveFlow,
        page,
        renderFooter,
        renderFootnotes: effectiveRenderFootnotes,
        renderHeader,
        renderPage,
        style,
      },
      children
    )
  );
}

/** Positions overlay content anchored to a specific page frame or content box. */
export function PageOverlay({
  anchor = 'page',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
  ...rest
}: PageOverlayProps): ReactElement | null {
  const targetRef = useResolvedEditableRef(editableRef);
  const box = usePageBox({ editableRef, enabled, pageIndex });
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!enabled || !box?.trapped) {
      setPortalHost((prev) => (prev === null ? prev : null));
      return;
    }
    const nextHost =
      targetRef?.current?.ownerDocument?.body ??
      (typeof document !== 'undefined' ? document.body : null);
    setPortalHost((prev) => (prev === nextHost ? prev : nextHost));
  }, [box?.trapped, enabled, targetRef]);

  if (!enabled || !box) return null;

  const rect =
    anchor === 'content'
      ? box.contentRect
      : anchor === 'visible-content'
        ? (box.visibleContentRect ?? null)
        : anchor === 'visible-page'
          ? (box.visiblePageRect ?? null)
          : box.pageRect;
  if (!rect) return null;

  const content = typeof children === 'function' ? children(box) : children;
  if (content === null || content === undefined) return null;

  const portalTarget = box.trapped
    ? (portalHost ?? (typeof document !== 'undefined' ? document.body : null))
    : null;
  const isPortaled = portalTarget !== null;

  const overlay = React.createElement(
    'div',
    {
      ...rest,
      className,
      'data-page-overlay': 'true',
      'data-page-overlay-anchor': anchor,
      ...(isPortaled ? { 'data-page-overlay-portaled': 'true' } : {}),
      'data-slot': dataSlot,
      style: {
        height: rect.height,
        left: rect.left,
        position: 'fixed',
        top: rect.top,
        width: rect.width,
        ...style,
      },
    },
    content
  );

  return isPortaled ? createPortal(overlay, portalTarget) : overlay;
}

/** Resolves the active editable element ref from explicit input, pagination, or editor context. */
export function useResolvedEditableRef(
  editableRef?: RefObject<HTMLElement | null>
): RefObject<HTMLElement | null> | undefined {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const editorEditableRef = useEditableRef();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (editableRef || ctx?.hostRef || !editor) return NOOP;
      const entry = getPrimaryEditableRefEntry(editor);
      entry.listeners.add(onStoreChange);
      return () => {
        entry.listeners.delete(onStoreChange);
      };
    },
    [ctx?.hostRef, editableRef, editor]
  );

  const getSnapshot = useCallback(
    (): RefObject<HTMLElement | null> =>
      editableRef ??
      ctx?.hostRef ??
      (editor ? getActivePrimaryEditableRef(editor) : EMPTY_EDITABLE_REF),
    [ctx?.hostRef, editableRef, editor]
  );

  const primaryRef = useSyncExternalStore(
    subscribe,
    getSnapshot,
    GET_EMPTY_EDITABLE_REF
  );

  if (editableRef) return editableRef;
  if (ctx?.hostRef) return ctx.hostRef;
  if (primaryRef !== EMPTY_EDITABLE_REF) return primaryRef;
  return editor ? editorEditableRef : undefined;
}

/** Returns whether the component renders inside a PaginationContent container. */
export function useIsInsidePagination(): boolean {
  return useContext(PaginationContentNestingContext);
}

/** Subscribes to the latest computed pagination layout snapshot. */
export function usePageLayout(
  editableRef?: RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  const ctx = useContext(PaginationContext);
  const targetRef = useResolvedEditableRef(editableRef);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!targetRef) return NOOP;
      const watcher: RefWatcher = {
        kind: 'snapshot',
        listener: onStoreChange,
        ref: targetRef,
      };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      store?.listeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.listeners.delete(onStoreChange);
      };
    },
    [targetRef]
  );

  const getSnapshot = useCallback((): PageLayoutSnapshot | null => {
    const host = targetRef?.current;
    if (host) {
      return HOST_LAYOUT_STORES.get(host)?.snapshot ?? null;
    }
    return editableRef ? null : (ctx?.layout ?? null);
  }, [ctx?.layout, editableRef, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Subscribes to the layout introspector for querying block page locations. */
export function useLayoutIntrospector(
  editableRef?: RefObject<HTMLElement | null>
): ReactLayoutIntrospector | null {
  const ctx = useContext(PaginationContext);
  const targetRef = useResolvedEditableRef(editableRef);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!targetRef) return NOOP;
      const watcher: RefWatcher = {
        kind: 'introspector',
        listener: onStoreChange,
        ref: targetRef,
      };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      store?.introspectorListeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.introspectorListeners.delete(onStoreChange);
      };
    },
    [targetRef]
  );

  const getSnapshot = useCallback((): ReactLayoutIntrospector | null => {
    const host = targetRef?.current;
    if (host) {
      return HOST_LAYOUT_STORES.get(host)?.introspector ?? null;
    }
    return editableRef ? null : (ctx?.introspector ?? null);
  }, [ctx?.introspector, editableRef, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Returns the paginated page index and slice location of a block key. */
export function usePageOfBlock(
  key?: NodeKey | string | null,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const ctx = useContext(PaginationContext);
  const targetRef = useResolvedEditableRef(editableRef);
  const keyStr = key !== undefined && key !== null ? String(key) : '';

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!keyStr || !targetRef) return NOOP;
      const watcher: RefWatcher = {
        key: keyStr,
        kind: 'key',
        listener: onStoreChange,
        ref: targetRef,
      };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      let keySubs = store?.keyListeners.get(keyStr);
      if (store && !keySubs) {
        keySubs = new Set();
        store.keyListeners.set(keyStr, keySubs);
      }
      keySubs?.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        if (store && keySubs) {
          keySubs.delete(onStoreChange);
          if (keySubs.size === 0) {
            store.keyListeners.delete(keyStr);
          }
        }
      };
    },
    [keyStr, targetRef]
  );

  const getSnapshot = useCallback((): PageBlockLocation | null => {
    if (!keyStr) return null;
    const host = targetRef?.current;
    if (host) {
      return (
        HOST_LAYOUT_STORES.get(host)?.introspector?.getPageOfBlock(keyStr) ??
        null
      );
    }
    return editableRef
      ? null
      : (ctx?.introspector?.getPageOfBlock(keyStr) ?? null);
  }, [ctx?.introspector, editableRef, keyStr, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Resolves the running header or footer marker text for a given page index. */
export function useRunningMarker(
  pageIndex?: number,
  kind?: string,
  policyOrOptions?:
    | PageRunningMarkerPolicy
    | Readonly<{
        editableRef?: RefObject<HTMLElement | null>;
        policy?: PageRunningMarkerPolicy;
      }>
): string | null {
  const ctx = useContext(PaginationContext);
  const editableRef =
    typeof policyOrOptions === 'object' && policyOrOptions !== null
      ? policyOrOptions.editableRef
      : undefined;
  const policy: PageRunningMarkerPolicy =
    typeof policyOrOptions === 'string'
      ? policyOrOptions
      : (policyOrOptions?.policy ?? 'last');
  const targetRef = useResolvedEditableRef(editableRef);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!kind || pageIndex === undefined || !targetRef) return NOOP;
      const watcher: RefWatcher = {
        kind: 'marker',
        listener: onStoreChange,
        ref: targetRef,
      };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      store?.markerListeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.markerListeners.delete(onStoreChange);
      };
    },
    [kind, pageIndex, targetRef]
  );

  const getSnapshot = useCallback((): string | null => {
    if (!kind || pageIndex === undefined) return null;
    const host = targetRef?.current;
    const intro = host
      ? (HOST_LAYOUT_STORES.get(host)?.introspector ?? null)
      : editableRef
        ? null
        : (ctx?.introspector ?? null);
    return intro ? intro.getRunningMarker(pageIndex, kind, policy) : null;
  }, [ctx?.introspector, editableRef, kind, pageIndex, policy, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Returns the page break offset applied to a table row element during pagination. */
export function useTableRowPageBreak(element?: ElementNode): number {
  const store = useContext(TableRowPageBreakContext);
  const editor = useOptionalEditor();
  const rawKey = store && editor && element ? editor.read.key(element) : null;
  const key = rawKey !== null && rawKey !== undefined ? String(rawKey) : '';

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store && key ? store.subscribe(key, onStoreChange) : NOOP_SUBSCRIBE(),
    [key, store]
  );

  const getSnapshot = useCallback(
    () => (store && key ? store.get(key) : 0),
    [key, store]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_ZERO);
}

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;
const OVERFLOW_CLIP_RE = /\b(?:auto|clip|hidden|scroll)\b/;
const DIRECT_SCAN_PAGE_LIMIT = 6;
const VISIBLE_SEARCH_OVERSCAN = 2;

type PageBoxSyncReason =
  | 'init'
  | 'layout'
  | 'mutation'
  | 'resize'
  | 'scroll'
  | 'transition';

type CachedOverflowClip = Readonly<{
  axes: Readonly<{ x: boolean; y: boolean }>;
  el: HTMLElement;
  explicitlyCollapsed: boolean;
}>;

type CachedEditablePadding = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type CachedHostClassification = Readonly<{
  clipAncestors: readonly CachedOverflowClip[];
  editablePadding: CachedEditablePadding;
  surfacesContainer: HTMLElement | null;
  trap: HTMLElement | null;
}>;

type SinglePageGeometry = Readonly<{
  pageIndex: number;
  pageRect: ViewportRect;
  pageSurface: HTMLElement | null;
  scaleX: number;
  scaleY: number;
}>;

type HostFrameCache = Readonly<{
  classification: CachedHostClassification;
  clipRect: ViewportRect | null;
  containerDomRect: DOMRect | null;
  editableDomRect: DOMRect;
  layout: PageLayoutSnapshot | null;
  surfaceWidth: number;
  totalHeight: number;
  trapDomRect: DOMRect | null;
}>;

type PageBoxSubscriber = {
  fallbackPageIndex: number;
  lastBox: PageBox | null;
  notify: (next: PageBox | null) => void;
  pageIndex: number | 'visible';
};

type HostPageBoxStore = {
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
  resizeObserver: ResizeObserver | null;
  subscribers: Set<PageBoxSubscriber>;
  sync: (reason: PageBoxSyncReason) => void;
};

const HOST_PAGE_BOX_STORES = new WeakMap<HTMLElement, HostPageBoxStore>();

const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  Object.freeze({
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
    x: left,
    y: top,
  });

const normalizePageBoxScale = (raw: number): number =>
  Number.isFinite(raw) && raw > 0.01 ? Math.round(raw * 10_000) / 10_000 : 1;

const isSameViewportRect = (
  a: ViewportRect | null | undefined,
  b: ViewportRect | null | undefined
): boolean => {
  const left = a ?? null;
  const right = b ?? null;
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.left === right.left &&
      left.top === right.top &&
      left.width === right.width &&
      left.height === right.height)
  );
};

const isSamePageBoxMargins = (a: PageBoxMargins, b: PageBoxMargins): boolean =>
  a === b ||
  (a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left);

const isSamePageBox = (a: PageBox | null, b: PageBox | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.mode === b.mode &&
    a.pageIndex === b.pageIndex &&
    a.effectiveScale === b.effectiveScale &&
    a.scaleX === b.scaleX &&
    a.scaleY === b.scaleY &&
    a.trapped === b.trapped &&
    isSamePageBoxMargins(a.margins, b.margins) &&
    isSameViewportRect(a.pageRect, b.pageRect) &&
    isSameViewportRect(a.contentRect, b.contentRect) &&
    isSameViewportRect(a.clipRect, b.clipRect) &&
    isSameViewportRect(a.visiblePageRect, b.visiblePageRect) &&
    isSameViewportRect(a.visibleContentRect, b.visibleContentRect));

const createPageBoxMargins = (
  pageRect: ViewportRect,
  contentRect: ViewportRect
): PageBoxMargins =>
  Object.freeze({
    bottom: Math.max(0, pageRect.bottom - contentRect.bottom),
    left: Math.max(0, contentRect.left - pageRect.left),
    right: Math.max(0, pageRect.right - contentRect.right),
    top: Math.max(0, contentRect.top - pageRect.top),
  });

const intersectViewportRect = (
  a: ViewportRect,
  b: ViewportRect | null
): ViewportRect | null => {
  if (!b) return a;

  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);

  if (right - left <= 0 || bottom - top <= 0) return null;

  return createViewportRect(left, top, right, bottom);
};

const isFixedContainingBlock = (
  element: HTMLElement,
  computed: CSSStyleDeclaration | undefined
): boolean => {
  const transform = computed?.transform || element.style.transform;
  if (transform && transform !== 'none') return true;

  const perspective = computed?.perspective || element.style.perspective;
  if (perspective && perspective !== 'none') return true;

  const filter = computed?.filter || element.style.filter;
  if (filter && filter !== 'none') return true;

  const backdropFilter =
    computed?.backdropFilter || element.style.backdropFilter;
  if (backdropFilter && backdropFilter !== 'none') return true;

  const contain = computed?.contain || element.style.contain;
  if (contain && FIXED_CONTAIN_RE.test(contain)) return true;

  const willChange = computed?.willChange || element.style.willChange;
  return Boolean(willChange && FIXED_WILL_CHANGE_RE.test(willChange));
};

const findPageSurfacesContainer = (
  editable: HTMLElement
): HTMLElement | null => {
  const shell = editable.closest<HTMLElement>(
    '[data-editor-pagination-shell="true"]'
  );
  return (
    shell?.querySelector<HTMLElement>(
      ':scope > [data-editor-page-surfaces="true"]'
    ) ?? null
  );
};

const findPageSurface = (
  surfacesContainer: HTMLElement | null,
  pageIndex: number
): HTMLElement | null =>
  surfacesContainer?.querySelector<HTMLElement>(
    `:scope > [data-editor-page-surface="true"][data-editor-page-index="${pageIndex}"]`
  ) ?? null;

const classifyPageBoxHost = (
  editable: HTMLElement
): CachedHostClassification => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  let trap: HTMLElement | null = null;
  const clipAncestors: CachedOverflowClip[] = [];

  for (
    let parent = editable.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    const computed = view?.getComputedStyle?.(parent);

    if (isFixedContainingBlock(parent, computed)) {
      trap = parent;
    }

    const overflow = computed?.overflow || parent.style.overflow;
    const overflowX = computed?.overflowX || parent.style.overflowX || overflow;
    const overflowY = computed?.overflowY || parent.style.overflowY || overflow;
    const x = Boolean(overflowX && OVERFLOW_CLIP_RE.test(overflowX));
    const y = Boolean(overflowY && OVERFLOW_CLIP_RE.test(overflowY));

    if (x || y) {
      const explicitlyCollapsed =
        computed?.display === 'none' ||
        parent.style.width === '0px' ||
        parent.style.height === '0px';

      clipAncestors.push({
        axes: { x, y },
        el: parent,
        explicitlyCollapsed,
      });
    }
  }

  const editableComputed = view?.getComputedStyle?.(editable);
  const editablePadding: CachedEditablePadding = {
    bottom: Number.parseFloat(editableComputed?.paddingBottom || '0') || 0,
    left: Number.parseFloat(editableComputed?.paddingLeft || '0') || 0,
    right: Number.parseFloat(editableComputed?.paddingRight || '0') || 0,
    top: Number.parseFloat(editableComputed?.paddingTop || '0') || 0,
  };

  return {
    clipAncestors,
    editablePadding,
    surfacesContainer: findPageSurfacesContainer(editable),
    trap,
  };
};

const measureClipRectFromCache = (
  classification: CachedHostClassification,
  doc: Document
): ViewportRect | null => {
  const view = doc.defaultView;
  const viewportWidth =
    doc.documentElement.clientWidth || view?.innerWidth || 0;
  const viewportHeight =
    doc.documentElement.clientHeight || view?.innerHeight || 0;

  let left = viewportWidth > 0 ? 0 : Number.NEGATIVE_INFINITY;
  let top = viewportHeight > 0 ? 0 : Number.NEGATIVE_INFINITY;
  let right = viewportWidth > 0 ? viewportWidth : Number.POSITIVE_INFINITY;
  let bottom = viewportHeight > 0 ? viewportHeight : Number.POSITIVE_INFINITY;
  let hasBounds = viewportWidth > 0 && viewportHeight > 0;

  for (const clip of classification.clipAncestors) {
    if (!clip.el.isConnected) continue;

    const rect = clip.el.getBoundingClientRect();

    // Skip unmeasured 0x0 wrapper elements in non-layout DOM test environments.
    if (rect.width <= 0 && rect.height <= 0 && !clip.explicitlyCollapsed) {
      continue;
    }

    if (clip.axes.x) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
      hasBounds = true;
    }
    if (clip.axes.y) {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
      hasBounds = true;
    }
  }

  if (
    !hasBounds ||
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return null;
  }

  if (right - left <= 0 || bottom - top <= 0) {
    return createViewportRect(left, top, left, top);
  }

  return createViewportRect(left, top, right, bottom);
};

const measurePagedSheetGeometry = (
  frame: HostFrameCache,
  editable: HTMLElement,
  pageIndex: number
): SinglePageGeometry | null => {
  const { containerDomRect, editableDomRect, layout } = frame;
  if (!layout) return null;

  const page = layout.pages[pageIndex];
  if (!page) return null;

  const pageSurface = findPageSurface(
    frame.classification.surfacesContainer,
    pageIndex
  );
  const surfaceDomRect = pageSurface?.getBoundingClientRect();

  if (surfaceDomRect && surfaceDomRect.width > 0 && surfaceDomRect.height > 0) {
    const pageRect = createViewportRect(
      surfaceDomRect.left,
      surfaceDomRect.top,
      surfaceDomRect.right,
      surfaceDomRect.bottom
    );

    return {
      pageIndex,
      pageRect,
      pageSurface,
      scaleX:
        page.width > 0 ? normalizePageBoxScale(pageRect.width / page.width) : 1,
      scaleY:
        page.height > 0
          ? normalizePageBoxScale(pageRect.height / page.height)
          : 1,
    };
  }

  if (
    containerDomRect &&
    containerDomRect.width > 0 &&
    containerDomRect.height > 0
  ) {
    const surfaceWidth = frame.surfaceWidth || page.width;
    const totalHeight = frame.totalHeight || page.height;
    const scaleX =
      surfaceWidth > 0
        ? normalizePageBoxScale(containerDomRect.width / surfaceWidth)
        : 1;
    const scaleY =
      totalHeight > 0
        ? normalizePageBoxScale(containerDomRect.height / totalHeight)
        : scaleX;
    const pageLeft =
      containerDomRect.left + ((surfaceWidth - page.width) / 2) * scaleX;
    const pageTop = containerDomRect.top + page.top * scaleY;

    return {
      pageIndex,
      pageRect: createViewportRect(
        pageLeft,
        pageTop,
        pageLeft + page.width * scaleX,
        pageTop + page.height * scaleY
      ),
      pageSurface,
      scaleX,
      scaleY,
    };
  }

  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return null;
  }

  const scaleX =
    page.width > 0
      ? normalizePageBoxScale(editableDomRect.width / page.width)
      : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizePageBoxScale(editableDomRect.height / editable.offsetHeight)
      : frame.totalHeight > 0
        ? normalizePageBoxScale(editableDomRect.height / frame.totalHeight)
        : scaleX;
  const pageTop = editableDomRect.top + page.top * scaleY;

  return {
    pageIndex,
    pageRect: createViewportRect(
      editableDomRect.left,
      pageTop,
      editableDomRect.left + page.width * scaleX,
      pageTop + page.height * scaleY
    ),
    pageSurface,
    scaleX,
    scaleY,
  };
};

const collectVisibleCandidateIndices = (
  frame: HostFrameCache,
  fallbackPageIndex: number
): readonly number[] => {
  const { clipRect, containerDomRect, layout, totalHeight } = frame;
  if (!layout || layout.pages.length === 0) return [];

  const count = layout.pages.length;
  if (count <= DIRECT_SCAN_PAGE_LIMIT) {
    return Array.from({ length: count }, (_, idx) => idx);
  }

  if (!clipRect) {
    return [Math.max(0, Math.min(fallbackPageIndex, count - 1))];
  }

  let originTop: number | null = null;
  let rawScaleY: number | null = null;

  if (
    containerDomRect &&
    containerDomRect.width > 0 &&
    containerDomRect.height > 0 &&
    totalHeight > 0
  ) {
    originTop = containerDomRect.top;
    rawScaleY = containerDomRect.height / totalHeight;
  } else if (
    frame.editableDomRect.width > 0 &&
    frame.editableDomRect.height > 0 &&
    totalHeight > 0
  ) {
    originTop = frame.editableDomRect.top;
    rawScaleY = frame.editableDomRect.height / totalHeight;
  }

  if (
    originTop !== null &&
    rawScaleY !== null &&
    Number.isFinite(rawScaleY) &&
    rawScaleY > 0.001
  ) {
    const startY = (clipRect.top - originTop) / rawScaleY;
    const endY = (clipRect.bottom - originTop) / rawScaleY;
    const range = findPageRangeInBounds(
      layout.pages,
      startY,
      endY,
      VISIBLE_SEARCH_OVERSCAN
    );
    const indices: number[] = [];
    for (let idx = range.startIndex; idx <= range.endIndex; idx += 1) {
      indices.push(idx);
    }
    return indices;
  }

  const { surfacesContainer } = frame.classification;
  if (surfacesContainer) {
    const mounted = surfacesContainer.querySelectorAll<HTMLElement>(
      ':scope > [data-editor-page-surface="true"]'
    );
    const indices: number[] = [];
    for (const el of mounted) {
      const parsed = Number.parseInt(
        el.getAttribute('data-editor-page-index') ?? '',
        10
      );
      if (Number.isInteger(parsed) && parsed >= 0 && parsed < count) {
        indices.push(parsed);
      }
    }
    if (indices.length > 0) return indices;
  }

  return [Math.max(0, Math.min(fallbackPageIndex, count - 1))];
};

const computeBoxForSubscriber = (
  frame: HostFrameCache,
  editable: HTMLElement,
  sub: PageBoxSubscriber
): Readonly<{ box: PageBox | null; pageSurface: HTMLElement | null }> => {
  const { classification, clipRect, layout } = frame;
  const trapped = classification.trap !== null;
  const trackVisible = sub.pageIndex === 'visible';
  const targetPageIndex =
    sub.pageIndex === 'visible' ? sub.fallbackPageIndex : sub.pageIndex;

  if (layout && layout.pages.length > 0) {
    let chosen: SinglePageGeometry | null = null;

    if (trackVisible) {
      const candidates = collectVisibleCandidateIndices(
        frame,
        sub.fallbackPageIndex
      );
      let bestOverlap = 0;

      for (const idx of candidates) {
        const candidate = measurePagedSheetGeometry(frame, editable, idx);
        if (!candidate) continue;

        if (!clipRect) {
          if (idx === sub.fallbackPageIndex || chosen === null) {
            chosen = candidate;
            if (idx === sub.fallbackPageIndex) break;
          }
          continue;
        }

        const overlap =
          Math.min(candidate.pageRect.bottom, clipRect.bottom) -
          Math.max(candidate.pageRect.top, clipRect.top);

        if (
          overlap > bestOverlap + 0.5 ||
          (overlap > 0 &&
            Math.abs(overlap - bestOverlap) <= 0.5 &&
            idx === sub.fallbackPageIndex)
        ) {
          bestOverlap = overlap;
          chosen = candidate;
        }
      }

      if (!chosen) {
        const safeFallback = Math.max(
          0,
          Math.min(sub.fallbackPageIndex, layout.pages.length - 1)
        );
        chosen = measurePagedSheetGeometry(frame, editable, safeFallback);
      }
    } else {
      chosen = measurePagedSheetGeometry(frame, editable, targetPageIndex);
    }

    if (!chosen) {
      return { box: null, pageSurface: null };
    }

    const page = layout.pages[chosen.pageIndex];
    if (!page) {
      return { box: null, pageSurface: null };
    }

    const { pageRect, scaleX, scaleY } = chosen;
    const effectiveScale =
      page.width > 0
        ? normalizePageBoxScale(pageRect.width / page.width)
        : scaleY;
    const contentLeft = pageRect.left + page.contentRect.left * scaleX;
    const contentTop = pageRect.top + page.contentRect.top * scaleY;
    const contentRect = createViewportRect(
      contentLeft,
      contentTop,
      contentLeft + page.contentRect.width * scaleX,
      contentTop + page.contentRect.height * scaleY
    );

    return {
      box: Object.freeze({
        clipRect,
        contentRect,
        effectiveScale,
        margins: createPageBoxMargins(pageRect, contentRect),
        mode: 'paged' as const,
        pageIndex: chosen.pageIndex,
        pageRect,
        scaleX,
        scaleY,
        trapped,
        visibleContentRect: intersectViewportRect(contentRect, clipRect),
        visiblePageRect: intersectViewportRect(pageRect, clipRect),
      }),
      pageSurface: chosen.pageSurface,
    };
  }

  if (!trackVisible && targetPageIndex !== 0) {
    return { box: null, pageSurface: null };
  }

  const { editableDomRect, trapDomRect } = frame;
  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return { box: null, pageSurface: null };
  }

  const { trap } = classification;
  const scaleX =
    editable.offsetWidth > 0
      ? normalizePageBoxScale(editableDomRect.width / editable.offsetWidth)
      : trap && trap.offsetWidth > 0 && trapDomRect
        ? normalizePageBoxScale(trapDomRect.width / trap.offsetWidth)
        : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizePageBoxScale(editableDomRect.height / editable.offsetHeight)
      : trap && trap.offsetHeight > 0 && trapDomRect
        ? normalizePageBoxScale(trapDomRect.height / trap.offsetHeight)
        : 1;

  const pageRect = createViewportRect(
    editableDomRect.left,
    editableDomRect.top,
    editableDomRect.right,
    editableDomRect.bottom
  );
  const { editablePadding } = classification;
  const contentLeft = pageRect.left + editablePadding.left * scaleX;
  const contentTop = pageRect.top + editablePadding.top * scaleY;
  const contentRight = Math.max(
    contentLeft,
    pageRect.right - editablePadding.right * scaleX
  );
  const contentBottom = Math.max(
    contentTop,
    pageRect.bottom - editablePadding.bottom * scaleY
  );
  const contentRect = createViewportRect(
    contentLeft,
    contentTop,
    contentRight,
    contentBottom
  );

  return {
    box: Object.freeze({
      clipRect,
      contentRect,
      effectiveScale: scaleX,
      margins: createPageBoxMargins(pageRect, contentRect),
      mode: 'pageless' as const,
      pageIndex: 0,
      pageRect,
      scaleX,
      scaleY,
      trapped,
      visibleContentRect: intersectViewportRect(contentRect, clipRect),
      visiblePageRect: intersectViewportRect(pageRect, clipRect),
    }),
    pageSurface: null,
  };
};

const reconcilePageBoxResizeTargets = (
  store: HostPageBoxStore,
  desired: ReadonlySet<HTMLElement>
) => {
  const observer = store.resizeObserver;
  if (!observer) return;

  for (const existing of store.observedResizeTargets) {
    if (!desired.has(existing)) {
      observer.unobserve(existing);
      store.observedResizeTargets.delete(existing);
    }
  }

  for (const target of desired) {
    if (!store.observedResizeTargets.has(target)) {
      observer.observe(target);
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

  const ResizeObserverConstructor =
    view?.ResizeObserver ??
    (typeof ResizeObserver === 'function' ? ResizeObserver : null);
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
    resizeObserver: null,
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

  const onResize = () => sync('resize');
  const onScroll = () => sync('scroll');
  const onMutation = () => sync('mutation');
  const onTransition = () => sync('transition');

  store.resizeObserver = ResizeObserverConstructor
    ? new ResizeObserverConstructor(onResize)
    : null;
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
    store.resizeObserver?.disconnect();
    store.resizeObserver = null;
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

const acquireHostPageBoxStore = (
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

const resolveConnectedEditable = (
  primary: HTMLElement | null | undefined,
  fallback: HTMLElement | null | undefined
): HTMLElement | null => {
  if (primary?.isConnected) return primary;
  if (fallback?.isConnected) return fallback;
  return primary ?? fallback ?? null;
};

/** Measures viewport geometry and margins for the visible or specified page box. */
export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const editorEditableRef = useEditableRef();
  const resolvedEditableRef = useResolvedEditableRef(options?.editableRef);
  const layout = usePageLayout(options?.editableRef);
  const enabled = options?.enabled ?? true;
  const pageTarget = options?.pageIndex ?? 'visible';
  const explicitPageIndex =
    typeof pageTarget === 'number' ? pageTarget : undefined;
  const selection =
    enabled && pageTarget === 'active' ? editor?.read.selection() : null;
  const topIndex = selection?.focus?.path?.[0];
  const activeBlockKey =
    typeof topIndex === 'number' && editor
      ? (editor.read.key([topIndex]) ?? null)
      : null;
  const activeLocation = usePageOfBlock(
    enabled && pageTarget === 'active' ? activeBlockKey : null,
    resolvedEditableRef
  );
  const fallbackPageIndex =
    activeLocation?.pageIndex ?? Math.max(0, (ctx?.visiblePageNumber ?? 1) - 1);
  const targetPageIndex: number | 'visible' =
    pageTarget === 'visible'
      ? 'visible'
      : explicitPageIndex !== undefined
        ? explicitPageIndex
        : fallbackPageIndex;

  const cellRef = useRef<{
    box: PageBox | null;
    listeners: Set<() => void>;
  } | null>(null);

  cellRef.current ??= {
    box: null,
    listeners: new Set(),
  };

  const subscribe = useCallback((listener: () => void) => {
    const cell = cellRef.current;
    if (!cell) return NOOP;
    cell.listeners.add(listener);
    return () => {
      cell.listeners.delete(listener);
    };
  }, []);

  const getSnapshot = useCallback(
    () => (enabled ? (cellRef.current?.box ?? null) : null),
    [enabled]
  );

  const bindingRef = useRef<{
    cleanup: (() => void) | null;
    editable: HTMLElement | null;
    enabled: boolean;
    fallbackPageIndex: number;
    isConnected: boolean;
    layout: PageLayoutSnapshot | null;
    store: HostPageBoxStore | null;
    subscriber: PageBoxSubscriber | null;
    targetPageIndex: number | 'visible';
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;

    const emit = (next: PageBox | null) => {
      if (isSamePageBox(cell.box, next)) return;
      cell.box = next;
      for (const listener of cell.listeners) {
        listener();
      }
    };

    const editable = enabled
      ? resolveConnectedEditable(
          resolvedEditableRef?.current,
          ctx?.hostRef.current ?? editorEditableRef?.current
        )
      : null;
    const isConnected = editable?.isConnected ?? false;
    const prev = bindingRef.current;

    if (
      prev &&
      prev.editable === editable &&
      prev.enabled === enabled &&
      prev.isConnected === isConnected &&
      prev.layout === layout &&
      prev.fallbackPageIndex === fallbackPageIndex &&
      prev.targetPageIndex === targetPageIndex
    ) {
      return;
    }

    if (
      prev &&
      prev.editable === editable &&
      prev.enabled === enabled &&
      prev.isConnected === isConnected &&
      prev.store &&
      prev.subscriber
    ) {
      prev.layout = layout;
      prev.fallbackPageIndex = fallbackPageIndex;
      prev.targetPageIndex = targetPageIndex;
      prev.store.layout = layout;
      prev.subscriber.fallbackPageIndex = fallbackPageIndex;
      prev.subscriber.pageIndex = targetPageIndex;
      prev.store.sync('layout');
      emit(prev.subscriber.lastBox);
      return;
    }

    prev?.cleanup?.();

    if (!enabled || !editable) {
      bindingRef.current = {
        cleanup: null,
        editable: null,
        enabled,
        fallbackPageIndex,
        isConnected: false,
        layout,
        store: null,
        subscriber: null,
        targetPageIndex,
      };
      emit(null);
      return;
    }

    const store = acquireHostPageBoxStore(editable, layout);
    const subscriber: PageBoxSubscriber = {
      fallbackPageIndex,
      lastBox: null,
      notify: emit,
      pageIndex: targetPageIndex,
    };

    store.subscribers.add(subscriber);
    store.layout = layout;

    bindingRef.current = {
      cleanup: () => {
        store.subscribers.delete(subscriber);
        if (store.subscribers.size === 0) {
          store.cleanup();
          HOST_PAGE_BOX_STORES.delete(editable);
        }
      },
      editable,
      enabled,
      fallbackPageIndex,
      isConnected,
      layout,
      store,
      subscriber,
      targetPageIndex,
    };

    store.sync('layout');
    emit(subscriber.lastBox);
  });

  useIsomorphicLayoutEffect(
    () => () => {
      bindingRef.current?.cleanup?.();
      bindingRef.current = null;
    },
    []
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Manages zoom level, fit-to-container scaling, and viewport refs for paged views. */
export function usePaginationZoom(
  options?: UsePaginationZoomOptions
): PaginationZoomState {
  const ctx = useContext(PaginationContext);
  const layout = usePageLayout(options?.editableRef);
  const internalCanvasRef = useRef<HTMLDivElement | null>(null);
  const internalContentRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = options?.canvasRef ?? internalCanvasRef;
  const contentRef = options?.contentRef ?? internalContentRef;
  const minZoom = options?.minZoom ?? 0.5;
  const maxZoom = Math.max(minZoom, options?.maxZoom ?? 2);
  const fitGutter = options?.fitHorizontalGutter ?? 16;
  const fitToContainer = options?.fitToContainer ?? true;
  const [uncontrolledZoom, setUncontrolledZoom] = useState(() => {
    const def = options?.defaultZoom ?? 1;
    return Number.isFinite(def) ? Math.min(maxZoom, Math.max(minZoom, def)) : 1;
  });
  const [size, setSize] = useState({ height: 0, width: 0 });
  const rawZoom = options?.zoom ?? uncontrolledZoom;
  const zoom = Number.isFinite(rawZoom)
    ? Math.min(maxZoom, Math.max(minZoom, rawZoom))
    : 1;
  const onZoomChange = options?.onZoomChange;

  const isPaged = layout !== null || ctx?.enabled === true;
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    ctx?.metrics.pageWidth ||
    816;

  useIsomorphicLayoutEffect(() => {
    const canvas = canvasRef.current;
    const content = contentRef.current;
    if (!canvas && !content) return undefined;

    const update = () => {
      const nextWidth = canvas?.clientWidth ?? 0;
      const nextHeight = content?.offsetHeight ?? 0;
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { height: nextHeight, width: nextWidth }
      );
    };

    if (typeof ResizeObserver === 'undefined') {
      update();
      return undefined;
    }

    const stopResize = observePaginationElementResize(
      [canvas, content],
      update
    );
    update();
    return stopResize;
  }, [canvasRef, contentRef, isPaged, layout?.pageCount, pageWidth]);

  const minEffectiveZoom = 0.2;
  const fitZoom =
    isPaged &&
    fitToContainer &&
    size.width > 0 &&
    size.width < pageWidth + fitGutter
      ? Math.min(
          1,
          Math.max(
            minEffectiveZoom,
            (size.width - fitGutter) / Math.max(1, pageWidth)
          )
        )
      : 1;
  const effectiveZoom = isPaged
    ? Math.min(maxZoom, Math.max(minEffectiveZoom, fitZoom * zoom))
    : 1;
  const isZoomed = isPaged && Math.abs(effectiveZoom - 1) > 1e-4;

  const setZoom = useCallback(
    (next: number | ((prev: number) => number)) => {
      const resolved = typeof next === 'function' ? next(zoom) : next;
      const clamped = Math.min(maxZoom, Math.max(minZoom, resolved));
      if (options?.zoom === undefined) {
        setUncontrolledZoom(clamped);
      }
      onZoomChange?.(clamped);
    },
    [maxZoom, minZoom, onZoomChange, options?.zoom, zoom]
  );

  const { contentStyle, sizerStyle } = useMemo(() => {
    if (!isZoomed) {
      return {
        contentStyle: undefined as CSSProperties | undefined,
        sizerStyle: undefined as CSSProperties | undefined,
      };
    }
    const minW =
      fitZoom < 1
        ? pageWidth + Math.floor(fitGutter / effectiveZoom)
        : pageWidth + 48;
    const unscaledWidth =
      size.width > 0
        ? Math.max(
            zoom <= 1 ? pageWidth : minW,
            Math.floor((size.width - (zoom <= 1 ? 0.5 : 0)) / effectiveZoom)
          )
        : pageWidth;
    const rawScaled = unscaledWidth * effectiveZoom;
    const scaledWidth =
      size.width > 0 && zoom <= 1 && rawScaled <= size.width + 1
        ? Math.min(size.width, Math.floor(rawScaled))
        : Math.ceil(rawScaled);
    const scaledHeight =
      size.height > 0 ? Math.ceil(size.height * effectiveZoom) : 0;

    return {
      contentStyle: {
        left: 0,
        position: 'absolute' as const,
        top: 0,
        transform: `scale(${effectiveZoom})`,
        transformOrigin: 'top left',
        width: `${unscaledWidth}px`,
      },
      sizerStyle: {
        height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
        width: `max(100%, ${scaledWidth}px)`,
      },
    };
  }, [
    effectiveZoom,
    fitGutter,
    fitZoom,
    isZoomed,
    pageWidth,
    size.height,
    size.width,
    zoom,
  ]);

  return {
    canvasRef,
    contentRef,
    contentStyle,
    effectiveZoom,
    fitZoom,
    setZoom,
    sizerStyle,
    zoom,
  };
}

/** Returns the 1-based page number currently visible in the pagination viewport. */
export function useVisiblePageNumber(
  options?: UseVisiblePageNumberOptions
): number | null {
  const ctx = useContext(PaginationContext);
  if (options?.enabled === false) return null;
  return ctx ? ctx.visiblePageNumber : null;
}
