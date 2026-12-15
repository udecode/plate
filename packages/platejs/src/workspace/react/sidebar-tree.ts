import type React from 'react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  computeWorkspaceListDropSlot,
  computeWorkspaceTreeDropTarget,
  ensureWorkspaceTreeExpandedIds,
  navigateWorkspaceTreeDom,
  parseWorkspaceSidebarIds,
  parseWorkspaceSidebarPrefs,
  projectWorkspaceTreeRows,
  removeWorkspaceTreeExpandedIds,
  reorderWorkspaceSidebarId,
  resolveCollapsedWorkspaceList,
  resolveWorkspaceTreeDrop,
  resolveWorkspaceTreeFlatKeyAction,
  resolveWorkspaceTreeRovingFocusId,
  syncWorkspaceTreeRovingTabIndex,
  toggleWorkspaceTreeExpandedId,
  toggleWorkspaceTreeNodeExpansion,
  type CollapsedWorkspaceListResult,
  type WorkspaceSidebarPrefs,
  type WorkspaceTreeDragCodec,
  type WorkspaceTreeDragPayload,
  type WorkspaceTreeDropResolution,
  type WorkspaceTreeFlatKeyAction,
  type WorkspaceTreeFlatRow,
  type WorkspaceTreeRowGeometry,
} from '../sidebar-tree';
import { createBrowserStorageBinding } from './storage-sync';

/** Container ref, row lookup, and settle timeout for scrolling the active sidebar row into view. */
export type UseWorkspaceActiveRowRevealOptions = {
  activeId: string | undefined;
  containerRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  findActiveRow: (
    container: HTMLElement,
    activeId: string
  ) => HTMLElement | null;
  revealKey?: unknown;
  settleMs?: number;
};

/**
 * Watches a scrollable sidebar tree container and scrolls the active row into
 * view once rendered, stopping on user scroll/pointer input or after `settleMs`.
 */
export const useWorkspaceActiveRowReveal = ({
  activeId,
  containerRef,
  enabled = true,
  findActiveRow,
  revealKey,
  settleMs = 2500,
}: UseWorkspaceActiveRowRevealOptions): void => {
  const findRowRef = useRef(findActiveRow);

  useEffect(() => {
    findRowRef.current = findActiveRow;
  }, [findActiveRow]);

  useEffect(() => {
    const container = containerRef.current;

    if (!enabled || !activeId || !container) return undefined;

    const scrollIfOutOfView = (row: HTMLElement) => {
      const containerRect = container.getBoundingClientRect();

      if (containerRect.height === 0) return;

      const rowRect = row.getBoundingClientRect();

      if (
        rowRect.top < containerRect.top ||
        rowRect.bottom > containerRect.bottom
      ) {
        row.scrollIntoView({ block: 'nearest' });
      }
    };

    let frame = 0;
    let settled = false;

    const scheduleReveal = () => {
      if (settled || frame) return;

      frame = requestAnimationFrame(() => {
        frame = 0;
        const row = findRowRef.current(container, activeId);

        if (row) scrollIfOutOfView(row);
      });
    };

    const stop = () => {
      settled = true;
      observer.disconnect();
      clearTimeout(settleTimer);

      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }

      container.removeEventListener('wheel', stop);
      container.removeEventListener('pointerdown', stop);
      container.removeEventListener('touchstart', stop);
    };

    const observer = new MutationObserver(scheduleReveal);

    observer.observe(container, { childList: true, subtree: true });
    container.addEventListener('wheel', stop, { passive: true });
    container.addEventListener('pointerdown', stop, { passive: true });
    container.addEventListener('touchstart', stop, { passive: true });

    const settleTimer = window.setTimeout(stop, settleMs);

    scheduleReveal();

    return stop;
  }, [activeId, containerRef, enabled, revealKey, settleMs]);
};

/** Current title, permission flag, and commit callback configuring a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameOptions = {
  currentValue: string;
  enabled?: boolean;
  onCommit: (nextValue: string) => void;
};

/** Open state, draft text, focus-handoff token, and commit/cancel actions for a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameResult = {
  cancelRename: () => void;
  commitRename: (nextValue?: string) => void;
  consumePendingFocus: () => boolean;
  draft: string;
  handleOpenChange: (
    nextOpen: boolean,
    options?: { cancelled?: boolean }
  ) => void;
  open: boolean;
  openRename: () => void;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
};

/**
 * Headless state machine for sidebar inline-rename popovers, coordinating
 * menu-to-popover focus handoff, Escape cancellation, and blur/Enter commit.
 */
