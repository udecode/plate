import type React from 'react';
import { useCallback, useSyncExternalStore } from 'react';

import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageLayoutSnapshot,
  PageRunningMarkerPolicy,
} from '../index';
import {
  type InternalLayoutIntrospector,
  sameLayoutIntrospector,
} from '../introspector.internal';
import { samePageLayoutSnapshot } from '../snapshot.internal';

type LayoutListener = () => void;

export type HostLayoutStore = {
  introspector: InternalLayoutIntrospector | null;
  introspectorListeners: Set<LayoutListener>;
  keyListeners: Map<string, Set<LayoutListener>>;
  listeners: Set<LayoutListener>;
  markerListeners: Set<LayoutListener>;
  snapshot: PageLayoutSnapshot | null;
};

type RefWatcher = {
  kind: 'introspector' | 'key' | 'marker' | 'snapshot';
  key?: string;
  listener: LayoutListener;
  ref: React.RefObject<HTMLElement | null>;
};

export const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
const ALL_REF_WATCHERS = new Set<RefWatcher>();
export const NOOP_SUBSCRIBE = () => () => {};
export const GET_ZERO = () => 0;
const GET_NULL = () => null;

const getHostLayoutStore = (host: HTMLElement): HostLayoutStore => {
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
};

export const publishHostLayoutState = (
  host: HTMLElement,
  nextSnapshot: PageLayoutSnapshot | null,
  nextIntrospector: InternalLayoutIntrospector | null
) => {
  const store = getHostLayoutStore(host);
  const prevSnapshot = store.snapshot;
  const prevIntrospector = store.introspector;

  const snapshotChanged = !samePageLayoutSnapshot(prevSnapshot, nextSnapshot);
  const introspectorChanged = !sameLayoutIntrospector(
    prevIntrospector,
    nextIntrospector
  );

  if (!snapshotChanged && !introspectorChanged) return;

  store.snapshot = nextSnapshot;
  store.introspector = nextIntrospector;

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
