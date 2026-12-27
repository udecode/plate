import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import {
  filterWorkspaceHomeItems,
  parseWorkspaceHomeViewMode,
  resolveWorkspaceHomeTabKeyAction,
  type WorkspaceHomeViewMode,
} from '../app/home-hub';
import { createBrowserStorageBinding } from './storage-sync';

/** Storage key and fallback layout configuring `useWorkspaceHomeViewMode`. */
export type UseWorkspaceHomeViewModeOptions = {
  defaultView?: WorkspaceHomeViewMode;
  storageKey?: string;
};

/** Current grid/list view mode and setter returned by `useWorkspaceHomeViewMode`. */
export type UseWorkspaceHomeViewModeResult = {
  setViewMode: (next: WorkspaceHomeViewMode) => void;
  viewMode: WorkspaceHomeViewMode;
};

/** Minimal keyboard event contract accepted by `useWorkspaceHomeHub().onTabKeyDown`. */
export type WorkspaceHomeTabKeyEvent = {
  key: string;
  preventDefault: () => void;
};

/** Tabs, per-tab items/loading flags, optional pinned slice, and view-mode persistence for `useWorkspaceHomeHub`. */
export type UseWorkspaceHomeHubOptions<
  TTab extends string,
  TItem extends {
    breadcrumb?: string | null;
    preview?: string | null;
    title?: string | null;
  },
> = {
  defaultTab: TTab;
  defaultViewMode?: WorkspaceHomeViewMode;
  itemsByTab: Readonly<Record<TTab, readonly TItem[]>>;
  loadingByTab?: Readonly<Partial<Record<TTab, boolean>>>;
  pinnedItems?: readonly TItem[];
  pinnedLimit?: number;
  query?: string;
  tabs: readonly TTab[];
  viewModeStorageKey?: string;
};

/** Pinned section slice metadata exposed by `useWorkspaceHomeHub`. */
export type WorkspaceHomePinnedSection<TItem> = {
  hasMore: boolean;
  items: TItem[];
  total: number;
};

/** Reactive tabs, counts, filtered items, pinned slice, view mode, and keyboard handler for a workspace home hub. */
export type UseWorkspaceHomeHubResult<TTab extends string, TItem> = {
  activeTab: TTab;
  counts: Record<TTab, number>;
  isLoading: boolean;
  items: TItem[];
  onTabKeyDown: (
    event: WorkspaceHomeTabKeyEvent,
    onFocusTab?: (tab: TTab) => void
  ) => void;
  pinned: WorkspaceHomePinnedSection<TItem>;
  query: string;
  setActiveTab: (tab: TTab) => void;
  setQuery: (query: string) => void;
  setViewMode: (next: WorkspaceHomeViewMode) => void;
  viewMode: WorkspaceHomeViewMode;
};

const noopSubscribe = () => () => {};

/**
 * Persists a workspace home hub's `'grid' | 'list'` layout preference in
 * `localStorage` with same-tab and cross-tab sync and SSR-safe hydration.
 */
export const useWorkspaceHomeViewMode = (
  options: UseWorkspaceHomeViewModeOptions = {}
): UseWorkspaceHomeViewModeResult => {
  const defaultView = options.defaultView ?? 'grid';
  const { storageKey } = options;
  const [localView, setLocalView] =
    useState<WorkspaceHomeViewMode>(defaultView);

  const binding = useMemo(
    () =>
      storageKey
        ? createBrowserStorageBinding<WorkspaceHomeViewMode>(
            storageKey,
            defaultView,
            (raw) => parseWorkspaceHomeViewMode(raw, defaultView)
          )
        : null,
    [defaultView, storageKey]
  );

  const storedView = useSyncExternalStore(
    binding ? binding.subscribe : noopSubscribe,
    binding ? binding.getSnapshot : () => defaultView,
    () => defaultView
  );

  const setViewMode = useCallback(
    (next: WorkspaceHomeViewMode) => {
      if (binding) {
        binding.write(next);

        return;
      }

      setLocalView(next);
    },
    [binding]
  );

  return {
    setViewMode,
    viewMode: binding ? storedView : localView,
  };
};

/**
 * Headless React controller for a workspace home hub managing active tabs,
 * roving tablist keyboard navigation, optional query filtering, persisted
 * grid/list layout, per-tab counts, and a bounded pinned section.
 */
export const useWorkspaceHomeHub = <
  TTab extends string,
  TItem extends {
    breadcrumb?: string | null;
    preview?: string | null;
    title?: string | null;
  },
>({
  defaultTab,
  defaultViewMode = 'grid',
  itemsByTab,
  loadingByTab,
  pinnedItems = [],
  pinnedLimit = 4,
  query: controlledQuery,
  tabs,
  viewModeStorageKey,
}: UseWorkspaceHomeHubOptions<TTab, TItem>): UseWorkspaceHomeHubResult<
  TTab,
  TItem
> => {
  const [activeTab, setActiveTab] = useState<TTab>(defaultTab);
  const [internalQuery, setInternalQuery] = useState('');
  const { setViewMode, viewMode } = useWorkspaceHomeViewMode({
    defaultView: defaultViewMode,
    storageKey: viewModeStorageKey,
  });

  const query = controlledQuery ?? internalQuery;

  const counts = useMemo(() => {
    const result = {} as Record<TTab, number>;

    for (const tab of tabs) {
      result[tab] = itemsByTab[tab]?.length ?? 0;
    }

    return result;
  }, [itemsByTab, tabs]);

  const items = useMemo(
    () => filterWorkspaceHomeItems(itemsByTab[activeTab] ?? [], query),
    [activeTab, itemsByTab, query]
  );

  const pinned = useMemo<WorkspaceHomePinnedSection<TItem>>(
    () => ({
      hasMore: pinnedItems.length > pinnedLimit,
      items: pinnedItems.slice(0, pinnedLimit),
      total: pinnedItems.length,
    }),
    [pinnedItems, pinnedLimit]
  );

  const onTabKeyDown = useCallback(
    (event: WorkspaceHomeTabKeyEvent, onFocusTab?: (tab: TTab) => void) => {
      const next = resolveWorkspaceHomeTabKeyAction(tabs, activeTab, event.key);

      if (!next) return;

      // native-override: prevent browser scrolling while moving roving focus across home tabs
      event.preventDefault();
      setActiveTab(next);
      onFocusTab?.(next);
    },
    [activeTab, tabs]
  );

  return {
    activeTab,
    counts,
    isLoading: Boolean(loadingByTab?.[activeTab]),
    items,
    onTabKeyDown,
    pinned,
    query,
    setActiveTab,
    setQuery: setInternalQuery,
    setViewMode,
    viewMode,
  };
};
