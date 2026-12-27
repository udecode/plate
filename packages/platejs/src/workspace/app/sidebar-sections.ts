import { isRecord } from '../values';

/** Persisted sidebar section collapse and visibility flags keyed by app-defined section IDs. */
export type WorkspaceSidebarPrefs<
  TSectionId extends string = string,
  TVisibleSectionId extends string = string,
> = {
  collapsed: Record<TSectionId, boolean>;
  visible: Record<TVisibleSectionId, boolean>;
};

/** Folding configuration and active-item tracking used to decide how many sidebar rows stay visible when collapsed. */
export type ResolveCollapsedWorkspaceListOptions = {
  activeAncestorIds?: readonly string[];
  activeId?: string | null;
  expanded: boolean;
  limit: number;
};

/** Visible slice and overflow counts returned when evaluating a foldable sidebar section. */
export type CollapsedWorkspaceListResult<T> = {
  activeBeyondLimit: boolean;
  canCollapse: boolean;
  hiddenCount: number;
  visibleItems: readonly T[];
};

/** Options for ordering and folding a sidebar Favorites section. */
export type ProjectWorkspaceSidebarFavoritesOptions = {
  activeId?: string | null;
  expanded: boolean;
  limit: number;
  savedOrder: readonly string[];
};

/** Ordered and folded Favorites section projection. */
export type WorkspaceSidebarFavoritesProjection<T> =
  CollapsedWorkspaceListResult<T> & {
    orderedItems: readonly T[];
  };

/** Options for deduplicating and folding a sidebar Recents section. */
export type ProjectWorkspaceSidebarRecentsOptions = {
  activeId?: string | null;
  expanded: boolean;
  limit: number;
  rootCollapsed?: boolean;
  rootCollapseLimit?: number;
  rootIds: readonly string[];
};

/** Deduplicated and folded Recents section projection. */
export type WorkspaceSidebarRecentsProjection<T> =
  CollapsedWorkspaceListResult<T> & {
    items: readonly T[];
  };

/** Filter scope narrowing a workspace Trash query to all pages, root pages, the current page, or a chosen parent. */
export type WorkspaceTrashScope<
  TParent extends { id: string } = { id: string },
> =
  | { kind: 'all' }
  | { kind: 'current' }
  | { kind: 'parent'; parent: TParent }
  | { kind: 'root' };

/** Raw search text, editor filter, and scope inputs used to construct a normalized workspace Trash query. */
export type BuildWorkspaceTrashQueryOptions<
  TParent extends { id: string } = { id: string },
> = {
  currentDocumentId?: string | null;
  editedByUserId?: string | null;
  query: string;
  scope: WorkspaceTrashScope<TParent>;
};

/** Normalized API filter parameters and active-filter flags for rendering and fetching a workspace Trash list. */
export type WorkspaceTrashQueryResult = {
  editedByUserId?: string;
  inDocumentId?: string;
  isFiltered: boolean;
  isScopeActive: boolean;
  parentFilter?: 'root';
  q?: string;
};

/**
 * Resolves fold/truncation state for a sidebar list while automatically
 * bypassing the fold when the active item or its root ancestor sits past `limit`.
 */
export const resolveCollapsedWorkspaceList = <T extends { id: string }>(
  items: readonly T[],
  {
    activeAncestorIds,
    activeId,
    expanded,
    limit,
  }: ResolveCollapsedWorkspaceListOptions
): CollapsedWorkspaceListResult<T> => {
  const canCollapse = items.length > limit;
  const activeRootId = activeAncestorIds?.[0];
  const activeBeyondLimit =
    canCollapse &&
    Boolean(
      (activeId || activeRootId) &&
      items
        .slice(limit)
        .some((item) => item.id === activeId || item.id === activeRootId)
    );
  const collapsed = canCollapse && !expanded && !activeBeyondLimit;

  return {
    activeBeyondLimit,
    canCollapse,
    hiddenCount: canCollapse ? items.length - limit : 0,
    visibleItems: collapsed ? items.slice(0, limit) : items,
  };
};

/** Orders sidebar items by saved ID order, appending unsaved items in original order. */
export const orderWorkspaceSidebarItems = <T extends { id: string }>(
  items: readonly T[],
  savedOrder: readonly string[]
): T[] => {
  const unplaced = new Map(items.map((item) => [item.id, item]));
  const placed: T[] = [];

  for (const id of savedOrder) {
    const item = unplaced.get(id);

    if (item) {
      placed.push(item);
      unplaced.delete(id);
    }
  }

  return [...placed, ...unplaced.values()];
};

/**
 * Reorders `draggedId` before or after `targetId` within `orderedIds`,
 * returning `null` when `targetId` is missing.
 */
