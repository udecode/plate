import { resolveCollapsedWorkspaceList } from './sidebar-sections';

export * from './sidebar-sections';
export * from './sidebar-tree-navigation';

/** One flattened visible row projected from a hierarchical workspace sidebar tree. */
export type WorkspaceTreeFlatRow<T extends { id: string }> = {
  ancestorIds: readonly string[];
  canExpand: boolean;
  expanded: boolean;
  id: string;
  index: number;
  isActive: boolean;
  item: T;
  level: number;
  parentId: string | undefined;
  posInSet: number;
  setSize: number;
};

/** Inputs for projecting a hierarchical workspace tree into a flat renderable row list. */
export type ProjectWorkspaceTreeRowsOptions<T extends { id: string }> = {
  activeAncestorIds?: readonly string[];
  activeId?: string | null;
  canExpand?: (item: T) => boolean;
  expandedIds: readonly string[];
  getChildren: (id: string) => readonly T[] | undefined;
  rootCollapseLimit?: number;
  roots: readonly T[];
  showAllRoot?: boolean;
};

/** Projected flat row list plus root fold/truncation metadata for a workspace sidebar tree. */
export type WorkspaceTreeProjection<T extends { id: string }> = {
  activeBeyondLimit: boolean;
  canCollapseRoot: boolean;
  hiddenRootCount: number;
  rows: ReadonlyArray<WorkspaceTreeFlatRow<T>>;
};

/** Inputs for toggling a single tree node or recursively expanding/collapsing its subtree. */
export type ToggleWorkspaceTreeNodeExpansionOptions = {
  expanded: boolean;
  fetchChildren?: (
    id: string
  ) => Promise<ReadonlyArray<{ canExpand?: boolean; id: string }>>;
  getLoadedChildIds?: (id: string) => readonly string[] | undefined;
  id: string;
  limit?: number;
  onEnsureExpanded: (ids: readonly string[]) => void;
  onRemoveExpanded: (ids: readonly string[]) => void;
  onToggleSingle: (id: string) => void;
  recursive?: boolean;
};

/** Async child-fetching options and traversal cap for recursively expanding a sidebar subtree. */
export type ExpandWorkspaceTreeSubtreeOptions = {
  fetchChildren: (
    id: string
  ) => Promise<ReadonlyArray<{ canExpand?: boolean; id: string }>>;
  limit?: number;
  onExpand?: (ids: readonly string[]) => void;
  rootId: string;
};

const DEFAULT_SUBTREE_EXPAND_LIMIT = 200;

/** Toggles a node ID in the expanded sidebar tree list. */
export const toggleWorkspaceTreeExpandedId = (
  expandedIds: readonly string[],
  id: string
): string[] =>
  expandedIds.includes(id)
    ? expandedIds.filter((entry) => entry !== id)
    : [...expandedIds, id];

/**
 * Adds missing non-empty node IDs to the expanded list, returning `null` when
 * every requested ID is already present.
 */
export const ensureWorkspaceTreeExpandedIds = (
  expandedIds: readonly string[],
  ids: readonly string[]
): string[] | null => {
  const seen = new Set(expandedIds);
  const additions: string[] = [];

  for (const id of ids) {
    if (id && !seen.has(id)) {
      seen.add(id);
      additions.push(id);
    }
  }

  return additions.length > 0 ? [...expandedIds, ...additions] : null;
};

/**
 * Removes node IDs from the expanded list, returning `null` when none of them
 * were expanded.
 */
export const removeWorkspaceTreeExpandedIds = (
  expandedIds: readonly string[],
  ids: readonly string[]
): string[] | null => {
  const removed = new Set(ids);
  const next = expandedIds.filter((id) => !removed.has(id));

  return next.length === expandedIds.length ? null : next;
};

/** Collects `rootId` and every loaded descendant ID via breadth-first traversal. */
export const collectLoadedWorkspaceTreeSubtreeIds = (
  rootId: string,
  getChildIds: (id: string) => readonly string[] | undefined
): string[] => {
  const ids = [rootId];
  const visited = new Set(ids);

  for (const id of ids) {
    const children = getChildIds(id);

    if (!children) continue;

    for (const childId of children) {
      if (!visited.has(childId)) {
        visited.add(childId);
        ids.push(childId);
      }
    }
  }

  return ids;
};

/**
 * Expands `rootId` and every expandable descendant that has children, bounded
 * by `limit` to avoid unbounded fetches on huge workspaces.
 */
