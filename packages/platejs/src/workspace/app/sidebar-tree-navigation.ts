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

/** Keyboard command resolved against flat projected workspace tree rows (`null` when unhandled). */
export type WorkspaceTreeFlatKeyAction =
  | { id: string; kind: 'collapse' }
  | { id: string; kind: 'context-menu' }
  | { id: string; kind: 'expand' }
  | { id: string; index: number; kind: 'focus' }
  | null;

const DEFAULT_CONTAINER_SELECTOR = 'aside';
const DEFAULT_ITEM_SELECTOR = '[data-sidebar-item]';
const DEFAULT_LEVEL_ATTRIBUTE = 'data-sidebar-level';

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
  const items = getVisibleWorkspaceTreeItems(activeElement, {
    containerSelector,
    itemSelector,
  });

  for (const item of items) {
    item.tabIndex = item === activeElement ? 0 : -1;
  }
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
    expanded = false,
    levelAttribute = DEFAULT_LEVEL_ATTRIBUTE,
    onCollapse,
    onContextMenu,
    onExpand,
    rovingTabIndex = false,
  } = options;

  const elements = getVisibleWorkspaceTreeItems(current, options);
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

  if (action.kind !== 'focus') {
    const handle = {
      collapse: onCollapse,
      'context-menu': onContextMenu,
      expand: onExpand,
    }[action.kind];
    if (!handle) return false;

    // native-override: the row handles this key in place of scrolling or the browser menu
    event.preventDefault();
    handle();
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
