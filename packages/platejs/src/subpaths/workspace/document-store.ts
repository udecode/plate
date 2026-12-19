import {
  type ActiveTitleFlushSlot,
  type CachedDocumentListSource,
  type CachedDocumentQueryEntry,
  classifyDocumentReplayError,
  diffDocumentFields,
  type DocumentReplayErrorKind,
  type DocumentReplayResult,
  executeWorkspaceDocumentMove,
  findCachedDocumentSummary,
  runDocumentReplay,
  type WorkspaceDocumentHistoryAction,
  type WorkspaceDocumentMoveResult,
} from './document-mutations';
import { createKeyedWriteQueue } from './local-store';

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

/** Optional header metadata normalization, diffing, and coalesced write wiring. */
export type WorkspaceDocumentHeaderAdapter<
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  THeaderMeta extends Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta>,
> = Readonly<{
  diff: (
    before: THeaderMeta,
    after: THeaderMeta
  ) => Readonly<{ after: THeaderPatch; before: THeaderPatch }> | null;
  hasFields: (input: Record<string, unknown>) => boolean;
  hasPendingWrites?: (id: string) => boolean;
  normalize: (input?: Record<string, unknown> | null) => THeaderMeta;
  normalizePatch?: (input: TUpdateInput) => Partial<TUpdateInput>;
  recordEditorStep?: (
    documentId: string,
    before: THeaderMeta,
    after: THeaderMeta
  ) => boolean;
  scheduleWrite?: (
    documentId: string,
    patch: TUpdateInput,
    send: (payload: TUpdateInput) => Promise<unknown>
  ) => Promise<unknown>;
  toUpdateInput?: (documentId: string, patch: THeaderPatch) => TUpdateInput;
}>;

/** Configurable labels and error copy for `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStoreMessages = Readonly<{
  archiveError?: string;
  archiveLabel?: string;
  createLabel?: string;
  duplicateLabel?: string;
  fieldPatchError?: string;
  headerPatchError?: string;
  moveError?: string;
  moveFailedToast?: string;
  moveLabel?: string;
  offlineMessage?: string;
  renameLabel?: string;
  restoreError?: string;
  restoreLabel?: string;
  updateHeaderLabel?: string;
}>;

/** Transport callbacks connecting `createWorkspaceDocumentStore` to cloud or guest backends. */
export type WorkspaceDocumentStoreTransport<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
> = Readonly<{
  archive: (client: TClient, documentId: string) => Promise<TArchiveResult>;
  duplicate: (client: TClient, documentId: string) => Promise<TDuplicateResult>;
  move: (
    client: TClient,
    input: TMoveInput
  ) => Promise<WorkspaceDocumentMoveResult | null | undefined>;
  restore: (client: TClient, documentId: string) => Promise<TRestoreResult>;
  update: (client: TClient, data: TUpdateInput) => Promise<unknown>;
}>;