export const expandWorkspaceTreeSubtree = async ({
  fetchChildren,
  limit = DEFAULT_SUBTREE_EXPAND_LIMIT,
  onExpand,
  rootId,
}: ExpandWorkspaceTreeSubtreeOptions): Promise<string[]> => {
  onExpand?.([rootId]);

  const visited = new Set([rootId]);
  const parentIds: string[] = [];
  let level = [rootId];

  while (level.length > 0) {
    const lists = await Promise.all(
      level.map((id) =>
        fetchChildren(id).then(
          (children) => children,
          () => [] as ReadonlyArray<{ canExpand?: boolean; id: string }>
        )
      )
    );
    const next: string[] = [];

    for (const [index, children] of lists.entries()) {
      if (children.length > 0) {
        parentIds.push(level[index]);
      }

      for (const child of children) {
        if (
          visited.size < limit &&
          !visited.has(child.id) &&
          child.canExpand !== false
        ) {
          visited.add(child.id);
          next.push(child.id);
        }
      }
    }

    level = next;
  }

  if (parentIds.length > 0) {
    onExpand?.(parentIds);
  }

  return parentIds;
};

/**
 * Projects a hierarchical workspace tree into a flat pre-order row list with
 * WAI-ARIA depth/set metadata, root fold/truncation, and cycle protection.
 */
export const projectWorkspaceTreeRows = <T extends { id: string }>({
  activeAncestorIds,
  activeId,
  canExpand,
  expandedIds,
  getChildren,
  rootCollapseLimit,
  roots,
  showAllRoot = true,
}: ProjectWorkspaceTreeRowsOptions<T>): WorkspaceTreeProjection<T> => {
  const rootSlice = resolveCollapsedWorkspaceList(roots, {
    activeAncestorIds,
    activeId,
    expanded: showAllRoot,
    limit: rootCollapseLimit ?? roots.length,
  });

  const expandedSet = new Set(expandedIds);
  const rows: Array<WorkspaceTreeFlatRow<T>> = [];

  const visit = (
    items: readonly T[],
    level: number,
    parentId: string | undefined,
    ancestorIds: readonly string[],
    branchPath: Set<string>
  ) => {
    const setSize = items.length;

    for (const [siblingIndex, item] of items.entries()) {
      if (branchPath.has(item.id)) continue;

      const expandable = canExpand ? canExpand(item) : true;
      const expanded = expandable && expandedSet.has(item.id);

      rows.push({
        ancestorIds,
        canExpand: expandable,
        expanded,
        id: item.id,
        index: rows.length,
        isActive:
          activeId !== undefined && activeId !== null && item.id === activeId,
        item,
        level,
        parentId,
        posInSet: siblingIndex + 1,
        setSize,
      });

      if (!expanded) continue;

      const children = getChildren(item.id);

      if (!children || children.length === 0) continue;

      branchPath.add(item.id);
      visit(
        children,
        level + 1,
        item.id,
        [...ancestorIds, item.id],
        branchPath
      );
      branchPath.delete(item.id);
    }
  };

  visit(rootSlice.visibleItems, 0, undefined, [], new Set());

  return {
    activeBeyondLimit: rootSlice.activeBeyondLimit,
    canCollapseRoot: rootSlice.canCollapse,
    hiddenRootCount: rootSlice.hiddenCount,
    rows,
  };
};

/**
 * Toggles a single tree node, or recursively collapses its loaded subtree or
 * BFS-expands its children when `recursive` is requested (for example `Alt+Click`).
 */
export const toggleWorkspaceTreeNodeExpansion = async ({
  expanded,
  fetchChildren,
  getLoadedChildIds,
  id,
  limit,
  onEnsureExpanded,
  onRemoveExpanded,
  onToggleSingle,
  recursive = false,
}: ToggleWorkspaceTreeNodeExpansionOptions): Promise<void> => {
  if (!recursive) {
    onToggleSingle(id);

    return;
  }

  if (expanded) {
    const ids = getLoadedChildIds
      ? collectLoadedWorkspaceTreeSubtreeIds(id, getLoadedChildIds)
      : [id];

    onRemoveExpanded(ids);

    return;
  }

  if (!fetchChildren) {
    onEnsureExpanded([id]);

    return;
  }

  await expandWorkspaceTreeSubtree({
    fetchChildren,
    limit,
    onExpand: onEnsureExpanded,
    rootId: id,
  });
};