export const useWorkspaceInlineRename = ({
  currentValue,
  enabled = true,
  onCommit,
}: UseWorkspaceInlineRenameOptions): UseWorkspaceInlineRenameResult => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const pendingFocusRef = useRef(false);
  const cancelledRef = useRef(false);

  const openRename = useCallback(() => {
    if (!enabled) return;

    cancelledRef.current = false;
    pendingFocusRef.current = true;
    setDraft(currentValue);
    setOpen(true);
  }, [currentValue, enabled]);

  const commitRename = useCallback(
    (nextValue?: string) => {
      const value = nextValue ?? draft;

      if (!enabled || value === currentValue) return;

      onCommit(value);
    },
    [currentValue, draft, enabled, onCommit]
  );

  const cancelRename = useCallback(() => {
    cancelledRef.current = true;
    setOpen(false);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean, options?: { cancelled?: boolean }) => {
      if (options?.cancelled) {
        cancelledRef.current = true;
      }

      if (!nextOpen && !cancelledRef.current) {
        commitRename(draft);
      }

      cancelledRef.current = false;
      setOpen(nextOpen);
    },
    [commitRename, draft]
  );

  const consumePendingFocus = useCallback(() => {
    if (!pendingFocusRef.current) return false;

    pendingFocusRef.current = false;

    return true;
  }, []);

  return {
    cancelRename,
    commitRename,
    consumePendingFocus,
    draft,
    handleOpenChange,
    open,
    openRename,
    setDraft,
  };
};

/** Data-attribute names queried and toggled in the DOM to position tree drop lines and nest rings. */
export type WorkspaceTreeDndAttributes = {
  block: string;
  line: string;
  list: string;
  nest: string;
  row: string;
};

/** Default `data-*` attribute contract used by `useWorkspaceTreeDnd` when no custom attribute map is passed. */
export const DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES: Readonly<WorkspaceTreeDndAttributes> =
  Object.freeze({
    block: 'data-doc-block',
    line: 'data-doc-line',
    list: 'data-doc-list',
    nest: 'data-drop-nest',
    row: 'data-doc-row',
  });

/** Tree ancestry, sibling IDs, DOM refs, drag codec, and drop handler configuring direct-DOM tree DnD. */
export type UseWorkspaceTreeDndOptions = {
  ancestorIds: readonly string[];
  attributes?: WorkspaceTreeDndAttributes;
  canNest?: (index: number) => boolean;
  codec: WorkspaceTreeDragCodec;
  enabled?: boolean;
  lineRef: React.RefObject<HTMLElement | null>;
  listRef: React.RefObject<HTMLElement | null>;
  onDropAction: (
    payload: WorkspaceTreeDragPayload,
    resolution: WorkspaceTreeDropResolution
  ) => void;
  siblingIds: readonly string[];
};

/** Drag event props for the tree list container plus an imperative reset helper for drop indicators. */
export type UseWorkspaceTreeDndResult = {
  clearIndicators: () => void;
  listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  >;
};

/**
 * Direct-DOM dragover/drop controller for nested workspace sidebar trees.
 * Updates drop lines and nest rings without per-frame React rerenders.
 */