/** Optional extension hooks for app-specific cache synchronization (such as linked databases). */
export type WorkspaceDocumentStoreHooks<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult,
> = Readonly<{
  onAfterArchive?: (
    client: TClient,
    result: TArchiveResult,
    documentId: string
  ) => void;
  onAfterDuplicate?: (client: TClient, created: TDuplicateResult) => void;
  onAfterInvalidateUpdate?: (
    client: TClient,
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onAfterPatch?: (
    client: TClient,
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onAfterRestore?: (
    client: TClient,
    result: TRestoreResult,
    documentId: string
  ) => void;
}>;

/** Options configuring `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStoreOptions<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput,
  THeaderMeta extends Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
> = Readonly<{
  header?: WorkspaceDocumentHeaderAdapter<
    TUpdateInput,
    THeaderMeta,
    THeaderPatch
  >;
  hooks?: WorkspaceDocumentStoreHooks<
    TClient,
    TUpdateInput,
    TArchiveResult,
    TRestoreResult,
    TDuplicateResult
  >;
  isGuestClient?: (client: TClient) => boolean;
  isNotFoundError?: (error: unknown) => boolean;
  isOnline?: () => boolean;
  labelForSettingPatch?: (
    patch: Partial<Pick<TUpdateInput, TSettingKey>>
  ) => string;
  listSources?: ReadonlyArray<WorkspaceDocumentListSourceDescriptor<TSummary>>;
  messages?: WorkspaceDocumentStoreMessages;
  notifyError?: (message: string) => void;
  queryKeys: WorkspaceDocumentQueryKeys;
  readCachedSettingFallback?: (
    summary: Partial<TSummary> | null,
    key: TSettingKey
  ) => TUpdateInput[TSettingKey] | undefined;
  recordHistory: (action: WorkspaceDocumentHistoryAction) => string;
  settingDefaultLabel?: string;
  settingKeys?: readonly TSettingKey[];
  settingLabels?: Partial<
    Record<TSettingKey, string | readonly [string, string]>
  >;
  summaryKeys?: ReadonlyArray<keyof TSummary>;
  transport: WorkspaceDocumentStoreTransport<
    TClient,
    TUpdateInput,
    TArchiveResult,
    TRestoreResult,
    TDuplicateResult,
    TMoveInput
  >;
  waitForCreation?: (client: TClient, documentId: string) => Promise<void>;
  whileSettled?: <T>(documentId: string, task: () => Promise<T>) => Promise<T>;
}>;

/** Optimistic rollback context returned by `archiveMutationOptions(client).onMutate`. */
export type WorkspaceArchiveMutationContext = Readonly<{
  id: string;
  previousDocument: unknown;
  previousDocuments: unknown;
}>;

/** Optimistic history context returned by `updateMutationOptions(client).onMutate`. */
export type WorkspaceUpdateMutationContext = Readonly<{
  pendingHistoryActions: readonly WorkspaceDocumentHistoryAction[];
}>;

/** Transactional optimistic document collection store returned by `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStore<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown>,
  THeaderPatch extends Record<string, unknown>,
  TArchiveResult,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
> = Readonly<{
  activeTitleFlushSlot: ActiveTitleFlushSlot;
  applyLocalSaveCache: (
    client: TClient,
    documentId: string,
    snapshot: Readonly<{ contentRich: unknown }>,
    saved: Readonly<{ revision: number; updatedAt: Date }>
  ) => void;
  applyPatch: (client: TClient, input: TUpdateInput) => void;
  archiveMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (data: {
      id: string;
    }) => Promise<TArchiveResult & { actionId: string }>;
    onError: (
      error: unknown,
      variables: { id: string },
      context: WorkspaceArchiveMutationContext | undefined
    ) => void;
    onMutate: (input: {
      id: string;
    }) => Promise<WorkspaceArchiveMutationContext>;
    onSuccess: (
      result: TArchiveResult & { actionId: string },
      input: { id: string }
    ) => void;
  }>;
  classifyReplayError: (error: unknown) => DocumentReplayErrorKind;
  createFallbackHeaderAction: (
    client: TClient,
    documentId: string,
    label: string,
    before: THeaderPatch,
    after: THeaderPatch
  ) => WorkspaceDocumentHistoryAction;
  duplicateMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (input: { id: string }) => Promise<TDuplicateResult>;
    onSuccess: (created: TDuplicateResult) => void;
  }>;
  enqueueWrite: <T>(id: string, task: () => Promise<T>) => Promise<T>;
  executeMove: (
    client: TClient,
    moveTransport: (
      data: TMoveInput
    ) => Promise<WorkspaceDocumentMoveResult | null | undefined>,
    input: {
      from?: string | null;
      id: string;
      index?: number;
      parentDocumentId?: string | null;
    }
  ) => Promise<boolean>;
  findCachedSummary: (
    client: TClient,
    documentId: string
  ) => Partial<TSummary> | null;
  flushPendingTitle: (documentId: string) => void;
  hasPendingWrite: (id: string) => boolean;
  invalidateArchive: (client: TClient, documentId?: string) => void;
  invalidateKeys: (
    client: TClient,
    keys: ReadonlyArray<readonly unknown[]>
  ) => void;
  invalidateOnError: (client: TClient, documentId: string) => void;
  invalidateUpdate: (client: TClient, input: TUpdateInput) => void;
  moveTransport: (
    client: TClient,
    data: TMoveInput
  ) => Promise<WorkspaceDocumentMoveResult | null | undefined>;
  recordArchiveHistory: (client: TClient, documentId: string) => string;
  recordCreateHistory: (
    client: TClient,
    documentId: string,
    label?: string
  ) => string;
  recordRestoreHistory: (client: TClient, documentId: string) => string;
  replayArchive: (
    client: TClient,
    documentId: string
  ) => Promise<DocumentReplayResult>;
  replayFieldPatch: (
    client: TClient,
    input: TUpdateInput
  ) => Promise<DocumentReplayResult>;
  replayHeaderPatch: (
    client: TClient,
    documentId: string,
    patch: THeaderPatch
  ) => Promise<DocumentReplayResult>;
  replayRestore: (
    client: TClient,
    documentId: string
  ) => Promise<DocumentReplayResult>;
  runReplay: (
    options: Readonly<{
      allowOffline?: boolean;
      errorMessage?: string;
      onError?: () => unknown;
      run: () => Promise<void>;
    }>
  ) => Promise<DocumentReplayResult>;
  updateMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (rawInput: TUpdateInput) => Promise<unknown>;
    onError: (error: unknown, input: TUpdateInput) => void;
    onMutate: (rawInput: TUpdateInput) => WorkspaceUpdateMutationContext;
    onSettled: (data: unknown, error: unknown, rawInput: TUpdateInput) => void;
    onSuccess: (
      data: unknown,
      variables: TUpdateInput,
      context: WorkspaceUpdateMutationContext | undefined
    ) => void;
  }>;
  updateTransport: (client: TClient, data: TUpdateInput) => Promise<unknown>;
}>;

/**
 * Creates a transactional optimistic document collection store that unifies
 * cache patching, rollback, coalesced header writes, serialized per-document
 * transport queues, field-aware invalidation, and undo/redo history replays.
 */
export const createWorkspaceDocumentStore = <
  TClient extends WorkspaceDocumentCacheLike = WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput =
    WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown> = Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput = never,
  THeaderMeta extends Record<string, unknown> = Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta> = Partial<THeaderMeta>,
  TArchiveResult = Record<string, unknown>,
  TRestoreResult = Record<string, unknown>,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null } = {
    id: string;
    parentDocumentId?: string | null;
  },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  } = { id: string; index?: number; parentDocumentId?: string | null },
