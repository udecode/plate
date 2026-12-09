import React from 'react';

import type {
  AnyEditor as Editor,
  NodeKey,
  RootKey,
} from '../interfaces/editor';
import type {
  GridCellSpan,
  GridRowPageBreakPush,
  GridWindowMap,
  GridWindowSnapshot,
} from '../layout/grid-window-map';
import type { HeightMap, HeightMapCoordinateMode } from '../layout/height-map';
import type { EditableViewportPlan } from './viewport-plan';

/**
 * Configuration published by `<EditorContent virtualized />` when composed
 * inside `<PaginationSurface />` so both share one `HeightMap` and one
 * `EditableViewportPlan` without remounting `[data-editor="true"]`.
 */
export type VirtualizedPaginationChildConfig = Readonly<{
  estimatedBlockSize: number;
  overscan: number;
  printing: boolean;
  retainedIndexes: readonly number[];
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}>;

export type PaginationViewportBridge = Readonly<{
  editor: Editor;
  /** Active paged viewport plan supplied by `PaginationSurface` when enabled and composed with a virtualized child. */
  pagedViewportPlan: EditableViewportPlan | null;
  /** Register or update a composed `<EditorContent virtualized />` child. */
  registerVirtualizedChild: (
    config: VirtualizedPaginationChildConfig | null
  ) => void;
  root: RootKey;
}>;

/**
 * Isolated internal context bridging `<PaginationSurface>` and a directly
 * composed `<EditorContent virtualized />`. Always reset to `null` inside
 * `EditableInner` and never provided around `renderHeader`/`renderFooter`/`renderPage`.
 */
export const PaginationViewportBridgeContext =
  React.createContext<PaginationViewportBridge | null>(null);

/**
 * Host-keyed HeightMap geometry provider for `#12` `AnchorGeometry` off-screen
 * AST target resolution (keyed by exact mounted `HTMLElement` to prevent
 * split-pane collisions).
 */
type HeightMapAnchorBlockRect = Readonly<{
  estimated: boolean;
  height: number;
  left: number;
  top: number;
  width: number;
}>;

export type HeightMapAnchorHost = Readonly<{
  getBlockRect: (topLevelIndex: number) => HeightMapAnchorBlockRect | null;
  getHeightMap: () => HeightMap;
  mode: HeightMapCoordinateMode;
  subscribe: (listener: () => void) => () => void;
}>;

const HEIGHT_MAP_ANCHOR_HOSTS = new WeakMap<HTMLElement, HeightMapAnchorHost>();
const HEIGHT_MAP_HOST_LISTENERS = new WeakMap<HTMLElement, Set<() => void>>();

const notifyHostRegistration = (editable: HTMLElement) => {
  HEIGHT_MAP_HOST_LISTENERS.get(editable)?.forEach((listener) => listener());
};

export const registerHeightMapAnchorHost = (
  editable: HTMLElement,
  host: HeightMapAnchorHost
): (() => void) => {
  HEIGHT_MAP_ANCHOR_HOSTS.set(editable, host);
  notifyHostRegistration(editable);

  return () => {
    if (HEIGHT_MAP_ANCHOR_HOSTS.get(editable) === host) {
      HEIGHT_MAP_ANCHOR_HOSTS.delete(editable);
      notifyHostRegistration(editable);
    }
  };
};

export const getHeightMapAnchorHost = (
  editable: HTMLElement | null | undefined
): HeightMapAnchorHost | null =>
  editable ? (HEIGHT_MAP_ANCHOR_HOSTS.get(editable) ?? null) : null;

export const subscribeHeightMapAnchorHost = (
  editable: HTMLElement,
  listener: () => void
): (() => void) => {
  let set = HEIGHT_MAP_HOST_LISTENERS.get(editable);

  if (!set) {
    set = new Set();
    HEIGHT_MAP_HOST_LISTENERS.set(editable, set);
  }
  set.add(listener);

  let unsubscribeHost: (() => void) | null = null;
  const bindCurrentHost = () => {
    unsubscribeHost?.();
    const host = HEIGHT_MAP_ANCHOR_HOSTS.get(editable);

    unsubscribeHost = host ? host.subscribe(listener) : null;
  };
  const onRegistration = () => {
    bindCurrentHost();
    listener();
  };

  set.delete(listener);
  set.add(onRegistration);
  bindCurrentHost();

  return () => {
    unsubscribeHost?.();
    unsubscribeHost = null;
    set?.delete(onRegistration);
    if (set && set.size === 0) {
      HEIGHT_MAP_HOST_LISTENERS.delete(editable);
    }
  };
};