export const useWorkspaceTreeDnd = ({
  ancestorIds,
  attributes = DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES,
  canNest,
  codec,
  enabled = true,
  lineRef,
  listRef,
  onDropAction,
  siblingIds,
}: UseWorkspaceTreeDndOptions): UseWorkspaceTreeDndResult => {
  const clearIndicators = useCallback(() => {
    if (typeof document === 'undefined') return;

    for (const line of document.querySelectorAll<HTMLElement>(
      `[${attributes.line}]`
    )) {
      line.style.display = 'none';
    }
    for (const row of document.querySelectorAll(`[${attributes.nest}]`)) {
      row.removeAttribute(attributes.nest);
    }
  }, [attributes.line, attributes.nest]);

  const getBlocks = useCallback(
    () =>
      Array.from(
        listRef.current?.querySelectorAll<HTMLElement>(
          `:scope > [${attributes.block}]`
        ) ?? []
      ),
    [attributes.block, listRef]
  );

  const readGeometries = useCallback((): WorkspaceTreeRowGeometry[] => {
    const blocks = getBlocks();
    const geometries: WorkspaceTreeRowGeometry[] = [];

    for (const block of blocks) {
      const row = block
        .querySelector(`:scope > [${attributes.row}]`)
        ?.getBoundingClientRect();

      if (!row) continue;

      const children = block.querySelector(`:scope > [${attributes.list}]`);

      geometries.push({
        blockBottom: block.getBoundingClientRect().bottom,
        childrenTop: children ? children.getBoundingClientRect().top : null,
        rowBottom: row.bottom,
        rowTop: row.top,
      });
    }

    return geometries;
  }, [attributes.list, attributes.row, getBlocks]);

  const showLine = useCallback(
    (slot: number) => {
      const line = lineRef.current;

      if (!line) return;

      const blocks = getBlocks();
      const bottomOf = (block: HTMLElement) =>
        block.offsetTop + block.offsetHeight;
      const prev = blocks[slot - 1];
      const next = blocks[slot];
      let y = 0;

      if (prev && next) y = (bottomOf(prev) + next.offsetTop) / 2;
      else if (prev) y = bottomOf(prev);
      else if (next) y = next.offsetTop;

      line.style.transform = `translateY(${y - 1}px)`;
      line.style.display = 'block';
    },
    [getBlocks, lineRef]
  );

  const showNest = useCallback(
    (index: number) => {
      const block = getBlocks()[index];

      block
        ?.querySelector(`:scope > [${attributes.row}]`)
        ?.setAttribute(attributes.nest, '');
    },
    [attributes.nest, attributes.row, getBlocks]
  );

  if (!enabled) {
    return {
      clearIndicators,
      listDragProps: {},
    };
  }

  const listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  > = {
    onDragLeave: (event) => {
      const next = event.relatedTarget;

      if (!(next instanceof Element && next.closest(`[${attributes.list}]`))) {
        clearIndicators();
      }
    },
    onDragOver: (event) => {
      const draggedId = codec.isTree(event.dataTransfer)
        ? codec.readId(event.dataTransfer)
        : undefined;

      if (
        !draggedId ||
        ancestorIds.some((id) => id.toLowerCase() === draggedId.toLowerCase())
      ) {
        return;
      }

      event.stopPropagation();
      clearIndicators();

      const target = computeWorkspaceTreeDropTarget(
        readGeometries(),
        event.clientY
      );
      const resolution = resolveWorkspaceTreeDrop({
        ancestorIds,
        canNest,
        draggedId,
        siblingIds,
        target,
      });

      if (!resolution) return;

      // native-override: HTML5 dragover requires preventDefault to permit tree drop
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';

      if (target.kind === 'nest') {
        showNest(target.index);
      } else {
        showLine(target.slot);
      }
    },
    onDrop: (event) => {
      const payload = codec.isTree(event.dataTransfer)
        ? codec.parse(event.dataTransfer)
        : null;

      if (!payload) return;

      event.stopPropagation();
      // native-override: claim the HTML5 drop for sidebar tree reparenting and reordering
      event.preventDefault();
      clearIndicators();

      const target = computeWorkspaceTreeDropTarget(
        readGeometries(),
        event.clientY
      );
      const resolution = resolveWorkspaceTreeDrop({
        ancestorIds,
        canNest,
        draggedId: payload.id,
        siblingIds,
        target,
      });

      if (!resolution) return;

      onDropAction(payload, resolution);
    },
  };

  return {
    clearIndicators,
    listDragProps,
  };
};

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

/** Fold limit and active-item tracking configuring `useWorkspaceCollapsibleList`. */
export type UseWorkspaceCollapsibleListOptions = {
  activeAncestorIds?: readonly string[];
  activeId?: string | null;
  defaultExpanded?: boolean;
  limit: number;
};

/** Reactive fold state and visible slice returned by `useWorkspaceCollapsibleList`. */
export type UseWorkspaceCollapsibleListResult<T> =
  CollapsedWorkspaceListResult<T> & {
    expanded: boolean;
    setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
    toggleExpanded: () => void;
  };

