import { useSyncExternalStore } from 'react';

import {
  type WorkspaceSidebarPrefs,
  ensureWorkspaceTreeExpandedIds,
  parseWorkspaceSidebarIds,
  parseWorkspaceSidebarPrefs,
  removeWorkspaceTreeExpandedIds,
  reorderWorkspaceSidebarId,
  toggleWorkspaceTreeExpandedId,
} from '../app/sidebar-tree';
import { createBrowserStorageBinding } from './storage-sync';

/** Storage keys and default section preferences configuring `createWorkspaceSidebarStore`. */
export type CreateWorkspaceSidebarStoreOptions<
  TSectionId extends string,
  TVisibleSectionId extends string,
> = {
  defaultPrefs: WorkspaceSidebarPrefs<TSectionId, TVisibleSectionId>;
  expandedStorageKey?: string;
  favoriteOrderStorageKey?: string;
  prefsStorageKey?: string;
};

/** Persisted reactive store for sidebar expanded tree nodes, favorite order, and section preferences. */
export type WorkspaceSidebarStore<
  TSectionId extends string,
  TVisibleSectionId extends string,
> = {
  ensureExpandedIds: (ids: readonly string[]) => void;
  getExpandedIdsSnapshot: () => readonly string[];
  getFavoriteOrderSnapshot: () => readonly string[];
  getPrefsSnapshot: () => WorkspaceSidebarPrefs<TSectionId, TVisibleSectionId>;
  removeExpandedId: (id: string) => void;
  removeExpandedIds: (ids: readonly string[]) => void;
  reorderFavoriteId: (
    draggedId: string,
    targetId: string,
    position: 'after' | 'before',
    orderedIds: readonly string[]
  ) => void;
  setSectionVisible: (section: TVisibleSectionId, visible: boolean) => void;
  subscribeExpandedIds: (listener: () => void) => () => void;
  subscribeFavoriteOrder: (listener: () => void) => () => void;
  subscribePrefs: (listener: () => void) => () => void;
  toggleExpandedId: (id: string) => void;
  toggleSectionCollapsed: (section: TSectionId) => void;
  useExpandedIds: () => readonly string[];
  useFavoriteOrder: () => readonly string[];
  usePrefs: () => WorkspaceSidebarPrefs<TSectionId, TVisibleSectionId>;
};

const EMPTY_STORED_IDS: readonly string[] = Object.freeze([]);

/**
 * Creates a browser-persisted sidebar store managing expanded tree IDs, saved
 * favorite ordering, and section collapse/visibility preferences with SSR-safe
 * `useSyncExternalStore` hooks and cross-tab storage synchronization.
 */
export const createWorkspaceSidebarStore = <
  TSectionId extends string,
  TVisibleSectionId extends string,
>({
  defaultPrefs,
  expandedStorageKey = 'sidebar-expanded-state',
  favoriteOrderStorageKey = 'sidebar-favorite-order',
  prefsStorageKey = 'sidebar-prefs',
}: CreateWorkspaceSidebarStoreOptions<
  TSectionId,
  TVisibleSectionId
>): WorkspaceSidebarStore<TSectionId, TVisibleSectionId> => {
  const expandedBinding = createBrowserStorageBinding(
    expandedStorageKey,
    EMPTY_STORED_IDS,
    parseWorkspaceSidebarIds
  );
  const favoriteOrderBinding = createBrowserStorageBinding(
    favoriteOrderStorageKey,
    EMPTY_STORED_IDS,
    parseWorkspaceSidebarIds
  );
  const prefsBinding = createBrowserStorageBinding(
    prefsStorageKey,
    defaultPrefs,
    (raw) => parseWorkspaceSidebarPrefs(raw, defaultPrefs)
  );

  const ensureExpandedIds = (ids: readonly string[]) => {
    const next = ensureWorkspaceTreeExpandedIds(
      expandedBinding.getSnapshot(),
      ids
    );

    if (next) expandedBinding.write(next);
  };

  const removeExpandedIds = (ids: readonly string[]) => {
    const next = removeWorkspaceTreeExpandedIds(
      expandedBinding.getSnapshot(),
      ids
    );

    if (next) expandedBinding.write(next);
  };

  return {
    ensureExpandedIds,
    getExpandedIdsSnapshot: expandedBinding.getSnapshot,
    getFavoriteOrderSnapshot: favoriteOrderBinding.getSnapshot,
    getPrefsSnapshot: prefsBinding.getSnapshot,
    removeExpandedId: (id) => removeExpandedIds([id]),
    removeExpandedIds,
    reorderFavoriteId: (draggedId, targetId, position, orderedIds) => {
      const next = reorderWorkspaceSidebarId(
        orderedIds,
        draggedId,
        targetId,
        position
      );

      if (next) favoriteOrderBinding.write(next);
    },
    setSectionVisible: (section, visible) => {
      const current = prefsBinding.getSnapshot();

      if (current.visible[section] === visible) return;

      prefsBinding.write({
        ...current,
        visible: {
          ...current.visible,
          [section]: visible,
        },
      });
    },
    subscribeExpandedIds: expandedBinding.subscribe,
    subscribeFavoriteOrder: favoriteOrderBinding.subscribe,
    subscribePrefs: prefsBinding.subscribe,
    toggleExpandedId: (id) => {
      expandedBinding.write(
        toggleWorkspaceTreeExpandedId(expandedBinding.getSnapshot(), id)
      );
    },
    toggleSectionCollapsed: (section) => {
      const current = prefsBinding.getSnapshot();

      prefsBinding.write({
        ...current,
        collapsed: {
          ...current.collapsed,
          [section]: !current.collapsed[section],
        },
      });
    },
    useExpandedIds: () =>
      useSyncExternalStore(
        expandedBinding.subscribe,
        expandedBinding.getSnapshot,
        () => EMPTY_STORED_IDS
      ),
    useFavoriteOrder: () =>
      useSyncExternalStore(
        favoriteOrderBinding.subscribe,
        favoriteOrderBinding.getSnapshot,
        () => EMPTY_STORED_IDS
      ),
    usePrefs: () =>
      useSyncExternalStore(
        prefsBinding.subscribe,
        prefsBinding.getSnapshot,
        () => defaultPrefs
      ),
  };
};
