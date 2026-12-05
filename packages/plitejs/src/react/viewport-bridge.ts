import React from 'react';

import type { HeightMap, HeightMapCoordinateMode } from '../core/height-map';
import type { AnyEditor as Editor, RootKey } from '../interfaces/editor';
import type { EditableViewportPlan } from './viewport-plan';

/**
 * Configuration published by `<VirtualizedEditorContent />` when composed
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
  /** Register or update a composed `<VirtualizedEditorContent />` child. */
  registerVirtualizedChild: (
    config: VirtualizedPaginationChildConfig | null
  ) => void;
  root: RootKey;
}>;

/**
 * Isolated internal context bridging `<PaginationSurface>` and a directly
 * composed `<VirtualizedEditorContent>`. Always reset to `null` inside
 * `EditableInner` and never provided around `renderHeader`/`renderFooter`/`renderPage`.
 */
export const PaginationViewportBridgeContext =
  React.createContext<PaginationViewportBridge | null>(null);

/**
 * Host-keyed HeightMap geometry provider for `#12` `AnchorGeometry` off-screen
 * AST target resolution (keyed by exact mounted `HTMLElement` to prevent
 * split-pane collisions).
 */
export type HeightMapAnchorBlockRect = Readonly<{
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