/**
 * Manages show-more/show-less fold state for a sidebar list while automatically
 * bypassing the fold when the active item or its root ancestor sits past `limit`.
 */
export const useWorkspaceCollapsibleList = <T extends { id: string }>(
  items: readonly T[],
  {
    activeAncestorIds,
    activeId,
    defaultExpanded = false,
    limit,
  }: UseWorkspaceCollapsibleListOptions
): UseWorkspaceCollapsibleListResult<T> => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const resolved = resolveCollapsedWorkspaceList(items, {
    activeAncestorIds,
    activeId,
    expanded,
    limit,
  });

  return {
    ...resolved,
    expanded,
    setExpanded,
    toggleExpanded,
  };
};

/** Tree data source, expansion callbacks, and keyboard/focus handlers configuring `useWorkspaceSidebarTree`. */
export type UseWorkspaceSidebarTreeOptions<T extends { id: string }> = {
  activeAncestorIds?: readonly string[];
  activeId?: string | null;
  canExpand?: (item: T) => boolean;
  expandedIds: readonly string[];
  fetchChildren?: (
    id: string
  ) => Promise<ReadonlyArray<{ canExpand?: boolean; id: string }>>;
  getChildren: (id: string) => readonly T[] | undefined;
  onContextMenu?: (row: WorkspaceTreeFlatRow<T>) => void;
  onEnsureExpanded: (ids: readonly string[]) => void;
  onFocusRow?: (id: string) => void;
  onRemoveExpanded: (ids: readonly string[]) => void;
  onToggleSingle: (id: string) => void;
  rootCollapseLimit?: number;
  roots: readonly T[];
  showAllRoot?: boolean;
  subtreeExpandLimit?: number;
};

/** Projected flat rows, roving focus helpers, and keyboard/expansion handlers returned by `useWorkspaceSidebarTree`. */
export type UseWorkspaceSidebarTreeResult<T extends { id: string }> = {
  activeBeyondLimit: boolean;
  canCollapseRoot: boolean;
  focusedId: string | null;
  getRowTabIndex: (id: string) => 0 | -1;
  handleRowKeyDown: (
    row: WorkspaceTreeFlatRow<T>,
    event: {
      ctrlKey?: boolean;
      key: string;
      metaKey?: boolean;
      preventDefault: () => void;
      shiftKey?: boolean;
    }
  ) => WorkspaceTreeFlatKeyAction;
  hiddenRootCount: number;
  rows: ReadonlyArray<WorkspaceTreeFlatRow<T>>;
  setFocusedId: React.Dispatch<React.SetStateAction<string | null>>;
  toggleNodeExpansion: (
    id: string,
    options?: { expanded?: boolean; recursive?: boolean }
  ) => Promise<void>;
};

/**
 * Headless flat-list workspace sidebar tree controller (modeled on Headless Tree
 * and VS Code `AsyncDataTree`): projects hierarchical data into a flat row list,
 * auto-expands active ancestors, tracks roving keyboard focus, and coordinates
 * single and recursive subtree expansion.
 */
