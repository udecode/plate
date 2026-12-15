/** Depth and expansion metadata for one visible row during WAI-ARIA tree keyboard traversal. */
export type WorkspaceTreeKeyItem = {
  canExpand?: boolean;
  expanded?: boolean;
  level: number;
};

/** Minimal keyboard event fields inspected when resolving sidebar tree navigation commands. */
export type WorkspaceTreeKeyEvent = {
  ctrlKey?: boolean;
  key: string;
  metaKey?: boolean;
  shiftKey?: boolean;
};

/** Navigation, expand/collapse, or context-menu command resolved from a tree key press (`null` when unhandled). */
export type WorkspaceTreeKeyAction =
  | { kind: 'collapse' }
  | { kind: 'context-menu' }
  | { kind: 'expand' }
  | { index: number; kind: 'focus' }
  | null;

/** Keyboard event contract passed to DOM tree navigation so handled keys can cancel default scrolling or menus. */
export type WorkspaceTreeDomKeyEvent = WorkspaceTreeKeyEvent & {
  preventDefault: () => void;
};

/** Selectors, expansion state, and callbacks used to handle WAI-ARIA keyboard navigation on rendered sidebar rows. */
export type NavigateWorkspaceTreeDomOptions = {
  canExpand?: boolean;
  containerSelector?: string;
  expanded?: boolean;
  itemSelector?: string;
  levelAttribute?: string;
  onCollapse?: () => void;
  onContextMenu?: () => void;
  onExpand?: () => void;
  rovingTabIndex?: boolean;
};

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

/** Keyboard command resolved against flat projected workspace tree rows (`null` when unhandled). */
export type WorkspaceTreeFlatKeyAction =
  | { id: string; kind: 'collapse' }
  | { id: string; kind: 'context-menu' }
  | { id: string; kind: 'expand' }
  | { id: string; index: number; kind: 'focus' }
  | null;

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

/** Persisted sidebar section collapse and visibility flags keyed by app-defined section IDs. */
export type WorkspaceSidebarPrefs<
  TSectionId extends string = string,
  TVisibleSectionId extends string = string,
