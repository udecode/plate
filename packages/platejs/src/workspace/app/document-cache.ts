/** Structural query-cache interface compatible with TanStack Query's `QueryClient` and custom stores. */
export type WorkspaceDocumentCacheLike = Readonly<{
  cancelQueries: (filters: {
    queryKey: readonly unknown[];
  }) => Promise<unknown> | void;
  getQueryCache: () => Readonly<{
    findAll: (filters: { queryKey: readonly unknown[] }) => ReadonlyArray<
      Readonly<{
        state: Readonly<{
          data: unknown;
          dataUpdatedAt: number;
          isInvalidated: boolean;
        }>;
      }>
    >;
  }>;
  getQueryData: <TData = unknown>(
    queryKey: readonly unknown[]
  ) => TData | undefined;
  invalidateQueries: (filters: {
    queryKey: readonly unknown[];
  }) => Promise<unknown> | void;
  setQueryData: <TData = unknown>(
    queryKey: readonly unknown[],
    updater: TData | ((old: TData | undefined) => TData | undefined)
  ) => unknown;
}>;

/** Minimal cached document record shape manipulated by optimistic document store patchers. */
export type WorkspaceDocumentRecordLike = Readonly<{
  id: string;
  isArchived?: boolean;
  parentDocumentId?: string | null;
}> &
  Readonly<Record<string, unknown>>;

/** Minimal cached single-document wrapper (`{ document }`). */
export type WorkspaceDocumentQueryData<
  TDoc extends WorkspaceDocumentRecordLike = WorkspaceDocumentRecordLike,
> = Readonly<{
  document?: TDoc | null;
}>;

/** Minimal cached document-list wrapper (`{ documents }`). */
export type WorkspaceDocumentListQueryData<
  TItem extends { id: string } = { id: string },
> = Readonly<{
  documents: readonly TItem[];
}>;

/** Base update payload shape accepted by `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentUpdateInput = Readonly<{
  coverImage?: string | null;
  coverPosition?: number | null;
  icon?: string | null;
  id: string;
  isFavorite?: boolean;
  isPublished?: boolean;
  isTemplate?: boolean;
  title?: string | null;
}> &
  Readonly<Record<string, unknown>>;

/** Minimal breadcrumb page input accepted by `buildWorkspaceBreadcrumbs`. */
export type WorkspaceBreadcrumbPageLike = Readonly<{
  database?: unknown;
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  title?: string | null;
}>;

/** Normalized breadcrumb item returned by `buildWorkspaceBreadcrumbs`. */
export type WorkspaceBreadcrumbItem = Readonly<{
  icon?: string | null;
  id: string;
  title: string;
}>;

/** Minimal link-suggestion entry filtered by `filterWorkspaceLinkSuggestions`. */
export type WorkspaceLinkSuggestionLike = Readonly<{
  icon?: string | null;
  id: string;
  title: string;
  url: string;
}>;

/** Inputs used to derive document access, edit, comment, AI, and sync capabilities. */
export type WorkspaceDocumentAccessInput = Readonly<{
  access?: Readonly<{
    canComment?: boolean;
    canUseAI?: boolean;
    role?: string;
    syncAccess?: string;
  }> | null;
  documentId?: string;
  documentUserId?: string | null;
  hasWindow?: boolean;
  isArchived?: boolean;
  isDatabase?: boolean;
  isLocked?: boolean;
  settling?: boolean;
  userId?: string | null;
}>;

/** Derived document capabilities consumed by workspace editor providers. */
export type WorkspaceDocumentAccess = Readonly<{
  baseReadOnly: boolean;
  canComment: boolean;
  canEdit: boolean;
  canUseAI: boolean;
  guestSaveEnabled: boolean;
  isArchived: boolean;
  isDatabase: boolean;
  isGuestMode: boolean;
  isOwner: boolean;
  readOnly: boolean;
  syncEnabled: boolean;
}>;

/**
 * Merges defined properties from `patch` over `base`, optionally preserving
 * explicit `null` values (`omitNull: true`) while omitting `undefined` keys.
 */
export const mergeDefinedFields = <
  TPatch extends Record<string, unknown>,
  TBase extends Record<string, unknown>,
>(
  patch: TPatch,
  base: TBase,
  { omitNull = false }: Readonly<{ omitNull?: boolean }> = {}
): TBase & TPatch => {
  const merged: Record<string, unknown> = {};
  const shouldDrop = (value: unknown) =>
    omitNull ? value === undefined : value === null || value === undefined;

  for (const [key, value] of Object.entries(patch)) {
    merged[key] = value;
  }

  for (const [key, value] of Object.entries(base)) {
    const existing = merged[key];
    if (shouldDrop(existing)) {
      merged[key] = value;
    } else if (Array.isArray(existing) && Array.isArray(value)) {
      merged[key] = value;
    }
  }

  for (const key of Object.keys(merged)) {
    if (shouldDrop(merged[key])) {
      delete merged[key];
    }
  }

  return merged as TBase & TPatch;
};

/**
 * Computes a history merge key for a single-field header metadata patch so
 * rapid edits to one field coalesce cleanly while multi-field patches stay distinct.
 */
export const headerPatchMergeKey = (
  documentId: string,
  patch: Readonly<Record<string, unknown>>
): string | undefined => {
  const keys = Object.keys(patch);

  return keys.length === 1 ? `header:${documentId}\0${keys[0]}` : undefined;
};