export const useWorkspaceSidebarTree = <T extends { id: string }>({
  activeAncestorIds,
  activeId,
  canExpand,
  expandedIds,
  fetchChildren,
  getChildren,
  onContextMenu,
  onEnsureExpanded,
  onFocusRow,
  onRemoveExpanded,
  onToggleSingle,
  rootCollapseLimit,
  roots,
  showAllRoot = true,
  subtreeExpandLimit,
}: UseWorkspaceSidebarTreeOptions<T>): UseWorkspaceSidebarTreeResult<T> => {
  const [rawFocusedId, setFocusedId] = useState<string | null>(
    activeId ?? null
  );

  const activeAncestorKey = activeAncestorIds?.join('\0') ?? '';

  useEffect(() => {
    if (!activeAncestorKey) return;

    onEnsureExpanded(activeAncestorKey.split('\0'));
  }, [activeAncestorKey, onEnsureExpanded]);

  const projection = useMemo(
    () =>
      projectWorkspaceTreeRows({
        activeAncestorIds,
        activeId,
        canExpand,
        expandedIds,
        getChildren,
        rootCollapseLimit,
        roots,
        showAllRoot,
      }),
    [
      activeAncestorIds,
      activeId,
      canExpand,
      expandedIds,
      getChildren,
      rootCollapseLimit,
      roots,
      showAllRoot,
    ]
  );

  const focusedId = resolveWorkspaceTreeRovingFocusId(
    projection.rows,
    rawFocusedId,
    activeId
  );

  const getRowTabIndex = useCallback(
    (id: string): 0 | -1 => (focusedId === id ? 0 : -1),
    [focusedId]
  );

  const toggleNodeExpansion = useCallback(
    (id: string, options?: { expanded?: boolean; recursive?: boolean }) => {
      const expanded = options?.expanded ?? expandedIds.includes(id);

      return toggleWorkspaceTreeNodeExpansion({
        expanded,
        fetchChildren,
        getLoadedChildIds: (nodeId) =>
          getChildren(nodeId)?.map((child) => child.id),
        id,
        limit: subtreeExpandLimit,
        onEnsureExpanded,
        onRemoveExpanded,
        onToggleSingle,
        recursive: options?.recursive,
      });
    },
    [
      expandedIds,
      fetchChildren,
      getChildren,
      onEnsureExpanded,
      onRemoveExpanded,
      onToggleSingle,
      subtreeExpandLimit,
    ]
  );

  const handleRowKeyDown = useCallback(
    (
      row: WorkspaceTreeFlatRow<T>,
      event: {
        ctrlKey?: boolean;
        key: string;
        metaKey?: boolean;
        preventDefault: () => void;
        shiftKey?: boolean;
      }
    ): WorkspaceTreeFlatKeyAction => {
      const action = resolveWorkspaceTreeFlatKeyAction(
        projection.rows,
        row.id,
        event
      );

      if (!action) return null;

      if (action.kind === 'focus') {
        // native-override: move flat-list roving focus without scrolling the viewport
        event.preventDefault();
        setFocusedId(action.id);
        onFocusRow?.(action.id);

        return action;
      }

      if (action.kind === 'expand' || action.kind === 'collapse') {
        // native-override: expand or collapse the focused row without horizontal scrolling
        event.preventDefault();
        void toggleNodeExpansion(row.id, { expanded: row.expanded });

        return action;
      }

      if (!onContextMenu) return null;

      // native-override: open the tree row context menu instead of the browser menu
      event.preventDefault();
      onContextMenu(row);

      return action;
    },
    [onContextMenu, onFocusRow, projection.rows, toggleNodeExpansion]
  );

  return {
    ...projection,
    focusedId,
    getRowTabIndex,
    handleRowKeyDown,
    setFocusedId,
    toggleNodeExpansion,
  };
};

/** Interaction, keyboard, roving-focus, and rename options configuring `useWorkspaceSidebarRow`. */
export type UseWorkspaceSidebarRowOptions = {
  active?: boolean;
  canExpand?: boolean;
  expanded?: boolean;
  href?: string;
  id?: string;
  interactive?: boolean;
  level?: number;
  onActivate?: () => void;
  onContextMenu?: () => void;
  onExpand?: (options?: { recursive?: boolean }) => void;
  onKeyDownExtra?: (event: React.KeyboardEvent<HTMLElement>) => boolean;
  onOpenInNewTab?: () => void;
  onPrefetch?: () => void;
  onRenameCommit?: (nextValue: string) => void;
  posInSet?: number;
  renameEnabled?: boolean;
  renameValue?: string;
  rovingTabIndex?: boolean;
  setSize?: number;
  tabIndex?: number;
};

/** Ready-to-spread DOM event/ARIA props and inline-rename state returned by `useWorkspaceSidebarRow`. */
export type UseWorkspaceSidebarRowResult = {
  expandButtonClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  handleMenuFinalFocus: () => null | undefined;
  handleRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  linkProps: {
    'aria-current'?: 'page';
    'data-sidebar-item': '';
    'data-sidebar-level': number;
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  };
  rename: UseWorkspaceInlineRenameResult;
  rowProps: React.HTMLAttributes<HTMLDivElement> & {
    'aria-level'?: number;
    'aria-posinset'?: number;
    'aria-setsize'?: number;
    'data-sidebar-item'?: '';
    'data-sidebar-level'?: number;
  };
};

/**
 * Headless row interaction controller for workspace sidebar items: coordinates
 * WAI-ARIA tree keyboard traversal, optional roving `tabIndex`, `Cmd/Ctrl+Click`
 * and middle-click new-tab opens, `Alt+Click` recursive expand triggers, prefetch,
 * and inline-rename focus handoff.
 */
