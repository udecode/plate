import {
  type WorkspaceInboxDateGroup,
  type WorkspaceInboxItemLike,
  type WorkspaceInboxListState,
  type WorkspaceInboxSelection,
  groupWorkspaceInboxItems,
  patchWorkspaceInboxItemArchive,
  patchWorkspaceInboxItemRead,
  patchWorkspaceInboxMarkAllRead,
  resolveWorkspaceInboxSelection,
  stepWorkspaceInboxSelection,
} from './inbox-helpers';

export * from './inbox-helpers';

/** Snapshot emitted by `WorkspaceInboxController.getSnapshot()`. */
export type WorkspaceInboxControllerSnapshot<
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
> = Readonly<{
  filter: TFilter;
  groups: ReadonlyArray<WorkspaceInboxDateGroup<TItem>>;
  items: readonly TItem[];
  selected: TItem | null;
  selectedId: string | null;
  selection: WorkspaceInboxSelection | null;
  unreadCount: number;
}>;

/** Configuration options for `createWorkspaceInboxController`. */
export type CreateWorkspaceInboxControllerOptions<
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
> = Readonly<{
  initialFilter: TFilter;
  initialList?: WorkspaceInboxListState<TItem>;
  isSplit?: boolean;
  now?: () => Date;
}>;

/** Headless external-store notification inbox triage controller (`Novu` pattern). */
export type WorkspaceInboxController<
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
> = Readonly<{
  anchor: (itemId: string) => void;
  applyOptimisticArchive: (id: string, wasRead?: boolean) => void;
  applyOptimisticMarkAllRead: (
    options?: Readonly<{ clearItems?: boolean }>
  ) => void;
  applyOptimisticRead: (
    id: string,
    isRead: boolean,
    options?: Readonly<{ removeWhenRead?: boolean; wasRead?: boolean }>
  ) => void;
  clearSelection: () => void;
  getSnapshot: () => WorkspaceInboxControllerSnapshot<TItem, TFilter>;
  select: (id: string) => void;
  setFilter: (next: TFilter) => void;
  setSplit: (isSplit: boolean) => void;
  stepSelection: (delta: -1 | 1) => string | null;
  subscribe: (listener: () => void) => () => void;
  syncExternalState: (
    next: Readonly<{
      isSplit: boolean;
      items: readonly TItem[];
      unreadCount: number;
    }>
  ) => void;
  syncList: (list: WorkspaceInboxListState<TItem>) => void;
}>;

/**
 * Creates a framework-agnostic external-store notification inbox controller
 * managing active filter, date-bucketed grouping, neighbor-preserving row
 * selection, and optimistic read/archive/mark-all-read mutations.
 */
export const createWorkspaceInboxController = <
  TItem extends WorkspaceInboxItemLike,
  TFilter extends string,
>({
  initialFilter,
  initialList = { items: [], unreadCount: 0 },
  isSplit: initialSplit = true,
  now = () => new Date(),
}: CreateWorkspaceInboxControllerOptions<
  TItem,
  TFilter
>): WorkspaceInboxController<TItem, TFilter> => {
  let filter = initialFilter;
  let isSplit = initialSplit;
  let list: WorkspaceInboxListState<TItem> = initialList;
  let selection: WorkspaceInboxSelection | null = null;
  const listeners = new Set<() => void>();

  const computeSnapshot = (): WorkspaceInboxControllerSnapshot<
    TItem,
    TFilter
  > => {
    const ids = list.items.map((item) => item.id);
    const selectedId = resolveWorkspaceInboxSelection(ids, selection, {
      fallbackToFirst: isSplit,
    });
    const selected =
      selectedId === null
        ? null
        : (list.items.find((item) => item.id === selectedId) ?? null);

    return {
      filter,
      groups: groupWorkspaceInboxItems(list.items, now()),
      items: list.items,
      selected,
      selectedId,
      selection,
      unreadCount: list.unreadCount,
    };
  };

  let snapshot = computeSnapshot();

  const update = () => {
    snapshot = computeSnapshot();
    for (const listener of listeners) {
      listener();
    }
  };

  const anchorIfSelected = (id: string) => {
    if (snapshot.selectedId === id) {
      selection = { id, index: list.items.findIndex((item) => item.id === id) };
    }
  };

  const select = (id: string) => {
    const index = list.items.findIndex((item) => item.id === id);

    selection = { id, index };
    update();
  };

  return {
    anchor: (itemId) => {
      if (snapshot.selectedId === itemId) select(itemId);
    },

    applyOptimisticArchive: (id, wasRead) => {
      anchorIfSelected(id);
      list = patchWorkspaceInboxItemArchive(list, id, { wasRead });
      update();
    },

    applyOptimisticMarkAllRead: (options) => {
      list = patchWorkspaceInboxMarkAllRead(list, options);
      update();
    },

    applyOptimisticRead: (id, isRead, options) => {
      anchorIfSelected(id);
      list = patchWorkspaceInboxItemRead(list, id, isRead, options);
      update();
    },

    clearSelection: () => {
      if (selection === null) return;

      selection = null;
      update();
    },

    getSnapshot: () => snapshot,

    select,

    setFilter: (next) => {
      if (filter === next && selection === null) return;

      filter = next;
      selection = null;
      update();
    },

    setSplit: (next) => {
      if (isSplit === next) return;

      isSplit = next;
      update();
    },

    stepSelection: (delta) => {
      const ids = list.items.map((item) => item.id);
      const next = stepWorkspaceInboxSelection(ids, snapshot.selectedId, delta);

      if (!next) return null;

      select(next);

      return next;
    },

    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    syncExternalState: (next) => {
      if (
        next.isSplit === isSplit &&
        next.items === list.items &&
        next.unreadCount === list.unreadCount
      ) {
        return;
      }

      ({ isSplit } = next);
      list = { items: next.items, unreadCount: next.unreadCount };
      snapshot = computeSnapshot();
    },

    syncList: (nextList) => {
      if (
        nextList.items === list.items &&
        nextList.unreadCount === list.unreadCount
      ) {
        return;
      }

      list = nextList;
      update();
    },
  };
};
