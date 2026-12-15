/** Neutral calendar recency bucket for grouped workspace inbox lists. */
export type WorkspaceInboxDateBucket = 'earlier' | 'today' | 'yesterday';

/** Minimal notification item shape managed by `platejs/workspace` inbox helpers. */
export type WorkspaceInboxItemLike = Readonly<{
  createdAt: Date | number | string;
  id: string;
  isRead: boolean;
}>;

/** Paginated/cached inbox list snapshot paired with its unread counter. */
export type WorkspaceInboxListState<TItem extends WorkspaceInboxItemLike> =
  Readonly<{
    items: readonly TItem[];
    unreadCount: number;
  }>;

/** Last-selected row anchor preserved so removing a row promotes its real neighbor. */
export type WorkspaceInboxSelection = Readonly<{
  id: string;
  index: number;
}>;

/** Contiguous date-bucketed group of inbox notifications preserving input order. */
export type WorkspaceInboxDateGroup<TItem> = Readonly<{
  bucket: WorkspaceInboxDateBucket;
  items: TItem[];
}>;

/** Single-keystroke inbox triage action resolved from keyboard input. */
export type WorkspaceInboxKeyAction =
  | Readonly<{ delta: -1 | 1; type: 'step' }>
  | Readonly<{ type: 'archive' }>
  | Readonly<{ type: 'open' }>
  | Readonly<{ type: 'toggle-read' }>;

/** Minimal DOM-like keyboard event accepted by `resolveWorkspaceInboxKeyAction`. */
export type WorkspaceInboxKeyEvent = Readonly<{
  altKey?: boolean;
  ctrlKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  key: string;
  metaKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
}>;

/** Options for `resolveWorkspaceInboxKeyAction`. */
export type ResolveWorkspaceInboxKeyActionOptions = Readonly<{
  hasBlockingOverlay?: boolean;
  hasSelection: boolean;
  isRowFocusedControl?: boolean;
  isTypingTarget?: boolean;
}>;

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
 * Resolves the active row id for an inbox list. When `fallbackToFirst` is true
 * (split desktop layout), a removed row promotes the item that took its slot
 * (or the last row), and an empty selection defaults to the first row.
 */
export const resolveWorkspaceInboxSelection = (
  ids: readonly string[],
  selection: WorkspaceInboxSelection | null,
  options?: Readonly<{ fallbackToFirst?: boolean }>
): string | null => {
  const fallbackToFirst = options?.fallbackToFirst ?? true;

  if (ids.length === 0) return null;
  if (!selection) return fallbackToFirst ? (ids[0] ?? null) : null;
  if (ids.includes(selection.id)) return selection.id;
  if (!fallbackToFirst) return null;

  return ids[Math.min(Math.max(selection.index, 0), ids.length - 1)] ?? null;
};

/**
 * Steps selection one row forward (`1`) or backward (`-1`), clamped to list bounds.
 * With no active selection, forward starts at the first row and backward at the last.
 */
export const stepWorkspaceInboxSelection = (
  ids: readonly string[],
  selectedId: string | null,
  delta: -1 | 1
): string | null => {
  if (ids.length === 0) return null;

  const index = selectedId === null ? -1 : ids.indexOf(selectedId);

  if (index === -1) return (delta === 1 ? ids[0] : ids.at(-1)) ?? null;

  return ids[Math.min(Math.max(index + delta, 0), ids.length - 1)] ?? null;
};

const startOfLocalDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Classifies a timestamp into a local-calendar `'today' | 'yesterday' | 'earlier'` bucket. */
export const classifyWorkspaceInboxDateBucket = (
  value: Date | number | string,
  now: Date = new Date()
): WorkspaceInboxDateBucket => {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) return 'earlier';

  const todayStart = startOfLocalDay(now);
  const itemStart = startOfLocalDay(date);

  if (itemStart === todayStart) return 'today';

  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1
  ).getTime();

  if (itemStart === yesterday) return 'yesterday';

  return 'earlier';
};

/** Groups ordered inbox items into contiguous recency buckets preserving input order. */
export const groupWorkspaceInboxItems = <
  TItem extends Readonly<{ createdAt: Date | number | string }>,
>(
  items: readonly TItem[],
  now: Date = new Date()
): Array<WorkspaceInboxDateGroup<TItem>> => {
  const groups: Array<{ bucket: WorkspaceInboxDateBucket; items: TItem[] }> =
    [];

  for (const item of items) {
    const bucket = classifyWorkspaceInboxDateBucket(item.createdAt, now);
    const last = groups.at(-1);

    if (last?.bucket === bucket) {
      last.items.push(item);
    } else {
      groups.push({ bucket, items: [item] });
    }
  }

  return groups;
};

/** Optimistically toggles an item's read flag and adjusts `unreadCount`, optionally removing read rows. */
export const patchWorkspaceInboxItemRead = <
  TItem extends WorkspaceInboxItemLike,
>(
  list: WorkspaceInboxListState<TItem>,
  id: string,
  isRead: boolean,
  options?: Readonly<{ removeWhenRead?: boolean; wasRead?: boolean }>
): WorkspaceInboxListState<TItem> => {
  const existing = list.items.find((item) => item.id === id);
  const wasRead = options?.wasRead ?? existing?.isRead;
  const delta =
    wasRead === undefined || isRead === wasRead ? 0 : isRead ? -1 : 1;

  return {
    items:
      options?.removeWhenRead && isRead
        ? list.items.filter((item) => item.id !== id)
        : list.items.map((item) =>
            item.id === id ? { ...item, isRead } : item
          ),
    unreadCount: Math.max(0, list.unreadCount + delta),
  };
};