export const useWorkspaceSidebarRow = ({
  active,
  canExpand = false,
  expanded = false,
  href,
  id,
  interactive = Boolean(id || href),
  level = 0,
  onActivate,
  onContextMenu,
  onExpand,
  onKeyDownExtra,
  onOpenInNewTab,
  onPrefetch,
  onRenameCommit,
  posInSet,
  renameEnabled = Boolean(id && onRenameCommit),
  renameValue = '',
  rovingTabIndex = false,
  setSize,
  tabIndex,
}: UseWorkspaceSidebarRowOptions): UseWorkspaceSidebarRowResult => {
  const rename = useWorkspaceInlineRename({
    currentValue: renameValue,
    enabled: renameEnabled,
    onCommit: (nextValue) => {
      onRenameCommit?.(nextValue);
    },
  });

  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (onOpenInNewTab && (event.metaKey || event.ctrlKey)) {
      // native-override: open the workspace item in a new tab on modifier-click
      event.preventDefault();
      onOpenInNewTab();

      return;
    }

    onActivate?.();
  };

  const handleRowAuxClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (onOpenInNewTab && event.button === 1) {
      // native-override: open the workspace item in a new tab on middle-click
      event.preventDefault();
      onOpenInNewTab();
    }
  };

  const handleRowFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    if (rovingTabIndex && id) {
      syncWorkspaceTreeRovingTabIndex(event.currentTarget);
    }

    onPrefetch?.();
  };

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;

    if (
      navigateWorkspaceTreeDom(event.currentTarget, event, {
        canExpand,
        expanded,
        onCollapse: onExpand ? () => onExpand() : undefined,
        onContextMenu,
        onExpand: onExpand ? () => onExpand() : undefined,
        rovingTabIndex: rovingTabIndex && Boolean(id),
      })
    ) {
      return;
    }

    if (
      onOpenInNewTab &&
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey
    ) {
      // native-override: open the focused workspace item in a new tab
      event.preventDefault();
      onOpenInNewTab();

      return;
    }

    if (!href && (event.key === 'Enter' || event.key === ' ')) {
      // native-override: activate non-link sidebar row via Enter or Space
      event.preventDefault();
      onActivate?.();

      return;
    }

    if (href && event.key === ' ') {
      // native-override: activate sidebar anchor link with Space like a tree item
      event.preventDefault();
      event.currentTarget.click();

      return;
    }

    onKeyDownExtra?.(event);
  };

  const expandButtonClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onExpand?.({ recursive: event.altKey });
  };

  const handleMenuFinalFocus = () =>
    rename.consumePendingFocus() ? null : undefined;

  const isTreeItem = Boolean(id && !href && interactive);

  const rowProps: UseWorkspaceSidebarRowResult['rowProps'] =
    !href && interactive
      ? {
          'aria-current': active ? 'page' : undefined,
          'aria-expanded': canExpand ? Boolean(expanded) : undefined,
          'aria-level': isTreeItem ? level + 1 : undefined,
          'aria-posinset': isTreeItem ? posInSet : undefined,
          'aria-setsize': isTreeItem ? setSize : undefined,
          'data-sidebar-item': '',
          'data-sidebar-level': level,
          onAuxClick: handleRowAuxClick,
          onClick: handleRowClick,
          onFocus: handleRowFocus,
          onKeyDown: handleRowKeyDown,
          onPointerDown: onPrefetch,
          onPointerEnter: onPrefetch,
          role: id ? 'treeitem' : 'button',
          tabIndex: tabIndex ?? 0,
        }
      : {
          onClick: onActivate ? handleRowClick : undefined,
          onFocus: onPrefetch,
          onPointerDown: onPrefetch,
          onPointerEnter: onPrefetch,
        };

  return {
    expandButtonClick,
    handleMenuFinalFocus,
    handleRowKeyDown,
    linkProps: {
      'aria-current': active ? 'page' : undefined,
      'data-sidebar-item': '',
      'data-sidebar-level': level,
      onKeyDown: handleRowKeyDown,
    },
    rename,
    rowProps,
  };
};

