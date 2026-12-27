import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type CollapsedWorkspaceListResult,
  type WorkspaceTreeDomKeyEvent,
  type WorkspaceTreeFlatKeyAction,
  type WorkspaceTreeFlatRow,
  projectWorkspaceTreeRows,
  resolveCollapsedWorkspaceList,
  resolveWorkspaceTreeFlatKeyAction,
  resolveWorkspaceTreeRovingFocusId,
  toggleWorkspaceTreeNodeExpansion,
} from '../app/sidebar-tree';

export * from './sidebar-row-hooks';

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