/** Optimistically archives an item out of the inbox list and decrements `unreadCount` if unread. */
export const patchWorkspaceInboxItemArchive = <
  TItem extends WorkspaceInboxItemLike,
>(
  list: WorkspaceInboxListState<TItem>,
  id: string,
  options?: Readonly<{ wasRead?: boolean }>
): WorkspaceInboxListState<TItem> => {
  const existing = list.items.find((item) => item.id === id);
  const wasRead = options?.wasRead ?? existing?.isRead ?? true;

  return {
    items: list.items.filter((item) => item.id !== id),
    unreadCount: Math.max(0, list.unreadCount - (wasRead ? 0 : 1)),
  };
};

/** Optimistically marks every item in the list read (or empties an unread-only filter list). */
export const patchWorkspaceInboxMarkAllRead = <
  TItem extends WorkspaceInboxItemLike,
>(
  list: WorkspaceInboxListState<TItem>,
  options?: Readonly<{ clearItems?: boolean }>
): WorkspaceInboxListState<TItem> => ({
  items: options?.clearItems
    ? []
    : list.items.map((item) => ({ ...item, isRead: true })),
  unreadCount: 0,
});

/** Resolves roving keyboard navigation across inbox filter tabs (`ArrowLeft`/`ArrowRight`/`Home`/`End`). */
export const resolveWorkspaceInboxTabKeyAction = <TTab extends string>(
  tabs: readonly TTab[],
  activeTab: TTab,
  key: string
): TTab | null => {
  if (tabs.length === 0) return null;

  const index = tabs.indexOf(activeTab);

  if (key === 'Home') return tabs[0] ?? null;
  if (key === 'End') return tabs.at(-1) ?? null;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;

  const currentIndex = index === -1 ? 0 : index;
  const delta = key === 'ArrowRight' ? 1 : -1;

  return tabs[(currentIndex + delta + tabs.length) % tabs.length] ?? null;
};

/**
 * Resolves single-keystroke inbox triage shortcuts (`j`/`ArrowDown`, `k`/`ArrowUp`,
 * `e` archive, `u` toggle unread, `Enter` open) while respecting typing targets,
 * active overlays, modifier keys, and non-row focused controls.
 */
export const resolveWorkspaceInboxKeyAction = (
  event: WorkspaceInboxKeyEvent,
  options: ResolveWorkspaceInboxKeyActionOptions
): WorkspaceInboxKeyAction | null => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    options.isTypingTarget ||
    options.hasBlockingOverlay
  ) {
    return null;
  }

  switch (event.key) {
    case 'ArrowDown':
    case 'j': {
      return { delta: 1, type: 'step' };
    }
    case 'ArrowUp':
    case 'k': {
      return { delta: -1, type: 'step' };
    }
    case 'e': {
      return options.hasSelection ? { type: 'archive' } : null;
    }
    case 'u': {
      return options.hasSelection ? { type: 'toggle-read' } : null;
    }
    case 'Enter': {
      if (!options.hasSelection) return null;
      if (options.isRowFocusedControl === false) return null;

      return { type: 'open' };
    }
    default: {
      return null;
    }
  }
};

/** Minimal comment thread shape required to append an inbox reply mutation. */
export type WorkspaceInboxCommentThreadLike = Readonly<{
  messages: readonly unknown[];
}>;

/** Builds a canonical comment-reply mutation payload splitting multiline text into paragraphs. */
export const buildWorkspaceCommentReplyRequest = <
  TThread extends WorkspaceInboxCommentThreadLike,
>({
  actorId,
  body,
  createdAt = new Date().toISOString(),
  messageId,
  mutationId,
  thread,
}: Readonly<{
  actorId: string;
  body: string;
  createdAt?: string;
  messageId: string;
  mutationId: string;
  thread: TThread;
}>) => ({
  actorId,
  mutationId,
  operation: 'reply' as const,
  previous: thread,
  proposed: {
    ...thread,
    messages: [
      ...thread.messages,
      {
        body: body.split('\n').map((line) => ({
          children: [{ text: line }],
          type: 'paragraph',
        })),
        createdAt,
        id: messageId,
        userId: actorId,
      },
    ],
  },
});

/** Neutral classification of a server comment-mutation decision payload. */
export type WorkspaceCommentMutationDecisionResult =
  | Readonly<{ ok: true }>
  | Readonly<{ code: string | null; ok: false }>;

/** Classifies a comment-mutation server decision as committed or rejected with its neutral error code. */
export const classifyWorkspaceCommentMutationDecision = (
  decision: unknown
): WorkspaceCommentMutationDecisionResult => {
  if (
    typeof decision !== 'object' ||
    decision === null ||
    Array.isArray(decision)
  ) {
    return { code: null, ok: false };
  }

  const record = decision as Readonly<{ code?: unknown; status?: unknown }>;

  if (record.status === 'commit') return { ok: true };

  return {
    code: typeof record.code === 'string' ? record.code : null,
    ok: false,
  };
};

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
      if (snapshot.selectedId === id) {
        const index = list.items.findIndex((item) => item.id === id);

        selection = { id, index };
      }
      list = patchWorkspaceInboxItemArchive(list, id, { wasRead });
      update();
    },

    applyOptimisticMarkAllRead: (options) => {
      list = patchWorkspaceInboxMarkAllRead(list, options);
      update();
    },

    applyOptimisticRead: (id, isRead, options) => {
      if (snapshot.selectedId === id) {
        const index = list.items.findIndex((item) => item.id === id);

        selection = { id, index };
      }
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