/** Options configuring flat-list drag reordering (such as sidebar Favorites). */
export type UseWorkspaceSortableListDndOptions<T extends { id: string }> = {
  items: readonly T[];
  mimeType: string;
  onReorder: (
    draggedId: string,
    targetId: string,
    position: 'after' | 'before'
  ) => void;
  rowAttribute?: string;
};

/** Reactive drag state, container handlers, and row drag props returned by `useWorkspaceSortableListDnd`. */
export type UseWorkspaceSortableListDndResult = {
  draggedId: string | null;
  dropSlot: number | null;
  endDrag: () => void;
  getRowDragProps: (
    id: string,
    onDragStart?: (event: React.DragEvent<HTMLElement>) => void
  ) => Pick<
    React.HTMLAttributes<HTMLElement>,
    'draggable' | 'onDragEnd' | 'onDragStart'
  > &
    Record<string, unknown>;
  listDragProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onDragLeave' | 'onDragOver' | 'onDrop'
  >;
  listRef: React.RefObject<HTMLDivElement | null>;
};

/**
 * Headless HTML5 drag-and-drop reorder controller for flat sidebar sections
 * (such as Favorites). Isolates list-reorder MIME types from tree reparenting
 * so dragging a favorite never triggers a parent move.
 */
export const useWorkspaceSortableListDnd = <T extends { id: string }>({
  items,
  mimeType,
  onReorder,
  rowAttribute = 'data-sortable-row',
}: UseWorkspaceSortableListDndOptions<T>): UseWorkspaceSortableListDndResult => {
  const normalizedMime = mimeType.toLowerCase();
  const idPrefix = `${normalizedMime}-id-`;
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dimFrameRef = useRef(0);

  useEffect(
    () => () => {
      cancelAnimationFrame(dimFrameRef.current);
    },
    []
  );

  const endDrag = useCallback(() => {
    cancelAnimationFrame(dimFrameRef.current);
    setDraggedId(null);
    setDropSlot(null);
  }, []);

  const readDraggedId = (dataTransfer: DataTransfer) =>
    Array.from(dataTransfer.types)
      .find((type) => type.startsWith(idPrefix))
      ?.slice(idPrefix.length);

  const computeSlot = (event: React.DragEvent) => {
    const dragged = readDraggedId(event.dataTransfer);

    if (!dragged) return null;

    const midpoints = Array.from(
      listRef.current?.querySelectorAll(`[${rowAttribute}]`) ?? []
    ).map((row) => {
      const rect = row.getBoundingClientRect();

      return rect.top + rect.height / 2;
    });
    const from = items.findIndex((item) => item.id.toLowerCase() === dragged);

    return computeWorkspaceListDropSlot(midpoints, event.clientY, from);
  };

  const listDragProps: UseWorkspaceSortableListDndResult['listDragProps'] = {
    onDragLeave: (event) => {
      const next = event.relatedTarget;

      if (!(next instanceof Node && event.currentTarget.contains(next))) {
        setDropSlot(null);
      }
    },
    onDragOver: (event) => {
      const slot = computeSlot(event);

      setDropSlot(slot);

      if (slot === null) return;

      // native-override: HTML5 dragover requires preventDefault to permit list reorder drop
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    },
    onDrop: (event) => {
      const id = event.dataTransfer.getData(normalizedMime);
      const slot = computeSlot(event);

      endDrag();

      if (!id || slot === null) return;

      // native-override: claim the HTML5 drop for flat sidebar list reordering
      event.preventDefault();

      const before = items[slot];
      const last = items.at(-1);

      if (before) {
        onReorder(id, before.id, 'before');
      } else if (last) {
        onReorder(id, last.id, 'after');
      }
    },
  };

  const getRowDragProps: UseWorkspaceSortableListDndResult['getRowDragProps'] =
    (id, onDragStart) => ({
      [rowAttribute]: '',
      draggable: true,
      onDragEnd: endDrag,
      onDragStart: (event) => {
        onDragStart?.(event);
        event.dataTransfer.setData(normalizedMime, id);
        event.dataTransfer.setData(`${idPrefix}${id.toLowerCase()}`, id);
        dimFrameRef.current = requestAnimationFrame(() => setDraggedId(id));
      },
    });

  return {
    draggedId,
    dropSlot,
    endDrag,
    getRowDragProps,
    listDragProps,
    listRef,
  };
};