> = {
  collapsed: Record<TSectionId, boolean>;
  visible: Record<TVisibleSectionId, boolean>;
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

/** Visual options for rendering an off-screen HTML5 drag ghost pill for a dragged workspace row. */
export type WorkspaceTreeDragGhostOptions = {
  className?: string;
  icon?: string | null;
  label: string;
  offsetX?: number;
  offsetY?: number;
};

/** Pointer drop intent distinguishing between inserting at a sibling gap (`slot`) and reparenting into a row (`nest`). */
export type WorkspaceTreeDropTarget =
  | { index: number; kind: 'nest' }
  | { kind: 'slot'; slot: number };

/** Vertical viewport bounds of a sidebar tree row and its expanded subtree block used for drop hit-testing. */
export type WorkspaceTreeRowGeometry = {
  blockBottom: number;
  childrenTop?: number | null;
  rowBottom: number;
  rowTop: number;
};

/** Context checked to validate a sidebar tree drop against ancestor cycles, no-op moves, and nesting permissions. */
export type ResolveWorkspaceTreeDropOptions = {
  ancestorIds: readonly string[];
  canNest?: (index: number) => boolean;
  draggedId: string;
  siblingIds: readonly string[];
  target: WorkspaceTreeDropTarget;
};

/** Validated mutation produced for a sidebar tree drop: either reparenting into `parentId` or reordering to `index`. */
export type WorkspaceTreeDropResolution =
  | { index: number; kind: 'reorder' }
  | { kind: 'nest'; parentId: string };

/** Document metadata serialized into HTML5 `DataTransfer` when dragging a workspace sidebar row. */
export type WorkspaceTreeDragPayload = {
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  parentDocumentId?: string;
  title?: string | null;
};

/** Minimal `DataTransfer` write surface needed to serialize a dragged workspace document payload. */
export type WorkspaceTreeDragWriter = {
  effectAllowed: DataTransfer['effectAllowed'];
  setData: (format: string, data: string) => void;
};

/** Minimal `DataTransfer` read surface used to inspect dragged types during `dragover` and parse payloads on `drop`. */
export type WorkspaceTreeDragReader = {
  getData: (format: string) => string;
  types: ArrayLike<string>;
};

/** MIME type configuration for encoding workspace drag payloads and exposing dragged IDs during `dragover`. */
export type WorkspaceTreeDragCodecOptions = {
  idPrefix?: string;
  mimeType: string;
  treeMimeType?: string;
};

/** Bound `DataTransfer` reader/writer for dragging workspace rows within the sidebar tree or into editor surfaces. */
export type WorkspaceTreeDragCodec = {
  has: (dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>) => boolean;
  idPrefix: string;
  isTree: (dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>) => boolean;
  mimeType: string;
  parse: (
    dataTransfer: WorkspaceTreeDragReader
  ) => WorkspaceTreeDragPayload | null;
  readId: (
    dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>
  ) => string | undefined;
  treeMimeType: string;
  write: (
    dataTransfer: WorkspaceTreeDragWriter,
    payload: WorkspaceTreeDragPayload,
    options?: { tree?: boolean }
  ) => void;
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

const DEFAULT_SUBTREE_EXPAND_LIMIT = 200;
const DEFAULT_CONTAINER_SELECTOR = 'aside';
const DEFAULT_ITEM_SELECTOR = '[data-sidebar-item]';
const DEFAULT_LEVEL_ATTRIBUTE = 'data-sidebar-level';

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

/** Resolves WAI-ARIA tree keyboard navigation and context-menu intent. */
export const resolveWorkspaceTreeKeyAction = (
  items: readonly WorkspaceTreeKeyItem[],
  currentIndex: number,
  event: WorkspaceTreeKeyEvent
): WorkspaceTreeKeyAction => {
  if (currentIndex < 0 || currentIndex >= items.length) return null;

  const current = items[currentIndex];

  switch (event.key) {
    case 'ArrowDown': {
      return {
        index: Math.min(items.length - 1, currentIndex + 1),
        kind: 'focus',
      };
    }
    case 'ArrowUp': {
      return { index: Math.max(0, currentIndex - 1), kind: 'focus' };
    }
    case 'Home': {
      return { index: 0, kind: 'focus' };
    }
    case 'End': {
      return { index: items.length - 1, kind: 'focus' };
    }
    case 'ArrowRight': {
      if (!current.canExpand) return null;
      if (!current.expanded) return { kind: 'expand' };

      const next = items[currentIndex + 1];

      if (next && next.level > current.level) {
        return { index: currentIndex + 1, kind: 'focus' };
      }

      return null;
    }
    case 'ArrowLeft': {
      if (current.canExpand && current.expanded) {
        return { kind: 'collapse' };
      }
      if (current.level > 0) {
        for (let i = currentIndex - 1; i >= 0; i -= 1) {
          if (items[i]?.level === current.level - 1) {
            return { index: i, kind: 'focus' };
          }
        }
      }

      return null;
    }
    case 'ContextMenu': {
      return { kind: 'context-menu' };
    }
    case 'F10': {
      return event.shiftKey ? { kind: 'context-menu' } : null;
    }
    default: {
      return null;
    }
  }
};

/** Collects visible sidebar tree items within the nearest sidebar container. */
export const getVisibleWorkspaceTreeItems = (
  element: HTMLElement,
  {
    containerSelector = DEFAULT_CONTAINER_SELECTOR,
    itemSelector = DEFAULT_ITEM_SELECTOR,
  }: { containerSelector?: string; itemSelector?: string } = {}
): HTMLElement[] => {
  const container = element.closest(containerSelector);

  if (!container) return [];

  return Array.from(
    container.querySelectorAll<HTMLElement>(itemSelector)
  ).filter((item) => item.offsetParent !== null);
};

/**
 * Applies WAI-ARIA tree keyboard navigation directly to visible sidebar DOM
 * rows, returning `true` when the event was handled.
 */
export const navigateWorkspaceTreeDom = (
  current: HTMLElement,
  event: WorkspaceTreeDomKeyEvent,
  options: NavigateWorkspaceTreeDomOptions = {}
): boolean => {
  const {
    canExpand = false,
    containerSelector = DEFAULT_CONTAINER_SELECTOR,
    expanded = false,
    itemSelector = DEFAULT_ITEM_SELECTOR,
    levelAttribute = DEFAULT_LEVEL_ATTRIBUTE,
    onCollapse,
    onContextMenu,
    onExpand,
    rovingTabIndex = false,
  } = options;

  const elements = getVisibleWorkspaceTreeItems(current, {
    containerSelector,
    itemSelector,
  });
  const currentIndex = elements.indexOf(current);

  if (currentIndex === -1) return false;

  const items: WorkspaceTreeKeyItem[] = elements.map((el, index) => {
    const rawLevel = Number(el.getAttribute(levelAttribute) ?? -1);

    return {
      canExpand: index === currentIndex ? canExpand : undefined,
      expanded: index === currentIndex ? expanded : undefined,
      level: Number.isFinite(rawLevel) ? rawLevel : -1,
    };
  });

  const action = resolveWorkspaceTreeKeyAction(items, currentIndex, event);

  if (!action) return false;

  if (action.kind === 'context-menu') {
    if (!onContextMenu) return false;

    // native-override: open the tree row context menu instead of the browser menu
    event.preventDefault();
    onContextMenu();

    return true;
  }

  if (action.kind === 'expand') {
    if (!onExpand) return false;

    // native-override: expand the focused tree row without horizontal container scrolling
    event.preventDefault();
    onExpand();

    return true;
  }

  if (action.kind === 'collapse') {
    if (!onCollapse) return false;

    // native-override: collapse the focused tree row without horizontal container scrolling
    event.preventDefault();
    onCollapse();

    return true;
  }

  // native-override: move WAI-ARIA tree focus across rows without native page scrolling
  event.preventDefault();
  const target = elements[action.index];

  if (rovingTabIndex && target) {
    syncWorkspaceTreeRovingTabIndex(target);
  }

  target?.focus();
  target?.scrollIntoView({ block: 'nearest' });

  return true;
};

/**
 * Updates `tabIndex` across visible tree rows so only `activeElement` participates
 * in the document tab sequence (`0`), keeping sibling rows reachable via arrow keys (`-1`).
 */
export const syncWorkspaceTreeRovingTabIndex = (
  activeElement: HTMLElement,
  {
    containerSelector = '[role="tree"]',
    itemSelector = '[role="treeitem"]',
  }: { containerSelector?: string; itemSelector?: string } = {}
): void => {
  const container = activeElement.closest(containerSelector);

  if (!container) return;

  const items = Array.from(
    container.querySelectorAll<HTMLElement>(itemSelector)
  ).filter((item) => item.offsetParent !== null);

  for (const item of items) {
    item.tabIndex = item === activeElement ? 0 : -1;
  }
};

/**
 * Computes whether a pointer Y coordinate drops before a row, nests into a row,
 * or drops after a row based on quarter-height edge zones.
 */
export const computeWorkspaceTreeDropTarget = (
  rows: readonly WorkspaceTreeRowGeometry[],
  clientY: number
): WorkspaceTreeDropTarget => {
  for (const [index, row] of rows.entries()) {
    const edge = (row.rowBottom - row.rowTop) / 4;
    const nestBottom =
      row.childrenTop !== null && row.childrenTop !== undefined
        ? row.childrenTop
        : row.rowBottom - edge;

    if (clientY < row.rowTop + edge) return { kind: 'slot', slot: index };
    if (clientY < nestBottom) return { index, kind: 'nest' };
    if (clientY < row.blockBottom) return { kind: 'slot', slot: index + 1 };
  }

  return { kind: 'slot', slot: rows.length };
};

/**
 * Validates a tree drop target against cycle guards, no-op drops, and nesting
 * rules, returning the concrete nest or reorder action.
 */
export const resolveWorkspaceTreeDrop = ({
  ancestorIds,
  canNest,
  draggedId,
  siblingIds,
  target,
}: ResolveWorkspaceTreeDropOptions): WorkspaceTreeDropResolution | null => {
  const normalizedDragged = draggedId.toLowerCase();

  if (
    !normalizedDragged ||
    ancestorIds.some((id) => id.toLowerCase() === normalizedDragged)
  ) {
    return null;
  }

  const from = siblingIds.findIndex(
    (id) => id.toLowerCase() === normalizedDragged
  );

  if (target.kind === 'nest') {
    if (target.index === from) return null;
    if (canNest && !canNest(target.index)) return null;

    const parentId = siblingIds[target.index];

    return parentId ? { kind: 'nest', parentId } : null;
  }

  if (from !== -1 && (target.slot === from || target.slot === from + 1)) {
    return null;
  }

  return {
    index: from !== -1 && from < target.slot ? target.slot - 1 : target.slot,
    kind: 'reorder',
  };
};

/**
 * Computes the insertion slot for a flat reorderable sidebar list (such as
 * Favorites), returning `null` for a no-op adjacent drop.
 */
export const computeWorkspaceListDropSlot = (
  rowMidpoints: readonly number[],
  clientY: number,
  draggedIndex: number
): number | null => {
  let slot = 0;

  for (const midpoint of rowMidpoints) {
    if (clientY > midpoint) slot += 1;
  }

  if (
    draggedIndex !== -1 &&
    (slot === draggedIndex || slot === draggedIndex + 1)
  ) {
    return null;
  }

  return slot;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseDragPayloadObject = (
  value: unknown
): WorkspaceTreeDragPayload | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (
    value.title !== undefined &&
    value.title !== null &&
    typeof value.title !== 'string'
  ) {
    return null;
  }
  if (
    value.icon !== undefined &&
    value.icon !== null &&
    typeof value.icon !== 'string'
  ) {
    return null;
  }
  if (value.isDatabase !== undefined && typeof value.isDatabase !== 'boolean') {
    return null;
  }
  if (
    value.parentDocumentId !== undefined &&
    typeof value.parentDocumentId !== 'string'
  ) {
    return null;
  }

  const payload: WorkspaceTreeDragPayload = { id: value.id };

  if (value.icon !== undefined) payload.icon = value.icon;
  if (value.isDatabase !== undefined) payload.isDatabase = value.isDatabase;
  if (value.parentDocumentId !== undefined) {
    payload.parentDocumentId = value.parentDocumentId;
  }
  if (value.title !== undefined) payload.title = value.title;

  return payload;
};

/**
 * Creates a DataTransfer codec for dragging workspace documents within a
 * sidebar tree and out into editor canvases while exposing the dragged ID
 * during `dragover`.
 */
export const createWorkspaceTreeDragCodec = ({
  idPrefix,
  mimeType,
  treeMimeType,
}: WorkspaceTreeDragCodecOptions): WorkspaceTreeDragCodec => {
  const normalizedMime = mimeType.toLowerCase();
  const resolvedIdPrefix = (idPrefix ?? `${normalizedMime}-id-`).toLowerCase();
  const resolvedTreeMime = (
    treeMimeType ?? `${normalizedMime}-tree`
  ).toLowerCase();

  return {
    has: (dataTransfer) =>
      Array.from(dataTransfer.types).includes(normalizedMime),
    idPrefix: resolvedIdPrefix,
    isTree: (dataTransfer) =>
      Array.from(dataTransfer.types).includes(resolvedTreeMime),
    mimeType: normalizedMime,
    parse: (dataTransfer) => {
      const raw = dataTransfer.getData(normalizedMime);

      if (!raw) return null;

      try {
        return parseDragPayloadObject(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    readId: (dataTransfer) =>
      Array.from(dataTransfer.types)
        .find((type) => type.startsWith(resolvedIdPrefix))
        ?.slice(resolvedIdPrefix.length),
    treeMimeType: resolvedTreeMime,
    write: (dataTransfer, payload, { tree = false } = {}) => {
      dataTransfer.effectAllowed = 'all';
      dataTransfer.setData(normalizedMime, JSON.stringify(payload));
      dataTransfer.setData(
        `${resolvedIdPrefix}${payload.id.toLowerCase()}`,
        payload.id
      );
      if (tree) {
        dataTransfer.setData(resolvedTreeMime, payload.id);
      }
    },
  };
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
  const rootSlice =
    rootCollapseLimit !== undefined
      ? resolveCollapsedWorkspaceList(roots, {
          activeAncestorIds,
          activeId,
          expanded: showAllRoot,
          limit: rootCollapseLimit,
        })
      : {
          activeBeyondLimit: false,
          canCollapse: false,
          hiddenCount: 0,
          visibleItems: roots,
        };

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
 * Resolves the roving keyboard focus target ID for a flat tree row list,
 * preferring `focusedId`, then `activeId`, then the first visible row.
 */
export const resolveWorkspaceTreeRovingFocusId = (
  rows: ReadonlyArray<{ id: string }>,
  focusedId: string | null | undefined,
  activeId?: string | null
): string | null => {
  if (rows.length === 0) return null;
  if (focusedId && rows.some((row) => row.id === focusedId)) return focusedId;
  if (activeId && rows.some((row) => row.id === activeId)) return activeId;

  return rows[0]?.id ?? null;
};

/** Resolves WAI-ARIA tree keyboard commands directly against flat projected rows. */
export const resolveWorkspaceTreeFlatKeyAction = (
  rows: ReadonlyArray<WorkspaceTreeKeyItem & { id: string }>,
  focusedId: string,
  event: WorkspaceTreeKeyEvent
): WorkspaceTreeFlatKeyAction => {
  const currentIndex = rows.findIndex((row) => row.id === focusedId);

  if (currentIndex === -1) return null;

  const action = resolveWorkspaceTreeKeyAction(rows, currentIndex, event);

  if (!action) return null;

  if (action.kind === 'focus') {
    const target = rows[action.index];

    return target
      ? { id: target.id, index: action.index, kind: 'focus' }
      : null;
  }

  return { id: focusedId, kind: action.kind };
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
  {
    activeId,
    expanded,
    limit,
    savedOrder,
  }: ProjectWorkspaceSidebarFavoritesOptions
): WorkspaceSidebarFavoritesProjection<T> => {
  const orderedItems = orderWorkspaceSidebarItems(items, savedOrder);

  return {
    ...resolveCollapsedWorkspaceList(orderedItems, {
      activeId,
      expanded,
      limit,
    }),
    orderedItems,
  };
};

/** Deduplicates recent items against visible root tree items and resolves collapse/fold state. */
export const projectWorkspaceSidebarRecents = <T extends { id: string }>(
  recents: readonly T[],
  {
    activeId,
    expanded,
    limit,
    rootCollapsed = false,
    rootCollapseLimit = 10,
    rootIds,
  }: ProjectWorkspaceSidebarRecentsOptions
): WorkspaceSidebarRecentsProjection<T> => {
  const items = dedupeWorkspaceRecentItems(recents, rootIds, {
    rootCollapsed,
    rootCollapseLimit,
  });

  return {
    ...resolveCollapsedWorkspaceList(items, {
      activeId,
      expanded,
      limit,
    }),
    items,
  };
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_DRAG_GHOST_CLASS =
  'inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-border/80 bg-popover px-2.5 py-1.5 font-medium text-popover-foreground text-sm shadow-md';

/** Renders a transient off-screen drag preview pill for a workspace sidebar row and cleans it up next frame. */
export const attachWorkspaceTreeDragGhost = (
  event: {
    currentTarget?: EventTarget | null;
    dataTransfer: Pick<DataTransfer, 'setDragImage'> | null;
  },
  {
    className = DEFAULT_DRAG_GHOST_CLASS,
    icon,
    label,
    offsetX = 14,
    offsetY = 14,
  }: WorkspaceTreeDragGhostOptions
): void => {
  const { dataTransfer } = event;
  const target =
    event.currentTarget instanceof Element ? event.currentTarget : null;
  const doc =
    target?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null);

  if (!dataTransfer?.setDragImage || !doc?.body) return;

  const ghost = doc.createElement('div');

  ghost.className = className;
  ghost.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');

  const glyph = icon?.trim();

  if (glyph) {
    const emoji = doc.createElement('span');

    emoji.className = 'shrink-0 leading-none';
    emoji.textContent = glyph;
    ghost.append(emoji);
  } else {
    const svg = doc.createElementNS(SVG_NS, 'svg');

    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'size-4 shrink-0 text-muted-foreground');

    for (const d of [
      'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      'M14 2v6h6M8 13h8M8 17h5',
    ]) {
      const path = doc.createElementNS(SVG_NS, 'path');

      path.setAttribute('d', d);
      svg.append(path);
    }

    ghost.append(svg);
  }

  const text = doc.createElement('span');

  text.className = 'min-w-0 truncate';
  text.textContent = label;
  ghost.append(text);

  doc.body.append(ghost);
  dataTransfer.setDragImage(ghost, offsetX, offsetY);
  globalThis.requestAnimationFrame?.(() => ghost.remove());
};