>({
  header,
  hooks,
  isGuestClient,
  isNotFoundError,
  isOnline,
  labelForSettingPatch,
  listSources,
  messages = {},
  notifyError,
  queryKeys,
  readCachedSettingFallback,
  recordHistory,
  settingDefaultLabel,
  settingKeys = [],
  settingLabels,
  summaryKeys = [],
  transport,
  waitForCreation,
  whileSettled,
}: WorkspaceDocumentStoreOptions<
  TClient,
  TUpdateInput,
  TSummary,
  TSettingKey,
  THeaderMeta,
  THeaderPatch,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult,
  TMoveInput
>): WorkspaceDocumentStore<
  TClient,
  TUpdateInput,
  TSummary,
  THeaderPatch,
  TArchiveResult,
  TDuplicateResult,
  TMoveInput
> => {
  const writeQueue = createKeyedWriteQueue();
  const fallbackHeaderQueue = createCoalescingWriteQueue();
  const activeTitleFlushSlot: ActiveTitleFlushSlot = { current: null };
  const rootDocumentsKey = queryKeys.documents(null);

  const readDocumentsList = (data: unknown) =>
    (
      data as
        | { documents?: ReadonlyArray<Partial<TSummary> & { id: string }> }
        | undefined
    )?.documents;
  const resolvedListSources: ReadonlyArray<
    WorkspaceDocumentListSourceDescriptor<TSummary>
  > = listSources ?? [
    { queryKey: queryKeys.documentsKey, readItems: readDocumentsList },
    ...(queryKeys.favoritesKey
      ? [
          {
            defaults: { isFavorite: true } as unknown as Partial<TSummary>,
            queryKey: queryKeys.favoritesKey,
            readItems: readDocumentsList,
          },
        ]
      : []),
    ...(queryKeys.publishedKey
      ? [
          {
            queryKey: queryKeys.publishedKey,
            readItems: readDocumentsList,
          },
        ]
      : []),
    ...(queryKeys.templatesKey
      ? [
          {
            defaults: { isTemplate: true } as unknown as Partial<TSummary>,
            queryKey: queryKeys.templatesKey,
            readItems: (data: unknown) =>
              (
                data as
                  | {
                      templates?: ReadonlyArray<
                        Partial<TSummary> & { id: string }
                      >;
                    }
                  | undefined
              )?.templates,
          },
        ]
      : []),
    ...(queryKeys.searchKey
      ? [
          {
            queryKey: queryKeys.searchKey,
            readItems: (data: unknown) =>
              (
                data as
                  | {
                      hits?: ReadonlyArray<Partial<TSummary> & { id: string }>;
                    }
                  | undefined
              )?.hits,
          },
        ]
      : []),
  ];

  const resolveSettingLabel = (
    patch: Partial<Pick<TUpdateInput, TSettingKey>>
  ): string | undefined => {
    if (labelForSettingPatch) return labelForSettingPatch(patch);
    if (!settingLabels) return settingDefaultLabel;
    for (const key of settingKeys) {
      if (patch[key] !== undefined) {
        const entry = settingLabels[key];
        if (entry !== undefined) {
          return typeof entry === 'string'
            ? entry
            : patch[key]
              ? entry[0]
              : entry[1];
        }
      }
    }
    return settingDefaultLabel;
  };

  const scheduleHeader = (
    documentId: string,
    patch: TUpdateInput,
    send: (payload: TUpdateInput) => Promise<unknown>
  ) =>
    header?.scheduleWrite
      ? header.scheduleWrite(documentId, patch, send)
      : fallbackHeaderQueue.schedule(documentId, patch, send);

  const hasPendingHeader = (documentId: string) =>
    header?.hasPendingWrites
      ? header.hasPendingWrites(documentId)
      : fallbackHeaderQueue.hasPending(documentId);

  const normalizeInput = (input: TUpdateInput): TUpdateInput =>
    header?.hasFields(input) && header.normalizePatch
      ? { ...input, ...header.normalizePatch(input) }
      : input;

  const invalidateKeys = (
    client: TClient,
    keys: ReadonlyArray<readonly unknown[]>
  ) => {
    for (const queryKey of keys) {
      void client.invalidateQueries({ queryKey });
    }
  };

  const waitPendingIfCloud = async (client: TClient, documentId: string) => {
    if (isGuestClient?.(client)) return;
    await waitForCreation?.(client, documentId);
  };

  const updateTransport = async (client: TClient, data: TUpdateInput) => {
    await waitPendingIfCloud(client, data.id);
    return transport.update(client, data);
  };

  const moveTransport = async (client: TClient, data: TMoveInput) => {
    await waitPendingIfCloud(client, data.id);
    if (data.parentDocumentId) {
      await waitPendingIfCloud(client, data.parentDocumentId);
    }
    return transport.move(client, data);
  };

  const flushPendingTitle = (documentId: string) => {
    if (activeTitleFlushSlot.current?.documentId === documentId) {
      activeTitleFlushSlot.current.flush();
    }
  };

  const classifyReplayError = (error: unknown): DocumentReplayErrorKind =>
    classifyDocumentReplayError(error, isNotFoundError);

  const runReplay = (
    options: Readonly<{
      allowOffline?: boolean;
      errorMessage?: string;
      onError?: () => unknown;
      run: () => Promise<void>;
    }>
  ): Promise<DocumentReplayResult> =>
    runDocumentReplay({
      ...options,
      classifyError: classifyReplayError,
      isOnline,
      notifyError,
      offlineMessage: messages.offlineMessage,
    });

  const applyPatch = (client: TClient, input: TUpdateInput) => {
    const docKey = queryKeys.document(input.id);
    const parentDocumentId =
      client.getQueryData<WorkspaceDocumentQueryData>(docKey)?.document
        ?.parentDocumentId;

    const patchList = (listKey: readonly unknown[]) =>
      client.setQueryData<
        WorkspaceDocumentListQueryData<WorkspaceDocumentRecordLike>
      >(listKey, (old) =>
        old
          ? {
              ...old,
              documents: old.documents.map((doc) =>
                doc.id === input.id
                  ? mergeDefinedFields(input, doc, { omitNull: true })
                  : doc
              ),
            }
          : old
      );

    client.setQueryData<WorkspaceDocumentQueryData>(docKey, (old) =>
      old?.document
        ? {
            ...old,
            document: {
              ...mergeDefinedFields(input, old.document, { omitNull: true }),
            },
          }
        : old
    );

    patchList(rootDocumentsKey);
    if (parentDocumentId) {
      patchList(queryKeys.documents(parentDocumentId));
    }

    hooks?.onAfterPatch?.(client, input, parentDocumentId);
  };

  const invalidateUpdate = (client: TClient, input: TUpdateInput) => {
    const keys: Array<readonly unknown[]> = [];
    if (queryKeys.searchKey) keys.push(queryKeys.searchKey);

    if (header?.hasFields(input)) {
      keys.push(queryKeys.document(input.id));
      if (queryKeys.versions) keys.push(queryKeys.versions(input.id));
    }
    if (
      queryKeys.favoritesKey &&
      (input.isFavorite !== undefined ||
        input.title !== undefined ||
        input.icon !== undefined)
    ) {
      keys.push(queryKeys.favoritesKey);
    }
    if (
      queryKeys.publishedKey &&
      (input.isPublished !== undefined ||
        input.isFavorite !== undefined ||
        input.title !== undefined ||
        input.icon !== undefined)
    ) {
      keys.push(queryKeys.publishedKey);
    }
    if (
      input.title !== undefined ||
      input.icon !== undefined ||
      input.coverImage !== undefined
    ) {
      if (queryKeys.backlinksKey) keys.push(queryKeys.backlinksKey);
      keys.push(queryKeys.documentsKey);
      if (queryKeys.templatesKey) keys.push(queryKeys.templatesKey);
    }
    if (input.isTemplate !== undefined && queryKeys.templatesKey) {
      keys.push(queryKeys.templatesKey);
    }
    if (input.isFavorite !== undefined) {
      keys.push(queryKeys.documentsKey);
    }

    invalidateKeys(client, keys);

    const parentDocumentId = client.getQueryData<WorkspaceDocumentQueryData>(
      queryKeys.document(input.id)
    )?.document?.parentDocumentId;
    hooks?.onAfterInvalidateUpdate?.(client, input, parentDocumentId);
  };

  const invalidateOnError = (client: TClient, documentId: string) => {
    const keys: Array<readonly unknown[]> = [
      queryKeys.document(documentId),
      queryKeys.documentsKey,
    ];
    if (queryKeys.favoritesKey) keys.push(queryKeys.favoritesKey);
    if (queryKeys.publishedKey) keys.push(queryKeys.publishedKey);
    if (queryKeys.errorExtraKeys) keys.push(...queryKeys.errorExtraKeys);
    invalidateKeys(client, keys);
  };

  const invalidateArchive = (client: TClient, documentId?: string) => {
    const keys: Array<readonly unknown[]> = [queryKeys.documentsKey];
    if (queryKeys.backlinksKey) keys.push(queryKeys.backlinksKey);
    if (queryKeys.favoritesKey) keys.push(queryKeys.favoritesKey);
    if (queryKeys.publishedKey) keys.push(queryKeys.publishedKey);
    if (queryKeys.searchKey) keys.push(queryKeys.searchKey);
    if (queryKeys.templatesKey) keys.push(queryKeys.templatesKey);
    if (queryKeys.trashKey) keys.push(queryKeys.trashKey);
    if (documentId) keys.push(queryKeys.document(documentId));
    invalidateKeys(client, keys);
  };

  const findCachedSummary = (
    client: TClient,
    documentId: string
  ): Partial<TSummary> | null => {
    const sources: Array<CachedDocumentListSource<TSummary>> =
      resolvedListSources.map((source) => {
        const entries: CachedDocumentQueryEntry[] = client
          .getQueryCache()
          .findAll({ queryKey: source.queryKey })
          .map((query) => ({
            data: query.state.data,
            isInvalidated: query.state.isInvalidated,
            updatedAt: query.state.dataUpdatedAt,
          }));

        return {
          ...(source.defaults ? { defaults: source.defaults } : {}),
          entries,
          readItems: source.readItems,
        };
      });

    return findCachedDocumentSummary<TSummary>(
      documentId,
      sources,
      summaryKeys
    );
  };

  const replayFieldPatch = (
    client: TClient,
    input: TUpdateInput
  ): Promise<DocumentReplayResult> => {
    const normalized = normalizeInput(input);

    return runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.fieldPatchError,
      onError: () => invalidateOnError(client, normalized.id),
      run: async () => {
        await client.cancelQueries({
          queryKey: queryKeys.document(normalized.id),
        });
        applyPatch(client, normalized);
        await writeQueue.enqueue(normalized.id, () =>
          updateTransport(client, normalized)
        );
        invalidateUpdate(client, normalized);
      },
    });
  };

  const replayHeaderPatch = (
    client: TClient,
    documentId: string,
    patch: THeaderPatch
  ): Promise<DocumentReplayResult> => {
    const rawUpdate = header?.toUpdateInput
      ? header.toUpdateInput(documentId, patch)
      : ({ ...patch, id: documentId } as unknown as TUpdateInput);
    const normalized = normalizeInput(rawUpdate);

    return runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.headerPatchError,
      onError: () => invalidateOnError(client, documentId),
      run: async () => {
        void client.cancelQueries({ queryKey: queryKeys.document(documentId) });
        applyPatch(client, normalized);
        await scheduleHeader(documentId, normalized, (payload) =>
          updateTransport(client, payload)
        );
        invalidateUpdate(client, normalized);
      },
    });
  };

  const createFallbackHeaderAction = (
    client: TClient,
    documentId: string,
    label: string,
    before: THeaderPatch,
    after: THeaderPatch
  ): WorkspaceDocumentHistoryAction => {
    const mergeKey = headerPatchMergeKey(documentId, after);

    return {
      label,
      ...(mergeKey ? { mergeKey } : {}),
      redo: () => replayHeaderPatch(client, documentId, after),
      scopeKey: documentId,
      undo: () => replayHeaderPatch(client, documentId, before),
    };
  };

  const replayArchive = (
    client: TClient,
    documentId: string
  ): Promise<DocumentReplayResult> =>
    runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.archiveError,
      onError: () => invalidateArchive(client, documentId),
      run: async () => {
        const result = await writeQueue.enqueue(documentId, async () => {
          await waitPendingIfCloud(client, documentId);
          return transport.archive(client, documentId);
        });
        hooks?.onAfterArchive?.(client, result, documentId);
        invalidateArchive(client, documentId);
      },
    });

  const replayRestore = (
    client: TClient,
    documentId: string
  ): Promise<DocumentReplayResult> =>
    runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.restoreError,
      onError: () => invalidateArchive(client, documentId),
      run: async () => {
        const result = await writeQueue.enqueue(documentId, async () => {
          await waitPendingIfCloud(client, documentId);
          return transport.restore(client, documentId);
        });
        hooks?.onAfterRestore?.(client, result, documentId);
        invalidateArchive(client, documentId);
      },
    });

  const recordCreateHistory = (
    client: TClient,
    documentId: string,
    label = messages.createLabel
  ): string =>
    recordHistory({
      ...(label ? { label } : {}),
      redo: () => replayRestore(client, documentId),
      scopeKey: documentId,
      undo: () => replayArchive(client, documentId),
    });

  const recordRestoreHistory = (client: TClient, documentId: string): string =>
    recordHistory({
      ...(messages.restoreLabel ? { label: messages.restoreLabel } : {}),
      redo: () => replayRestore(client, documentId),
      scopeKey: documentId,
      undo: () => replayArchive(client, documentId),
    });

  const recordArchiveHistory = (client: TClient, documentId: string): string =>
    recordHistory({
      ...(messages.archiveLabel ? { label: messages.archiveLabel } : {}),
      redo: () => replayArchive(client, documentId),
      scopeKey: documentId,
      undo: () => replayRestore(client, documentId),
    });

  const updateMutationOptions = (client: TClient) => ({
    mutationFn: (rawInput: TUpdateInput) => {
      const data = normalizeInput(rawInput);

      if (header?.hasFields(data)) {
        return scheduleHeader(data.id, data, (payload) =>
          updateTransport(client, payload)
        );
      }

      return writeQueue.enqueue(data.id, () => updateTransport(client, data));
    },
    onError: (_error: unknown, input: TUpdateInput) => {
      invalidateOnError(client, input.id);
    },
    onMutate: (rawInput: TUpdateInput): WorkspaceUpdateMutationContext => {
      const input = normalizeInput(rawInput);
      const touchesHeader = Boolean(header?.hasFields(input));
      const docKey = queryKeys.document(input.id);

      if (touchesHeader && input.title === undefined) {
        flushPendingTitle(input.id);
      }

      const beforeDoc =
        client.getQueryData<WorkspaceDocumentQueryData>(docKey)?.document;
      const beforeListItem = beforeDoc
        ? null
        : findCachedSummary(client, input.id);
      const beforeHeader =
        touchesHeader && header
          ? header.normalize(beforeDoc ?? beforeListItem)
          : null;

      const {
        after: afterSettings,
        before: beforeSettings,
        hasChanges: hasSettingChanges,
      } = diffDocumentFields<TUpdateInput, TSettingKey>(
        settingKeys,
        (key) =>
          beforeDoc != null
            ? (beforeDoc[key as string] as TUpdateInput[TSettingKey])
            : readCachedSettingFallback?.(beforeListItem, key),
        input
      );

      void client.cancelQueries({ queryKey: queryKeys.documentsKey });
      void client.cancelQueries({ queryKey: docKey });
      applyPatch(client, input);

      const pendingHistoryActions: WorkspaceDocumentHistoryAction[] = [];

      if (touchesHeader && header && beforeHeader) {
        const afterHeader = header.normalize({
          ...beforeHeader,
          ...input,
        });
        const recordedOnEditor =
          header.recordEditorStep?.(input.id, beforeHeader, afterHeader) ??
          false;

        if (!recordedOnEditor) {
          const diff = header.diff(beforeHeader, afterHeader);

          if (diff) {
            const diffKeys = Object.keys(diff.after);
            const label =
              diffKeys.length === 1 && diffKeys[0] === 'title'
                ? (messages.renameLabel ?? '')
                : (messages.updateHeaderLabel ?? '');
            pendingHistoryActions.push(
              createFallbackHeaderAction(
                client,
                input.id,
                label,
                diff.before,
                diff.after
              )
            );
          }
        }
      }

      if (hasSettingChanges) {
        const label = resolveSettingLabel(afterSettings);
        pendingHistoryActions.push({
          ...(label ? { label } : {}),
          redo: () =>
            replayFieldPatch(client, {
              ...afterSettings,
              id: input.id,
            } as TUpdateInput),
          scopeKey: input.id,
          undo: () =>
            replayFieldPatch(client, {
              ...beforeSettings,
              id: input.id,
            } as TUpdateInput),
        });
      }

      return { pendingHistoryActions };
    },
    onSettled: (_data: unknown, _error: unknown, rawInput: TUpdateInput) => {
      const input = normalizeInput(rawInput);

      if (header?.hasFields(input) && hasPendingHeader(input.id)) {
        return;
      }

      invalidateUpdate(client, input);
    },
    onSuccess: (
      _data: unknown,
      _variables: TUpdateInput,
      context: WorkspaceUpdateMutationContext | undefined
    ) => {
      for (const action of context?.pendingHistoryActions ?? []) {
        recordHistory(action);
      }
    },
  });

  const archiveMutationOptions = (client: TClient) => ({
    mutationFn: async (data: { id: string }) => {
      const result = await writeQueue.enqueue(data.id, async () => {
        await waitPendingIfCloud(client, data.id);
        return transport.archive(client, data.id);
      });
      const actionId = recordArchiveHistory(client, data.id);

      return { ...result, actionId };
    },
    onError: (
      _error: unknown,
      _variables: { id: string },
      context: WorkspaceArchiveMutationContext | undefined
    ) => {
      if (context?.previousDocuments) {
        client.setQueryData(rootDocumentsKey, context.previousDocuments);
      }
      if (context?.previousDocument) {
        client.setQueryData(
          queryKeys.document(context.id),
          context.previousDocument
        );
      }
    },
    onMutate: async (input: {
      id: string;
    }): Promise<WorkspaceArchiveMutationContext> => {
      const docKey = queryKeys.document(input.id);

      await Promise.all([
        client.cancelQueries({ queryKey: queryKeys.documentsKey }),
        client.cancelQueries({ queryKey: docKey }),
      ]);

      const previousDocuments = client.getQueryData(rootDocumentsKey);
      const previousDocument = client.getQueryData(docKey);

      client.setQueryData<WorkspaceDocumentListQueryData>(
        rootDocumentsKey,
        (old) =>
          old
            ? {
                ...old,
                documents: old.documents.filter((doc) => doc.id !== input.id),
              }
            : old
      );
      client.setQueryData<WorkspaceDocumentQueryData>(docKey, (old) =>
        old?.document
          ? { ...old, document: { ...old.document, isArchived: true } }
          : old
      );

      return { id: input.id, previousDocument, previousDocuments };
    },
    onSuccess: (
      result: TArchiveResult & { actionId: string },
      input: { id: string }
    ) => {
      hooks?.onAfterArchive?.(client, result, input.id);
      invalidateArchive(client, input.id);
    },
  });

  const duplicateMutationOptions = (client: TClient) => ({
    mutationFn: async ({ id }: { id: string }) => {
      const run = () => transport.duplicate(client, id);
      await waitPendingIfCloud(client, id);
      return whileSettled ? whileSettled(id, run) : run();
    },
    onSuccess: (created: TDuplicateResult) => {
      const keys: Array<readonly unknown[]> = [queryKeys.documentsKey];
      if (queryKeys.backlinksKey) keys.push(queryKeys.backlinksKey);
      if (queryKeys.moveTargetsKey) keys.push(queryKeys.moveTargetsKey);
      if (queryKeys.searchKey) keys.push(queryKeys.searchKey);
      invalidateKeys(client, keys);
      hooks?.onAfterDuplicate?.(client, created);
      recordCreateHistory(client, created.id, messages.duplicateLabel);
    },
  });

  const executeMove = (
    client: TClient,
    customMoveTransport: (
      data: TMoveInput
    ) => Promise<WorkspaceDocumentMoveResult | null | undefined>,
    {
      from,
      ...input
    }: {
      from?: string | null;
      id: string;
      index?: number;
      parentDocumentId?: string | null;
    }
  ): Promise<boolean> => {
    const listKeyFor = (parentId: string | null) =>
      queryKeys.documents(parentId ?? undefined);
    const fromKey = listKeyFor(from ?? null);
    const toKey = listKeyFor(input.parentDocumentId ?? null);

    return executeWorkspaceDocumentMove({
      applyLists: ({ nextFrom, nextTo }) => {
        if (nextFrom) {
          client.setQueryData<WorkspaceDocumentListQueryData>(fromKey, (old) =>
            old ? { ...old, documents: nextFrom } : old
          );
        }
        if (nextTo) {
          client.setQueryData<WorkspaceDocumentListQueryData>(toKey, (old) =>
            old ? { ...old, documents: nextTo } : old
          );
        }
      },
      cancelLists: async () => {
        await Promise.all([
          client.cancelQueries({ queryKey: fromKey }),
          client.cancelQueries({ queryKey: toKey }),
        ]);
      },
      enqueue: writeQueue.enqueue,
      fromParentId: from,
      id: input.id,
      index: input.index,
      invalidateParents: (parentIds) => {
        const keys: Array<readonly unknown[]> = [
          ...parentIds.map(listKeyFor),
          queryKeys.document(input.id),
        ];
        if (queryKeys.moveTargetsKey) keys.push(queryKeys.moveTargetsKey);
        invalidateKeys(client, keys);
      },
      moveLabel: messages.moveLabel,
      moveTransport: (moveInput) =>
        customMoveTransport(moveInput as unknown as TMoveInput),
      onError: (error) => {
        const message =
          (error instanceof Error && error.message) || messages.moveFailedToast;
        if (message) notifyError?.(message);
      },
      readLists: () => {
        const previousFrom =
          client.getQueryData<WorkspaceDocumentListQueryData>(fromKey);
        const previousTo =
          client.getQueryData<WorkspaceDocumentListQueryData>(toKey);

        return {
          fromList: previousFrom?.documents,
          rollback: () => {
            client.setQueryData(fromKey, previousFrom);
            client.setQueryData(toKey, previousTo);
          },
          toList: previousTo?.documents,
        };
      },
      recordHistory: (action) => {
        recordHistory(action);
      },
      runReplay: ({ onError, run }) =>
        runReplay({
          allowOffline: isGuestClient?.(client) ?? false,
          errorMessage: messages.moveError,
          onError,
          run,
        }),
      toParentId: input.parentDocumentId,
    });
  };

  const applyLocalSaveCache = (
    client: TClient,
    documentId: string,
    snapshot: Readonly<{ contentRich: unknown }>,
    saved: Readonly<{ revision: number; updatedAt: Date }>
  ) => {
    client.setQueryData<WorkspaceDocumentQueryData>(
      queryKeys.document(documentId),
      (old) =>
        old?.document
          ? {
              ...old,
              document: {
                ...old.document,
                contentRich: snapshot.contentRich,
                revision: saved.revision,
                updatedAt: saved.updatedAt,
              },
            }
          : old
    );
    const keys: Array<readonly unknown[]> = [];
    if (queryKeys.backlinksKey) keys.push(queryKeys.backlinksKey);
    if (queryKeys.searchKey) keys.push(queryKeys.searchKey);
    invalidateKeys(client, keys);
  };

  return {
    activeTitleFlushSlot,
    applyLocalSaveCache,
    applyPatch,
    archiveMutationOptions,
    classifyReplayError,
    createFallbackHeaderAction,
    duplicateMutationOptions,
    enqueueWrite: writeQueue.enqueue,
    executeMove,
    findCachedSummary,
    flushPendingTitle,
    hasPendingWrite: writeQueue.hasPending,
    invalidateArchive,
    invalidateKeys,
    invalidateOnError,
    invalidateUpdate,
    moveTransport,
    recordArchiveHistory,
    recordCreateHistory,
    recordRestoreHistory,
    replayArchive,
    replayFieldPatch,
    replayHeaderPatch,
    replayRestore,
    runReplay,
    updateMutationOptions,
    updateTransport,
  };
};