/** Builds normalized breadcrumb entries from optional ancestors plus the active page. */
export const buildWorkspaceBreadcrumbs = (
  page: WorkspaceBreadcrumbPageLike | undefined,
  ancestors: readonly WorkspaceBreadcrumbPageLike[] = [],
  {
    databaseFallbackTitle = 'New database',
    defaultTitle = 'Untitled',
  }: Readonly<{
    databaseFallbackTitle?: string;
    defaultTitle?: string;
  }> = {}
): WorkspaceBreadcrumbItem[] => {
  if (!page) return [];

  return [...ancestors, page].map(
    ({ database, icon, id, isDatabase, title }) => ({
      icon,
      id,
      title:
        title?.trim() ||
        (isDatabase || Boolean(database)
          ? databaseFallbackTitle
          : defaultTitle),
    })
  );
};

/** Filters workspace link suggestions by case-insensitive title substring up to `limit`. */
export const filterWorkspaceLinkSuggestions = <TItem extends { title: string }>(
  items: readonly TItem[],
  query: string,
  limit = 8
): TItem[] => {
  const needle = query.trim().toLowerCase();

  return (
    needle
      ? items.filter((item) => item.title.toLowerCase().includes(needle))
      : items
  ).slice(0, limit);
};

/**
 * Derives read-only, ownership, commenting, AI, guest-save, and live-sync flags
 * for a workspace document shell from user, document, and access metadata.
 */
export const resolveWorkspaceDocumentAccess = ({
  access,
  documentId,
  documentUserId,
  hasWindow = typeof window !== 'undefined',
  isArchived = false,
  isDatabase = false,
  isLocked = false,
  settling = false,
  userId,
}: WorkspaceDocumentAccessInput): WorkspaceDocumentAccess => {
  const isGuestMode = !userId;
  const isOwner = Boolean(isGuestMode || (userId && documentUserId === userId));
  const canEdit = Boolean(
    isOwner || access?.role === 'EDIT' || access?.role === 'SUGGEST'
  );
  const canComment = Boolean(
    !isArchived &&
    !isDatabase &&
    (isGuestMode || (userId && access?.canComment))
  );
  const canUseAI = Boolean(userId && !isDatabase && access?.canUseAI);
  const readOnly = Boolean(
    isLocked || isArchived || settling || access?.syncAccess === 'read'
  );
  const syncEnabled = Boolean(documentId && userId && !isDatabase && hasWindow);
  const baseReadOnly = syncEnabled ? isArchived || settling : readOnly;
  const guestSaveEnabled = Boolean(isGuestMode && documentId && !isDatabase);

  return {
    baseReadOnly,
    canComment,
    canEdit,
    canUseAI,
    guestSaveEnabled,
    isArchived,
    isDatabase,
    isGuestMode,
    isOwner,
    readOnly,
    syncEnabled,
  };
};

/** Descriptor for one cached list source scanned by `WorkspaceDocumentStore.findCachedSummary`. */
export type WorkspaceDocumentListSourceDescriptor<
  TSummary extends Record<string, unknown>,
> = Readonly<{
  defaults?: Partial<TSummary>;
  queryKey: readonly unknown[];
  readItems: (
    data: unknown
  ) => ReadonlyArray<Partial<TSummary> & { id: string }> | undefined;
}>;

/** Query key builders required by `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentQueryKeys = Readonly<{
  backlinksKey?: readonly unknown[];
  document: (id: string) => readonly unknown[];
  documents: (parentDocumentId?: string | null) => readonly unknown[];
  documentsKey: readonly unknown[];
  errorExtraKeys?: ReadonlyArray<readonly unknown[]>;
  favoritesKey?: readonly unknown[];
  moveTargetsKey?: readonly unknown[];
  publishedKey?: readonly unknown[];
  searchKey?: readonly unknown[];
  templatesKey?: readonly unknown[];
  trashKey?: readonly unknown[];
  versions?: (id: string) => readonly unknown[];
}>;

/** Per-key coalescing write queue used for rapid document header/metadata updates. */
export type CoalescingWriteQueue = Readonly<{
  hasPending: (key: string) => boolean;
  schedule: <TPatch extends Record<string, unknown>>(
    key: string,
    patch: TPatch,
    send: (merged: TPatch) => Promise<unknown>
  ) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
  wait: (key: string) => Promise<void>;
}>;

/**
 * Creates a per-key coalescing async write queue that merges queued patches while
 * an in-flight write runs and resolves/rejects all coalesced callers together.
 */
export const createCoalescingWriteQueue = (): CoalescingWriteQueue => {
  type JobCallback = {
    reject: (error: unknown) => void;
    resolve: () => void;
  };
  type Job = {
    callbacks: JobCallback[];
    patch: Record<string, unknown>;
    send: (merged: Record<string, unknown>) => Promise<unknown>;
  };

  const pending = new Map<string, Job>();
  const inflight = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const drain = async (key: string): Promise<void> => {
    try {
      for (let job = pending.get(key); job; job = pending.get(key)) {
        pending.delete(key);
        try {
          await Promise.resolve(job.patch).then(job.send);
          for (const cb of job.callbacks) cb.resolve();
        } catch (error) {
          for (const cb of job.callbacks) cb.reject(error);
        }
      }
    } finally {
      inflight.delete(key);
      notify();
    }
  };

  const schedule = <TPatch extends Record<string, unknown>>(
    key: string,
    patch: TPatch,
    send: (merged: TPatch) => Promise<unknown>
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const prev = pending.get(key);
      const cb: JobCallback = { reject, resolve };
      pending.set(key, {
        callbacks: prev ? [...prev.callbacks, cb] : [cb],
        patch: { ...prev?.patch, ...patch },
        send: send as Job['send'],
      });
      if (!inflight.has(key)) {
        inflight.set(key, drain(key));
        notify();
      }
    });

  return {
    hasPending: (key) => inflight.has(key),
    schedule,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    wait: (key) => inflight.get(key) ?? Promise.resolve(),
  };
};