/**
 * Bidirectional host bridge for a 2D `useGridWindow`-virtualized table mounted
 * inside `<PaginationSurface />` and `<EditorContent />`:
 * - Read side supplies `GridWindowMap`, sparse `spans`, `pinnedRows`, and the
 *   current mounted `GridWindowSnapshot` without walking unmounted DOM rows.
 * - Write side accepts pagination row-break pushes and applies them onto the
 *   grid's row `HeightMap` in `'paged'` mode so omitted row spacers conserve
 *   every unmounted page-break gap and repeated-header reserve.
 */
export type VirtualizedGridHost = Readonly<{
  applyRowPageBreaks: (
    pushes: readonly GridRowPageBreakPush[],
    paged: boolean
  ) => void;
  getGridWindowMap: () => GridWindowMap;
  getPinnedRowCount: () => number;
  getSpans: () => readonly GridCellSpan[];
  getWindowSnapshot: () => GridWindowSnapshot;
  subscribe: (listener: () => void) => () => void;
}>;

const VIRTUALIZED_GRID_HOSTS = new WeakMap<HTMLElement, VirtualizedGridHost>();
const VIRTUALIZED_GRID_EDITOR_LISTENERS = new WeakMap<
  HTMLElement,
  Set<() => void>
>();
const VIRTUALIZED_GRID_BY_KEY = new WeakMap<
  Editor,
  Map<NodeKey, VirtualizedGridHost>
>();
const VIRTUALIZED_GRID_KEY_LISTENERS = new WeakMap<
  Editor,
  Map<NodeKey, Set<() => void>>
>();

const notifyVirtualizedGridEditor = (element: HTMLElement) => {
  const editorHost = element.closest('[data-editor]');

  if (editorHost instanceof HTMLElement) {
    VIRTUALIZED_GRID_EDITOR_LISTENERS.get(editorHost)?.forEach((listener) =>
      listener()
    );
  }
};

export const registerVirtualizedGridHost = (
  element: HTMLElement,
  host: VirtualizedGridHost
): (() => void) => {
  VIRTUALIZED_GRID_HOSTS.set(element, host);
  notifyVirtualizedGridEditor(element);

  return () => {
    if (VIRTUALIZED_GRID_HOSTS.get(element) === host) {
      VIRTUALIZED_GRID_HOSTS.delete(element);
      notifyVirtualizedGridEditor(element);
    }
  };
};

export const subscribeVirtualizedGridHostRegistrations = (
  editable: HTMLElement,
  listener: () => void
): (() => void) => {
  let set = VIRTUALIZED_GRID_EDITOR_LISTENERS.get(editable);

  if (!set) {
    set = new Set();
    VIRTUALIZED_GRID_EDITOR_LISTENERS.set(editable, set);
  }
  set.add(listener);

  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      VIRTUALIZED_GRID_EDITOR_LISTENERS.delete(editable);
    }
  };
};

export const getVirtualizedGridHost = (
  element: HTMLElement | null | undefined
): VirtualizedGridHost | null =>
  element ? (VIRTUALIZED_GRID_HOSTS.get(element) ?? null) : null;

export const registerVirtualizedGridHostByKey = (
  editor: Editor,
  gridKey: NodeKey,
  host: VirtualizedGridHost
): (() => void) => {
  let byKey = VIRTUALIZED_GRID_BY_KEY.get(editor);

  if (!byKey) {
    byKey = new Map();
    VIRTUALIZED_GRID_BY_KEY.set(editor, byKey);
  }
  byKey.set(gridKey, host);

  const notify = () => {
    VIRTUALIZED_GRID_KEY_LISTENERS.get(editor)
      ?.get(gridKey)
      ?.forEach((listener) => listener());
  };

  const unsubHost = host.subscribe(notify);

  notify();

  return () => {
    unsubHost();
    if (byKey?.get(gridKey) === host) {
      byKey.delete(gridKey);
      notify();
    }
  };
};

export const getVirtualizedGridHostByKey = (
  editor: Editor,
  gridKey: NodeKey | null | undefined
): VirtualizedGridHost | null =>
  gridKey ? (VIRTUALIZED_GRID_BY_KEY.get(editor)?.get(gridKey) ?? null) : null;

export const subscribeVirtualizedGridHostByKey = (
  editor: Editor,
  gridKey: NodeKey,
  listener: () => void
): (() => void) => {
  let byKey = VIRTUALIZED_GRID_KEY_LISTENERS.get(editor);

  if (!byKey) {
    byKey = new Map();
    VIRTUALIZED_GRID_KEY_LISTENERS.set(editor, byKey);
  }
  let set = byKey.get(gridKey);

  if (!set) {
    set = new Set();
    byKey.set(gridKey, set);
  }
  set.add(listener);

  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      byKey?.delete(gridKey);
    }
  };
};
