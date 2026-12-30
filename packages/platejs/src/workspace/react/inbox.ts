import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from 'react';

import {
  groupWorkspaceInboxItems,
  resolveWorkspaceInboxKeyAction,
  resolveWorkspaceInboxSelection,
  resolveWorkspaceInboxTabKeyAction,
  stepWorkspaceInboxSelection,
  type WorkspaceInboxDateGroup,
  type WorkspaceInboxItemLike,
  type WorkspaceInboxSelection,
} from '../app/inbox';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((target as HTMLElement).isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [role="textbox"]'));
}

function hasOpenBlockingOverlay(
  target: EventTarget | null,
  ownerDocument: Document
): boolean {
  if (
    target instanceof Element &&
    target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
  ) {
    return true;
  }
  return Boolean(
    ownerDocument.querySelector(
      '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog[open]'
    )
  );
}

/** Options configuring `useWorkspaceInbox`. */
export type UseWorkspaceInboxOptions<
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
> = Readonly<{
  /** Enables document-level `j`/`k`/`ArrowUp`/`ArrowDown`/`e`/`u`/`Enter` triage shortcuts. */
  enableKeyboardTriage?: boolean;
  /** Controlled active filter tab (pair with `onFilterChange` for server-filtered queries). */
  filter?: TFilter;
  /** Ordered filter tabs participating in roving `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation. */
  filterTabs: readonly TFilter[];
  initialFilter?: TFilter;
  /** Split-pane layout defaults selection to the first row and promotes neighbors on removal. */
  isSplit: boolean;
  /** Data attribute written on row buttons so keyboard stepping scrolls rows into view. */
  itemIdAttribute?: string;
  items: readonly TItem[];
  /** Optional scroll container ref used to scroll stepped rows into view. */
  listRef?: RefObject<HTMLElement | null>;
  onArchive?: (item: TItem) => void;
  onFilterChange?: (next: TFilter) => void;
  onOpen?: (item: TItem) => void;
  onToggleRead?: (item: TItem) => void;
  unreadCount: number;
}>;

/** Reactive state, actions, and keyboard handlers returned by `useWorkspaceInbox`. */
export type UseWorkspaceInboxResult<
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
> = Readonly<{
  anchor: (itemId: string) => void;
  changeFilter: (next: TFilter) => void;
  clearSelection: () => void;
  filter: TFilter;
  groups: ReadonlyArray<WorkspaceInboxDateGroup<TItem>>;
  onTabKeyDown: (
    event: Pick<
      ReactKeyboardEvent<HTMLElement>,
      'currentTarget' | 'key' | 'preventDefault'
    >,
    onFocusTab?: (tab: TFilter) => void
  ) => void;
  select: (id: string) => void;
  selected: TItem | null;
  selectedId: string | null;
  unreadCount: number;
}>;

const escapeAttrValue = (value: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replaceAll(/["\\]/gu, '\\$&');

/**
 * Headless React controller for a split-triage workspace notification inbox:
 * manages filter tabs, date-bucketed grouping, neighbor-preserving selection,
 * roving tablist keyboard navigation, and single-keystroke triage shortcuts.
 */
export const useWorkspaceInbox = <
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
>({
  enableKeyboardTriage = false,
  filter: controlledFilter,
  filterTabs,
  initialFilter,
  isSplit,
  itemIdAttribute = 'data-inbox-item-id',
  items,
  listRef,
  onArchive,
  onFilterChange,
  onOpen,
  onToggleRead,
  unreadCount,
}: UseWorkspaceInboxOptions<TItem, TFilter>): UseWorkspaceInboxResult<
  TItem,
  TFilter
> => {
  const [internalFilter, setInternalFilter] = useState<TFilter>(
    () => controlledFilter ?? initialFilter ?? filterTabs[0]
  );
  const [selection, setSelection] = useState<WorkspaceInboxSelection | null>(
    null
  );

  const activeFilter = controlledFilter ?? internalFilter;
  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const selectedId = resolveWorkspaceInboxSelection(ids, selection, {
    fallbackToFirst: isSplit,
  });
  const selected =
    selectedId === null
      ? null
      : (items.find((item) => item.id === selectedId) ?? null);
  const groups = useMemo(() => groupWorkspaceInboxItems(items), [items]);

  const select = useCallback(
    (id: string) => {
      setSelection({ id, index: ids.indexOf(id) });
    },
    [ids]
  );

  const clearSelection = useCallback(() => {
    setSelection(null);
  }, []);

  const anchor = useCallback(
    (itemId: string) => {
      if (itemId === selectedId) select(itemId);
    },
    [select, selectedId]
  );

  const changeFilter = useCallback(
    (next: TFilter) => {
      setInternalFilter(next);
      setSelection(null);
      onFilterChange?.(next);
    },
    [onFilterChange]
  );

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const focusedControl =
      event.target instanceof Element
        ? event.target.closest('a, button')
        : null;
    const isRowFocusedControl = focusedControl
      ? focusedControl.hasAttribute(itemIdAttribute)
      : undefined;

    const action = resolveWorkspaceInboxKeyAction(event, {
      hasBlockingOverlay: hasOpenBlockingOverlay(event.target, document),
      hasSelection: Boolean(selected),
      isRowFocusedControl,
      isTypingTarget: isTypingTarget(event.target),
    });

    if (!action) return;

    switch (action.type) {
      case 'step': {
        const next = stepWorkspaceInboxSelection(ids, selectedId, action.delta);

        if (!next) return;

        select(next);
        listRef?.current
          ?.querySelector(`[${itemIdAttribute}="${escapeAttrValue(next)}"]`)
          ?.scrollIntoView({ block: 'nearest' });
        break;
      }
      case 'archive': {
        if (!selected) return;

        onArchive?.(selected);
        break;
      }
      case 'toggle-read': {
        if (!selected) return;

        onToggleRead?.(selected);
        break;
      }
      case 'open': {
        if (!selected) return;

        onOpen?.(selected);
        break;
      }
    }

    // native-override: consume handled inbox triage shortcut so the page does not scroll or activate fallback handlers
    event.preventDefault();
  });

  useEffect(() => {
    if (!enableKeyboardTriage) return undefined;

    document.addEventListener('keydown', handleKeyDown);

    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [enableKeyboardTriage]);

  const onTabKeyDown = useCallback(
    (
      event: Pick<
        ReactKeyboardEvent<HTMLElement>,
        'currentTarget' | 'key' | 'preventDefault'
      >,
      onFocusTab?: (tab: TFilter) => void
    ) => {
      const next = resolveWorkspaceInboxTabKeyAction(
        filterTabs,
        activeFilter,
        event.key
      );

      if (!next) return;

      // native-override: prevent browser scrolling while moving roving focus across inbox filter tabs
      event.preventDefault();
      changeFilter(next);
      if (onFocusTab) {
        onFocusTab(next);
      } else {
        event.currentTarget
          .querySelector<HTMLElement>(
            `[data-filter="${escapeAttrValue(next)}"]`
          )
          ?.focus();
      }
    },
    [activeFilter, changeFilter, filterTabs]
  );

  return {
    anchor,
    changeFilter,
    clearSelection,
    filter: activeFilter,
    groups,
    onTabKeyDown,
    select,
    selected,
    selectedId,
    unreadCount,
  };
};
