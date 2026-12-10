import React, {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type {
  Decoration,
  Editor as EditorType,
  EditorIndex,
  EditorStateField,
  Element as EditorElementNode,
  NodeKey,
  Path,
  RootKey,
} from '..';
import { isEditorIndex } from '../core/index-definition';
import { pinIndexTarget } from '../core/index-engine';
import { isDefinedStateField } from '../core/state-handles';
import {
  createHeightMap,
  type HeightMap,
  type HeightMapEntryInput,
} from '../layout/height-map';
import { type ReactDecorationSource, useEditorContext } from '../react';
import { requestMeasure } from '../react/request-measure';
import {
  canUseWindowAsScrollRoot,
  findScrollableAncestor,
} from '../react/scroll-root';
import {
  getVirtualizedGridHost,
  type HeightMapAnchorHost,
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
  registerHeightMapAnchorHost,
  subscribeVirtualizedGridHostRegistrations,
  type VirtualizedGridHost,
  type VirtualizedPaginationChildConfig,
} from '../react/viewport-bridge';
import {
  createEditableViewportPlan,
  createInitialViewportIndexes,
  type EditableViewportPlan,
} from '../react/viewport-plan';
import { subscribeAttachedMemoryGovernor } from '../telemetry/internal';
import { resolveColumnGeometry } from './columns.internal';
import {
  computeFlowPageBreaks,
  type FlowPageSliceResult,
  hasFlowBlockExtensions,
  isFlowPageSliceResult,
} from './flow-insertions.internal';
import {
  collapseVerticalMargins,
  createPaginationFrameCache,
  hashLayoutBlock,
} from './frame-cache.internal';
import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageFlowBlock,
  PageFlowFloat,
  PageFlowFootnote,
  PageFlowMarker,
  PageFlowSnapshot,
  PageFlowSource,
  PageInsertionBudget,
  PageLayoutPage,
  PageLayoutSnapshot,
  PageLineBox,
  PageLineBreak,
  PageMargins,
  PagePlacedFloat,
  PagePlacedFootnote,
  PageRect,
  PageRunningMarkerPolicy,
  PageSectionSettings,
  PageSettings,
  PageSettingsSource,
} from './index';
import {
  createLayoutIntrospector,
  type InternalLayoutIntrospector,
  MAX_LAYOUT_INTROSPECTION_ITERS,
  sameLayoutIntrospector,
} from './introspector.internal';
import { measureBlockLineBoxes } from './line-breaks.internal';
import {
  blockFlowFlags,
  buildPageLayoutSnapshot,
  type ChromeMarginInsets,
  computeIncrementalPageBreaks,
  computePageBreaks,
  computeSparseTableRowSpanGroups,
  computeTableRowBreaks,
  computeTableRowSpanGroups,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  flowHintsFromFlags,
  normalizePageMargins,
  type PageBreakEntry,
  pageContentStart,
  type PageSliceState,
  pageTopOffset,
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  resolveSectionColumns,
  resolveSectionPageMetrics,
  samePageLayoutSnapshot,
  samePageSettings,
  settingsHasMultiColumn,
  type SlicerBlockInput,
  type TableRowCellSpan,
  totalPagesHeight,
  withEffectiveChromeMargins,
} from './page-slicer.internal';

export * from './index';

/** Props passed to page sheet, header, and footer renderers inside `PaginationSurface`. */
export type PaginationRenderPageProps = Readonly<{
  introspector?: LayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props passed to `renderFootnotes` for one page's footnote band above its footer. */
export type PaginationRenderFootnotesProps = Readonly<{
  footnotes: readonly PagePlacedFootnote[];
  introspector: LayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  rect: PageRect;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props passed to `renderFloat` for one page-anchored top or bottom float exclusion band. */
export type PaginationRenderFloatProps = Readonly<{
  float: PagePlacedFloat;
  introspector: LayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props for `PaginationSurface`, the zero-remount native-DOM pagination wrapper over `<EditorContent />`. */
export type PaginationSurfaceProps = Readonly<{
  budget?: PageInsertionBudget;
  children: React.ReactNode;
  className?: string;
  editableRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  flow?: PageFlowSource;
  page?: PageSettingsSource;
  pageGap?: number;
  renderFloat?: (props: PaginationRenderFloatProps) => React.ReactNode;
  renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderFootnotes?: (props: PaginationRenderFootnotesProps) => React.ReactNode;
  renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
  style?: React.CSSProperties;
}>;

// --- Host-keyed PageLayoutSnapshot + LayoutIntrospector store (exact mounted Editable identity) ---

type LayoutListener = () => void;

type HostLayoutStore = {
  introspector: InternalLayoutIntrospector | null;
  introspectorListeners: Set<LayoutListener>;
  keyListeners: Map<string, Set<LayoutListener>>;
  lineBreakListeners: Set<LayoutListener>;
  lineBreaks: readonly PageLineBreak[];
  listeners: Set<LayoutListener>;
  markerListeners: Set<LayoutListener>;
  snapshot: PageLayoutSnapshot | null;
};

type RefWatcher = {
  kind: 'introspector' | 'key' | 'lineBreaks' | 'marker' | 'snapshot';
  key?: string;
  listener: LayoutListener;
  ref: React.RefObject<HTMLElement | null>;
};

const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
const ALL_REF_WATCHERS = new Set<RefWatcher>();
const NOOP_SUBSCRIBE = () => () => {};
const GET_ZERO = () => 0;
const GET_NULL = () => null;
const EMPTY_LINE_BREAKS: readonly PageLineBreak[] = Object.freeze([]);

const getHostLayoutStore = (host: HTMLElement): HostLayoutStore => {
  let store = HOST_LAYOUT_STORES.get(host);

  if (!store) {
    store = {
      introspector: null,
      introspectorListeners: new Set(),
      keyListeners: new Map(),
      lineBreakListeners: new Set(),
      lineBreaks: EMPTY_LINE_BREAKS,
      listeners: new Set(),
      markerListeners: new Set(),
      snapshot: null,
    };
    HOST_LAYOUT_STORES.set(host, store);
  }

  return store;
};

const sameLineBreakList = (
  left: readonly PageLineBreak[],
  right: readonly PageLineBreak[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];

    if (
      a.blockKey !== b.blockKey ||
      a.lineIndex !== b.lineIndex ||
      a.pageIndex !== b.pageIndex ||
      a.breakOffset !== b.breakOffset ||
      Math.abs(a.gapHeight - b.gapHeight) > 0.5
    ) {
      return false;
    }
  }

  return true;
};

const publishHostLayoutState = (
  host: HTMLElement,
  nextSnapshot: PageLayoutSnapshot | null,
  nextIntrospector: InternalLayoutIntrospector | null,
  nextLineBreaks: readonly PageLineBreak[]
) => {
  const store = getHostLayoutStore(host);
  const prevSnapshot = store.snapshot;
  const prevIntrospector = store.introspector;
  const prevLineBreaks = store.lineBreaks;

  const snapshotChanged = !samePageLayoutSnapshot(prevSnapshot, nextSnapshot);
  const introspectorChanged = !sameLayoutIntrospector(
    prevIntrospector,
    nextIntrospector
  );
  const lineBreaksChanged = !sameLineBreakList(prevLineBreaks, nextLineBreaks);

  if (!snapshotChanged && !introspectorChanged && !lineBreaksChanged) return;

  store.snapshot = nextSnapshot;
  store.introspector = nextIntrospector;
  store.lineBreaks = nextLineBreaks;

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

      if (prevLoc !== nextLoc) {
        keySubs.forEach(notifyOnce);
      }
    }
  }
  if (lineBreaksChanged) {
    store.lineBreakListeners.forEach(notifyOnce);
  }

  for (const watcher of ALL_REF_WATCHERS) {
    if (nextSnapshot !== null && watcher.ref.current !== host) continue;
    if (watcher.kind === 'snapshot' && snapshotChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'introspector' && introspectorChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'marker' && introspectorChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'lineBreaks' && lineBreaksChanged) {
      notifyOnce(watcher.listener);
    } else if (watcher.kind === 'key' && introspectorChanged && watcher.key) {
      const prevLoc = prevIntrospector?.getPageOfBlock(watcher.key) ?? null;
      const nextLoc = nextIntrospector?.getPageOfBlock(watcher.key) ?? null;

      if (prevLoc !== nextLoc) {
        notifyOnce(watcher.listener);
      }
    }
  }
};

/**
 * Subscribe to the latest committed `PageLayoutSnapshot` for one exact mounted
 * editable element. Returns `null` when pagination is disabled or unmounted.
 */
export function usePageLayout(
  editableRef: React.RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const watcher: RefWatcher = {
        kind: 'snapshot',
        listener: onStoreChange,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;

      store?.listeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.listeners.delete(onStoreChange);
      };
    },
    [editableRef]
  );

  const getSnapshot = useCallback(() => {
    const host = editableRef.current;

    return host ? (HOST_LAYOUT_STORES.get(host)?.snapshot ?? null) : null;
  }, [editableRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/**
 * Subscribe to the committed `LayoutIntrospector` for one exact mounted
 * editable element. Returns `null` when pagination is disabled or unmounted.
 */
export function useLayoutIntrospector(
  editableRef: React.RefObject<HTMLElement | null>
): LayoutIntrospector | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const watcher: RefWatcher = {
        kind: 'introspector',
        listener: onStoreChange,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;

      store?.introspectorListeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.introspectorListeners.delete(onStoreChange);
      };
    },
    [editableRef]
  );

  const getSnapshot = useCallback(() => {
    const host = editableRef.current;

    return host ? (HOST_LAYOUT_STORES.get(host)?.introspector ?? null) : null;
  }, [editableRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/**
 * Fine-grained reactive subscription to one block's resolved `PageBlockLocation`
 * (re-renders only when that exact block's page assignment or display page number changes).
 */
export function usePageOfBlock(
  key: string | null | undefined,
  editableRef: React.RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!key) return NOOP_SUBSCRIBE();
      const watcher: RefWatcher = {
        key,
        kind: 'key',
        listener: onStoreChange,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      let keySubs = store?.keyListeners.get(key);

      if (store && !keySubs) {
        keySubs = new Set();
        store.keyListeners.set(key, keySubs);
      }
      keySubs?.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        if (store && keySubs) {
          keySubs.delete(onStoreChange);
          if (keySubs.size === 0) {
            store.keyListeners.delete(key);
          }
        }
      };
    },
    [editableRef, key]
  );

  const getSnapshot = useCallback(() => {
    if (!key) return null;
    const host = editableRef.current;

    return host
      ? (HOST_LAYOUT_STORES.get(host)?.introspector?.getPageOfBlock(key) ??
          null)
      : null;
  }, [editableRef, key]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/**
 * Subscribe to the active running marker (`STYLEREF`) value for one page and kind.
 */
export function useRunningMarker(
  pageIndex: number,
  kind: string,
  options: Readonly<{
    editableRef: React.RefObject<HTMLElement | null>;
    policy?: PageRunningMarkerPolicy;
  }>
): string | null {
  const { editableRef, policy = 'first' } = options;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!kind) return NOOP_SUBSCRIBE();
      const watcher: RefWatcher = {
        kind: 'marker',
        listener: onStoreChange,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;

      store?.markerListeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.markerListeners.delete(onStoreChange);
      };
    },
    [editableRef, kind]
  );

  const getSnapshot = useCallback(() => {
    if (!kind) return null;
    const host = editableRef.current;

    return host
      ? (HOST_LAYOUT_STORES.get(host)?.introspector?.getRunningMarker(
          pageIndex,
          kind,
          policy
        ) ?? null)
      : null;
  }, [editableRef, kind, pageIndex, policy]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

const EMPTY_DECORATIONS: ReadonlyArray<Decoration<React.ReactNode>> =
  Object.freeze([]);

const findTextLeafPointAtOffset = (
  node: EditorElementNode,
  basePath: Path,
  targetOffset: number
): Readonly<{ offset: number; path: Path }> | null => {
  let acc = 0;

  const walk = (
    current: unknown,
    path: Path
  ): Readonly<{ offset: number; path: Path }> | null => {
    if (typeof current !== 'object' || current === null) return null;
    if ('text' in current && typeof current.text === 'string') {
      const len = current.text.length;

      if (targetOffset <= acc + len) {
        return { offset: Math.max(0, targetOffset - acc), path };
      }
      acc += len;

      return null;
    }
    if ('children' in current && Array.isArray(current.children)) {
      const { children } = current;

      for (let i = 0; i < children.length; i += 1) {
        const hit = walk(children[i], [...path, i]);

        if (hit) return hit;
      }
    }

    return null;
  };

  return walk(node, basePath);
};

/**
 * Create a `#5` `<EditorRoot decorations>` bridge that paints mid-paragraph
 * line-level page-break spacers computed by `PaginationSurface`. Subscribing
 * this source activates lazy straddling-block line measurement in `PaginationSurface`.
 */
export function createPaginationLineBreakDecorations(
  editableRef: React.RefObject<HTMLElement | null>,
  options?: Readonly<{ id?: string }>
): ReactDecorationSource {
  const id = options?.id ?? 'pagination.line-breaks';

  return Object.freeze({
    id,
    observe: ({ refresh }) => {
      let prevKeys = new Set<string>();
      const notify = () => {
        const host = editableRef.current;
        const breaks = host
          ? (HOST_LAYOUT_STORES.get(host)?.lineBreaks ?? EMPTY_LINE_BREAKS)
          : EMPTY_LINE_BREAKS;
        const nextKeys = new Set<string>();

        for (const br of breaks) {
          nextKeys.add(br.blockKey);
        }
        const changed = new Set<string>([...prevKeys, ...nextKeys]);

        prevKeys = nextKeys;
        if (changed.size > 0) {
          refresh({ nodeKeys: [...changed] as NodeKey[] });
        }
      };
      const watcher: RefWatcher = {
        kind: 'lineBreaks',
        listener: notify,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;

      store?.lineBreakListeners.add(notify);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.lineBreakListeners.delete(notify);
      };
    },
    read: ({ entry: [node, path] }) => {
      if (path.length !== 1) return EMPTY_DECORATIONS;
      const host = editableRef.current;

      if (!host) return EMPTY_DECORATIONS;
      const store = HOST_LAYOUT_STORES.get(host);

      if (!store || store.lineBreaks.length === 0) return EMPTY_DECORATIONS;
      const el = host.children[path[0]] as HTMLElement | undefined;
      const blockKey = el?.getAttribute('data-editor-node-key');

      if (!blockKey) return EMPTY_DECORATIONS;

      const out: Array<Decoration<React.ReactNode>> = [];

      for (const br of store.lineBreaks) {
        if (br.blockKey !== blockKey || br.gapHeight <= 0.5) continue;
        if (br.breakOffset === undefined) continue;
        const point = findTextLeafPointAtOffset(
          node as EditorElementNode,
          path,
          br.breakOffset
        );

        if (!point) continue;
        const gapHeight = Math.round(br.gapHeight);

        out.push({
          at: point,
          attributes: {
            'aria-hidden': 'true',
            'data-editor-page-line-break': 'true',
            'data-editor-root-chrome-ignore': 'true',
          },
          key: `${id}:${blockKey}:${br.lineIndex}:${br.pageIndex}`,
          kind: 'widget',
          render: () =>
            React.createElement('span', {
              'aria-hidden': 'true',
              'data-editor-page-line-break': 'true',
              'data-editor-root-chrome-ignore': 'true',
              style: {
                display: 'block',
                height: `${gapHeight}px`,
                pointerEvents: 'none',
                userSelect: 'none',
                width: '100%',
              },
            }),
          side: -1,
        });
      }

      return out.length > 0 ? out : EMPTY_DECORATIONS;
    },
  });
}

// --- Per-row React-owned table break store ---

type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  hasSubscribers: (key: string) => boolean;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

const createRowBreakStore = (): RowBreakStore => {
  const values = new Map<string, number>();
  const listenersByKey = new Map<string, Set<() => void>>();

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
    setAll: (next) => {
      const changed = new Set<string>();

      for (const [key, prevVal] of values) {
        const nextVal = next.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
      }
      for (const [key, nextVal] of next) {
        const prevVal = values.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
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

      if (!set) {
        set = new Set();
        listenersByKey.set(key, set);
      }
      set.add(listener);

      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByKey.delete(key);
      };
    },
  };
};

const TableRowPageBreakContext = createContext<RowBreakStore | null>(null);

/**
 * Return the view-only page-break spacer height (in CSS pixels) required before
 * a table row element so it starts cleanly at the top of the next page.
 * Returns `0` with zero subscription overhead when pagination is inactive or absent.
 */
