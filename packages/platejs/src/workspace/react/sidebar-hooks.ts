import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type CollapsedWorkspaceListResult,
  type WorkspaceTreeDomKeyEvent,
  type WorkspaceTreeFlatKeyAction,
  type WorkspaceTreeFlatRow,
  navigateWorkspaceTreeDom,
  projectWorkspaceTreeRows,
  resolveCollapsedWorkspaceList,
  resolveWorkspaceTreeFlatKeyAction,
  resolveWorkspaceTreeRovingFocusId,
  syncWorkspaceTreeRovingTabIndex,
  toggleWorkspaceTreeNodeExpansion,
} from '../app/sidebar-tree';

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
      event: WorkspaceTreeDomKeyEvent
    ): WorkspaceTreeFlatKeyAction => {
      const action = resolveWorkspaceTreeFlatKeyAction(
        projection.rows,
        row.id,
        event
      );

      if (!action || (action.kind === 'context-menu' && !onContextMenu)) {
        return null;
      }

      // native-override: the projected tree handles focus, expansion and row menus
      event.preventDefault();
      if (action.kind === 'focus') {
        setFocusedId(action.id);
        onFocusRow?.(action.id);
      } else if (action.kind === 'context-menu') {
        onContextMenu?.(row);
      } else {
        void toggleNodeExpansion(row.id, { expanded: row.expanded });
      }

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