export const reorderWorkspaceSidebarId = (
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: 'after' | 'before'
): string[] | null => {
  const next = orderedIds.filter((id) => id !== draggedId);
  const targetIndex = next.indexOf(targetId);

  if (targetIndex === -1) return null;

  next.splice(
    position === 'before' ? targetIndex : targetIndex + 1,
    0,
    draggedId
  );

  return next;
};

/**
 * Filters recent items already visible in an expanded root tree so an item
 * never appears or highlights twice simultaneously.
 */
export const dedupeWorkspaceRecentItems = <T extends { id: string }>(
  recents: readonly T[],
  rootIds: readonly string[],
  {
    rootCollapsed = false,
    rootCollapseLimit = 10,
  }: { rootCollapsed?: boolean; rootCollapseLimit?: number } = {}
): T[] => {
  if (rootCollapsed) return [...recents];

  const shown = new Set(rootIds.slice(0, rootCollapseLimit));

  return recents.filter((item) => !shown.has(item.id));
};

/** Builds normalized query parameters and active-filter flags for workspace Trash views. */
export const buildWorkspaceTrashQuery = <
  TParent extends { id: string } = { id: string },
>({
  currentDocumentId,
  editedByUserId,
  query,
  scope,
}: BuildWorkspaceTrashQueryOptions<TParent>): WorkspaceTrashQueryResult => {
  const trimmedQuery = query.trim();
  const isScopeActive = scope.kind !== 'all';
  const normalizedEditorId = editedByUserId || undefined;
  const inDocumentId =
    scope.kind === 'parent'
      ? scope.parent.id
      : scope.kind === 'current'
        ? (currentDocumentId ?? undefined)
        : undefined;
  const parentFilter = scope.kind === 'root' ? 'root' : undefined;

  return {
    editedByUserId: normalizedEditorId,
    inDocumentId,
    isFiltered:
      isScopeActive ||
      normalizedEditorId !== undefined ||
      trimmedQuery.length > 0,
    isScopeActive,
    parentFilter,
    q: trimmedQuery || undefined,
  };
};

const EMPTY_IDS: readonly string[] = Object.freeze([]);

/** Parses a JSON-serialized array of sidebar string IDs, returning an empty list on invalid input. */
export const parseWorkspaceSidebarIds = (
  raw: string | null
): readonly string[] => {
  if (!raw) return EMPTY_IDS;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) return EMPTY_IDS;

    const ids = parsed.filter(
      (item): item is string => typeof item === 'string'
    );

    return ids.length > 0 ? ids : EMPTY_IDS;
  } catch {
    return EMPTY_IDS;
  }
};

const mergeBooleanRecord = <T extends Record<string, boolean>>(
  raw: Record<string, unknown>,
  defaults: T
): T => {
  const result = { ...defaults };

  for (const key of Object.keys(defaults) as Array<keyof T & string>) {
    if (typeof raw[key] === 'boolean') {
      result[key] = raw[key] as T[typeof key];
    }
  }

  return result;
};

/** Parses persisted sidebar section collapse/visibility preferences with strict boolean fallback to `defaults`. */
export const parseWorkspaceSidebarPrefs = <
  TSectionId extends string,
  TVisibleSectionId extends string,
>(
  raw: string | null,
  defaults: WorkspaceSidebarPrefs<TSectionId, TVisibleSectionId>
): WorkspaceSidebarPrefs<TSectionId, TVisibleSectionId> => {
  if (!raw) return defaults;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isRecord(parsed)) return defaults;

    return {
      collapsed: mergeBooleanRecord(
        isRecord(parsed.collapsed) ? parsed.collapsed : {},
        defaults.collapsed
      ),
      visible: mergeBooleanRecord(
        isRecord(parsed.visible) ? parsed.visible : {},
        defaults.visible
      ),
    };
  } catch {
    return defaults;
  }
};

/** Orders favorite items by saved drag order and resolves collapse/fold state in one pass. */
export const projectWorkspaceSidebarFavorites = <T extends { id: string }>(
  items: readonly T[],
  options: ProjectWorkspaceSidebarFavoritesOptions
): WorkspaceSidebarFavoritesProjection<T> => {
  const orderedItems = orderWorkspaceSidebarItems(items, options.savedOrder);

  return {
    ...resolveCollapsedWorkspaceList(orderedItems, options),
    orderedItems,
  };
};

/** Deduplicates recent items against visible root tree items and resolves collapse/fold state. */
export const projectWorkspaceSidebarRecents = <T extends { id: string }>(
  recents: readonly T[],
  options: ProjectWorkspaceSidebarRecentsOptions
): WorkspaceSidebarRecentsProjection<T> => {
  const items = dedupeWorkspaceRecentItems(recents, options.rootIds, options);

  return {
    ...resolveCollapsedWorkspaceList(items, options),
    items,
  };
};