export function useTableRowPageBreak(element: EditorElementNode): number {
  const store = useContext(TableRowPageBreakContext);
  const editor = useEditorContext();
  const key = store ? editor.key(element) : '';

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

// --- CSP-safe, Shadow-DOM-safe adoptedStyleSheets management ---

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
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-header-mirror="true"],
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-line-break="true"] {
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
  [data-editor-page-header-mirror="true"],
  [data-editor-page-line-break="true"] {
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
  [data-editor-keep-with-next="true"] {
    break-after: avoid !important;
    page-break-after: avoid !important;
  }
  [data-editor-keep-lines-together="true"] {
    break-inside: avoid !important;
    page-break-inside: avoid !important;
  }
  [data-editor-page-break-before="true"] {
    break-before: page !important;
    page-break-before: always !important;
  }
  [data-editor-widow-control="false"] {
    orphans: 1 !important;
    widows: 1 !important;
  }
  [data-page-fit-sizer] {
    position: static !important;
    height: auto !important;
    width: 100% !important;
  }
  [data-page-fit-content] {
    position: static !important;
    width: 100% !important;
    transform: none !important;
  }
}`;

// WebKit never fires `loadingdone`; subscribe to `loading -> fonts.ready`
// alongside `loadingdone` and coalesce each load cycle so Chromium/Firefox
// never double-invalidate font caches or fire on already-loaded scroll updates.
const subscribeFontLoads = (
  doc: Document,
  onLoad: () => void,
  options?: Readonly<{ awaitUnsetStatus?: boolean }>
): (() => void) => {
  const { fonts } = doc;

  if (!fonts) return () => {};

  let disposed = false;
  let pendingReady = false;
  let cycleSettled = false;

  const fireOnceForCycle = () => {
    if (disposed || cycleSettled) return;
    cycleSettled = true;
    pendingReady = false;
    onLoad();
  };

  const armReady = () => {
    if (disposed || pendingReady) return;
    pendingReady = true;
    void fonts.ready?.then(() => {
      if (!disposed && pendingReady) {
        fireOnceForCycle();
      }
    });
  };

  const onLoading = () => {
    if (disposed) return;
    cycleSettled = false;
    armReady();
  };

  const onLoadingDone = () => {
    if (disposed) return;
    if (pendingReady) {
      fireOnceForCycle();
    } else if (!cycleSettled) {
      onLoad();
    }
  };

  fonts.addEventListener?.('loading', onLoading);
  fonts.addEventListener?.('loadingdone', onLoadingDone);

  if (
    fonts.status === 'loading' ||
    (options?.awaitUnsetStatus && fonts.status === undefined)
  ) {
    armReady();
  }

  return () => {
    disposed = true;
    pendingReady = false;
    fonts.removeEventListener?.('loading', onLoading);
    fonts.removeEventListener?.('loadingdone', onLoadingDone);
  };
};

const collectMountedBreakState = (
  state: PageSliceState,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  existingMountedSet?: ReadonlySet<number>
): Readonly<{
  activeBreakMargins: Map<string, number>;
  breakIndexByKey: Map<string, number>;
  mountedSet: ReadonlySet<number>;
}> => {
  let mountedSet: ReadonlySet<number>;

  if (existingMountedSet) {
    mountedSet = existingMountedSet;
  } else {
    const built = new Set<number>();

    for (let i = 0; i < state.keys.length; i += 1) {
      const key = state.keys[i];

      if (key && blockByKey.has(key)) {
        built.add(i);
      }
    }
    mountedSet = built;
  }

  const activeBreakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();

  for (const [key, entry] of state.breaksByKey) {
    if (
      mountedSet.has(entry.index) &&
      (entry.index === 0 || mountedSet.has(entry.index - 1))
    ) {
      activeBreakMargins.set(key, entry.appliedMarginTop);
      breakIndexByKey.set(key, entry.index);
    }
  }

  return { activeBreakMargins, breakIndexByKey, mountedSet };
};

type PendingBreakMarginCheck = Readonly<{
  el: HTMLElement;
  existingBreak: PageBreakEntry;
  index: number;
  prevEl: HTMLElement;
  rawGap: number;
}>;

const readBreakMarginSignature = (
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): string =>
  `${el.style.marginTop}|${el.className}|${el.tagName}|${prevEl?.style.marginBottom ?? ''}|${prevEl?.className ?? ''}|${prevEl?.tagName ?? ''}`;

const measureNaturalGapsAcrossBreaks = (
  editable: HTMLElement,
  checks: readonly PendingBreakMarginCheck[],
  zoom: number
): Map<number, number> => {
  const results = new Map<number, number>();

  if (checks.length === 0) return results;

  const view = editable.ownerDocument.defaultView;

  if (!view) {
    for (const check of checks) {
      results.set(check.index, check.rawGap - check.existingBreak.extraPush);
    }

    return results;
  }

  const beforeMargins = checks.map((check) =>
    Number.parseFloat(view.getComputedStyle(check.el).marginTop)
  );
  const wasMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );

  // Batch all break-boundary margin checks under a single attribute toggle so
  // multi-page documents never incur per-break synchronous layout thrashing.
  if (!wasMeasuring) {
    editable.setAttribute('data-editor-pagination-measuring', 'true');
  }
  try {
    for (let i = 0; i < checks.length; i += 1) {
      const check = checks[i];
      const beforeMargin = beforeMargins[i];
      const afterMargin = Number.parseFloat(
        view.getComputedStyle(check.el).marginTop
      );
      const rectGap =
        (check.el.getBoundingClientRect().top -
          check.prevEl.getBoundingClientRect().bottom) /
        zoom;

      if (Math.abs(rectGap - check.rawGap) > 0.5) {
        results.set(check.index, rectGap);
        continue;
      }

      if (
        Number.isFinite(beforeMargin) &&
        Number.isFinite(afterMargin) &&
        Math.abs(afterMargin - beforeMargin) > 0.5
      ) {
        const prevBottomPx =
          (Number.parseFloat(
            view.getComputedStyle(check.prevEl).marginBottom
          ) || 0) / zoom;

        results.set(check.index, Math.max(afterMargin / zoom, prevBottomPx));
        continue;
      }

      if (check.el.style.marginTop || check.prevEl.style.marginBottom) {
        const topPx = (Number.parseFloat(check.el.style.marginTop) || 0) / zoom;
        const prevBottomPx =
          (Number.parseFloat(check.prevEl.style.marginBottom) || 0) / zoom;

        results.set(check.index, Math.max(topPx, prevBottomPx));
        continue;
      }

      results.set(check.index, check.rawGap - check.existingBreak.extraPush);
    }
  } finally {
    if (!wasMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }

  return results;
};

const supportsAdoptedStyleSheets = (root: Node): root is StyleRoot => {
  if (typeof CSSStyleSheet === 'undefined') return false;
  const candidate = root as Partial<StyleRoot>;

  return (
    Array.isArray(candidate.adoptedStyleSheets) &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  );
};

const acquireBaseSheet = (root: StyleRoot): (() => void) => {
  let entry = BASE_SHEETS.get(root);

  if (!entry) {
    const sheet = new CSSStyleSheet();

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
};

type InstanceGapSheet = {
  detach: () => void;
  prepareColumnSlots: (
    pagedId: string,
    settings: PageSettings,
    pageGap: number,
    elements: readonly HTMLElement[],
    resolveModelIndex?: (el: HTMLElement, domIndex: number) => number
  ) => void;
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
  syncColumnAssignments: (
    pagedId: string,
    settings: PageSettings,
    pageGap: number,
    state: PageSliceState,
    resolveBlockEl: (key: string, index: number) => HTMLElement | undefined
  ) => void;
  updateBreakMargin: (key: string, marginTopPx: number) => void;
};

const formatRootVars = (
  pagedId: string,
  metrics: ResolvedPageMetrics,
  totalHeight: number
): string =>
  `[data-editor-paged-id="${pagedId}"] {` +
  ` --editor-page-width: ${metrics.pageWidth}px;` +
  ` --editor-page-height: ${metrics.pageHeight}px;` +
  ` --editor-paged-height: ${totalHeight}px;` +
  ` --editor-page-margin-top: ${metrics.margins.top}px;` +
  ` --editor-page-margin-right: ${metrics.margins.right}px;` +
  ` --editor-page-margin-bottom: ${metrics.margins.bottom}px;` +
  ` --editor-page-margin-left: ${metrics.margins.left}px;` +
  ` }`;

const buildStaticColumnRules = (
  pagedId: string,
  settings: PageSettings,
  pageGap: number
): Readonly<{ printCss: string; screenRules: readonly string[] }> => {
  if (!settingsHasMultiColumn(settings)) {
    return { printCss: '', screenRules: [] };
  }

  const sectionCount = Math.max(1, settings.sections?.length ?? 0);
  const screenRules: string[] = [];

  for (let s = 0; s < sectionCount; s += 1) {
    const secColumns = resolveSectionColumns(settings, s);
    const secMetrics = resolveSectionPageMetrics(settings, s, pageGap);
    const geom = resolveColumnGeometry(secColumns, secMetrics.contentWidth);

    if (geom.columnCount <= 1) continue;
    const trailingEnd = Math.max(0, secMetrics.contentWidth - geom.columnWidth);

    for (let c = 0; c < geom.columnCount; c += 1) {
      const slot = `s${s}c${c}`;
      const colOffset = c * (geom.columnWidth + geom.spacePx);

      // Width constraint stays active during measuring so pass 1 wraps text at
      // exact column width while preserving author inline `margin-left` (IndentPlugin).
      screenRules.push(
        `[data-editor-paged-id="${pagedId}"] > [data-editor-page-col="${slot}"] { margin-inline-end: ${trailingEnd}px !important; max-width: ${geom.columnWidth}px !important; box-sizing: border-box !important; }`
      );
      if (colOffset > 0) {
        screenRules.push(
          `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-col="${slot}"] { position: relative !important; inset-inline-start: ${colOffset}px !important; }`
        );
      }
    }
  }

  // Uniform single-section multi-column print CSS (heterogeneous multi-section
  // documents fall back to sequential print flow since flat DOM has no section wrappers).
  let printCss = '';

  if (
    sectionCount === 1 &&
    (settings.columns?.count ?? 1) > 1 &&
    settings.columns
  ) {
    const secMetrics = resolveSectionPageMetrics(settings, 0, pageGap);
    const geom = resolveColumnGeometry(
      settings.columns,
      secMetrics.contentWidth
    );
    const ruleDecl = geom.separator
      ? ' column-rule: 1px solid var(--editor-page-column-separator, currentColor) !important;'
      : '';

    printCss =
      `@media print {\n` +
      `  [data-editor-paged-id="${pagedId}"] { column-count: ${geom.columnCount} !important; column-gap: ${geom.spacePx}px !important; column-fill: ${geom.fill} !important;${ruleDecl} }\n` +
      `  [data-editor-paged-id="${pagedId}"] > [data-editor-column-span="all"] { column-span: all !important; }\n` +
      `  [data-editor-paged-id="${pagedId}"] > [data-editor-column-break-before="true"] { break-before: column !important; }\n` +
      `}`;
  }

  return { printCss, screenRules };
};

const createInstanceGapSheet = (root: StyleRoot | null): InstanceGapSheet => {
  const sheet =
    root && supportsAdoptedStyleSheets(root) ? new CSSStyleSheet() : null;

  if (root && sheet) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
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
  const activeColEls = new Set<HTMLElement>();
  let columnScreenRules: readonly string[] = [];
  let columnPrintCss = '';
  let columnRulesSig = '';
  let rootMetricsRule: CSSStyleRule | null = null;
  let lastRootSpec: {
    metrics: ResolvedPageMetrics;
    pagedId: string;
    totalHeight: number;
  } | null = null;
  let tokenSeq = 0;

  const rebuildRules = (pagedId: string) => {
    if (!sheet) return;
    const lines: string[] = [];

    if (lastRootSpec) {
      lines.push(
        formatRootVars(pagedId, lastRootSpec.metrics, lastRootSpec.totalHeight)
      );
    }

    for (const colRule of columnScreenRules) {
      lines.push(colRule);
    }

    for (const entry of activeTokens.values()) {
      lines.push(
        `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-gap="${entry.token}"] { margin-top: ${entry.marginTop}px !important; }`
      );
    }

    const screenBlock =
      lines.length > 0 ? `@media screen {\n${lines.join('\n')}\n}` : '';
    const fullCss = columnPrintCss
      ? `${screenBlock}\n${columnPrintCss}`
      : screenBlock;

    sheet.replaceSync(fullCss);

    const mediaRule = sheet.cssRules[0] as CSSMediaRule | undefined;
    let idx = 0;

    if (lastRootSpec) {
      rootMetricsRule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    } else {
      rootMetricsRule = null;
    }

    idx += columnScreenRules.length;

    for (const entry of activeTokens.values()) {
      entry.rule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    }
  };

  const ensureColumnRules = (
    pagedId: string,
    settings: PageSettings,
    pageGap: number
  ) => {
    const built = buildStaticColumnRules(pagedId, settings, pageGap);
    const sig = `${built.screenRules.join('\n')}||${built.printCss}`;

    if (sig !== columnRulesSig) {
      columnRulesSig = sig;
      columnScreenRules = built.screenRules;
      columnPrintCss = built.printCss;
      rebuildRules(pagedId);
    }
  };

  const clearColumnAttrs = () => {
    for (const el of activeColEls) {
      el.removeAttribute('data-editor-page-col');
    }
    activeColEls.clear();
  };

  return {
    detach: () => {
      for (const entry of activeTokens.values()) {
        entry.el.removeAttribute('data-editor-page-gap');
      }
      activeTokens.clear();
      clearColumnAttrs();
      columnScreenRules = [];
      columnPrintCss = '';
      columnRulesSig = '';
      rootMetricsRule = null;
      lastRootSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
    },
    prepareColumnSlots: (
      pagedId,
      settings,
      pageGap,
      elements,
      resolveModelIndex
    ) => {
      ensureColumnRules(pagedId, settings, pageGap);
      if (!settingsHasMultiColumn(settings)) {
        clearColumnAttrs();
        return;
      }

      for (let i = 0; i < elements.length; i += 1) {
        const el = elements[i];

        if (!el) continue;
        const modelIdx = resolveModelIndex ? resolveModelIndex(el, i) : i;
        const secIdx = resolveBlockSectionIndex(settings, modelIdx);
        const secCols = resolveSectionColumns(settings, secIdx);
        const spanAll =
          readBlockFlowHints(el).columnSpan === 'all' ||
          Boolean(findOwnedTable(el));

        if ((secCols?.count ?? 1) > 1 && !spanAll) {
          const curAttr = el.getAttribute('data-editor-page-col');

          if (!curAttr || !curAttr.startsWith(`s${secIdx}c`)) {
            el.setAttribute('data-editor-page-col', `s${secIdx}c0`);
          }
          activeColEls.add(el);
        } else if (el.hasAttribute('data-editor-page-col')) {
          el.removeAttribute('data-editor-page-col');
          activeColEls.delete(el);
        }
      }
    },
    setRootMetrics: (pagedId, metrics, totalHeight) => {
      const sameSpec =
        lastRootSpec !== null &&
        lastRootSpec.pagedId === pagedId &&
        lastRootSpec.totalHeight === totalHeight &&
        lastRootSpec.metrics === metrics;

      if (sameSpec && rootMetricsRule) return;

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

      // Remove breaks no longer active or whose element changed.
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

      // Add new breaks or update existing rule values in place (0 DOM mutations).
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
              existing.rule.style.setProperty(
                'margin-top',
                `${marginTop}px`,
                'important'
              );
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

      if (structuralChange) {
        rebuildRules(pagedId);
      }
    },
    syncColumnAssignments: (
      pagedId,
      settings,
      pageGap,
      state,
      resolveBlockEl
    ) => {
      ensureColumnRules(pagedId, settings, pageGap);
      if (!state.hasMultiColumn || !state.blockColumns) {
        clearColumnAttrs();
        return;
      }

      const nextActive = new Set<HTMLElement>();

      for (let i = 0; i < state.keys.length; i += 1) {
        const key = state.keys[i];
        const el = key ? resolveBlockEl(key, i) : undefined;

        if (!el) continue;
        const secIdx = state.blockSectionIndices?.[i] ?? 0;
        const pageIdx = state.blockPages[i] ?? 0;
        const page = state.pages[pageIdx];
        const secCols = resolveSectionColumns(settings, secIdx);
        const colWidth = state.blockWidths?.[i];
        const isNarrowColumn =
          (secCols?.count ?? 1) > 1 &&
          colWidth !== undefined &&
          page !== undefined &&
          colWidth < page.contentRect.width - 0.5;

        if (isNarrowColumn) {
          const colIdx = state.blockColumns[i] ?? 0;
          const slot = `s${secIdx}c${colIdx}`;

          if (el.getAttribute('data-editor-page-col') !== slot) {
            el.setAttribute('data-editor-page-col', slot);
          }
          nextActive.add(el);
        } else if (el.hasAttribute('data-editor-page-col')) {
          el.removeAttribute('data-editor-page-col');
        }
      }

      for (const prevEl of activeColEls) {
        if (!nextActive.has(prevEl)) {
          prevEl.removeAttribute('data-editor-page-col');
        }
      }
      activeColEls.clear();
      for (const el of nextActive) activeColEls.add(el);
    },
    updateBreakMargin: (key, marginTopPx) => {
      const entry = activeTokens.get(key);

      if (!entry) return;
      entry.marginTop = marginTopPx;
      if (entry.rule) {
        entry.rule.style.setProperty(
          'margin-top',
          `${marginTopPx}px`,
          'important'
        );
      }
    },
  };
};

// --- DOM helpers ---

const isStateFieldSource = (
  source: PageSettingsSource
): source is
  | EditorStateField<PageSettings>
  | EditorStateField<PageSettings | null> => isDefinedStateField(source);

const isSingletonIndexSource = (
  source: PageSettingsSource
): source is EditorIndex<PageSettings> | EditorIndex<PageSettings | null> => {
  if (!isEditorIndex(source)) return false;
  if (source.kind !== 'singleton') {
    throw new TypeError(
      `PaginationSurface page index "${source.name}" must be a singleton EditorIndex.`
    );
  }

  return true;
};

const resolveZoom = (editable: HTMLElement): number => {
  if (editable.offsetWidth <= 0) return 1;
  const ratio = editable.getBoundingClientRect().width / editable.offsetWidth;

  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
};

const getDirectBlockKey = (el: HTMLElement, index: number): string => {
  const direct = el.getAttribute('data-editor-node-key');

  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key]'
  );

  return nested?.getAttribute('data-editor-node-key') ?? `idx:${index}`;
};

const readBlockFlowHints = (
  el: HTMLElement
): Pick<
  SlicerBlockInput,
  | 'columnBreakBefore'
  | 'columnSpan'
  | 'keepLinesTogether'
  | 'keepWithNext'
  | 'pageBreakBefore'
> => {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const hasAttr = (name: string, expected = 'true') =>
    el.getAttribute(name) === expected ||
    (target !== el && target.getAttribute(name) === expected);
  const pageBreakBefore = hasAttr('data-editor-page-break-before');
  const keepWithNext = hasAttr('data-editor-keep-with-next');
  const keepLinesTogether = hasAttr('data-editor-keep-lines-together');
  const columnBreakBefore = hasAttr('data-editor-column-break-before');
  const columnSpanAll = hasAttr('data-editor-column-span', 'all');

  return {
    ...(columnBreakBefore ? { columnBreakBefore: true } : {}),
    ...(columnSpanAll ? { columnSpan: 'all' as const } : {}),
    ...(keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(keepWithNext ? { keepWithNext: true } : {}),
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
};

const collectDirectBlocks = (editable: HTMLElement) => {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();

  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore')
    ) {
      continue;
    }

    const key = getDirectBlockKey(child, elements.length);

    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }

  return { blockByKey, elements, keys };
};

const findPaginationScrollContainer = (el: HTMLElement): HTMLElement | null =>
  findScrollableAncestor(el, {
    requireOverflow: true,
    skip: (candidate) => candidate.hasAttribute('data-editor-pagination-shell'),
    startAtParent: true,
  });

type ScrollAnchor = Readonly<{
  el: HTMLElement;
  viewportOffset: number;
}>;

const getRootSelection = (editable: HTMLElement): Selection | null => {
  const rootNode = editable.getRootNode() as Partial<Document>;

  if (typeof rootNode.getSelection === 'function') {
    return rootNode.getSelection();
  }

  return editable.ownerDocument.getSelection();
};

const readActiveBlockAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollAnchor | null => {
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const sel = getRootSelection(editable);

  if (sel && sel.rangeCount > 0 && editable.contains(sel.anchorNode)) {
    let cur: Node | null = sel.anchorNode;

    while (cur && cur.parentNode !== editable) {
      cur = cur.parentNode;
    }
    if (cur instanceof HTMLElement) {
      return {
        el: cur,
        viewportOffset: cur.getBoundingClientRect().top - scrollerTop,
      };
    }
  }

  for (const child of editable.children) {
    if (!(child instanceof HTMLElement)) continue;
    const rect = child.getBoundingClientRect();

    if (rect.bottom > scrollerTop) {
      return { el: child, viewportOffset: rect.top - scrollerTop };
    }
  }

  return null;
};

const restoreScrollAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  anchor: ScrollAnchor | null
) => {
  if (!anchor || !anchor.el.isConnected) return;
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const delta =
    anchor.el.getBoundingClientRect().top - scrollerTop - anchor.viewportOffset;

  if (Math.abs(delta) <= 1) return;
  if (scroller) {
    scroller.scrollTop += delta;
  } else {
    editable.ownerDocument.defaultView?.scrollBy(0, delta);
  }
};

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
  virtualGridHost?: VirtualizedGridHost;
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

const isHeaderMirrorRow = (node: Element | null | undefined): boolean =>
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-header-mirror') === 'true';

const isPageGapRow = (node: Element | null | undefined): boolean =>
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-gap-row') === 'true';

const isNativePageGapRow = (node: Element | null | undefined): boolean =>
  isPageGapRow(node) &&
  node?.getAttribute('data-editor-page-gap-native') === 'true';

type TableRowGapManager = Readonly<{
  clearAll: () => void;
  sync: (nextBreaks: ReadonlyMap<string, number>) => boolean;
}>;

const createTableRowGapManager = (
  editable: HTMLElement,
  rowBreakStore: RowBreakStore
): TableRowGapManager => {
  const mountedByRow = new Map<
    HTMLTableRowElement,
    { gapRow: HTMLTableRowElement; height: number }
  >();

  const removeForRow = (rowEl: HTMLTableRowElement): boolean => {
    const existing = mountedByRow.get(rowEl);

    if (!existing) return false;
    existing.gapRow.remove();
    if (rowEl.getAttribute('data-editor-page-break-start-native') === 'true') {
      rowEl.removeAttribute('data-editor-page-break-start');
      rowEl.removeAttribute('data-editor-page-break-start-native');
    }
    mountedByRow.delete(rowEl);

    return true;
  };

  const sync = (nextBreaks: ReadonlyMap<string, number>): boolean => {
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

    for (const rowEl of Array.from(mountedByRow.keys())) {
      if ((!desired.has(rowEl) || !rowEl.isConnected) && removeForRow(rowEl)) {
        changed = true;
      }
    }

    const doc = editable.ownerDocument;

    for (const [rowEl, height] of desired) {
      const parent = rowEl.parentNode;

      if (!parent) continue;

      let anchor: Element = rowEl;

      while (
        anchor.previousElementSibling &&
        isHeaderMirrorRow(anchor.previousElementSibling)
      ) {
        anchor = anchor.previousElementSibling;
      }

      const existing = mountedByRow.get(rowEl);
      const heightPx = `${height}px`;

      if (existing) {
        if (Math.abs(existing.height - height) > 0.5) {
          existing.gapRow.style.height = heightPx;
          const cell = existing.gapRow.firstElementChild as HTMLElement | null;

          if (cell) cell.style.height = heightPx;
          existing.height = height;
          changed = true;
        }
        if (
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

    return changed;
  };

  const clearAll = () => {
    for (const rowEl of Array.from(mountedByRow.keys())) {
      removeForRow(rowEl);
    }
  };

  return { clearAll, sync };
};

const countLeadingThRows = (rows: readonly HTMLTableRowElement[]): number => {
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
};

const readTablePinnedHeaderRowCount = (
  table: HTMLTableElement,
  contentRows: readonly HTMLTableRowElement[],
  theadContentRowCount: number
): number => {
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
};

const sanitizeMirrorCell = (cell: HTMLTableCellElement) => {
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
};

const syncHeaderMirrorRow = (
  mirrorTr: HTMLTableRowElement,
  sourceTr: HTMLTableRowElement
) => {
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
    if (!(child instanceof HTMLTableCellElement)) continue;
    const clone = child.cloneNode(true) as HTMLTableCellElement;

    sanitizeMirrorCell(clone);
    clonedCells.push(clone);
  }

  mirrorTr.replaceChildren(...clonedCells);
};

const focusSourceHeaderRowCell = (
  editor: EditorType,
  editable: HTMLElement,
  sourceTr: HTMLTableRowElement,
  mirrorTr: HTMLTableRowElement,
  target: EventTarget | null
) => {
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

  editor.update((tx) => {
    const entry = tx.nodes.get(cellKey as NodeKey);

    if (!entry) return;
    const endPoint = tx.points.end(entry[1]);

    if (endPoint) {
      tx.selection.set({ anchor: endPoint, focus: endPoint });
    }
  });
  editable.focus();
  sourceCell.scrollIntoView?.({ block: 'nearest' });
};

type DesiredBreakRowMirrors = Readonly<{
  breakRowEl: HTMLTableRowElement;
  repeatHeaderCount: number;
}>;

type DesiredTableMirrors = Readonly<{
  breakRows: readonly DesiredBreakRowMirrors[];
  sourceHeaderRows: readonly HTMLTableRowElement[];
  table: HTMLTableElement;
}>;

type TableHeaderMirrorManager = Readonly<{
  clearAll: () => void;
  reconcile: () => boolean;
  setDesired: (
    next: ReadonlyMap<HTMLTableElement, DesiredTableMirrors>
  ) => boolean;
}>;

const createTableHeaderMirrorManager = (
  editor: EditorType,
  editable: HTMLElement
): TableHeaderMirrorManager => {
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
      if (editor.read.view.isReadOnly()) return;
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
    setDesired: (next) => {
      desiredTables = new Map(next);
      return reconcile();
    },
  };
};

/**
 * Return the owned `<table>` ONLY when `blockEl` itself represents a top-level
 * table block (never a table nested inside a columnGroup, callout, or toggle).
 */
const findOwnedTable = (blockEl: HTMLElement): HTMLTableElement | null => {
  const table =
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');

  if (!table) return null;
  const closestEditor = table.closest('[data-editor]');

  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }

  let cur: HTMLElement | null = table;
  let seenTableElement = false;

  while (cur && cur !== blockEl) {
    if (cur.getAttribute('data-editor-node') === 'element') {
      if (seenTableElement) return null;
      seenTableElement = true;
    }
    cur = cur.parentElement;
  }

  if (
    seenTableElement &&
    blockEl.getAttribute('data-editor-node') === 'element'
  ) {
    return null;
  }

  return table;
};

const measureTableMeta = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null => {
  const table = findOwnedTable(blockEl);

  if (!table) return null;

  const virtualGridHost =
    getVirtualizedGridHost(table) ?? getVirtualizedGridHost(blockEl);

  if (virtualGridHost) {
    const gridMap = virtualGridHost.getGridWindowMap();
    const { rowCount } = gridMap;

    if (rowCount <= 1) return null;

    const spans = virtualGridHost.getSpans();
    const groupStartRow = computeSparseTableRowSpanGroups(rowCount, spans);
    const rowHeights = new Array<number>(rowCount);
    const rowKeys = new Array<string | null>(rowCount);
    const rowIndexByKey = new Map<string, number>();
    let naturalRowSum = 0;

    for (let r = 0; r < rowCount; r += 1) {
      const h = gridMap.rowHeightAt(r);
      const k = gridMap.rowKeyAt(r);

      rowHeights[r] = h;
      rowKeys[r] = k;
      if (k !== null) rowIndexByKey.set(k, r);
      naturalRowSum += h;
    }

    let firstGroupHeight = 0;

    for (let r = 0; r < rowCount; r += 1) {
      if (groupStartRow[r] === 0) {
        firstGroupHeight += rowHeights[r] ?? 0;
      } else {
        break;
      }
    }

    const pinnedHeaderRowCount = Math.min(
      virtualGridHost.getPinnedRowCount(),
      rowCount - 1
    );
    let pinnedOpeningHeight = firstGroupHeight;

    if (
      pinnedHeaderRowCount > 0 &&
      (groupStartRow[pinnedHeaderRowCount] ?? pinnedHeaderRowCount) ===
        pinnedHeaderRowCount
    ) {
      let combined = 0;

      for (let r = 0; r < pinnedHeaderRowCount; r += 1) {
        combined += rowHeights[r] ?? 0;
      }
      for (let r = pinnedHeaderRowCount; r < rowCount; r += 1) {
        if (groupStartRow[r] === pinnedHeaderRowCount) {
          combined += rowHeights[r] ?? 0;
        } else {
          break;
        }
      }
      pinnedOpeningHeight = Math.max(firstGroupHeight, combined);
    }

    const tableRect = table.getBoundingClientRect();

    return {
      firstGroupHeight,
      firstRowOffset: Math.max(0, (tableRect.top - blockRect.top) / zoom),
      groupStartRow,
      naturalHeight: naturalRowSum,
      pinnedHeaderRowCount,
      pinnedOpeningHeight,
      rowElements: [],
      rowHeights,
      rowIndexByKey,
      rowKeys,
      table,
      trailingPadding: Math.max(
        0,
        (blockRect.bottom - tableRect.bottom) / zoom
      ),
      virtualGridHost,
    };
  }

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
      if (!(node instanceof HTMLTableRowElement)) continue;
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
        !node.hasAttribute('data-editor-root-chrome-ignore')
      ) {
        contentRows.push(node);
        if (isThead) theadContentRowCount += 1;
      }
    }
  }

  if (contentRows.length <= 1) return null;

  const rowSpans: TableRowCellSpan[][] = contentRows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.getAttribute('data-editor-node') === 'element')
      .map((cell) => ({
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
      }))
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

    if (k !== null) rowIndexByKey.set(k, r);
  }

  return {
    firstGroupHeight,
    firstRowOffset: (firstRect.top - blockRect.top) / zoom,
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
};

const MAX_CONVERGENCE_PASSES = 6;
const MAX_INCREMENTAL_DIRTY_INDICES = 256;
const PAGE_OVERLAY_OVERSCAN = 2;
const PAGE_OVERLAY_WINDOW_THRESHOLD = 16;
const OBSERVED_VIEWPORT_BLOCK_OVERSCAN = 48;

const findVisiblePageRange = (
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> => {
  const count = pages.length;

  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }

  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);

  let lo = 0;
  let hi = count - 1;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];

    if (page && page.top + page.height < startY) {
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

    if (page && page.top <= endY) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, firstVisible - overscan),
  };
};

const computeStyleHash = (
  editable: HTMLElement,
  metrics: ResolvedPageMetrics,
  settings: PageSettings,
  zoom: number,
  fontEpoch: number
): string => {
  const view = editable.ownerDocument.defaultView;
  const computed = view ? view.getComputedStyle(editable) : null;
  const typography = computed
    ? `${computed.fontFamily}|${computed.fontSize}|${computed.lineHeight}|${computed.letterSpacing}|${computed.direction}`
    : '';
  const formatCols = (cols: PageSettings['columns']) =>
    cols
      ? `${cols.count}:${cols.fill ?? 'balance'}:${cols.spacePx ?? 0}:${cols.separator ? 1 : 0}`
      : '1';
  const sectionCols = settings.sections
    ? settings.sections
        .map((s) => `${s.afterBlockIndex ?? ''}:${formatCols(s.columns)}`)
        .join(',')
    : '';

  return `${editable.className}|${typography}|z${Math.round(zoom * 1000)}|f${fontEpoch}|c${formatCols(settings.columns)}|sc${sectionCols}|m${metrics.margins.left}:${metrics.margins.right}`;
};

type BlockMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;

const collectDomSpacers = (editable: HTMLElement): HTMLElement[] => {
  const spacers: HTMLElement[] = [];

  for (const child of editable.children) {
    if (
      child instanceof HTMLElement &&
      child.hasAttribute('data-editor-viewport-spacer')
    ) {
      spacers.push(child);
    }
  }

  return spacers;
};

const computeMissingIndexRanges = (
  mountedIndexSet: ReadonlySet<number>,
  count: number
): Array<readonly [number, number]> => {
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
};

const computePagedSpacerHeight = (
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  startIndex: number,
  endIndex: number
): number => {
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
};

const readPaginationScrollMetrics = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): Readonly<{ scrollTop: number; viewportHeight: number }> => {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const zoom = resolveZoom(editable);

  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const editableRect = editable.getBoundingClientRect();
    const relativeTop = Math.max(
      0,
      (scrollerRect.top - editableRect.top) / zoom
    );
    const scrollerZoom = resolveZoom(scroller);
    const rawViewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight * scrollerZoom
        : scrollerRect.height > 0
          ? scrollerRect.height
          : win?.innerHeight || 900;

    return { scrollTop: relativeTop, viewportHeight: rawViewportHeight / zoom };
  }

  const editableRect = editable.getBoundingClientRect();
  const relativeTop = Math.max(0, -editableRect.top / zoom);
  const viewportHeight =
    (win?.innerHeight || doc.documentElement.clientHeight || 900) / zoom;

  return { scrollTop: relativeTop, viewportHeight };
};

type PagedScrollAlign = 'auto' | 'center' | 'end' | 'start';

type PendingPagedScrollTo = {
  align: PagedScrollAlign;
  attemptsRemaining: number;
  index: number;
  key: NodeKey;
};

type PagedScrollContext = Readonly<{
  currentScrollTop: number;
  scrollMargin: number;
  scrollScale: number;
  viewportHeight: number;
}>;

const MAX_SCROLL_TO_PATH_CORRECTIONS = 6;
const SCROLL_CORRECTION_EPSILON_PX = 1;

const computePagedScrollToOffset = ({
  align,
  blockBottom,
  blockHeight,
  blockTop,
  currentHeight,
  currentTop,
}: {
  align: PagedScrollAlign;
  blockBottom: number;
  blockHeight: number;
  blockTop: number;
  currentHeight: number;
  currentTop: number;
}): number | null => {
  const currentBottom = currentTop + currentHeight;

  if (align === 'start') {
    return Math.max(0, blockTop);
  }
  if (align === 'end') {
    return Math.max(0, blockBottom - currentHeight);
  }
  if (align === 'center') {
    return Math.max(0, blockTop - (currentHeight - blockHeight) / 2);
  }
  if (blockHeight >= currentHeight) {
    if (
      blockTop <= currentTop + SCROLL_CORRECTION_EPSILON_PX &&
      blockBottom >= currentBottom - SCROLL_CORRECTION_EPSILON_PX
    ) {
      return null;
    }

    return Math.max(0, blockTop);
  }
  if (blockTop < currentTop - SCROLL_CORRECTION_EPSILON_PX) {
    return Math.max(0, blockTop);
  }
  if (blockBottom > currentBottom + SCROLL_CORRECTION_EPSILON_PX) {
    return Math.max(0, blockBottom - currentHeight);
  }

  return null;
};

const resolvePagedScrollContext = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): PagedScrollContext | null => {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const zoom = resolveZoom(editable);
  const editableRect = editable.getBoundingClientRect();

  if (scroller) {
    const scrollerZoom = resolveZoom(scroller);
    const scrollerRect = scroller.getBoundingClientRect();
    const scrollMargin =
      (editableRect.top -
        (scrollerRect.top + (scroller.clientTop || 0) * scrollerZoom)) /
        scrollerZoom +
      scroller.scrollTop;
    const viewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight
        : scrollerRect.height > 0
          ? scrollerRect.height / scrollerZoom
          : (win?.innerHeight || 900) / scrollerZoom;

    return {
      currentScrollTop: scroller.scrollTop,
      scrollMargin: Number.isFinite(scrollMargin) ? scrollMargin : 0,
      scrollScale: zoom / scrollerZoom,
      viewportHeight,
    };
  }

  if (!win) return null;
  const scrollMargin = editableRect.top + win.scrollY;
  const viewportHeight =
    win.innerHeight || doc.documentElement.clientHeight || 900;

  return {
    currentScrollTop: win.scrollY,
    scrollMargin: Number.isFinite(scrollMargin) ? scrollMargin : 0,
    scrollScale: zoom,
    viewportHeight,
  };
};

const readRawScrollOffset = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): number =>
  scroller
    ? scroller.scrollTop
    : (editable.ownerDocument.defaultView?.scrollY ?? 0);

const writePagedScrollOffset = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  nextScrollTop: number
): number => {
  const clamped = Math.max(0, nextScrollTop);

  if (scroller) {
    scroller.scrollTop = clamped;

    return scroller.scrollTop;
  }

  const win = editable.ownerDocument.defaultView;

  if (win) {
    win.scrollTo({ behavior: 'instant' as ScrollBehavior, top: clamped });

    return win.scrollY;
  }

  return 0;
};

const findDirectBlockByKey = (
  editable: HTMLElement,
  key: string
): HTMLElement | null => {
  for (const child of editable.children) {
    if (
      child instanceof HTMLElement &&
      !child.hasAttribute('data-editor-root-chrome-ignore') &&
      !child.hasAttribute('data-editor-viewport-spacer') &&
      child.getAttribute('data-editor-node-key') === key
    ) {
      return child;
    }
  }

  return null;
};

const extractDirtyTopLevelIndices = (
  ranges: ReadonlyArray<readonly [number, number]>
): number[] => {
  const dirty = new Set<number>();

  for (const [start, end] of ranges) {
    const low = Math.max(0, start);
    const high = Math.max(low, end);

    if (high - low + 1 > MAX_INCREMENTAL_DIRTY_INDICES) {
      return [];
    }
    for (let index = low; index <= high; index += 1) {
      dirty.add(index);
      if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
        return [];
      }
    }
  }

  return Array.from(dirty).sort((a, b) => a - b);
};

const clearEditablePaginationAttrs = (editable: HTMLElement) => {
  editable.removeAttribute('data-editor-paged');
  editable.removeAttribute('data-editor-paged-id');
  editable.removeAttribute('data-editor-pagination-measuring');
  const placed = editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-placed-insertion="true"]'
  );

  for (const el of placed) {
    el.removeAttribute('data-editor-page-placed-insertion');
  }
};

const attachChromeBandObservers = ({
  breaksEl,
  editableRef,
  editor,
  mountedHost,
  setChromeInsets,
}: {
  breaksEl: HTMLDivElement;
  editableRef: React.RefObject<HTMLElement | null>;
  editor: EditorType;
  mountedHost: HTMLElement | null;
  setChromeInsets: React.Dispatch<React.SetStateAction<ChromeMarginInsets>>;
}): (() => void) => {
  let disposed = false;
  let rafId: number | null = null;
  let measuring = false;
  const mutationObserverRef: { current: MutationObserver | null } = {
    current: null,
  };

  const measureNow = () => {
    if (disposed || measuring) return;
    const headerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-header]'
    );
    const footerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-footer]'
    );

    if (headerEls.length === 0 && footerEls.length === 0) return;

    const host = editableRef.current ?? mountedHost;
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

    setChromeInsets((prev) =>
      Math.abs((prev.headerHeight ?? 0) - nextHeader) < 1 &&
      Math.abs((prev.footerHeight ?? 0) - nextFooter) < 1
        ? prev
        : { footerHeight: nextFooter, headerHeight: nextHeader }
    );
  };

  const scheduleMeasure = () => {
    if (disposed || measuring || rafId !== null) return;
    const win = breaksEl.ownerDocument.defaultView;

    if (win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        measureNow();
      });
    } else {
      measureNow();
    }
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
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
          resizeObserver.observe(child);
          observedBandChildren.add(child);
        }
      }
    }
    for (const prev of Array.from(observedBandChildren)) {
      if (!nextTargets.has(prev)) {
        resizeObserver.unobserve(prev);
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

  const unsubscribeCommit = editor.subscribeCommit(({ changed }) => {
    if (!changed.has('document')) return;
    scheduleMeasure();
  });

  const doc = breaksEl.ownerDocument;
  const win = doc.defaultView;

  win?.addEventListener('resize', scheduleMeasure);
  const unsubscribeFonts = subscribeFontLoads(doc, scheduleMeasure);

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
    win?.removeEventListener('resize', scheduleMeasure);
    unsubscribeFonts();
  };
};

/**
 * Zero-remount native-DOM pagination surface wrapping an ordinary Plite
 * `<EditorContent ref={editableRef} />`. Keeps `{children}` at a stable React
 * slot so toggling `enabled` preserves host DOM identity, focus, caret, IME,
 * scroll anchor, and stateful embeds.
 */
export function PaginationSurface({
  budget,
  children,
  className,
  editableRef,
  enabled = true,
  flow,
  page = DEFAULT_PAGE_SETTINGS,
  pageGap = DEFAULT_PAGE_GAP,
  renderFloat,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
}: PaginationSurfaceProps) {
  const contextEditor = useEditorContext();
  const editor = contextEditor as unknown as EditorType;
  const reactId = useId();
  const pagedId = useMemo(
    () => `p-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactId]
  );

  const subscribePageSource = useCallback(
    (onStoreChange: () => void) => {
      if (isSingletonIndexSource(page)) {
        const unpin = pinIndexTarget(editor, page, undefined, onStoreChange);
        const unsubCommit = editor.subscribeCommit(({ changed }) => {
          if (changed.hasAny('configuration')) {
            onStoreChange();
          }
        });

        return () => {
          unsubCommit();
          unpin();
        };
      }
      if (isStateFieldSource(page)) {
        return editor.subscribeCommit(({ changed }) => {
          if (!changed.hasAny('state') && !changed.hasAny('configuration')) {
            return;
          }
          onStoreChange();
        });
      }

      return NOOP_SUBSCRIBE();
    },
    [editor, page]
  );

  const cachedPageSettingsRef = useRef<PageSettings | null>(null);

  const readPageSettings = useCallback(() => {
    let resolved: PageSettings | null;

    if (isSingletonIndexSource(page)) {
      resolved = editor.read.index(page);
    } else if (isStateFieldSource(page)) {
      resolved = editor.read.getField(
        page as EditorStateField<PageSettings | null>
      );
    } else {
      resolved = page;
    }
    const next = resolved ?? DEFAULT_PAGE_SETTINGS;
    const cached = cachedPageSettingsRef.current;

    if (cached !== null && samePageSettings(cached, next)) {
      return cached;
    }

    cachedPageSettingsRef.current = next;

    return next;
  }, [editor, page]);

  const rawSettings = useSyncExternalStore(
    subscribePageSource,
    readPageSettings,
    readPageSettings
  );

  const subscribeFlowSource = useCallback(
    (onStoreChange: () => void) => {
      if (!flow || !isEditorIndex(flow)) return NOOP_SUBSCRIBE();
      const unpin = pinIndexTarget(editor, flow, undefined, onStoreChange);
      const unsubCommit = editor.subscribeCommit(({ changed }) => {
        if (changed.hasAny('configuration')) {
          onStoreChange();
        }
      });

      return () => {
        unsubCommit();
        unpin();
      };
    },
    [editor, flow]
  );

  const readFlowSnapshot = useCallback((): PageFlowSnapshot | null => {
    if (!flow || !isEditorIndex(flow)) return null;

    return editor.read.index(flow) ?? null;
  }, [editor, flow]);

  const flowSnapshot = useSyncExternalStore(
    subscribeFlowSource,
    readFlowSnapshot,
    readFlowSnapshot
  );
  const flowSnapshotRef = useRef<PageFlowSnapshot | null>(flowSnapshot);

  flowSnapshotRef.current = flowSnapshot;
  const budgetRef = useRef<PageInsertionBudget | undefined>(budget);

  budgetRef.current = budget;
  const definitionHeightsRef = useRef<Map<string, number>>(new Map());
  const introspectionIterRef = useRef<number>(1);
  const introspectionFeedbackRef = useRef<boolean>(false);
  const settings = useMemo<PageSettings>(() => {
    const normalized = normalizePageMargins(rawSettings.margins);
    const margins: PageMargins =
      normalized.top === normalized.right &&
      normalized.top === normalized.bottom &&
      normalized.top === normalized.left
        ? normalized.top
        : {
            bottom: normalized.bottom,
            left: normalized.left,
            right: normalized.right,
            top: normalized.top,
          };

    return {
      ...(rawSettings.columns !== undefined
        ? { columns: rawSettings.columns }
        : {}),
      ...(rawSettings.differentFirstPage !== undefined
        ? { differentFirstPage: rawSettings.differentFirstPage }
        : {}),
      ...(rawSettings.differentOddEven !== undefined
        ? { differentOddEven: rawSettings.differentOddEven }
        : {}),
      ...(rawSettings.footerRoots !== undefined
        ? { footerRoots: rawSettings.footerRoots }
        : {}),
      ...(rawSettings.headerRoots !== undefined
        ? { headerRoots: rawSettings.headerRoots }
        : {}),
      margins,
      ...(rawSettings.orientation !== undefined
        ? { orientation: rawSettings.orientation }
        : {}),
      ...(rawSettings.pageNumbering !== undefined
        ? { pageNumbering: rawSettings.pageNumbering }
        : {}),
      preset: rawSettings.preset,
      ...(rawSettings.sections !== undefined && rawSettings.sections.length > 0
        ? { sections: rawSettings.sections }
        : {}),
      ...(rawSettings.size !== undefined ? { size: rawSettings.size } : {}),
    };
  }, [rawSettings]);
  const [chromeInsets, setChromeInsets] = useState<ChromeMarginInsets>({
    footerHeight: 0,
    headerHeight: 0,
  });
  const [isPrinting, setIsPrinting] = useState(false);
  const breaksRef = useRef<HTMLDivElement | null>(null);
  const hasChromeBands = Boolean(renderHeader || renderFooter);
  const layoutSettings = useMemo(
    () =>
      enabled && hasChromeBands
        ? withEffectiveChromeMargins(settings, chromeInsets, pageGap)
        : settings,
    [chromeInsets, enabled, hasChromeBands, pageGap, settings]
  );
  const metrics = useMemo(
    () => resolveSectionPageMetrics(layoutSettings, 0, pageGap),
    [layoutSettings, pageGap]
  );

  const rowBreakStore = useMemo(() => createRowBreakStore(), []);
  const frameCache = useMemo(() => createPaginationFrameCache(), []);
  const frameCacheRef = useRef(frameCache);

  frameCacheRef.current = frameCache;
  useLayoutEffect(() => {
    if (!editor) return undefined;
    let unregisterPool: (() => void) | null = null;
    const poolId = `pagination-frame-cache:${editor.id}:${reactId}`;

    const unsubscribe = subscribeAttachedMemoryGovernor(editor, (governor) => {
      unregisterPool?.();
      unregisterPool = null;
      if (!governor) return;
      unregisterPool = governor.registerPool({
        evictBytes: (targetBytes) => frameCache.evictBytes(targetBytes),
        id: poolId,
        pinnedBytes: () => 0,
        tier: 0,
        usedBytes: () => frameCache.usedBytes,
      });
    });

    return () => {
      unsubscribe();
      unregisterPool?.();
      unregisterPool = null;
    };
  }, [editor, frameCache, reactId]);
  const heightMapRef = useRef<HeightMap | null>(null);
  const blockHashByKeyRef = useRef<Map<string, string>>(new Map());
  const measuredKeysRef = useRef<Set<string>>(new Set());
  const indexByKeyRef = useRef<Map<string, number>>(new Map());
  const fontEpochRef = useRef<number>(0);
  const anchorListenersRef = useRef<Set<() => void>>(new Set());
  const sliceStateRef = useRef<PageSliceState | null>(null);
  const breakMarginSigRef = useRef<Map<string, string>>(new Map());
  const blockMarginsRef = useRef<Map<string, BlockMargins>>(new Map());
  const virtualizedSyncRef = useRef<(() => void) | null>(null);
  const virtualConvergenceRef = useRef<number>(0);
  const pendingScrollToRef = useRef<PendingPagedScrollTo | null>(null);
  const lastProgrammaticScrollRef = useRef<number | null>(null);
  const pendingScrollTargetRef = useRef<number | null>(null);
  const hasTableRef = useRef<boolean>(false);
  const activeVirtualGridHostsRef = useRef<Set<VirtualizedGridHost>>(new Set());
  const pushedRowsByGridHostRef = useRef<
    WeakMap<VirtualizedGridHost, Map<number, NodeKey>>
  >(new WeakMap());
  const hasChromeChildrenRef = useRef<boolean>(false);
  const prevEnabledRef = useRef<boolean>(enabled);
  const pendingToggleAnchorRef = useRef<ScrollAnchor | null>(null);
  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);
  const [virtualizedChild, setVirtualizedChild] =
    useState<VirtualizedPaginationChildConfig | null>(null);
  const virtualizedChildRef = useRef<VirtualizedPaginationChildConfig | null>(
    null
  );

  virtualizedChildRef.current = virtualizedChild;
  const [scrollWindow, setScrollWindow] = useState<
    Readonly<{ scrollTop: number; viewportHeight: number }>
  >({ scrollTop: 0, viewportHeight: 1200 });
  const scrollWindowRef = useRef(scrollWindow);

  scrollWindowRef.current = scrollWindow;
  const hasVirtualizedChild =
    virtualizedChild !== null && !virtualizedChild.printing;
  const virtualizedScrollElement =
    virtualizedChild?.scrollElement &&
    !virtualizedChild.scrollElement.hasAttribute('data-editor-pagination-shell')
      ? virtualizedChild.scrollElement
      : null;
  const [pagedPlanVersion, setPagedPlanVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<PageLayoutSnapshot | null>(() =>
    enabled
      ? buildPageLayoutSnapshot(1, settings, pageGap, undefined, true)
      : null
  );
  const [introspector, setIntrospector] =
    useState<InternalLayoutIntrospector | null>(null);
  const editableRoot: RootKey =
    editor.read((state) => state.view.root()) ?? 'main';

  const notifyAnchorListeners = useCallback(() => {
    anchorListenersRef.current.forEach((listener) => listener());
  }, []);

  const registerVirtualizedChild = useCallback(
    (config: VirtualizedPaginationChildConfig | null) => {
      setVirtualizedChild((prev) => {
        if (prev === config) return prev;
        if (
          prev &&
          config &&
          prev.estimatedBlockSize === config.estimatedBlockSize &&
          prev.overscan === config.overscan &&
          prev.printing === config.printing &&
          prev.rootElement === config.rootElement &&
          prev.scrollElement === config.scrollElement &&
          prev.retainedIndexes.length === config.retainedIndexes.length &&
          prev.retainedIndexes.every(
            (idx, i) => idx === config.retainedIndexes[i]
          )
        ) {
          return prev;
        }

        return config;
      });
    },
    []
  );

  const publish = useCallback(
    (
      host: HTMLElement,
      next: PageLayoutSnapshot | null,
      nextIntrospector: InternalLayoutIntrospector | null = null,
      nextLineBreaks: readonly PageLineBreak[] = EMPTY_LINE_BREAKS
    ) => {
      publishHostLayoutState(host, next, nextIntrospector, nextLineBreaks);
      setSnapshot((prev) => (samePageLayoutSnapshot(prev, next) ? prev : next));
      setIntrospector((prev) =>
        sameLayoutIntrospector(prev, nextIntrospector) ? prev : nextIntrospector
      );
    },
    []
  );

  // Track host element identity changes (mount / swap / unmount) without flashing
  // `null` on settings or pageGap updates.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const currentHost = editableRef.current;

    if (currentHost !== mountedHost) {
      setMountedHost(currentHost);
    }
  });

  useLayoutEffect(() => {
    const host = mountedHost;

    if (!host) return undefined;
    const parent = host.parentElement;
    const hostObserver =
      parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const nextHost = editableRef.current;

            if (nextHost !== host) {
              setMountedHost(nextHost);
            }
          })
        : null;

    if (parent && hostObserver) {
      hostObserver.observe(parent, { childList: true });
    }

    const blockMargins = blockMarginsRef.current;

    return () => {
      hostObserver?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      breakMarginSigRef.current.clear();
      blockMargins.clear();
      heightMapRef.current = null;
      measuredKeysRef.current.clear();
      indexByKeyRef.current.clear();
      rowBreakStore.clearAll();
      publish(host, null);
    };
  }, [editableRef, mountedHost, publish, rowBreakStore]);

  // Register host-keyed HeightMap provider for `#12` AnchorGeometry off-screen resolution.
  useLayoutEffect(() => {
    const editable = mountedHost;

    if (!enabled || !editable) return undefined;

    const host: HeightMapAnchorHost = {
      getBlockRect: (topLevelIndex) => {
        const state = sliceStateRef.current;

        if (state && topLevelIndex >= 0 && topLevelIndex < state.keys.length) {
          const top = state.blockTops[topLevelIndex] ?? 0;
          const height = state.heights[topLevelIndex] ?? 0;
          const key = state.keys[topLevelIndex] ?? '';
          const pageIndex = state.blockPages[topLevelIndex] ?? 0;
          const pageEntry = state.pages[pageIndex];

          return {
            estimated: !measuredKeysRef.current.has(key),
            height,
            left:
              state.blockLefts?.[topLevelIndex] ??
              pageEntry?.contentRect.left ??
              metrics.margins.left,
            top,
            width:
              state.blockWidths?.[topLevelIndex] ??
              pageEntry?.contentRect.width ??
              metrics.contentWidth,
          };
        }

        const map = heightMapRef.current;

        if (!map) return null;
        const block = map.blockAtIndex(topLevelIndex);

        if (!block) return null;

        return {
          estimated: !block.measured,
          height: block.height,
          left: metrics.margins.left,
          top: metrics.margins.top + block.top,
          width: metrics.contentWidth,
        };
      },
      getHeightMap: () =>
        heightMapRef.current ?? createHeightMap([], { defaultBlockHeight: 32 }),
      mode: 'paged',
      subscribe: (listener) => {
        const listeners = anchorListenersRef.current;

        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };

    return registerHeightMapAnchorHost(editable, host);
  }, [enabled, metrics, mountedHost]);

  useLayoutEffect(() => {
    const editable = mountedHost;

    if (!editable) return undefined;

    const scroller =
      virtualizedScrollElement ?? findPaginationScrollContainer(editable);
    const wasEnabled = prevEnabledRef.current;
    const isToggling = wasEnabled !== enabled;
    const anchor = isToggling
      ? (pendingToggleAnchorRef.current ??
        readActiveBlockAnchor(editable, scroller))
      : null;

    pendingToggleAnchorRef.current = null;
    prevEnabledRef.current = enabled;

    const resetVirtualGridHosts = (keep?: ReadonlySet<VirtualizedGridHost>) => {
      for (const host of Array.from(activeVirtualGridHostsRef.current)) {
        if (keep?.has(host)) continue;
        const prevPushed = pushedRowsByGridHostRef.current.get(host);
        const zeroPushes: Array<{
          index: number;
          key: NodeKey;
          pageBreakPush: number;
        }> = [];

        if (prevPushed) {
          for (const [index, key] of prevPushed) {
            zeroPushes.push({ index, key, pageBreakPush: 0 });
          }
          pushedRowsByGridHostRef.current.delete(host);
        }
        host.applyRowPageBreaks(zeroPushes, false);
        activeVirtualGridHostsRef.current.delete(host);
      }
    };

    const pushVirtualGridBreaks = (
      host: VirtualizedGridHost,
      meta: MeasuredTableMeta,
      breaks: ReadonlyMap<
        string,
        Readonly<{ gapHeight: number; repeatHeaderCount: number }>
      >,
      repeatedHeaderHeight: number
    ) => {
      const prevPushed =
        pushedRowsByGridHostRef.current.get(host) ?? new Map<number, NodeKey>();
      const nextPushed = new Map<number, NodeKey>();
      const pushes: Array<{
        index: number;
        key: NodeKey;
        pageBreakPush: number;
      }> = [];

      for (const [rk, entry] of breaks) {
        const r = meta.rowIndexByKey.get(rk);

        if (r === undefined) continue;
        const headerReserve =
          entry.repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
        const pushAmount = entry.gapHeight + headerReserve;

        if (pushAmount > 0) {
          nextPushed.set(r, rk as NodeKey);
          pushes.push({
            index: r,
            key: rk as NodeKey,
            pageBreakPush: pushAmount,
          });
        }
      }

      for (const [prevRow, prevKey] of prevPushed) {
        if (!nextPushed.has(prevRow)) {
          pushes.push({ index: prevRow, key: prevKey, pageBreakPush: 0 });
        }
      }

      pushedRowsByGridHostRef.current.set(host, nextPushed);
      activeVirtualGridHostsRef.current.add(host);
      host.applyRowPageBreaks(pushes, true);
    };

    if (!enabled) {
      clearEditablePaginationAttrs(editable);
      sliceStateRef.current = null;
      hasTableRef.current = false;
      rowBreakStore.clearAll();
      resetVirtualGridHosts();
      publish(editable, null);
      restoreScrollAnchor(editable, scroller, anchor);

      return undefined;
    }

    const rootNode = editable.getRootNode();
    const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
    const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
    const gapSheet = createInstanceGapSheet(styleRoot);
    const rowGapManager = createTableRowGapManager(editable, rowBreakStore);
    const headerMirrorManager = createTableHeaderMirrorManager(
      editor,
      editable
    );

    const applyRootMetrics = (totalHeight: number) => {
      gapSheet.setRootMetrics(pagedId, metrics, totalHeight);
      editable.setAttribute('data-editor-paged', 'true');
      editable.setAttribute('data-editor-paged-id', pagedId);
    };

    applyRootMetrics(
      sliceStateRef.current
        ? totalPagesHeight(sliceStateRef.current.pages, metrics)
        : metrics.pageHeight
    );

    let cancelScheduledMeasure: (() => void) | null = null;
    let cancelResidualMeasure: (() => void) | null = null;
    const layoutMeasureKey = {};
    const residualMeasureKey = {};
    let disposed = false;
    let pendingMode: 'full' | 'incremental' | null = null;
    const pendingDirty = new Set<number>();

    const cancelPendingMeasures = () => {
      cancelScheduledMeasure?.();
      cancelScheduledMeasure = null;
      cancelResidualMeasure?.();
      cancelResidualMeasure = null;
    };

    const syncHeightMapAndCache = (
      state: PageSliceState,
      measuredKeys: ReadonlySet<string>,
      styleHash: string,
      blockByKey: ReadonlyMap<string, HTMLElement>,
      zoom: number
    ) => {
      const entries: HeightMapEntryInput[] = new Array(state.keys.length);
      const nextIndexByKey = new Map<string, number>();

      for (let i = 0; i < state.keys.length; i += 1) {
        const key = state.keys[i] ?? '';
        const height = state.heights[i] ?? 0;
        const collapsedMarginTop = state.collapsedMargins[i] ?? 0;
        const flowFlags = state.flowFlags[i] ?? 0;
        const push = state.breaksByKey.get(key)?.extraPush ?? 0;
        const measured = measuredKeys.has(key);
        const blockHash = blockHashByKeyRef.current.get(key) ?? '';

        nextIndexByKey.set(key, i);
        entries[i] = {
          blockHash,
          collapsedMarginTop,
          estimatedHeight: measured ? null : height,
          flowFlags,
          height,
          key: key as NodeKey,
          measured,
          pageBreakPush: push,
        };

        if (measured && blockHash && height > 0) {
          const el = blockByKey.get(key);
          const storedMargins = blockMarginsRef.current.get(key);
          const view = el?.ownerDocument.defaultView;
          const computed =
            !storedMargins && el && view ? view.getComputedStyle(el) : null;
          const marginTop = storedMargins
            ? storedMargins.marginTop
            : computed && !el?.hasAttribute('data-editor-page-gap')
              ? (Number.parseFloat(computed.marginTop) || 0) / zoom
              : collapsedMarginTop;
          const marginBottom = storedMargins
            ? storedMargins.marginBottom
            : computed
              ? (Number.parseFloat(computed.marginBottom) || 0) / zoom
              : 0;

          if (!el || !findOwnedTable(el)) {
            const effectiveWidth =
              state.blockWidths?.[i] ??
              state.pages[state.blockPages[i] ?? 0]?.contentRect.width ??
              metrics.contentWidth;

            frameCacheRef.current.set(
              {
                blockHash,
                contentWidthPx: effectiveWidth,
                styleHash,
              },
              {
                flowFlags,
                marginBottom,
                marginTop,
                naturalHeight: height,
              }
            );
          }
        }
      }

      indexByKeyRef.current = nextIndexByKey;
      heightMapRef.current = createHeightMap(entries, {
        defaultBlockHeight:
          virtualizedChildRef.current?.estimatedBlockSize ?? 32,
      });
      notifyAnchorListeners();
    };

    const hasBreakMarginChanged = (
      key: string,
      el: HTMLElement,
      prevEl: HTMLElement | undefined
    ): boolean => {
      const prevSig = breakMarginSigRef.current.get(key);

      if (prevSig === undefined) {
        return Boolean(el.style.marginTop || prevEl?.style.marginBottom);
      }

      return readBreakMarginSignature(el, prevEl) !== prevSig;
    };

    const resolveDirectBlockGap = (
      key: string,
      el: HTMLElement | null | undefined,
      prevEl: HTMLElement | null | undefined,
      rawGap: number,
      prev: PageSliceState | null
    ): Readonly<{
      collapsedMarginTop: number;
      existingBreak: PageBreakEntry | undefined;
      marginChanged: boolean;
    }> => {
      const existingBreak =
        el && el.hasAttribute('data-editor-page-gap')
          ? prev?.breaksByKey.get(key)
          : undefined;
      const collapsedMarginTop = existingBreak
        ? rawGap - existingBreak.extraPush
        : rawGap;
      const marginChanged = Boolean(
        existingBreak && el && prevEl && hasBreakMarginChanged(key, el, prevEl)
      );

      return { collapsedMarginTop, existingBreak, marginChanged };
    };

    const syncBreakMarginSignatures = (
      breaksByKey: ReadonlyMap<string, PageBreakEntry>,
      resolveEl: (key: string, index: number) => HTMLElement | undefined,
      resolvePrevEl: (index: number) => HTMLElement | undefined
    ) => {
      const next = new Map<string, string>();

      for (const [key, entry] of breaksByKey) {
        const el = resolveEl(key, entry.index);

        if (!el) continue;
        next.set(key, readBreakMarginSignature(el, resolvePrevEl(entry.index)));
      }
      breakMarginSigRef.current = next;
    };

    let lastSyncedElements: readonly HTMLElement[] = [];
    let lastSyncedSpacerHeights: ReadonlyMap<string, number> = new Map();
    let pendingResidualSync = false;

    const cancelPendingScrollTo = () => {
      pendingScrollToRef.current = null;
      pendingScrollTargetRef.current = null;
      lastProgrammaticScrollRef.current = null;
    };

    const commitScrollWindow = (
      next: Readonly<{ scrollTop: number; viewportHeight: number }>
    ) => {
      scrollWindowRef.current = next;
      setScrollWindow((prev) =>
        Math.abs(prev.scrollTop - next.scrollTop) < 1 &&
        Math.abs(prev.viewportHeight - next.viewportHeight) < 1
          ? prev
          : next
      );
    };

    const reconcilePendingScrollTo = (
      state: PageSliceState,
      mountedSet: ReadonlySet<number>,
      blockMap: ReadonlyMap<string, HTMLElement>,
      settledForWindow: boolean
    ) => {
      const pending = pendingScrollToRef.current;

      if (!pending || disposed) return;

      let targetIndex = pending.index;

      if (
        targetIndex < 0 ||
        targetIndex >= state.keys.length ||
        state.keys[targetIndex] !== pending.key
      ) {
        const relocated = indexByKeyRef.current.get(pending.key);

        if (relocated === undefined) {
          cancelPendingScrollTo();
          return;
        }
        targetIndex = relocated;
        pending.index = relocated;
      }

      const ctx = resolvePagedScrollContext(editable, scroller);

      if (!ctx) {
        cancelPendingScrollTo();
        return;
      }

      const el = blockMap.get(pending.key);
      const isTargetMeasured =
        mountedSet.has(targetIndex) && measuredKeysRef.current.has(pending.key);
      const zoom = resolveZoom(editable);
      let targetTop = state.blockTops[targetIndex] ?? 0;
      let targetHeight = state.heights[targetIndex] ?? 0;

      if (settledForWindow && el && el.isConnected) {
        const elRect = el.getBoundingClientRect();
        const editableRect = editable.getBoundingClientRect();

        if (elRect.height > 0) {
          targetTop = (elRect.top - editableRect.top) / zoom;
          targetHeight = elRect.height / zoom;
        }
      }

      const desired = computePagedScrollToOffset({
        align: pending.align,
        blockBottom:
          ctx.scrollMargin + (targetTop + targetHeight) * ctx.scrollScale,
        blockHeight: targetHeight * ctx.scrollScale,
        blockTop: ctx.scrollMargin + targetTop * ctx.scrollScale,
        currentHeight: ctx.viewportHeight,
        currentTop: ctx.currentScrollTop,
      });

      if (
        desired !== null &&
        Math.abs(desired - ctx.currentScrollTop) > SCROLL_CORRECTION_EPSILON_PX
      ) {
        if (pending.attemptsRemaining <= 0) {
          pendingScrollToRef.current = null;
          pendingScrollTargetRef.current = null;
          return;
        }

        pending.attemptsRemaining -= 1;
        const clamped = Math.max(0, desired);
        const actual = writePagedScrollOffset(editable, scroller, clamped);

        lastProgrammaticScrollRef.current = actual;

        if (
          settledForWindow &&
          isTargetMeasured &&
          Math.abs(actual - ctx.currentScrollTop) <=
            SCROLL_CORRECTION_EPSILON_PX
        ) {
          pendingScrollTargetRef.current = null;
          pendingScrollToRef.current = null;
          commitScrollWindow(readPaginationScrollMetrics(editable, scroller));
          return;
        }

        pendingScrollTargetRef.current =
          Math.abs(actual - clamped) > SCROLL_CORRECTION_EPSILON_PX
            ? clamped
            : null;
        const nextWindow = settledForWindow
          ? readPaginationScrollMetrics(editable, scroller)
          : {
              scrollTop: Math.max(
                0,
                (clamped - ctx.scrollMargin) / ctx.scrollScale
              ),
              viewportHeight: ctx.viewportHeight / ctx.scrollScale,
            };

        commitScrollWindow(nextWindow);
        return;
      }

      if (settledForWindow && isTargetMeasured) {
        pendingScrollTargetRef.current = null;
        pendingScrollToRef.current = null;
      }
    };

    const readSpacerHeights = (): Map<string, number> => {
      const heights = new Map<string, number>();

      for (const spacer of collectDomSpacers(editable)) {
        const boundaryId = spacer.getAttribute(
          'data-editor-dom-coverage-boundary'
        );

        if (boundaryId) {
          heights.set(boundaryId, Number.parseFloat(spacer.style.height) || 0);
        }
      }

      return heights;
    };

    const applyVirtualizedResidualCorrections = (
      state: PageSliceState,
      mountedSet: ReadonlySet<number>,
      breakMargins: ReadonlyMap<string, number>,
      blockMap: ReadonlyMap<string, HTMLElement>,
      measuredKeys: ReadonlySet<string>,
      styleHash: string,
      zoom: number
    ) => {
      if (disposed || breakMargins.size === 0) return;

      const editableTop = editable.getBoundingClientRect().top;
      const sortedBreaks = Array.from(breakMargins.keys())
        .map((key) => {
          const entry = state.breaksByKey.get(key);

          return entry ? { entry, key } : null;
        })
        .filter(
          (
            item
          ): item is {
            entry: NonNullable<ReturnType<typeof state.breaksByKey.get>>;
            key: string;
          } => item !== null
        )
        .sort((a, b) => a.entry.index - b.entry.index);

      let runDelta = 0;
      let prevBreakIndex = -2;
      let anyCorrected = false;

      for (const { entry, key } of sortedBreaks) {
        const el = blockMap.get(key);

        if (!el || !el.isConnected) continue;
        if (prevBreakIndex >= 0) {
          for (let idx = prevBreakIndex + 1; idx < entry.index; idx += 1) {
            if (!mountedSet.has(idx)) {
              runDelta = 0;
              break;
            }
          }
        }
        prevBreakIndex = entry.index;

        const actualTop =
          (el.getBoundingClientRect().top - editableTop) / zoom + runDelta;
        const targetPage = state.pages[entry.pageIndex];
        const targetTop =
          entry.targetTop ??
          (targetPage
            ? targetPage.top + targetPage.contentRect.top
            : pageContentStart(entry.pageIndex, metrics));
        const residual = actualTop - targetTop;

        if (Math.abs(residual) > 0.5) {
          const rawCorrected = entry.appliedMarginTop - residual;
          const corrected = entry.allowNegative
            ? rawCorrected
            : Math.max(0, rawCorrected);
          const actualDelta = corrected - entry.appliedMarginTop;

          if (Math.abs(actualDelta) > 0.25) {
            state.breaksByKey.set(key, {
              ...entry,
              appliedMarginTop: corrected,
              extraPush: entry.extraPush + actualDelta,
            });
            gapSheet.updateBreakMargin(key, corrected);
            runDelta += actualDelta;
            anyCorrected = true;
          }
        }
      }

      if (anyCorrected) {
        syncHeightMapAndCache(state, measuredKeys, styleHash, blockMap, zoom);
      }
    };

    const solveMeasuredTableBreaks = ({
      desiredTableMirrors,
      forceColumnSpanAll,
      items,
      nextTableBreaks,
      seenVirtualGridHosts,
      tableMetaByIndex,
      useFlowSolver = false,
    }: Readonly<{
      desiredTableMirrors?: Map<HTMLTableElement, DesiredTableMirrors>;
      forceColumnSpanAll: boolean;
      items: Array<PageFlowBlock | SlicerBlockInput>;
      nextTableBreaks: Map<string, number>;
      seenVirtualGridHosts: Set<VirtualizedGridHost>;
      tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta>;
      useFlowSolver?: boolean;
    }>) => {
      if (tableMetaByIndex.size === 0) return;
      const sortedTableIndices = Array.from(tableMetaByIndex.keys()).sort(
        (a, b) => a - b
      );
      let runningState: PageSliceState | null = null;
      let lastSolvedEnd = 0;

      for (const tableIndex of sortedTableIndices) {
        const meta = tableMetaByIndex.get(tableIndex);
        const tableItem = items[tableIndex];

        if (!meta || !tableItem) continue;
        if (forceColumnSpanAll && !meta.virtualGridHost) continue;

        const probeSectionIdx = resolveBlockSectionIndex(
          layoutSettings,
          tableIndex
        );
        const probeSectionMetrics = resolveSectionPageMetrics(
          layoutSettings,
          probeSectionIdx,
          pageGap
        );
        const probeHeight =
          meta.pinnedHeaderRowCount > 0 &&
          meta.firstRowOffset + meta.pinnedOpeningHeight <=
            probeSectionMetrics.contentHeight
            ? meta.firstRowOffset + meta.pinnedOpeningHeight
            : meta.firstRowOffset + meta.firstGroupHeight;
        const slicePrefix = items.slice(0, tableIndex + 1);

        slicePrefix[tableIndex] = {
          ...tableItem,
          columnSpan: 'all',
          height: probeHeight,
          splittable: false,
        };
        const probeState: PageSliceState = useFlowSolver
          ? computeFlowPageBreaks(
              slicePrefix,
              metrics,
              layoutSettings,
              budgetRef.current
            )
          : runningState && lastSolvedEnd <= tableIndex
            ? computeIncrementalPageBreaks(
                runningState,
                slicePrefix,
                [lastSolvedEnd, tableIndex],
                metrics,
                layoutSettings,
                { trustedPrefix: true }
              )
            : computePageBreaks(slicePrefix, metrics, layoutSettings);

        const tablePageIndex = probeState.blockPages[tableIndex] ?? 0;
        const prevTablePage =
          tableIndex > 0 ? (probeState.blockPages[tableIndex - 1] ?? 0) : 0;
        const tablePage = probeState.pages[tablePageIndex];
        const tableSectionMetrics = tablePage
          ? resolveSectionPageMetrics(
              layoutSettings,
              tablePage.sectionIndex,
              pageGap
            )
          : probeSectionMetrics;
        const tableStartY =
          probeState.blockTops[tableIndex] ??
          pageContentStart(tablePageIndex, tableSectionMetrics);
        const tablePageTop = tablePage
          ? tablePage.top
          : pageTopOffset(tablePageIndex, tableSectionMetrics);
        const pushedWhole = tableIndex > 0 && tablePageIndex > prevTablePage;
        const getPageBodyBottom = useFlowSolver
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
                (p - tablePageIndex) * tableSectionMetrics.pageStride +
                tableSectionMetrics.margins.top +
                tableSectionMetrics.contentHeight
              );
            }
          : undefined;
        const {
          addedHeight,
          breaks,
          effectivePinnedHeaderRows,
          repeatedHeaderHeight,
        } = computeTableRowBreaks(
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
          tableSectionMetrics
        );

        const breakRows: DesiredBreakRowMirrors[] | null = desiredTableMirrors
          ? []
          : null;

        for (const [rowKey, entry] of breaks) {
          nextTableBreaks.set(rowKey, entry.gapHeight);
          if (breakRows && entry.repeatHeaderCount > 0) {
            const rowIdx = meta.rowIndexByKey.get(rowKey) ?? -1;
            const breakRowEl =
              rowIdx !== -1 ? meta.rowElements[rowIdx] : undefined;

            if (breakRowEl) {
              breakRows.push({
                breakRowEl,
                repeatHeaderCount: entry.repeatHeaderCount,
              });
            }
          }
        }

        if (meta.virtualGridHost) {
          seenVirtualGridHosts.add(meta.virtualGridHost);
          pushVirtualGridBreaks(
            meta.virtualGridHost,
            meta,
            breaks,
            repeatedHeaderHeight
          );
        }

        if (
          desiredTableMirrors &&
          breakRows &&
          effectivePinnedHeaderRows > 0 &&
          breakRows.length > 0
        ) {
          desiredTableMirrors.set(meta.table, {
            breakRows,
            sourceHeaderRows: meta.rowElements.slice(
              0,
              effectivePinnedHeaderRows
            ),
            table: meta.table,
          });
        }

        items[tableIndex] = {
          ...tableItem,
          ...(forceColumnSpanAll ? { columnSpan: 'all' as const } : {}),
          height: meta.naturalHeight + addedHeight,
          splittable: !pushedWhole && !tableItem.keepLinesTogether,
          trailingPadding: meta.trailingPadding,
        };
        runningState = probeState;
        lastSolvedEnd = tableIndex;
      }
    };

    const runLayoutPass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
      if (disposed) return;
      if (editable.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
        return;
      }
      cancelResidualMeasure?.();
      cancelResidualMeasure = null;

      const zoom = resolveZoom(editable);
      const prev = sliceStateRef.current;
      const activeVirtualizedChild = virtualizedChildRef.current;
      const isChildVirtualized =
        activeVirtualizedChild !== null && !activeVirtualizedChild.printing;

      // O(1) warm edit fast path BEFORE any full-document DOM walk:
      // verifies height AND collapsed margins of `idx` and `idx + 1` in <= 3 rect reads.
      if (
        !isChildVirtualized &&
        mode === 'incremental' &&
        prev &&
        !hasChromeChildrenRef.current &&
        dirtyIndices.length === 1 &&
        editable.children.length === prev.keys.length
      ) {
        const idx = dirtyIndices[0];

        if (idx !== undefined && idx >= 0 && idx < editable.children.length) {
          const el = editable.children[idx];

          if (
            el instanceof HTMLElement &&
            !el.hasAttribute('data-editor-root-chrome-ignore') &&
            getDirectBlockKey(el, idx) === prev.keys[idx] &&
            blockFlowFlags(readBlockFlowHints(el)) ===
              (prev.flowFlags[idx] ?? 0) &&
            !findOwnedTable(el)
          ) {
            const rect = el.getBoundingClientRect();
            const measuredH = rect.height / zoom;
            const prevHeight = prev.heights[idx] ?? 0;

            if (Math.abs(measuredH - prevHeight) <= 0.5) {
              let marginsMatch = true;

              if (idx === 0) {
                const firstOffset = Math.max(
                  0,
                  (rect.top - editable.getBoundingClientRect().top) / zoom -
                    metrics.margins.top
                );

                if (
                  Math.abs(firstOffset - (prev.collapsedMargins[0] ?? 0)) > 0.5
                ) {
                  marginsMatch = false;
                }
              } else {
                const prevEl = editable.children[idx - 1];

                if (prevEl instanceof HTMLElement) {
                  const rawGap =
                    (rect.top - prevEl.getBoundingClientRect().bottom) / zoom;
                  const blockKey = prev.keys[idx] ?? '';
                  const { collapsedMarginTop, marginChanged } =
                    resolveDirectBlockGap(blockKey, el, prevEl, rawGap, prev);

                  if (
                    marginChanged ||
                    Math.abs(
                      collapsedMarginTop - (prev.collapsedMargins[idx] ?? 0)
                    ) > 0.5
                  ) {
                    marginsMatch = false;
                  }
                }
              }

              if (marginsMatch && idx + 1 < editable.children.length) {
                const nextEl = editable.children[idx + 1];

                if (nextEl instanceof HTMLElement) {
                  const rawGap =
                    (nextEl.getBoundingClientRect().top - rect.bottom) / zoom;
                  const nextKey = prev.keys[idx + 1] ?? '';
                  const { collapsedMarginTop, marginChanged } =
                    resolveDirectBlockGap(nextKey, nextEl, el, rawGap, prev);

                  if (
                    marginChanged ||
                    Math.abs(
                      collapsedMarginTop - (prev.collapsedMargins[idx + 1] ?? 0)
                    ) > 0.5
                  ) {
                    marginsMatch = false;
                  }
                }
              }

              if (marginsMatch) {
                return;
              }
            }
          }
        }
      }

      // Fast incremental path for same-length table-free edits (absorbed line wraps):
      // measure ONLY dirty blocks and their immediate neighbors instead of all N blocks.
      const sparseFlowActive = Boolean(
        flowSnapshotRef.current && flowSnapshotRef.current.blocks.size > 0
      );
      const sparseLineBreaksActive = Boolean(
        HOST_LAYOUT_STORES.get(editable)?.lineBreakListeners.size
      );
      const canUseSparseIncremental =
        !isChildVirtualized &&
        !settingsHasMultiColumn(layoutSettings) &&
        !sparseFlowActive &&
        !sparseLineBreaksActive &&
        mode === 'incremental' &&
        prev !== null &&
        !hasTableRef.current &&
        !hasChromeChildrenRef.current &&
        dirtyIndices.length > 0 &&
        editable.children.length === prev.keys.length;

      let sparseItems: SlicerBlockInput[] | null = null;

      if (canUseSparseIncremental && prev) {
        let sparseValid = true;
        const measuredRects = new Map<number, DOMRect>();
        const dirtySet = new Set<number>();

        for (const idx of dirtyIndices) {
          if (idx < 0 || idx >= editable.children.length) {
            sparseValid = false;
            break;
          }
          const el = editable.children[idx];

          if (
            !(el instanceof HTMLElement) ||
            el.hasAttribute('data-editor-root-chrome-ignore') ||
            getDirectBlockKey(el, idx) !== prev.keys[idx] ||
            findOwnedTable(el)
          ) {
            sparseValid = false;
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

        if (sparseValid) {
          const count = prev.keys.length;
          const sparseBreakChecks: PendingBreakMarginCheck[] = [];

          sparseItems = new Array<SlicerBlockInput>(count);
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
                  (rect.top - editable.getBoundingClientRect().top) / zoom -
                    metrics.margins.top
                );
              }
            } else if (i > 0 && (isDirty || prevWasDirty)) {
              const rect = measuredRects.get(i);
              const prevRect = measuredRects.get(i - 1);
              const targetEl = editable.children[i];

              if (rect && prevRect) {
                const rawGap = (rect.top - prevRect.bottom) / zoom;
                const el = targetEl instanceof HTMLElement ? targetEl : null;
                const prevTargetEl = editable.children[i - 1];
                const prevEl =
                  prevTargetEl instanceof HTMLElement ? prevTargetEl : null;
                const {
                  collapsedMarginTop: nextCollapsedMarginTop,
                  existingBreak,
                  marginChanged,
                } = resolveDirectBlockGap(key, el, prevEl, rawGap, prev);

                collapsedMarginTop = nextCollapsedMarginTop;
                if (marginChanged && existingBreak && el && prevEl) {
                  sparseBreakChecks.push({
                    el,
                    existingBreak,
                    index: i,
                    prevEl,
                    rawGap,
                  });
                }
              }
            }

            const dirtyEl = isDirty ? editable.children[i] : undefined;
            const flowHints =
              dirtyEl instanceof HTMLElement
                ? readBlockFlowHints(dirtyEl)
                : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

            sparseItems[i] = { ...flowHints, collapsedMarginTop, height, key };
          }

          if (sparseBreakChecks.length > 0) {
            const measuredGaps = measureNaturalGapsAcrossBreaks(
              editable,
              sparseBreakChecks,
              zoom
            );

            for (const [index, gap] of measuredGaps) {
              const item = sparseItems[index];

              if (item) {
                sparseItems[index] = { ...item, collapsedMarginTop: gap };
              }
            }
          }
        }
      }

      if (sparseItems && prev) {
        const nextState = computeIncrementalPageBreaks(
          prev,
          sparseItems,
          dirtyIndices,
          metrics,
          layoutSettings,
          { trustedPrefix: true }
        );

        sliceStateRef.current = nextState;

        const nextBreakMargins = new Map<string, number>();
        const indexByKey = new Map<string, number>();

        for (const [key, entry] of nextState.breaksByKey) {
          nextBreakMargins.set(key, entry.appliedMarginTop);
          indexByKey.set(key, entry.index);
        }

        const resolveBlockEl = (_key: string, index: number) => {
          const child = editable.children[index];

          return child instanceof HTMLElement ? child : undefined;
        };

        applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
        gapSheet.syncBreaks(
          pagedId,
          nextBreakMargins,
          resolveBlockEl,
          indexByKey
        );
        syncBreakMarginSignatures(
          nextState.breaksByKey,
          resolveBlockEl,
          (index) => {
            const prevChild = index > 0 ? editable.children[index - 1] : null;

            return prevChild instanceof HTMLElement ? prevChild : undefined;
          }
        );

        if (nextState.breaksByKey.size > 0) {
          for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
            const editableTop = editable.getBoundingClientRect().top;
            let maxResidual = 0;

            for (const [key, entry] of nextState.breaksByKey) {
              const el = resolveBlockEl(key, entry.index);

              if (!el) continue;
              const actualTop =
                (el.getBoundingClientRect().top - editableTop) / zoom;
              const targetPage = nextState.pages[entry.pageIndex];
              const targetTop =
                entry.targetTop ??
                (targetPage
                  ? targetPage.top + targetPage.contentRect.top
                  : pageContentStart(entry.pageIndex, metrics));
              const residual = actualTop - targetTop;

              if (Math.abs(residual) > 0.5) {
                const rawCorrected = entry.appliedMarginTop - residual;
                const corrected = entry.allowNegative
                  ? rawCorrected
                  : Math.max(0, rawCorrected);
                const actualDelta = corrected - entry.appliedMarginTop;

                nextState.breaksByKey.set(key, {
                  ...entry,
                  appliedMarginTop: corrected,
                  extraPush: entry.extraPush + actualDelta,
                });
                gapSheet.updateBreakMargin(key, corrected);
                if (Math.abs(actualDelta) > 0.25) {
                  maxResidual = Math.max(maxResidual, Math.abs(residual));
                }
              }
            }

            if (maxResidual <= 0.5) break;
          }
        }

        const styleHash = computeStyleHash(
          editable,
          metrics,
          layoutSettings,
          zoom,
          fontEpochRef.current
        );
        const sparseBlockByKey = new Map<string, HTMLElement>();

        for (let i = 0; i < nextState.keys.length; i += 1) {
          const child = editable.children[i];
          const key = nextState.keys[i];

          if (child instanceof HTMLElement && key) {
            sparseBlockByKey.set(key, child);
            measuredKeysRef.current.add(key);
          }
        }
        syncHeightMapAndCache(
          nextState,
          measuredKeysRef.current,
          styleHash,
          sparseBlockByKey,
          zoom
        );
        const sparseHostStore = HOST_LAYOUT_STORES.get(editable);
        const nextSnapshot = buildPageLayoutSnapshot(
          nextState.pageCount,
          settings,
          pageGap,
          nextState.pages,
          true
        );
        const nextIntrospector = createLayoutIntrospector({
          blockPages: nextState.blockPages,
          blockTops: nextState.blockTops,
          converged: true,
          heights: nextState.heights,
          iterations: 1,
          keys: nextState.keys,
          pages: nextState.pages,
          previousLocations: sparseHostStore?.introspector?._locations,
          settings,
        });

        publish(editable, nextSnapshot, nextIntrospector, EMPTY_LINE_BREAKS);
        return;
      }

      const { blockByKey, elements, keys } = collectDirectBlocks(editable);

      hasChromeChildrenRef.current =
        elements.length !== editable.children.length;

      const styleHash = computeStyleHash(
        editable,
        metrics,
        layoutSettings,
        zoom,
        fontEpochRef.current
      );

      // Composed `<PaginationSurface><EditorContent virtualized /></PaginationSurface>` path:
      // measure ONLY mounted blocks, seed unmounted blocks from `PaginationFrameCache` or frozen
      // `estimatedBlockSize`, skip `gapSheet` on run-edge blocks after spacers, and report honest `settled`.
      if (isChildVirtualized) {
        const modelInfo = editor.read((state) => {
          const rootChildren = state.nodes.children();
          const out = new Array<{
            hash: string;
            key: NodeKey;
          }>(rootChildren.length);

          for (let i = 0; i < rootChildren.length; i += 1) {
            const node = rootChildren[i] as EditorElementNode;
            const key = state.key([i]) as NodeKey;
            const cachedHash = blockHashByKeyRef.current.get(key);
            const mountedEl = blockByKey.get(key);
            const isVirtualTable =
              mountedEl !== undefined &&
              (getVirtualizedGridHost(mountedEl) !== null ||
                (() => {
                  const tbl = findOwnedTable(mountedEl);

                  return tbl !== null && getVirtualizedGridHost(tbl) !== null;
                })());
            const hash = isVirtualTable
              ? ''
              : cachedHash && !dirtyIndices.includes(i) && prev?.keys[i] === key
                ? cachedHash
                : hashLayoutBlock(node);

            if (hash) {
              blockHashByKeyRef.current.set(key, hash);
            }
            out[i] = { hash, key };
          }

          return out;
        });

        if (modelInfo.length === 0) {
          hasTableRef.current = false;
          gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
          rowBreakStore.clearAll();
          sliceStateRef.current = null;
          breakMarginSigRef.current.clear();
          blockMarginsRef.current.clear();
          heightMapRef.current = createHeightMap([], {
            defaultBlockHeight: activeVirtualizedChild.estimatedBlockSize,
          });
          measuredKeysRef.current.clear();
          lastSyncedElements = [];
          lastSyncedSpacerHeights = new Map();
          pendingResidualSync = false;
          virtualConvergenceRef.current = 0;
          applyRootMetrics(metrics.pageHeight);
          const emptyPages =
            layoutSettings === settings
              ? undefined
              : buildPageLayoutSnapshot(
                  1,
                  layoutSettings,
                  pageGap,
                  undefined,
                  true
                ).pages;
          const emptySnapshot = buildPageLayoutSnapshot(
            1,
            settings,
            pageGap,
            emptyPages,
            true
          );

          publish(
            editable,
            emptySnapshot,
            createLayoutIntrospector({
              blockPages: [],
              converged: true,
              iterations: 1,
              keys: [],
              pages: emptySnapshot.pages,
              settings,
            }),
            EMPTY_LINE_BREAKS
          );
          setPagedPlanVersion((v) => v + 1);
          return;
        }

        const modelIndexByKey = new Map<string, number>();

        for (let i = 0; i < modelInfo.length; i += 1) {
          modelIndexByKey.set(modelInfo[i].key, i);
        }

        gapSheet.prepareColumnSlots(
          pagedId,
          layoutSettings,
          pageGap,
          elements,
          (el, domIdx) => {
            const k = el.getAttribute('data-editor-node-key');

            return (k ? modelIndexByKey.get(k) : undefined) ?? domIdx;
          }
        );

        const mountedRectsByKey = new Map<string, DOMRect>();
        const mountedIndexSet = new Set<number>();

        for (let i = 0; i < elements.length; i += 1) {
          const el = elements[i];
          const key = keys[i];

          if (el && key) {
            mountedRectsByKey.set(key, el.getBoundingClientRect());
          }
        }

        const measureEditableTop = editable.getBoundingClientRect().top;
        const items: SlicerBlockInput[] = new Array(modelInfo.length);
        const prevIndexByKey = indexByKeyRef.current;
        const nextMeasuredKeys = new Set<string>();
        const prevMarginBottomByIdx = new Array<number>(modelInfo.length);
        const virtualizedBreakChecks: PendingBreakMarginCheck[] = [];
        let mountedMarginsChanged = false;

        for (let i = 0; i < modelInfo.length; i += 1) {
          const { hash, key } = modelInfo[i];
          const el = blockByKey.get(key);
          const rect = mountedRectsByKey.get(key);
          const prevIdx = prevIndexByKey.get(key);

          if (el && rect && rect.height > 0) {
            mountedIndexSet.add(i);
            nextMeasuredKeys.add(key);
            const height = rect.height / zoom;
            let collapsedMarginTop =
              prev && prevIdx !== undefined
                ? (prev.collapsedMargins[prevIdx] ?? 0)
                : 0;

            if (i === 0) {
              collapsedMarginTop = Math.max(
                0,
                (rect.top - measureEditableTop) / zoom - metrics.margins.top
              );
            } else if (mountedIndexSet.has(i - 1)) {
              // Only record pairwise `collapsedMarginTop` when both `i - 1` and `i` are mounted flow siblings.
              const prevKey = modelInfo[i - 1]?.key;
              const prevRect = prevKey
                ? mountedRectsByKey.get(prevKey)
                : undefined;

              if (prevRect) {
                const rawGap = (rect.top - prevRect.bottom) / zoom;
                const prevEl = prevKey ? blockByKey.get(prevKey) : undefined;
                const {
                  collapsedMarginTop: nextCollapsedMarginTop,
                  existingBreak,
                  marginChanged,
                } = resolveDirectBlockGap(key, el, prevEl, rawGap, prev);

                collapsedMarginTop = nextCollapsedMarginTop;
                if (marginChanged && existingBreak && prevEl) {
                  virtualizedBreakChecks.push({
                    el,
                    existingBreak,
                    index: i,
                    prevEl,
                    rawGap,
                  });
                }
              }
            }

            const flowHints = readBlockFlowHints(el);
            const isOwnedTable = Boolean(findOwnedTable(el));
            const view = el.ownerDocument.defaultView;
            const computed = view ? view.getComputedStyle(el) : null;
            const marginBottom = computed
              ? (Number.parseFloat(computed.marginBottom) || 0) / zoom
              : 0;
            const prevStoredMargins = blockMarginsRef.current.get(key);
            const hasGapAttr = el.hasAttribute('data-editor-page-gap');
            const naturalMarginTop = !hasGapAttr
              ? computed
                ? (Number.parseFloat(computed.marginTop) || 0) / zoom
                : 0
              : (prevStoredMargins?.marginTop ?? collapsedMarginTop);

            if (
              !prevStoredMargins ||
              Math.abs(prevStoredMargins.marginTop - naturalMarginTop) > 0.25 ||
              Math.abs(prevStoredMargins.marginBottom - marginBottom) > 0.25
            ) {
              blockMarginsRef.current.set(key, {
                marginBottom,
                marginTop: naturalMarginTop,
              });
              mountedMarginsChanged = true;
            }

            prevMarginBottomByIdx[i] = marginBottom;
            const prevMarginBottom =
              i > 0 ? (prevMarginBottomByIdx[i - 1] ?? 0) : 0;

            items[i] = {
              ...flowHints,
              ...(isOwnedTable ? { columnSpan: 'all' as const } : {}),
              collapsedMarginTop,
              height,
              key,
              ...(prevMarginBottom !== 0 ? { prevMarginBottom } : {}),
            };
          } else {
            const prevWidth =
              prevIdx !== undefined ? prev?.blockWidths?.[prevIdx] : undefined;
            const isLayoutDependent = Boolean(
              flowSnapshotRef.current?.blocks.get(key)?.layoutDependent
            );
            const cached =
              hash && !isLayoutDependent
                ? frameCacheRef.current.get({
                    blockHash: hash,
                    contentWidthPx: prevWidth ?? metrics.contentWidth,
                    styleHash,
                  })
                : null;
            const wasMeasuredPreviously =
              prev !== null &&
              prevIdx !== undefined &&
              measuredKeysRef.current.has(key) &&
              !dirtyIndices.includes(i);

            if (wasMeasuredPreviously && prev && prevIdx !== undefined) {
              nextMeasuredKeys.add(key);
              const flowHints = flowHintsFromFlags(
                prev.flowFlags[prevIdx] ?? 0
              );

              prevMarginBottomByIdx[i] =
                blockMarginsRef.current.get(key)?.marginBottom ?? 0;
              items[i] = {
                ...flowHints,
                collapsedMarginTop: prev.collapsedMargins[prevIdx] ?? 0,
                height:
                  prev.heights[prevIdx] ??
                  activeVirtualizedChild.estimatedBlockSize,
                key,
              };
            } else if (cached) {
              // Cache hits seed `measured: false` estimates; live DOM measurement upgrades to `measured: true`.
              const flowHints = flowHintsFromFlags(cached.flowFlags);
              const collapsedMarginTop =
                i === 0
                  ? 0
                  : collapseVerticalMargins(
                      prevMarginBottomByIdx[i - 1] ?? 0,
                      cached.marginTop
                    );

              prevMarginBottomByIdx[i] = cached.marginBottom;
              items[i] = {
                ...flowHints,
                collapsedMarginTop,
                height: cached.naturalHeight,
                key,
              };
            } else {
              // Frozen estimate at splice time in paged mode (never mutated by a rolling default).
              prevMarginBottomByIdx[i] = 0;
              items[i] = {
                collapsedMarginTop: 0,
                height: activeVirtualizedChild.estimatedBlockSize,
                key,
              };
            }
          }
        }

        if (virtualizedBreakChecks.length > 0) {
          const measuredGaps = measureNaturalGapsAcrossBreaks(
            editable,
            virtualizedBreakChecks,
            zoom
          );

          for (const [index, gap] of measuredGaps) {
            const item = items[index];

            if (item) {
              items[index] = { ...item, collapsedMarginTop: gap };
            }
          }
        }

        const nextVirtualTableBreaks = new Map<string, number>();
        const seenVirtualGridHosts = new Set<VirtualizedGridHost>();
        const virtualTableMetaByIndex = new Map<number, MeasuredTableMeta>();

        for (let idx = 0; idx < modelInfo.length; idx += 1) {
          const k = modelInfo[idx]?.key;
          const el = k ? blockByKey.get(k) : undefined;
          const rect = k ? mountedRectsByKey.get(k) : undefined;

          if (!el || !rect) continue;
          const tbl = findOwnedTable(el);

          if (
            !tbl ||
            (!getVirtualizedGridHost(tbl) && !getVirtualizedGridHost(el))
          ) {
            continue;
          }
          const meta = measureTableMeta(el, rect, zoom);

          if (meta?.virtualGridHost) {
            virtualTableMetaByIndex.set(idx, meta);
          }
        }

        solveMeasuredTableBreaks({
          forceColumnSpanAll: true,
          items,
          nextTableBreaks: nextVirtualTableBreaks,
          seenVirtualGridHosts,
          tableMetaByIndex: virtualTableMetaByIndex,
        });

        const flowSnap = flowSnapshotRef.current;
        const hostStore = HOST_LAYOUT_STORES.get(editable);
        const wantLineBreaks = Boolean(
          hostStore && hostStore.lineBreakListeners.size > 0
        );
        const defHeights = definitionHeightsRef.current;
        const markersByKey = new Map<string, readonly PageFlowMarker[]>();
        const flowItems: PageFlowBlock[] = new Array(items.length);

        if (flowSnap?.footnoteDefinitionKeys) {
          for (const defKey of flowSnap.footnoteDefinitionKeys) {
            const defEl = blockByKey.get(defKey);
            const defRect = mountedRectsByKey.get(defKey);

            if (defEl && defRect && defRect.height > 0) {
              defHeights.set(defKey, defRect.height / zoom);
            }
          }
        }

        for (let idx = 0; idx < items.length; idx += 1) {
          const base = items[idx];
          const hint = flowSnap?.blocks.get(base.key);

          if (hint?.markers && hint.markers.length > 0) {
            markersByKey.set(base.key, hint.markers);
          }

          const resolvedFootnotes: PageFlowFootnote[] | undefined =
            hint?.footnotes && hint.footnotes.length > 0
              ? hint.footnotes.map((citation) => ({
                  height: defHeights.get(citation.definitionKey) ?? 28,
                  id: citation.definitionKey,
                }))
              : undefined;
          const resolvedFloats: PageFlowFloat[] | undefined =
            hint?.floats && hint.floats.length > 0
              ? hint.floats.map((fl) => ({
                  ...(fl.clearancePx !== undefined
                    ? { clearancePx: fl.clearancePx }
                    : {}),
                  height: defHeights.get(fl.id) ?? fl.estimatedHeight ?? 120,
                  id: fl.id,
                  placement: fl.placement,
                }))
              : undefined;

          flowItems[idx] =
            hint !== undefined
              ? {
                  ...base,
                  ...(resolvedFloats ? { floats: resolvedFloats } : {}),
                  ...(resolvedFootnotes
                    ? { footnotes: resolvedFootnotes }
                    : {}),
                  ...(hint.markers ? { markers: hint.markers } : {}),
                  ...(hint.orphans !== undefined
                    ? { orphans: hint.orphans }
                    : {}),
                  ...(hint.widows !== undefined ? { widows: hint.widows } : {}),
                }
              : base;
        }

        const useFlowSolver =
          (flowSnap !== null && flowSnap.blocks.size > 0) ||
          wantLineBreaks ||
          hasFlowBlockExtensions(flowItems);
        const nextState: FlowPageSliceResult | PageSliceState = useFlowSolver
          ? computeFlowPageBreaks(
              flowItems,
              metrics,
              layoutSettings,
              budgetRef.current
            )
          : mode === 'incremental' &&
              prev &&
              dirtyIndices.length > 0 &&
              virtualTableMetaByIndex.size === 0
            ? computeIncrementalPageBreaks(
                prev,
                items,
                dirtyIndices,
                metrics,
                layoutSettings,
                { trustedPrefix: true }
              )
            : computePageBreaks(items, metrics, layoutSettings);

        const nextFlowSlice = isFlowPageSliceResult(nextState)
          ? nextState
          : null;
        const nextPlacedInsertions = nextFlowSlice?.placedInsertionPages;
        const nextLineBreaks: readonly PageLineBreak[] =
          nextFlowSlice?.lineBreaks ?? EMPTY_LINE_BREAKS;
        const nextBlockEndPages = nextFlowSlice?.blockEndPages;

        for (const [elKey, el] of blockByKey) {
          if (nextPlacedInsertions?.has(elKey)) {
            if (
              el.getAttribute('data-editor-page-placed-insertion') !== 'true'
            ) {
              el.setAttribute('data-editor-page-placed-insertion', 'true');
            }
          } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
            el.removeAttribute('data-editor-page-placed-insertion');
          }
        }

        sliceStateRef.current = nextState;
        measuredKeysRef.current = nextMeasuredKeys;
        const settled = nextMeasuredKeys.size === modelInfo.length;

        // Emit `gapSheet` rules ONLY for mounted blocks whose immediate predecessor is ALSO mounted
        // (run-edge blocks after spacers get their vertical push absorbed by the spacer itself).
        const { activeBreakMargins: nextBreakMargins, breakIndexByKey } =
          collectMountedBreakState(nextState, blockByKey, mountedIndexSet);

        applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
        gapSheet.syncColumnAssignments(
          pagedId,
          layoutSettings,
          pageGap,
          nextState,
          (key) => blockByKey.get(key)
        );
        gapSheet.syncBreaks(
          pagedId,
          nextBreakMargins,
          (key) => blockByKey.get(key),
          breakIndexByKey
        );
        syncBreakMarginSignatures(
          nextState.breaksByKey,
          (key) => blockByKey.get(key),
          (index) => {
            const prevKey = index > 0 ? modelInfo[index - 1]?.key : undefined;

            return prevKey ? blockByKey.get(prevKey) : undefined;
          }
        );

        resetVirtualGridHosts(seenVirtualGridHosts);
        if (nextVirtualTableBreaks.size > 0) {
          rowBreakStore.setAll(nextVirtualTableBreaks);
          rowGapManager.sync(nextVirtualTableBreaks);
        } else {
          rowBreakStore.clearAll();
          rowGapManager.clearAll();
        }
        headerMirrorManager.clearAll();
        syncHeightMapAndCache(
          nextState,
          nextMeasuredKeys,
          styleHash,
          blockByKey,
          zoom
        );
        syncObservedBlockChildren(elements, nextState);
        const iterCount = Math.min(
          MAX_LAYOUT_INTROSPECTION_ITERS,
          introspectionIterRef.current
        );
        const isConverged =
          !introspectionFeedbackRef.current ||
          iterCount < MAX_LAYOUT_INTROSPECTION_ITERS;
        const nextSnapshot = buildPageLayoutSnapshot(
          nextState.pageCount,
          settings,
          pageGap,
          nextState.pages,
          settled,
          { converged: isConverged, iterations: iterCount }
        );
        const nextIntrospector = createLayoutIntrospector({
          blockEndPages: nextBlockEndPages,
          blockPages: nextState.blockPages,
          blockTops: nextState.blockTops,
          converged: isConverged,
          heights: nextState.heights,
          iterations: iterCount,
          keys: nextState.keys,
          markersByKey,
          pages: nextState.pages,
          placedInsertionPages: nextPlacedInsertions,
          previousLocations: hostStore?.introspector?._locations,
          settings,
        });

        publish(editable, nextSnapshot, nextIntrospector, nextLineBreaks);

        const currentSpacerHeights = readSpacerHeights();
        const expectedMissingRanges = computeMissingIndexRanges(
          mountedIndexSet,
          modelInfo.length
        );
        let expectedPositiveSpacers = 0;
        let spacersMismatch = false;

        for (const [rangeStart, rangeEnd] of expectedMissingRanges) {
          const boundaryId = `viewport:${rangeStart}-${rangeEnd}`;
          const expectedHeight = computePagedSpacerHeight(
            nextState,
            metrics,
            blockMarginsRef.current,
            rangeStart,
            rangeEnd
          );

          if (expectedHeight > 0) {
            expectedPositiveSpacers += 1;
            const actualHeight = currentSpacerHeights.get(boundaryId);

            if (
              actualHeight === undefined ||
              Math.abs(actualHeight - expectedHeight) > 0.5
            ) {
              spacersMismatch = true;
              break;
            }
          } else if (currentSpacerHeights.has(boundaryId)) {
            spacersMismatch = true;
            break;
          }
        }
        if (
          !spacersMismatch &&
          currentSpacerHeights.size !== expectedPositiveSpacers
        ) {
          spacersMismatch = true;
        }

        const inPlaceIncremental = Boolean(
          prev && nextState.keys === prev.keys
        );
        let stateGeometryChanged =
          !prev ||
          prev.keys.length !== nextState.keys.length ||
          mountedMarginsChanged ||
          virtualTableMetaByIndex.size > 0 ||
          (inPlaceIncremental && Boolean(nextState.geometryChanged)) ||
          Math.abs(
            totalPagesHeight(prev.pages, metrics) -
              totalPagesHeight(nextState.pages, metrics)
          ) > 0.25;

        if (!stateGeometryChanged && prev && !inPlaceIncremental) {
          for (let i = 0; i < nextState.keys.length; i += 1) {
            if (prev.keys[i] !== nextState.keys[i]) {
              stateGeometryChanged = true;
              break;
            }
          }
        }

        if (!stateGeometryChanged && prev && !inPlaceIncremental) {
          for (const idx of mountedIndexSet) {
            if (
              Math.abs(
                (prev.heights[idx] ?? 0) - (nextState.heights[idx] ?? 0)
              ) > 0.25 ||
              Math.abs(
                (prev.blockTops[idx] ?? 0) - (nextState.blockTops[idx] ?? 0)
              ) > 0.25 ||
              Math.abs(
                (prev.collapsedMargins[idx] ?? 0) -
                  (nextState.collapsedMargins[idx] ?? 0)
              ) > 0.25 ||
              (prev.flowFlags[idx] ?? 0) !== (nextState.flowFlags[idx] ?? 0)
            ) {
              stateGeometryChanged = true;
              break;
            }
          }
        }

        lastSyncedElements = elements;
        lastSyncedSpacerHeights = currentSpacerHeights;

        if (
          (spacersMismatch || stateGeometryChanged) &&
          virtualConvergenceRef.current < MAX_CONVERGENCE_PASSES
        ) {
          virtualConvergenceRef.current += 1;
          pendingResidualSync = true;
          reconcilePendingScrollTo(
            nextState,
            mountedIndexSet,
            blockByKey,
            false
          );
          setPagedPlanVersion((v) => v + 1);
        } else {
          virtualConvergenceRef.current = 0;
          pendingResidualSync = false;
          applyVirtualizedResidualCorrections(
            nextState,
            mountedIndexSet,
            nextBreakMargins,
            blockByKey,
            nextMeasuredKeys,
            styleHash,
            zoom
          );
          reconcilePendingScrollTo(
            nextState,
            mountedIndexSet,
            blockByKey,
            true
          );
        }
        return;
      }

      if (elements.length === 0) {
        hasTableRef.current = false;
        gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
        rowBreakStore.clearAll();
        rowGapManager.clearAll();
        headerMirrorManager.clearAll();
        sliceStateRef.current = null;
        breakMarginSigRef.current.clear();
        heightMapRef.current = createHeightMap([], { defaultBlockHeight: 32 });
        measuredKeysRef.current.clear();
        applyRootMetrics(metrics.pageHeight);
        const emptyPages =
          layoutSettings === settings
            ? undefined
            : buildPageLayoutSnapshot(
                1,
                layoutSettings,
                pageGap,
                undefined,
                true
              ).pages;
        const emptySnapshot = buildPageLayoutSnapshot(
          1,
          settings,
          pageGap,
          emptyPages,
          true
        );

        publish(
          editable,
          emptySnapshot,
          createLayoutIntrospector({
            blockPages: [],
            converged: true,
            iterations: 1,
            keys: [],
            pages: emptySnapshot.pages,
            settings,
          }),
          EMPTY_LINE_BREAKS
        );
        return;
      }

      const hasAnyTable = elements.some((el) => Boolean(findOwnedTable(el)));

      hasTableRef.current = hasAnyTable;

      gapSheet.prepareColumnSlots(pagedId, layoutSettings, pageGap, elements);

      // Single-pass DOM read without toggling `data-editor-pagination-measuring`;
      // natural table height subtracts mounted `[data-editor-page-gap-row]` heights.
      const rects = elements.map((el) => el.getBoundingClientRect());
      const tableMetaByIndex = new Map<number, MeasuredTableMeta>();

      if (hasAnyTable) {
        for (let i = 0; i < elements.length; i += 1) {
          const blockEl = elements[i];
          const blockRect = rects[i];

          if (!blockEl || !blockRect) continue;
          const meta = measureTableMeta(blockEl, blockRect, zoom);

          if (meta) tableMetaByIndex.set(i, meta);
        }
      }

      const measureEditableTop = editable.getBoundingClientRect().top;
      const items: SlicerBlockInput[] = new Array(elements.length);
      const nextMeasuredKeys = new Set<string>();
      const fullPassBreakChecks: PendingBreakMarginCheck[] = [];
      const docView = editable.ownerDocument.defaultView;
      const isMultiCol = settingsHasMultiColumn(layoutSettings);
      let prevComputedMarginBottom = 0;

      for (let i = 0; i < elements.length; i += 1) {
        const key = keys[i] ?? '';
        const blockEl = elements[i];
        const rect = rects[i];
        const height = (rect?.height ?? 0) / zoom;
        let collapsedMarginTop = 0;

        nextMeasuredKeys.add(key);
        if (i === 0) {
          collapsedMarginTop = rect
            ? Math.max(
                0,
                (rect.top - measureEditableTop) / zoom - metrics.margins.top
              )
            : 0;
        } else {
          const prevRect = rects[i - 1];
          const rawGap =
            rect && prevRect ? (rect.top - prevRect.bottom) / zoom : 0;
          const prevBlockEl = elements[i - 1];
          const {
            collapsedMarginTop: nextCollapsedMarginTop,
            existingBreak,
            marginChanged,
          } = resolveDirectBlockGap(key, blockEl, prevBlockEl, rawGap, prev);

          collapsedMarginTop = nextCollapsedMarginTop;
          if (marginChanged && existingBreak && blockEl && prevBlockEl) {
            fullPassBreakChecks.push({
              el: blockEl,
              existingBreak,
              index: i,
              prevEl: prevBlockEl,
              rawGap,
            });
          }
        }

        const flowHints = blockEl ? readBlockFlowHints(blockEl) : {};
        const isOwnedTable = blockEl ? Boolean(findOwnedTable(blockEl)) : false;
        const prevMarginBottom = i > 0 ? prevComputedMarginBottom : 0;

        if (isMultiCol && blockEl && docView) {
          prevComputedMarginBottom =
            (Number.parseFloat(
              docView.getComputedStyle(blockEl).marginBottom
            ) || 0) / zoom;
        } else {
          prevComputedMarginBottom = 0;
        }

        items[i] = {
          ...flowHints,
          ...(isOwnedTable ? { columnSpan: 'all' as const } : {}),
          collapsedMarginTop,
          height,
          key,
          ...(prevMarginBottom !== 0 ? { prevMarginBottom } : {}),
        };
      }

      if (fullPassBreakChecks.length > 0) {
        const measuredGaps = measureNaturalGapsAcrossBreaks(
          editable,
          fullPassBreakChecks,
          zoom
        );

        for (const [index, gap] of measuredGaps) {
          const item = items[index];

          if (item) {
            items[index] = { ...item, collapsedMarginTop: gap };
          }
        }
      }

      const flowSnap = flowSnapshotRef.current;
      const hostStore = HOST_LAYOUT_STORES.get(editable);
      const wantLineBreaks = Boolean(
        hostStore && hostStore.lineBreakListeners.size > 0
      );
      const defHeights = definitionHeightsRef.current;
      const markersByKey = new Map<string, readonly PageFlowMarker[]>();
      const flowItems: PageFlowBlock[] = new Array(items.length);

      if (flowSnap?.footnoteDefinitionKeys) {
        const hadMeasuring = editable.hasAttribute(
          'data-editor-pagination-measuring'
        );
        let toggledMeasuring = false;

        for (const defKey of flowSnap.footnoteDefinitionKeys) {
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
        if (toggledMeasuring) {
          editable.removeAttribute('data-editor-pagination-measuring');
        }
      }

      for (let idx = 0; idx < items.length; idx += 1) {
        const base = items[idx];
        const hint = flowSnap?.blocks.get(base.key);

        if (hint?.markers && hint.markers.length > 0) {
          markersByKey.set(base.key, hint.markers);
        }

        const resolvedFootnotes: PageFlowFootnote[] | undefined =
          hint?.footnotes && hint.footnotes.length > 0
            ? hint.footnotes.map((citation) => ({
                height: defHeights.get(citation.definitionKey) ?? 28,
                id: citation.definitionKey,
              }))
            : undefined;
        const resolvedFloats: PageFlowFloat[] | undefined =
          hint?.floats && hint.floats.length > 0
            ? hint.floats.map((fl) => ({
                ...(fl.clearancePx !== undefined
                  ? { clearancePx: fl.clearancePx }
                  : {}),
                height: defHeights.get(fl.id) ?? fl.estimatedHeight ?? 120,
                id: fl.id,
                placement: fl.placement,
              }))
            : undefined;

        let lineBoxes: readonly PageLineBox[] | undefined;

        if (
          wantLineBreaks &&
          !tableMetaByIndex.has(idx) &&
          !base.splittable &&
          !base.keepLinesTogether &&
          base.height > 36
        ) {
          const el = blockByKey.get(base.key);

          if (el) {
            const hasActiveWidget = Boolean(
              el.querySelector('[data-editor-page-line-break="true"]')
            );

            if (hasActiveWidget) {
              editable.setAttribute('data-editor-pagination-measuring', 'true');
            }
            const measured = measureBlockLineBoxes(el, zoom);

            if (hasActiveWidget) {
              editable.removeAttribute('data-editor-pagination-measuring');
            }
            if (measured.length >= 2) {
              lineBoxes = measured;
            }
          }
        }

        flowItems[idx] =
          hint !== undefined || lineBoxes !== undefined
            ? {
                ...base,
                ...(resolvedFloats ? { floats: resolvedFloats } : {}),
                ...(resolvedFootnotes ? { footnotes: resolvedFootnotes } : {}),
                ...(lineBoxes ? { lineBoxes } : {}),
                ...(hint?.markers ? { markers: hint.markers } : {}),
                ...(hint?.orphans !== undefined
                  ? { orphans: hint.orphans }
                  : {}),
                ...(hint?.widows !== undefined ? { widows: hint.widows } : {}),
              }
            : base;
      }

      const useFlowSolver =
        (flowSnap !== null && flowSnap.blocks.size > 0) ||
        wantLineBreaks ||
        hasFlowBlockExtensions(flowItems);

      const nextTableBreaks = new Map<string, number>();
      const seenVirtualGridHosts = new Set<VirtualizedGridHost>();
      const desiredTableMirrors = new Map<
        HTMLTableElement,
        DesiredTableMirrors
      >();

      solveMeasuredTableBreaks({
        desiredTableMirrors,
        forceColumnSpanAll: false,
        items: useFlowSolver ? flowItems : items,
        nextTableBreaks,
        seenVirtualGridHosts,
        tableMetaByIndex,
        useFlowSolver,
      });
      const nextState: FlowPageSliceResult | PageSliceState = useFlowSolver
        ? computeFlowPageBreaks(
            flowItems,
            metrics,
            layoutSettings,
            budgetRef.current
          )
        : mode === 'incremental' &&
            prev &&
            dirtyIndices.length > 0 &&
            tableMetaByIndex.size === 0
          ? computeIncrementalPageBreaks(
              prev,
              items,
              dirtyIndices,
              metrics,
              layoutSettings,
              { trustedPrefix: true }
            )
          : computePageBreaks(items, metrics, layoutSettings);

      const nextFlowSlice = isFlowPageSliceResult(nextState) ? nextState : null;
      const nextPlacedInsertions = nextFlowSlice?.placedInsertionPages;
      const nextLineBreaks: readonly PageLineBreak[] =
        nextFlowSlice?.lineBreaks ?? EMPTY_LINE_BREAKS;
      const nextBlockEndPages = nextFlowSlice?.blockEndPages;

      for (const [elKey, el] of blockByKey) {
        if (nextPlacedInsertions?.has(elKey)) {
          if (el.getAttribute('data-editor-page-placed-insertion') !== 'true') {
            el.setAttribute('data-editor-page-placed-insertion', 'true');
          }
        } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
          el.removeAttribute('data-editor-page-placed-insertion');
        }
      }

      sliceStateRef.current = nextState;
      measuredKeysRef.current = nextMeasuredKeys;

      const nextBreakMargins = new Map<string, number>();
      const breakIndexByKey = new Map<string, number>();

      for (const [key, entry] of nextState.breaksByKey) {
        nextBreakMargins.set(key, entry.appliedMarginTop);
        breakIndexByKey.set(key, entry.index);
      }

      applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
      gapSheet.syncColumnAssignments(
        pagedId,
        layoutSettings,
        pageGap,
        nextState,
        (key) => blockByKey.get(key)
      );
      gapSheet.syncBreaks(
        pagedId,
        nextBreakMargins,
        (key) => blockByKey.get(key),
        breakIndexByKey
      );
      syncBreakMarginSignatures(
        nextState.breaksByKey,
        (key) => blockByKey.get(key),
        (index) => (index > 0 ? elements[index - 1] : undefined)
      );
      resetVirtualGridHosts(seenVirtualGridHosts);
      const tableBreaksChanged = rowBreakStore.setAll(nextTableBreaks);
      const nativeTableGapsChanged = rowGapManager.sync(nextTableBreaks);
      const tableMirrorsChanged =
        headerMirrorManager.setDesired(desiredTableMirrors);

      const readResidualCorrections = () => {
        if (disposed || nextState.breaksByKey.size === 0) return null;
        const editableTop = editable.getBoundingClientRect().top;
        const corrections: Array<{
          actualDelta: number;
          corrected: number;
          entry: NonNullable<ReturnType<typeof nextState.breaksByKey.get>>;
          key: string;
        }> = [];

        for (const [key, entry] of nextState.breaksByKey) {
          const el = blockByKey.get(key);

          if (!el || !el.isConnected) continue;
          const actualTop =
            (el.getBoundingClientRect().top - editableTop) / zoom;
          const targetPage = nextState.pages[entry.pageIndex];
          const targetTop =
            entry.targetTop ??
            (targetPage
              ? targetPage.top + targetPage.contentRect.top
              : pageContentStart(entry.pageIndex, metrics));
          const residual = actualTop - targetTop;

          if (Math.abs(residual) > 0.5) {
            const rawCorrected = entry.appliedMarginTop - residual;
            const corrected = entry.allowNegative
              ? rawCorrected
              : Math.max(0, rawCorrected);
            const actualDelta = corrected - entry.appliedMarginTop;

            corrections.push({ actualDelta, corrected, entry, key });
          }
        }

        return corrections.length > 0 ? corrections : null;
      };

      const applyResidualCorrections = (
        corrections: ReturnType<typeof readResidualCorrections>
      ) => {
        if (!corrections || disposed) return;
        for (const { actualDelta, corrected, entry, key } of corrections) {
          nextState.breaksByKey.set(key, {
            ...entry,
            appliedMarginTop: corrected,
            extraPush: entry.extraPush + actualDelta,
          });
          gapSheet.updateBreakMargin(key, corrected);
        }
      };

      // Converge table spacer and header mirror `<tr>` mutations in one batched `requestMeasure` frame.
      if (tableBreaksChanged || nativeTableGapsChanged || tableMirrorsChanged) {
        cancelResidualMeasure = requestMeasure(editor, {
          key: residualMeasureKey,
          read: readResidualCorrections,
          write: (corrections) => {
            const reconciled = headerMirrorManager.reconcile();

            applyResidualCorrections(
              reconciled ? readResidualCorrections() : corrections
            );
          },
        });
      } else {
        applyResidualCorrections(readResidualCorrections());
      }

      syncHeightMapAndCache(
        nextState,
        nextMeasuredKeys,
        styleHash,
        blockByKey,
        zoom
      );
      syncObservedBlockChildren(elements, nextState);
      const iterCount = Math.min(
        MAX_LAYOUT_INTROSPECTION_ITERS,
        introspectionIterRef.current
      );
      const isConverged =
        !introspectionFeedbackRef.current ||
        iterCount < MAX_LAYOUT_INTROSPECTION_ITERS;
      const nextSnapshot = buildPageLayoutSnapshot(
        nextState.pageCount,
        settings,
        pageGap,
        nextState.pages,
        true,
        { converged: isConverged, iterations: iterCount }
      );
      const nextIntrospector = createLayoutIntrospector({
        blockEndPages: nextBlockEndPages,
        blockPages: nextState.blockPages,
        blockTops: nextState.blockTops,
        converged: isConverged,
        heights: nextState.heights,
        iterations: iterCount,
        keys: nextState.keys,
        markersByKey,
        pages: nextState.pages,
        placedInsertionPages: nextPlacedInsertions,
        previousLocations: hostStore?.introspector?._locations,
        settings,
      });

      publish(editable, nextSnapshot, nextIntrospector, nextLineBreaks);
    };

    const schedulePass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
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

      if (cancelScheduledMeasure) return;
      cancelScheduledMeasure = requestMeasure(editor, {
        key: layoutMeasureKey,
        read: () => {
          cancelScheduledMeasure = null;
          const nextMode = pendingMode ?? 'full';
          const nextDirty =
            nextMode === 'incremental'
              ? Array.from(pendingDirty).sort((a, b) => a - b)
              : [];

          pendingMode = null;
          pendingDirty.clear();

          return { nextDirty, nextMode };
        },
        write: ({ nextDirty, nextMode }) => {
          runLayoutPass(nextMode, nextDirty);
        },
      });
    };

    const observedBlockEls = new Set<HTMLElement>();
    const childResizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            if (disposed) return;
            const prevState = sliceStateRef.current;

            if (!prevState) {
              schedulePass('full');
              return;
            }
            const currentZoom = resolveZoom(editable);
            const changedIndices: number[] = [];

            for (const entry of entries) {
              const { target } = entry;

              if (!(target instanceof HTMLElement) || !target.isConnected) {
                continue;
              }
              const key = target.getAttribute('data-editor-node-key');
              const idx = key ? indexByKeyRef.current.get(key) : undefined;

              if (
                idx === undefined ||
                idx < 0 ||
                idx >= prevState.heights.length
              ) {
                schedulePass('full');
                return;
              }
              const nextH = target.getBoundingClientRect().height / currentZoom;

              if (Math.abs(nextH - (prevState.heights[idx] ?? 0)) > 0.5) {
                changedIndices.push(idx);
              }
            }
            if (changedIndices.length > 0) {
              if (
                introspectionIterRef.current >= MAX_LAYOUT_INTROSPECTION_ITERS
              ) {
                introspectionFeedbackRef.current = true;
                return;
              }
              introspectionFeedbackRef.current = true;
              introspectionIterRef.current += 1;
              schedulePass('incremental', changedIndices);
            }
          })
        : null;

    // Observe blocks near the active viewport plus media and table blocks.
    function syncObservedBlockChildren(
      blockElements: readonly HTMLElement[],
      state: PageSliceState | null
    ) {
      if (!childResizeObserver) return;
      const nextObserved = new Set<HTMLElement>();
      const map = heightMapRef.current;
      let windowStart = 0;
      let windowEnd = blockElements.length - 1;

      let activeMultiColPages: ReadonlySet<number> | null = null;

      if (
        state?.hasMultiColumn &&
        state.pages.length > 0 &&
        blockElements.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2
      ) {
        const win = scrollWindowRef.current;
        const pageRange = findVisiblePageRange(
          state.pages,
          win.scrollTop,
          win.viewportHeight,
          2
        );
        const set = new Set<number>();

        for (let p = pageRange.startIndex; p <= pageRange.endIndex; p += 1) {
          set.add(p);
        }
        activeMultiColPages = set;
      } else if (
        map &&
        blockElements.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2
      ) {
        const win = scrollWindowRef.current;
        const range = map.visibleRange(
          win.scrollTop,
          win.scrollTop + win.viewportHeight,
          OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
          'paged'
        );

        windowStart = range.startIndex;
        windowEnd = range.endIndex;
      }

      for (let i = 0; i < blockElements.length; i += 1) {
        const el = blockElements[i];
        const key = el.getAttribute('data-editor-node-key');
        const modelIndex =
          (key ? indexByKeyRef.current.get(key) : undefined) ?? i;
        const inViewportWindow = activeMultiColPages
          ? activeMultiColPages.has(state?.blockPages[modelIndex] ?? 0)
          : modelIndex >= windowStart && modelIndex <= windowEnd;

        if (
          inViewportWindow ||
          state === null ||
          blockElements.length <= OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2 ||
          el.querySelector('img, iframe, video, details, table')
        ) {
          nextObserved.add(el);
          if (!observedBlockEls.has(el)) {
            childResizeObserver.observe(el);
            observedBlockEls.add(el);
          }
        }
      }
      for (const existing of Array.from(observedBlockEls)) {
        if (!nextObserved.has(existing)) {
          childResizeObserver.unobserve(existing);
          observedBlockEls.delete(existing);
        }
      }
    }

    introspectionIterRef.current = 1;
    introspectionFeedbackRef.current = false;

    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const updateScrollWindow = () => {
      virtualConvergenceRef.current = 0;
      const next = readPaginationScrollMetrics(editable, scroller);

      commitScrollWindow(next);
      if (sliceStateRef.current) {
        const { elements: currentEls } = collectDirectBlocks(editable);

        syncObservedBlockChildren(currentEls, sliceStateRef.current);
      }
    };
    const onScrollEvent = () => {
      const rawScrollOffset = readRawScrollOffset(editable, scroller);
      const isProgrammaticEcho =
        lastProgrammaticScrollRef.current !== null &&
        Math.abs(rawScrollOffset - lastProgrammaticScrollRef.current) <= 1.5;

      lastProgrammaticScrollRef.current = null;
      if (!isProgrammaticEcho) {
        cancelPendingScrollTo();
      } else if (pendingScrollTargetRef.current !== null) {
        return;
      }
      updateScrollWindow();
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            virtualConvergenceRef.current = 0;
            updateScrollWindow();
            schedulePass('full');
          })
        : null;

    resizeObserver?.observe(editable);
    if (scroller && scroller !== editable) {
      resizeObserver?.observe(scroller);
    }

    const onResize = () => {
      virtualConvergenceRef.current = 0;
      introspectionIterRef.current = 1;
      introspectionFeedbackRef.current = false;
      updateScrollWindow();
      schedulePass('full');
    };
    const onFonts = () => {
      virtualConvergenceRef.current = 0;
      introspectionIterRef.current = 1;
      introspectionFeedbackRef.current = false;
      fontEpochRef.current += 1;
      frameCacheRef.current.clear();
      schedulePass('full');
    };
    const onAsyncContentChange = () => {
      virtualConvergenceRef.current = 0;
      introspectionIterRef.current = 1;
      introspectionFeedbackRef.current = false;
      schedulePass('full');
    };
    const printMedia = win?.matchMedia?.('print');
    const onBeforePrint = () => {
      setIsPrinting(true);
    };
    const onAfterPrint = () => {
      setIsPrinting(false);
      virtualConvergenceRef.current = 0;
      schedulePass('full');
    };
    const onPrintMediaChange = (event: MediaQueryListEvent) => {
      setIsPrinting(event.matches);
      if (!event.matches) {
        virtualConvergenceRef.current = 0;
        schedulePass('full');
      }
    };
    if (printMedia?.matches) {
      setIsPrinting(true);
    }

    updateScrollWindow();
    const scrollTarget: EventTarget | null = scroller ?? win;

    scrollTarget?.addEventListener('scroll', onScrollEvent, {
      passive: true,
    });
    scrollTarget?.addEventListener('wheel', cancelPendingScrollTo, {
      passive: true,
    });
    scrollTarget?.addEventListener('touchstart', cancelPendingScrollTo, {
      passive: true,
    });
    win?.addEventListener('resize', onResize);
    win?.addEventListener('beforeprint', onBeforePrint);
    win?.addEventListener('afterprint', onAfterPrint);
    printMedia?.addEventListener?.('change', onPrintMediaChange);
    editable.addEventListener('load', onAsyncContentChange, true);
    editable.addEventListener('toggle', onAsyncContentChange, true);
    const unsubscribeFonts = subscribeFontLoads(doc, onFonts, {
      awaitUnsetStatus: true,
    });

    const unsubGridHosts = subscribeVirtualizedGridHostRegistrations(
      editable,
      () => {
        virtualConvergenceRef.current = 0;
        schedulePass('full');
      }
    );

    virtualizedSyncRef.current = () => {
      if (disposed) return;
      const activeVirtualizedChild = virtualizedChildRef.current;

      if (!activeVirtualizedChild || activeVirtualizedChild.printing) return;

      const { blockByKey, elements } = collectDirectBlocks(editable);
      const currentSpacerHeights = readSpacerHeights();
      const elementsMatch =
        elements.length === lastSyncedElements.length &&
        elements.every((el, idx) => el === lastSyncedElements[idx]);
      let spacersMatch =
        currentSpacerHeights.size === lastSyncedSpacerHeights.size;

      if (spacersMatch) {
        for (const [boundaryId, height] of currentSpacerHeights) {
          const prevHeight = lastSyncedSpacerHeights.get(boundaryId);

          if (
            prevHeight === undefined ||
            Math.abs(height - prevHeight) > 0.25
          ) {
            spacersMatch = false;
            break;
          }
        }
      }

      if (!elementsMatch || !spacersMatch) {
        runLayoutPass('full');
        return;
      }

      if (pendingResidualSync && sliceStateRef.current) {
        pendingResidualSync = false;
        virtualConvergenceRef.current = 0;
        const state = sliceStateRef.current;
        const { activeBreakMargins, mountedSet } = collectMountedBreakState(
          state,
          blockByKey
        );
        const zoom = resolveZoom(editable);
        const styleHash = computeStyleHash(
          editable,
          metrics,
          layoutSettings,
          zoom,
          fontEpochRef.current
        );

        applyVirtualizedResidualCorrections(
          state,
          mountedSet,
          activeBreakMargins,
          blockByKey,
          measuredKeysRef.current,
          styleHash,
          zoom
        );
        reconcilePendingScrollTo(state, mountedSet, blockByKey, true);
      } else if (pendingScrollToRef.current && sliceStateRef.current) {
        const state = sliceStateRef.current;
        const { mountedSet } = collectMountedBreakState(state, blockByKey);

        reconcilePendingScrollTo(state, mountedSet, blockByKey, true);
      }
    };

    // Synchronous initial pass so first paint already has exact page geometry (no width flash).
    runLayoutPass('full');
    restoreScrollAnchor(editable, scroller, anchor);

    // Schedule post-commit so React and externalText finish updating DOM rects first.
    let lastCommitBlockCount = editor.read((state) => state.children.length);
    const unsubscribeCommit = editor.subscribeCommit(({ changed }) => {
      const viewRoot = editor.read((state) => state.view.root());

      if (!changed.has('document', viewRoot)) return;
      virtualConvergenceRef.current = 0;
      introspectionIterRef.current = 1;
      introspectionFeedbackRef.current = false;
      const nextBlockCount = editor.read((state) => state.children.length);
      const lengthChanged = nextBlockCount !== lastCommitBlockCount;

      lastCommitBlockCount = nextBlockCount;
      const dirty = extractDirtyTopLevelIndices(
        changed.topLevelRanges(viewRoot)
      );
      const escalateFull =
        dirty.length === 0 || (lengthChanged && pendingDirty.size > 0);

      schedulePass(escalateFull ? 'full' : 'incremental', dirty);
    });

    return () => {
      // Capture scroll anchor BEFORE detaching pagination stylesheets so
      // Paged -> Pageless toggle restores the user's exact viewport position.
      pendingToggleAnchorRef.current = readActiveBlockAnchor(
        editable,
        scroller ?? findPaginationScrollContainer(editable)
      );
      disposed = true;
      virtualizedSyncRef.current = null;
      cancelPendingScrollTo();
      cancelPendingMeasures();
      unsubGridHosts();
      unsubscribeCommit();
      resizeObserver?.disconnect();
      childResizeObserver?.disconnect();
      observedBlockEls.clear();
      scrollTarget?.removeEventListener('scroll', onScrollEvent);
      scrollTarget?.removeEventListener('wheel', cancelPendingScrollTo);
      scrollTarget?.removeEventListener('touchstart', cancelPendingScrollTo);
      win?.removeEventListener('resize', onResize);
      win?.removeEventListener('beforeprint', onBeforePrint);
      win?.removeEventListener('afterprint', onAfterPrint);
      printMedia?.removeEventListener?.('change', onPrintMediaChange);
      editable.removeEventListener('load', onAsyncContentChange, true);
      editable.removeEventListener('toggle', onAsyncContentChange, true);
      unsubscribeFonts();
      gapSheet.detach();
      rowGapManager.clearAll();
      headerMirrorManager.clearAll();
      resetVirtualGridHosts();
      releaseBaseSheet?.();
    };
  }, [
    budget,
    editableRef,
    editor,
    enabled,
    flowSnapshot,
    hasVirtualizedChild,
    layoutSettings,
    metrics,
    mountedHost,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    publish,
    rowBreakStore,
    settings,
    virtualizedScrollElement,
  ]);

  // Build shared paged `EditableViewportPlan` when `<EditorContent virtualized />` is composed inside `<PaginationSurface>`.
  const pagedViewportPlan = useMemo<EditableViewportPlan | null>(() => {
    void pagedPlanVersion;
    if (!enabled || !virtualizedChild || virtualizedChild.printing) {
      return null;
    }

    const topLevelNodeKeys = editor.read((state) => {
      const rootChildren = state.nodes.children();
      const out = new Array<NodeKey>(rootChildren.length);

      for (let index = 0; index < rootChildren.length; index += 1) {
        out[index] = state.key([index]) as NodeKey;
      }

      return out;
    });
    const count = topLevelNodeKeys.length;
    const map = heightMapRef.current;
    const sliceState = sliceStateRef.current;

    if (count === 0) {
      return createEditableViewportPlan({
        coordinateSpace: 'paged',
        indexes: [],
        scrollToPath: () => false,
        sizeAtIndex: () => virtualizedChild.estimatedBlockSize,
        startAtIndex: () => 0,
        topLevelNodeKeys,
        totalSize: metrics.pageHeight,
      });
    }

    const scroller = virtualizedChild.scrollElement;
    const rootEl = virtualizedChild.rootElement ?? mountedHost;
    const hasScroll = scroller != null || canUseWindowAsScrollRoot(rootEl);

    let indexes: number[];
    let visibleTopLevelRange: Readonly<{
      endIndex: number;
      startIndex: number;
    }> | null = null;

    if (!hasScroll || !map) {
      indexes = createInitialViewportIndexes({
        count,
        retainedIndexes: virtualizedChild.retainedIndexes,
      });
      visibleTopLevelRange =
        count > 0 ? { endIndex: Math.min(8, count) - 1, startIndex: 0 } : null;
    } else if (sliceState?.hasMultiColumn && sliceState.pages.length > 0) {
      // Multi-column pages have non-monotone Y across sibling columns: window by
      // monotone page bands AND vertical extent overlap so every column of every
      // visible/retained page plus any tall spanning table overlapping the active
      // page band stays mounted.
      const pageOverscan = Math.min(2, Math.max(1, virtualizedChild.overscan));
      const visiblePagesRange = findVisiblePageRange(
        sliceState.pages,
        scrollWindow.scrollTop,
        scrollWindow.viewportHeight,
        pageOverscan
      );
      const activePages = new Set<number>();

      for (
        let p = visiblePagesRange.startIndex;
        p <= visiblePagesRange.endIndex;
        p += 1
      ) {
        activePages.add(p);
      }
      for (const idx of virtualizedChild.retainedIndexes) {
        if (idx >= 0 && idx < count) {
          const p = sliceState.blockPages[idx];

          if (p !== undefined) activePages.add(p);
        }
      }
      const firstActivePage = sliceState.pages[visiblePagesRange.startIndex];
      const lastActivePage = sliceState.pages[visiblePagesRange.endIndex];
      const activeBandTop = firstActivePage ? firstActivePage.top : 0;
      const activeBandBottom = lastActivePage
        ? lastActivePage.top + lastActivePage.height
        : Number.POSITIVE_INFINITY;
      const set = new Set<number>();
      let visMin = Number.POSITIVE_INFINITY;
      let visMax = -1;

      for (let i = 0; i < count; i += 1) {
        const startPage = sliceState.blockPages[i] ?? 0;
        const inVisibleBand =
          startPage >= visiblePagesRange.startIndex &&
          startPage <= visiblePagesRange.endIndex;

        if (inVisibleBand) {
          if (i < visMin) visMin = i;
          if (i > visMax) visMax = i;
        }

        if (activePages.has(startPage)) {
          set.add(i);
          continue;
        }
        const blockTop = sliceState.blockTops[i] ?? 0;
        const blockBottom = blockTop + (sliceState.heights[i] ?? 0);

        if (blockTop <= activeBandBottom && blockBottom >= activeBandTop) {
          set.add(i);
          if (i < visMin) visMin = i;
          if (i > visMax) visMax = i;
        }
      }
      visibleTopLevelRange =
        visMax >= visMin ? { endIndex: visMax, startIndex: visMin } : null;
      indexes = Array.from(set).sort((a, b) => a - b);
    } else {
      const range = map.visibleRange(
        scrollWindow.scrollTop,
        scrollWindow.scrollTop + scrollWindow.viewportHeight,
        virtualizedChild.overscan,
        'paged'
      );
      const set = new Set<number>();

      for (let i = range.startIndex; i <= range.endIndex; i += 1) {
        set.add(i);
      }
      for (const idx of virtualizedChild.retainedIndexes) {
        if (idx >= 0 && idx < count) set.add(idx);
      }
      visibleTopLevelRange =
        range.endIndex >= range.startIndex
          ? { endIndex: range.endIndex, startIndex: range.startIndex }
          : null;
      indexes = Array.from(set).sort((a, b) => a - b);
    }

    const scrollToPath: EditableViewportPlan['scrollToPath'] = (
      path: Path,
      align = 'auto'
    ) => {
      const index = path[0];

      if (typeof index !== 'number' || index < 0 || index >= count) {
        return false;
      }

      const latestChild = virtualizedChildRef.current ?? virtualizedChild;
      const host =
        latestChild.rootElement ?? editableRef.current ?? mountedHost;

      if (!host) return false;

      const childScroll = latestChild.scrollElement;
      const container =
        childScroll && !childScroll.hasAttribute('data-editor-pagination-shell')
          ? childScroll
          : findPaginationScrollContainer(host);
      const ctx = resolvePagedScrollContext(host, container);

      if (!ctx) return false;

      const latestState = sliceStateRef.current;
      const latestMap = heightMapRef.current;
      const key =
        (latestState?.keys[index] as NodeKey | undefined) ??
        latestMap?.blockAtIndex(index)?.key ??
        topLevelNodeKeys[index];

      if (!key) return false;

      const mountedEl = findDirectBlockByKey(host, key);
      const isMountedAndMeasured =
        mountedEl !== null && measuredKeysRef.current.has(key);
      const mapBlock = latestMap?.blockAtIndex(index);
      let targetTop =
        latestState && index < latestState.blockTops.length
          ? (latestState.blockTops[index] ?? 0)
          : mapBlock
            ? metrics.margins.top + mapBlock.top
            : metrics.margins.top + index * latestChild.estimatedBlockSize;
      let targetHeight =
        latestState && index < latestState.heights.length
          ? (latestState.heights[index] ?? latestChild.estimatedBlockSize)
          : (mapBlock?.height ?? latestChild.estimatedBlockSize);

      if (isMountedAndMeasured && mountedEl) {
        const zoom = resolveZoom(host);
        const elRect = mountedEl.getBoundingClientRect();
        const hostRect = host.getBoundingClientRect();

        if (elRect.height > 0) {
          targetTop = (elRect.top - hostRect.top) / zoom;
          targetHeight = elRect.height / zoom;
        }
      }

      const desired = computePagedScrollToOffset({
        align,
        blockBottom:
          ctx.scrollMargin + (targetTop + targetHeight) * ctx.scrollScale,
        blockHeight: targetHeight * ctx.scrollScale,
        blockTop: ctx.scrollMargin + targetTop * ctx.scrollScale,
        currentHeight: ctx.viewportHeight,
        currentTop: ctx.currentScrollTop,
      });

      if (
        desired === null ||
        Math.abs(desired - ctx.currentScrollTop) <= SCROLL_CORRECTION_EPSILON_PX
      ) {
        if (isMountedAndMeasured) {
          pendingScrollToRef.current = null;
          pendingScrollTargetRef.current = null;
        } else {
          pendingScrollToRef.current = {
            align,
            attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
            index,
            key,
          };
          setPagedPlanVersion((v) => v + 1);
        }

        return true;
      }

      pendingScrollToRef.current = {
        align,
        attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
        index,
        key,
      };
      const clamped = Math.max(0, desired);
      const actual = writePagedScrollOffset(host, container, clamped);

      lastProgrammaticScrollRef.current = actual;
      pendingScrollTargetRef.current =
        Math.abs(actual - clamped) > SCROLL_CORRECTION_EPSILON_PX
          ? clamped
          : null;

      const nextWindow = {
        scrollTop: Math.max(0, (clamped - ctx.scrollMargin) / ctx.scrollScale),
        viewportHeight: ctx.viewportHeight / ctx.scrollScale,
      };
      const prevWindow = scrollWindowRef.current;

      scrollWindowRef.current = nextWindow;
      if (
        Math.abs(prevWindow.scrollTop - nextWindow.scrollTop) >= 1 ||
        Math.abs(prevWindow.viewportHeight - nextWindow.viewportHeight) >= 1
      ) {
        setScrollWindow(nextWindow);
      } else {
        setPagedPlanVersion((v) => v + 1);
      }

      return true;
    };

    const spacerHeightForRange = (
      startIndex: number,
      endIndex: number
    ): number => {
      if (sliceState) {
        return computePagedSpacerHeight(
          sliceState,
          metrics,
          blockMarginsRef.current,
          startIndex,
          endIndex
        );
      }
      if (map) {
        const nextPush =
          endIndex + 1 < map.count
            ? (map.blockAtIndex(endIndex + 1)?.pageBreakPush ?? 0)
            : 0;

        return Math.max(
          0,
          map.rangeSpan(startIndex, endIndex, 'paged') + nextPush
        );
      }

      return (endIndex - startIndex + 1) * virtualizedChild.estimatedBlockSize;
    };

    return createEditableViewportPlan({
      coordinateSpace: 'paged',
      indexes,
      scrollToPath,
      sizeAtIndex: (index) =>
        sliceState?.heights[index] ??
        map?.blockAtIndex(index)?.height ??
        virtualizedChild.estimatedBlockSize,
      spacerHeightForRange,
      startAtIndex: (index) =>
        sliceState?.blockTops[index] ??
        map?.blockAtIndex(index)?.top ??
        index * virtualizedChild.estimatedBlockSize,
      topLevelNodeKeys,
      totalSize: sliceState
        ? totalPagesHeight(sliceState.pages, metrics)
        : (map?.totalHeight('paged') ??
          count * virtualizedChild.estimatedBlockSize),
      visibleTopLevelRange,
    });
  }, [
    editableRef,
    editor,
    enabled,
    metrics,
    mountedHost,
    pagedPlanVersion,
    scrollWindow.scrollTop,
    scrollWindow.viewportHeight,
    virtualizedChild,
  ]);

  useLayoutEffect(() => {
    if (!enabled || !pagedViewportPlan) return;
    virtualizedSyncRef.current?.();
  }, [enabled, pagedViewportPlan]);

  const paginationBridge = useMemo<PaginationViewportBridge>(
    () => ({
      editor: contextEditor,
      pagedViewportPlan,
      registerVirtualizedChild,
      root: editableRoot,
    }),
    [contextEditor, editableRoot, pagedViewportPlan, registerVirtualizedChild]
  );

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot?.pages]);
  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = pages.reduce(
    (maxWidth, pageItem) => Math.max(maxWidth, pageItem.width),
    metrics.pageWidth
  );
  const effectivePageGap = snapshot?.pageGap ?? metrics.pageGap;
  const visiblePageRange = useMemo(
    () =>
      findVisiblePageRange(
        pages,
        scrollWindow.scrollTop,
        scrollWindow.viewportHeight
      ),
    [pages, scrollWindow.scrollTop, scrollWindow.viewportHeight]
  );
  const visiblePages = useMemo(
    () =>
      isPrinting
        ? pages
        : visiblePageRange.endIndex < visiblePageRange.startIndex
          ? []
          : pages.slice(
              visiblePageRange.startIndex,
              visiblePageRange.endIndex + 1
            ),
    [isPrinting, pages, visiblePageRange.endIndex, visiblePageRange.startIndex]
  );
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

  // Measure mounted header/footer chrome bands and feed max intrinsic heights
  // back into effective top/bottom page margins (clamped in `applyChromeMarginInsets`).
  useLayoutEffect(() => {
    if (!enabled || !hasChromeBands) return undefined;

    const breaksEl = breaksRef.current;

    if (!breaksEl) return undefined;

    return attachChromeBandObservers({
      breaksEl,
      editableRef,
      editor,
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

  return (
    <TableRowPageBreakContext value={rowBreakStore}>
      <div
        className={className}
        data-editor-has-footnotes={hasRenderedFootnotes ? 'true' : undefined}
        data-editor-paged={enabled ? 'true' : undefined}
        data-editor-pagination-shell="true"
        style={
          enabled
            ? {
                minHeight: totalHeight,
                ...(hasVirtualizedChild
                  ? { overflowAnchor: 'none' as const }
                  : {}),
                overflowX: 'auto',
                position: 'relative',
                width: '100%',
                ...style,
              }
            : {
                display: 'contents',
                ...style,
              }
        }
      >
        {/* Child 0: paper sheets behind editable (z-index: 0, DOM order before children) */}
        {enabled ? (
          <div
            aria-hidden="true"
            data-editor-page-surfaces="true"
            style={{
              height: totalHeight,
              left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
              pointerEvents: 'none',
              position: 'absolute',
              top: 0,
              width: surfaceWidth,
              zIndex: 0,
            }}
          >
            {visiblePages.map((pageItem) => {
              const pageLeft = (surfaceWidth - pageItem.width) / 2;
              const section = settings.sections?.[pageItem.sectionIndex];
              const renderProps: PaginationRenderPageProps = {
                ...(introspector ? { introspector } : {}),
                page: pageItem,
                pageCount,
                ...(section !== undefined ? { section } : {}),
                sectionIndex: pageItem.sectionIndex,
                sectionPageIndex: pageItem.sectionPageIndex,
                settings,
              };

              return (
                <div
                  data-editor-page-index={pageItem.index}
                  data-editor-page-surface="true"
                  key={pageItem.index}
                  style={{
                    height: pageItem.height,
                    left: pageLeft,
                    position: 'absolute',
                    top: pageItem.top,
                    width: pageItem.width,
                  }}
                >
                  {renderPage ? (
                    renderPage(renderProps)
                  ) : (
                    <div
                      style={{
                        backgroundColor:
                          'var(--editor-page-surface, var(--background, #ffffff))',
                        boxShadow:
                          'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                        height: '100%',
                        width: '100%',
                      }}
                    />
                  )}
                  {pageItem.columnSeparators?.map((sep, sepIdx) => (
                    <div
                      aria-hidden="true"
                      data-editor-page-column-separator="true"
                      key={`${sep.bandIndex}-${sepIdx}`}
                      style={{
                        backgroundColor:
                          'var(--editor-page-column-separator, rgba(0, 0, 0, 0.14))',
                        height: sep.height,
                        left: sep.x,
                        pointerEvents: 'none',
                        position: 'absolute',
                        top: sep.top,
                        width: 1,
                      }}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Child 1: inter-page gutter bands + optional headers & footers */}
        {enabled ? (
          <div
            data-editor-page-breaks="true"
            ref={breaksRef}
            style={{
              height: totalHeight,
              left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
              pointerEvents: 'none',
              position: 'absolute',
              top: 0,
              width: surfaceWidth,
              zIndex: 1,
            }}
          >
            {visiblePages.map((pageItem) => {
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
                ...(section !== undefined ? { section } : {}),
                sectionIndex: pageItem.sectionIndex,
                sectionPageIndex: pageItem.sectionPageIndex,
                settings,
              };

              return (
                <React.Fragment key={pageItem.index}>
                  {renderHeader ? (
                    <div
                      data-editor-page-header={pageItem.index}
                      style={{
                        height: headerHeight,
                        left: pageLeft,
                        overflow: 'hidden',
                        pointerEvents: 'auto',
                        position: 'absolute',
                        top: pageItem.top,
                        width: pageItem.width,
                      }}
                    >
                      {renderHeader(renderProps)}
                    </div>
                  ) : null}
                  {renderFootnotes &&
                  introspector &&
                  pageItem.footnoteRect &&
                  pageItem.footnotes &&
                  pageItem.footnotes.length > 0 ? (
                    <div
                      data-editor-page-footnotes={pageItem.index}
                      style={
                        {
                          '--editor-fn-print-height': `${pageItem.footnoteRect.height}px`,
                          '--editor-fn-print-top': `${(printPageTops[pageItem.index] ?? 0) + (pageItem.footnoteRect.top - pageItem.contentRect.top)}px`,
                          height: pageItem.footnoteRect.height,
                          left: pageLeft + pageItem.footnoteRect.left,
                          overflow: 'hidden',
                          pointerEvents: 'auto',
                          position: 'absolute',
                          top: pageItem.top + pageItem.footnoteRect.top,
                          width: pageItem.footnoteRect.width,
                        } as React.CSSProperties
                      }
                    >
                      {renderFootnotes({
                        footnotes: pageItem.footnotes,
                        introspector,
                        page: pageItem,
                        pageCount,
                        rect: pageItem.footnoteRect,
                        ...(section !== undefined ? { section } : {}),
                        sectionIndex: pageItem.sectionIndex,
                        sectionPageIndex: pageItem.sectionPageIndex,
                        settings,
                      })}
                    </div>
                  ) : null}
                  {renderFloat &&
                  introspector &&
                  pageItem.floats &&
                  pageItem.floats.length > 0
                    ? pageItem.floats.map((fl) => (
                        <div
                          data-editor-page-float={fl.id}
                          key={`${pageItem.index}-${fl.id}`}
                          style={{
                            height: fl.rect.height,
                            left: pageLeft + fl.rect.left,
                            overflow: 'hidden',
                            pointerEvents: 'auto',
                            position: 'absolute',
                            top: pageItem.top + fl.rect.top,
                            width: fl.rect.width,
                          }}
                        >
                          {renderFloat({
                            float: fl,
                            introspector,
                            page: pageItem,
                            pageCount,
                            ...(section !== undefined ? { section } : {}),
                            sectionIndex: pageItem.sectionIndex,
                            sectionPageIndex: pageItem.sectionPageIndex,
                            settings,
                          })}
                        </div>
                      ))
                    : null}
                  {renderFooter ? (
                    <div
                      data-editor-page-footer={pageItem.index}
                      style={{
                        height: footerHeight,
                        left: pageLeft,
                        overflow: 'hidden',
                        pointerEvents: 'auto',
                        position: 'absolute',
                        top: pageItem.top + pageItem.height - footerHeight,
                        width: pageItem.width,
                      }}
                    >
                      {renderFooter(renderProps)}
                    </div>
                  ) : null}
                  {pageItem.index < pageCount - 1 ? (
                    <div
                      aria-hidden="true"
                      data-editor-page-gutter={pageItem.index}
                      style={{
                        backgroundColor:
                          'var(--editor-page-gutter, transparent)',
                        height: effectivePageGap,
                        left: pageLeft,
                        pointerEvents: 'none',
                        position: 'absolute',
                        top: pageItem.top + pageItem.height,
                        width: pageItem.width,
                      }}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </div>
        ) : null}

        {/* Child 2: {children} ALWAYS at stable child index 2 (zero remount on toggle, InkContent compatible).
            PaginationViewportBridgeContext wraps ONLY `{children}`, never headers/footers/page sheets. */}
        <PaginationViewportBridgeContext value={paginationBridge}>
          {children}
        </PaginationViewportBridgeContext>
      </div>
    </TableRowPageBreakContext>
  );
}
