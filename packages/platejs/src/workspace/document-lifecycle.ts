/** Classification of an error thrown during a history-replayed document mutation. */
export type DocumentReplayErrorKind = 'blocked' | 'not_found';

/** Outcome returned to a history coordinator after replaying a document mutation. */
export type DocumentReplayResult = 'applied' | 'blocked' | 'skipped';

/** Structural undo/redo action compatible with `platejs/history`'s `HistoryCoordinatorAction`. */
export type WorkspaceDocumentHistoryAction = Readonly<{
  label: string;
  mergeKey?: string;
  redo: () => DocumentReplayResult | Promise<DocumentReplayResult>;
  scopeKey: string | null;
  undo: () => DocumentReplayResult | Promise<DocumentReplayResult>;
}>;

/** Per-document serialized async write queue that never leaks unhandled rejections. */
export type DocumentWriteQueue = Readonly<{
  enqueue: <T>(documentId: string, task: () => Promise<T>) => Promise<T>;
  hasPending: (documentId: string) => boolean;
}>;

/** Creates a per-document FIFO write queue that keeps running after task rejections. */
export const createDocumentWriteQueue = (): DocumentWriteQueue => {
  const queues = new Map<string, Promise<unknown>>();

  const enqueue = <T>(
    documentId: string,
    task: () => Promise<T>
  ): Promise<T> => {
    const prev = queues.get(documentId) ?? Promise.resolve();
    const next = prev.then(task);
    const tail = next
      .then(
        () => {},
        () => {}
      )
      .finally(() => {
        if (queues.get(documentId) === tail) {
          queues.delete(documentId);
        }
      });

    queues.set(documentId, tail);

    return next;
  };

  return {
    enqueue,
    hasPending: (documentId) => queues.has(documentId),
  };
};

/** Classifies a replay failure as `'not_found'` (skippable) or `'blocked'`. */
export const classifyDocumentReplayError = (
  error: unknown,
  isNotFound?: (error: unknown) => boolean
): DocumentReplayErrorKind => {
  if (isNotFound) {
    return isNotFound(error) ? 'not_found' : 'blocked';
  }

  return typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'NOT_FOUND'
    ? 'not_found'
    : 'blocked';
};

/** Options for executing a history-replayed document mutation with offline/error handling. */
export type RunDocumentReplayOptions = Readonly<{
  allowOffline?: boolean;
  classifyError?: (error: unknown) => DocumentReplayErrorKind;
  errorMessage: string;
  isOnline?: () => boolean;
  notifyError?: (message: string) => void;
  offlineMessage?: string;
  onError?: () => unknown;
  run: () => Promise<void>;
}>;

const DEFAULT_OFFLINE_MESSAGE =
  'Change not saved because the browser is offline.';

/** Runs a document replay step with offline gating, error cleanup, and `'skipped'`/`'blocked'` mapping. */
export const runDocumentReplay = async ({
  allowOffline = false,
  classifyError = classifyDocumentReplayError,
  errorMessage,
  isOnline,
  notifyError,
  offlineMessage = DEFAULT_OFFLINE_MESSAGE,
  onError,
  run,
}: RunDocumentReplayOptions): Promise<DocumentReplayResult> => {
  if (!allowOffline && isOnline && !isOnline()) {
    notifyError?.(offlineMessage);
    return 'blocked';
  }

  try {
    await run();
  } catch (error) {
    await onError?.();
    if (classifyError(error) === 'not_found') {
      return 'skipped';
    }
    notifyError?.(errorMessage);
    return 'blocked';
  }

  return 'applied';
};

/** Pure immutable shallow merge of defined keys from `patch` onto `target`. */
export const mergeDefinedDocumentFields = <
  TPatch extends Record<string, unknown>,
  TTarget extends Record<string, unknown>,
>(
  patch: TPatch,
  target: TTarget,
  options?: Readonly<{ omitNull?: boolean }>
): TTarget => {
  const omitNull = options?.omitNull ?? true;
  const shouldDrop = (value: unknown) =>
    omitNull ? value === undefined : value === null || value === undefined;
  const merged: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(patch)) {
    merged[key] = value;
  }
  for (const [key, value] of Object.entries(target)) {
    if (shouldDrop(merged[key])) {
      merged[key] = value;
    }
  }
  for (const key of Object.keys(merged)) {
    if (shouldDrop(merged[key])) {
      delete merged[key];
    }
  }

  return merged as TTarget;
};

/** Minimal query-cache adapter compatible with TanStack Query's `QueryClient`. */
export type DocumentQueryCacheAdapter = Readonly<{
  cancel: (queryKey: readonly unknown[]) => Promise<void> | void;
  findAll: (
    queryKey: readonly unknown[]
  ) => readonly CachedDocumentQueryEntry[];
  get: <T>(queryKey: readonly unknown[]) => T | undefined;
  invalidate: (queryKey: readonly unknown[]) => Promise<void> | void;
  set: <T>(
    queryKey: readonly unknown[],
    updater: (old: T | undefined) => T | undefined
  ) => void;
}>;

/** Query keys used by `createDocumentCacheBridge` across workspace views. */
export type DocumentCacheKeys = Readonly<{
  backlinks: readonly unknown[];
  document: (documentId: string) => readonly unknown[];
  documents: (parentDocumentId?: string) => readonly unknown[];
  documentsRoot: readonly unknown[];
  extraErrorKeys?: ReadonlyArray<readonly unknown[]>;
  favorites: readonly unknown[];
  moveTargets: readonly unknown[];
  published: readonly unknown[];
  search: readonly unknown[];
  templates: readonly unknown[];
  trash: readonly unknown[];
  versions: (documentId: string) => readonly unknown[];
}>;

/** Options configuring `createDocumentCacheBridge`. */
export type DocumentCacheBridgeOptions<
  TUpdateInput extends {
    coverImage?: unknown;
    icon?: unknown;
    id: string;
    isFavorite?: unknown;
    isPublished?: unknown;
    isTemplate?: unknown;
    title?: unknown;
  },
  TListDoc extends {
    isFavorite?: boolean;
    isTemplate?: boolean;
  } & Record<string, unknown>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null },
> = Readonly<{
  adapter: DocumentQueryCacheAdapter;
  hasHeaderFields: (input: TUpdateInput) => boolean;
  keys: DocumentCacheKeys;
  listSummaryKeys: ReadonlyArray<keyof TListDoc>;
  onAfterInvalidateUpdate?: (
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onAfterPatch?: (
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onArchived?: (result: TArchiveResult, documentId: string) => void;
  onDuplicated?: (created: TDuplicateResult) => void;
  onRestored?: (result: TRestoreResult, documentId: string) => void;
}>;

/**
 * Builds a complete optimistic cache bridge for `createDocumentLifecycleController`
 * over any `DocumentQueryCacheAdapter` (such as TanStack Query).
 */
export const createDocumentCacheBridge = <
  TUpdateInput extends {
    coverImage?: unknown;
    icon?: unknown;
    id: string;
    isFavorite?: unknown;
    isPublished?: unknown;
    isTemplate?: unknown;
    title?: unknown;
  },
  TDoc extends {
    id: string;
    isArchived?: boolean;
    parentDocumentId?: string | null;
  },
  TListDoc extends {
    isFavorite?: boolean;
    isTemplate?: boolean;
  } & Record<string, unknown>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string; parentDocumentId?: string | null },
>({
  adapter,
  hasHeaderFields,
  keys,
  listSummaryKeys,
  onAfterInvalidateUpdate,
  onAfterPatch,
  onArchived,
  onDuplicated,
  onRestored,
}: DocumentCacheBridgeOptions<
  TUpdateInput,
  TListDoc,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult
>) => {
  type DocQueryData = { document?: TDoc | null };
  type ListQueryData = { documents: Array<TDoc & { id: string }> };

  const rootListKey = keys.documents(undefined);
  const invalidateMany = (queryKeys: ReadonlyArray<readonly unknown[]>) => {
    for (const key of queryKeys) void adapter.invalidate(key);
  };

  const getDocument = (documentId: string): TDoc | undefined =>
    adapter.get<DocQueryData>(keys.document(documentId))?.document ?? undefined;

  const patchList = (
    listKey: readonly unknown[],
    input: TUpdateInput
  ): void => {
    adapter.set<ListQueryData>(listKey, (old) =>
      old
        ? {
            ...old,
            documents: old.documents.map((doc) =>
              doc.id === input.id
                ? mergeDefinedDocumentFields(input, doc, { omitNull: true })
                : doc
            ),
          }
        : old
    );
  };

  const applyPatch = (input: TUpdateInput): void => {
    const docKey = keys.document(input.id);
    const parentId =
      adapter.get<DocQueryData>(docKey)?.document?.parentDocumentId;

    adapter.set<DocQueryData>(docKey, (old) =>
      old?.document
        ? {
            ...old,
            document: mergeDefinedDocumentFields(input, old.document, {
              omitNull: true,
            }),
          }
        : old
    );
    patchList(rootListKey, input);
    if (parentId) patchList(keys.documents(parentId), input);
    onAfterPatch?.(input, parentId);
  };

  const invalidateUpdate = (input: TUpdateInput): void => {
    const scopeMap: Record<DocumentCacheScope, readonly unknown[]> = {
      backlinks: keys.backlinks,
      document: keys.document(input.id),
      documents: keys.documentsRoot,
      favorites: keys.favorites,
      moveTargets: keys.moveTargets,
      published: keys.published,
      search: keys.search,
      templates: keys.templates,
      trash: keys.trash,
      versions: keys.versions(input.id),
    };
    const scopes = getDocumentUpdateInvalidationScopes(input, {
      hasHeaderFields: hasHeaderFields(input),
    });

    invalidateMany(scopes.map((scope) => scopeMap[scope]));
    const parentId = adapter.get<DocQueryData>(keys.document(input.id))
      ?.document?.parentDocumentId;
    onAfterInvalidateUpdate?.(input, parentId);
  };

  const invalidateArchive = (documentId?: string): void => {
    invalidateMany([
      keys.backlinks,
      keys.documentsRoot,
      keys.favorites,
      keys.published,
      keys.search,
      keys.templates,
      keys.trash,
      ...(documentId ? [keys.document(documentId)] : []),
    ]);
  };

  const invalidateError = (documentId: string): void => {
    invalidateMany([
      keys.document(documentId),
      keys.documentsRoot,
      keys.favorites,
      keys.published,
      ...(keys.extraErrorKeys ?? []),
    ]);
  };

  const invalidateDuplicate = (created: TDuplicateResult): void => {
    invalidateMany([
      keys.backlinks,
      keys.documentsRoot,
      keys.moveTargets,
      keys.search,
    ]);
    onDuplicated?.(created);
  };

  const invalidateMove = ({
    from,
    id,
    parentDocumentId,
  }: DocumentMoveParams): void => {
    invalidateMany([
      keys.documents(from ?? undefined),
      keys.documents(parentDocumentId ?? undefined),
      keys.moveTargets,
      keys.document(id),
    ]);
  };

  const findListDocument = (documentId: string): Partial<TListDoc> | null => {
    const readDocs = (data: unknown) =>
      (
        data as
          | { documents?: ReadonlyArray<Partial<TListDoc> & { id: string }> }
          | undefined
      )?.documents;

    return findCachedDocumentSummary<TListDoc>(
      documentId,
      [
        { entries: adapter.findAll(keys.documentsRoot), readItems: readDocs },
        {
          defaults: { isFavorite: true } as Partial<TListDoc>,
          entries: adapter.findAll(keys.favorites),
          readItems: readDocs,
        },
        { entries: adapter.findAll(keys.published), readItems: readDocs },
        {
          defaults: { isTemplate: true } as Partial<TListDoc>,
          entries: adapter.findAll(keys.templates),
          readItems: (data) =>
            (
              data as
                | {
                    templates?: ReadonlyArray<
                      Partial<TListDoc> & { id: string }
                    >;
                  }
                | undefined
            )?.templates,
        },
        {
          entries: adapter.findAll(keys.search),
          readItems: (data) =>
            (
              data as
                | { hits?: ReadonlyArray<Partial<TListDoc> & { id: string }> }
                | undefined
            )?.hits,
        },
      ],
      listSummaryKeys
    );
  };

  const prepareArchiveOptimistic = async (
    documentId: string
  ): Promise<() => void> => {
    const docKey = keys.document(documentId);
    await Promise.all([
      adapter.cancel(keys.documentsRoot),
      adapter.cancel(docKey),
    ]);
    const previousDocuments = adapter.get<ListQueryData>(rootListKey);
    const previousDocument = adapter.get<DocQueryData>(docKey);

    adapter.set<ListQueryData>(rootListKey, (old) =>
      old
        ? {
            ...old,
            documents: old.documents.filter((doc) => doc.id !== documentId),
          }
        : old
    );
    adapter.set<DocQueryData>(docKey, (old) =>
      old?.document
        ? { ...old, document: { ...old.document, isArchived: true } }
        : old
    );

    return () => {
      if (previousDocuments !== undefined) {
        adapter.set(rootListKey, () => previousDocuments);
      }
      if (previousDocument !== undefined) {
        adapter.set(docKey, () => previousDocument);
      }
    };
  };

  const prepareMoveOptimistic = async ({
    from,
    id,
    index,
    parentDocumentId,
  }: DocumentMoveParams): Promise<{
    previousIndex: number;
    rollback: () => void;
  }> => {
    const fromParent = from ?? undefined;
    const toParent = parentDocumentId ?? undefined;
    const fromKey = keys.documents(fromParent);
    const toKey = keys.documents(toParent);

    await Promise.all([adapter.cancel(fromKey), adapter.cancel(toKey)]);
    const previousFrom = adapter.get<ListQueryData>(fromKey);
    const previousTo = adapter.get<ListQueryData>(toKey);
    const { nextFrom, nextTo, previousIndex } = moveDocumentInLists(
      previousFrom?.documents,
      previousTo?.documents,
      { id, index, sameParent: fromParent === toParent }
    );

    if (fromParent !== toParent && nextFrom) {
      adapter.set<ListQueryData>(fromKey, (old) =>
        old ? { ...old, documents: nextFrom } : old
      );
    }
    if (nextTo) {
      adapter.set<ListQueryData>(toKey, (old) =>
        old ? { ...old, documents: nextTo } : old
      );
    }

    return {
      previousIndex,
      rollback: () => {
        adapter.set(fromKey, () => previousFrom);
        adapter.set(toKey, () => previousTo);
      },
    };
  };

  return {
    applyPatch,
    cancelDocument: (documentId: string) =>
      adapter.cancel(keys.document(documentId)),
    cancelList: () => adapter.cancel(keys.documentsRoot),
    findListDocument,
    getDocument,
    invalidateArchive,
    invalidateDuplicate,
    invalidateError,
    invalidateMove,
    invalidateUpdate,
    onArchived,
    onRestored,
    prepareArchiveOptimistic,
    prepareMoveOptimistic,
  };
};

/** Logical cache scopes invalidated after document mutations. */
export type DocumentCacheScope =
  | 'backlinks'
  | 'document'
  | 'documents'
  | 'favorites'
  | 'moveTargets'
  | 'published'
  | 'search'
  | 'templates'
  | 'trash'
  | 'versions';

/** Computes the deduplicated cache scopes that must be invalidated for a document update patch. */
export const getDocumentUpdateInvalidationScopes = (
  input: Readonly<{
    coverImage?: unknown;
    icon?: unknown;
    isFavorite?: unknown;
    isPublished?: unknown;
    isTemplate?: unknown;
    title?: unknown;
  }>,
  options?: Readonly<{ hasHeaderFields?: boolean }>
): readonly DocumentCacheScope[] => {
  const scopes = new Set<DocumentCacheScope>(['search']);

  if (options?.hasHeaderFields) {
    scopes.add('document');
    scopes.add('versions');
  }
  if (
    input.isFavorite !== undefined ||
    input.title !== undefined ||
    input.icon !== undefined
  ) {
    scopes.add('favorites');
  }
  if (
    input.isPublished !== undefined ||
    input.isFavorite !== undefined ||
    input.title !== undefined ||
    input.icon !== undefined
  ) {
    scopes.add('published');
  }
  if (
    input.title !== undefined ||
    input.icon !== undefined ||
    input.coverImage !== undefined
  ) {
    scopes.add('backlinks');
    scopes.add('documents');
    scopes.add('templates');
  }
  if (input.isTemplate !== undefined) {
    scopes.add('templates');
  }
  if (input.isFavorite !== undefined) {
    scopes.add('documents');
  }

  return [...scopes];
};

/** Returns a human-readable history label for a workspace page-settings patch. */
export const labelForDocumentSettingPatch = (
  patch: Readonly<{
    fullWidth?: boolean;
    isFavorite?: boolean;
    isTemplate?: boolean;
    lockPage?: boolean;
    showBacklinks?: boolean;
    smallText?: boolean;
    textStyle?: unknown;
    toc?: boolean;
  }>
): string => {
  if (patch.lockPage !== undefined) {
    return patch.lockPage ? 'Lock page' : 'Unlock page';
  }
  if (patch.isFavorite !== undefined) {
    return patch.isFavorite ? 'Add to Favorites' : 'Remove from Favorites';
  }
  if (patch.isTemplate !== undefined) {
    return patch.isTemplate ? 'Save as template' : 'Remove from templates';
  }
  if (patch.fullWidth !== undefined) return 'Toggle full width';
  if (patch.smallText !== undefined) return 'Toggle small text';
  if (patch.textStyle !== undefined) return 'Change font style';
  if (patch.toc !== undefined) return 'Toggle table of contents';
  if (patch.showBacklinks !== undefined) return 'Toggle backlinks';

  return 'Update page settings';
};

/** Returns a coalescing history merge key for single-field header patches, or `undefined` for multi-field patches. */
export const headerPatchMergeKey = (
  documentId: string,
  patch: Readonly<Record<string, unknown>>
): string | undefined => {
  const keys = Object.keys(patch);

  return keys.length === 1 ? `header:${documentId}\0${keys[0]}` : undefined;
};

/** One cached query snapshot entry scanned by `findCachedDocumentSummary`. */
export type CachedDocumentQueryEntry = Readonly<{
  data: unknown;
  isInvalidated?: boolean;
  updatedAt: number;
}>;

/** One priority-ordered cache source scanned by `findCachedDocumentSummary`. */
export type CachedDocumentListSource<TSummary extends Record<string, unknown>> =
  Readonly<{
    defaults?: Partial<TSummary>;
    entries: readonly CachedDocumentQueryEntry[];
    readItems: (
      data: unknown
    ) => ReadonlyArray<Partial<TSummary> & { id: string }> | undefined;
  }>;

/**
 * Merges cached metadata for `documentId` across priority-ordered list sources,
 * preferring fresh non-invalidated entries newest-first and falling back to
 * invalidated entries only for fields still missing.
 */
export const findCachedDocumentSummary = <
  TSummary extends Record<string, unknown>,
>(
  documentId: string,
  sources: ReadonlyArray<CachedDocumentListSource<TSummary>>,
  keys: ReadonlyArray<keyof TSummary>
): Partial<TSummary> | null => {
  let merged: Partial<TSummary> | null = null;

  for (const includeInvalidated of [false, true]) {
    for (const source of sources) {
      const entries = source.entries
        .filter((entry) => Boolean(entry.isInvalidated) === includeInvalidated)
        .toSorted((a, b) => b.updatedAt - a.updatedAt);

      for (const entry of entries) {
        const found = source
          .readItems(entry.data)
          ?.find((item) => item.id === documentId);
        if (!found) continue;

        const candidate: Partial<TSummary> = {
          ...source.defaults,
          ...found,
        };
        const next: Partial<TSummary> = merged ? { ...merged } : {};
        for (const key of keys) {
          if (next[key] === undefined && candidate[key] !== undefined) {
            next[key] = candidate[key];
          }
        }
        merged = next;
      }
    }
  }

  return merged;
};

/** Pure immutable list move computation for optimistic document drag/move updates. */
export const moveDocumentInLists = <T extends { id: string }>(
  fromList: readonly T[] | undefined,
  toList: readonly T[] | undefined,
  {
    id,
    index,
    sameParent,
  }: Readonly<{
    id: string;
    index?: number;
    sameParent: boolean;
  }>
): Readonly<{
  moved: T | undefined;
  nextFrom: T[] | undefined;
  nextTo: T[] | undefined;
  previousIndex: number;
}> => {
  const previousIndex = fromList?.findIndex((doc) => doc.id === id) ?? -1;
  const moved = previousIndex >= 0 ? fromList?.[previousIndex] : undefined;
  const nextFrom =
    !sameParent && fromList
      ? fromList.filter((doc) => doc.id !== id)
      : fromList
        ? [...fromList]
        : undefined;

  let nextTo: T[] | undefined;
  if (moved && toList) {
    const rest = toList.filter((doc) => doc.id !== id);
    rest.splice(index ?? rest.length, 0, moved);
    nextTo = rest;
  }

  return { moved, nextFrom, nextTo, previousIndex };
};

/** Shared active-flush slot coordinating title bursts across multiple input mounts. */
export type ActiveTitleFlushSlot = {
  current: { documentId: string; flush: () => void } | null;
};

/** Handle returned by `createDocumentTitleBurstController`. */
export type DocumentTitleBurstController = Readonly<{
  cancel: (input: { id: string; title: string }) => void;
  dispose: () => void;
  flush: () => void;
  update: (input: { id: string; title: string }) => void;
}>;

/** Options configuring `createDocumentTitleBurstController`. */
export type DocumentTitleBurstOptions = Readonly<{
  activeSlot?: ActiveTitleFlushSlot;
  applyOptimistic: (input: { id: string; title: string }) => void;
  createFallbackAction: (
    documentId: string,
    beforeTitle: string | null,
    afterTitle: string | null
  ) => WorkspaceDocumentHistoryAction;
  debounceMs?: number;
  normalizeTitle: (title: string | null | undefined) => string | null;
  persistTitle: (
    documentId: string,
    title: string,
    fallbackAction?: WorkspaceDocumentHistoryAction | null
  ) => void;
  readCachedTitle: (documentId: string) => string | null | undefined;
  recordEditorStep: (
    documentId: string,
    beforeTitle: string | null,
    afterTitle: string | null
  ) => boolean;
  registerHistoryFlush?: (
    documentId: string,
    flush: () => void
  ) => (() => void) | null;
}>;

/**
 * Coalesces rapid title keystrokes into one debounced save and one undo/redo step,
 * flushing cleanly across document switches, header edits, and Escape cancellations.
 */
export const createDocumentTitleBurstController = ({
  activeSlot,
  applyOptimistic,
  createFallbackAction,
  debounceMs = 500,
  normalizeTitle,
  persistTitle,
  readCachedTitle,
  recordEditorStep,
  registerHistoryFlush,
}: DocumentTitleBurstOptions): DocumentTitleBurstController => {
  let pendingBurst: {
    beforeTitle: string | null;
    documentId: string;
    latestTitle: string;
  } | null = null;
  let disposeHistoryFlush: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const commitBurst = () => {
    disposeHistoryFlush?.();
    disposeHistoryFlush = null;
    const burst = pendingBurst;
    if (!burst) return;

    pendingBurst = null;
    if (activeSlot?.current?.documentId === burst.documentId) {
      activeSlot.current = null;
    }

    const afterTitle = normalizeTitle(burst.latestTitle);
    if (burst.beforeTitle === afterTitle) return;

    const recordedOnEditor = recordEditorStep(
      burst.documentId,
      burst.beforeTitle,
      afterTitle
    );
    const fallbackAction = recordedOnEditor
      ? null
      : createFallbackAction(burst.documentId, burst.beforeTitle, afterTitle);

    persistTitle(burst.documentId, burst.latestTitle, fallbackAction);
  };

  const flush = () => {
    cancelTimer();
    commitBurst();
  };

  const scheduleCommit = () => {
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      commitBurst();
    }, debounceMs);
  };

  const cancel = (input: { id: string; title: string }) => {
    cancelTimer();
    disposeHistoryFlush?.();
    disposeHistoryFlush = null;

    const burst = pendingBurst;
    pendingBurst = null;
    if (activeSlot?.current?.documentId === input.id) {
      activeSlot.current = null;
    }

    const cachedTitle = readCachedTitle(input.id);
    const targetTitle = normalizeTitle(input.title);

    applyOptimistic(input);

    if (burst && burst.documentId === input.id) {
      if (burst.beforeTitle !== targetTitle) {
        persistTitle(input.id, input.title);
      }
      return;
    }

    if (normalizeTitle(cachedTitle) !== targetTitle) {
      persistTitle(input.id, input.title);
    }
  };

  const update = (input: { id: string; title: string }) => {
    if (activeSlot?.current && activeSlot.current.flush !== flush) {
      activeSlot.current.flush();
    }
    if (pendingBurst && pendingBurst.documentId !== input.id) {
      flush();
    }

    if (!pendingBurst) {
      const cachedTitle = readCachedTitle(input.id);

      pendingBurst = {
        beforeTitle: normalizeTitle(cachedTitle),
        documentId: input.id,
        latestTitle: input.title,
      };
      disposeHistoryFlush?.();
      disposeHistoryFlush = registerHistoryFlush?.(input.id, flush) ?? null;
      if (activeSlot) {
        activeSlot.current = { documentId: input.id, flush };
      }
    } else {
      pendingBurst.latestTitle = input.title;
    }

    applyOptimistic({ id: input.id, title: input.title });
    scheduleCommit();
  };

  return {
    cancel,
    dispose: flush,
    flush,
    update,
  };
};

/** Dual-mode (cloud + local guest) transport contract for `createDocumentLifecycleController`. */
export type DocumentLifecycleTransport<
  TUpdateInput extends { id: string },
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
  TMoveResult extends {
    previousIndex?: number;
    previousParentId?: string | null;
  } | void,
> = Readonly<{
  archive: (documentId: string) => Promise<TArchiveResult>;
  duplicate: (documentId: string) => Promise<TDuplicateResult>;
  move: (input: TMoveInput) => Promise<TMoveResult>;
  restore: (documentId: string) => Promise<TRestoreResult>;
  update: (input: TUpdateInput) => Promise<unknown>;
}>;

/** Move parameters passed to `DocumentLifecycleController.move`. */
export type DocumentMoveParams = Readonly<{
  from?: string | null;
  id: string;
  index?: number;
  parentDocumentId?: string | null;
}>;

/** Configuration for `createDocumentLifecycleController`. */
export type DocumentLifecycleControllerOptions<
  TUpdateInput extends { id: string; title?: string | null },
  THeader extends Record<string, unknown>,
  THeaderPatch extends Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput & string,
  TDoc extends Record<string, unknown>,
  TListDoc extends {
    isFavorite?: boolean;
    isTemplate?: boolean;
  } & Record<string, unknown>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
  TMoveResult extends {
    previousIndex?: number;
    previousParentId?: string | null;
  } | void,
> = Readonly<{
  activeTitleFlushSlot?: ActiveTitleFlushSlot;
  cache: Readonly<{
    applyPatch: (input: TUpdateInput) => void;
    cancelDocument: (documentId: string) => Promise<void> | void;
    cancelList?: () => Promise<void> | void;
    findListDocument: (documentId: string) => TListDoc | null;
    getDocument: (documentId: string) => TDoc | undefined;
    invalidateArchive: (documentId?: string) => void;
    invalidateDuplicate?: (created: TDuplicateResult) => void;
    invalidateError: (documentId: string) => void;
    invalidateMove: (params: DocumentMoveParams) => void;
    invalidateUpdate: (input: TUpdateInput) => void;
    onArchived?: (result: TArchiveResult, documentId: string) => void;
    onRestored?: (result: TRestoreResult, documentId: string) => void;
    prepareArchiveOptimistic: (documentId: string) => Promise<() => void>;
    prepareMoveOptimistic: (params: DocumentMoveParams) => Promise<{
      previousIndex: number;
      rollback: () => void;
    }>;
  }>;
  classifyError?: (error: unknown) => DocumentReplayErrorKind;
  header: Readonly<{
    diffPatch: (
      before: NoInfer<THeader>,
      after: NoInfer<THeader>
    ) => Readonly<{ after: THeaderPatch; before: THeaderPatch }> | null;
    hasFields: (input: NoInfer<TUpdateInput>) => boolean;
    hasPendingWrites: (documentId: string) => boolean;
    normalizeInput: (input: NoInfer<TUpdateInput>) => TUpdateInput;
    normalizeMetadata: (
      doc:
        | Partial<NoInfer<TDoc>>
        | Partial<NoInfer<TListDoc>>
        | null
        | undefined
    ) => THeader;
    normalizeTitle: (title: string | null | undefined) => string | null;
    recordEditorStep: (
      documentId: string,
      before: NoInfer<THeader>,
      after: NoInfer<THeader>
    ) => boolean;
    registerFlush?: (
      documentId: string,
      flush: () => void
    ) => (() => void) | null;
    scheduleWrite: (
      documentId: string,
      payload: NoInfer<TUpdateInput>,
      send: (merged: NoInfer<TUpdateInput>) => Promise<unknown>
    ) => Promise<unknown>;
    toTitlePatch: (title: string | null) => THeaderPatch;
    toUpdateInput: (
      documentId: string,
      patch: NoInfer<THeaderPatch>
    ) => TUpdateInput;
  }>;
  history: Readonly<{
    record: (action: WorkspaceDocumentHistoryAction) => string;
  }>;
  isLocalMode: () => boolean;
  isOnline?: () => boolean;
  notifyError?: (message: string) => void;
  settings: Readonly<{
    keys: readonly TSettingKey[];
    labelForPatch: (
      patch: Partial<Pick<NoInfer<TUpdateInput>, NoInfer<TSettingKey>>>
    ) => string;
    readBeforeValue: (
      doc: NoInfer<TDoc> | undefined,
      listDoc: NoInfer<TListDoc> | null,
      key: NoInfer<TSettingKey>
    ) => unknown;
  }>;
  transport: Readonly<{
    cloud: DocumentLifecycleTransport<
      TUpdateInput,
      TArchiveResult,
      TRestoreResult,
      TDuplicateResult,
      TMoveInput,
      TMoveResult
    >;
    local: DocumentLifecycleTransport<
      TUpdateInput,
      TArchiveResult,
      TRestoreResult,
      TDuplicateResult,
      TMoveInput,
      TMoveResult
    >;
  }>;
  waitBeforeCloudWrite?: (documentId: string) => Promise<void>;
  whileSettled?: <T>(documentId: string, task: () => Promise<T>) => Promise<T>;
  writeQueue?: DocumentWriteQueue;
}>;

/** Return type of `createDocumentLifecycleController`. */
export type DocumentLifecycleController<
  TUpdateInput extends { id: string; title?: string | null },
  THeaderPatch extends Record<string, unknown>,
  TArchiveResult,
  TDuplicateResult extends { id: string },
> = Readonly<{
  archive: (
    documentId: string
  ) => Promise<TArchiveResult & { actionId: string }>;
  createTitleBurst: (options?: {
    debounceMs?: number;
  }) => DocumentTitleBurstController;
  duplicate: (documentId: string) => Promise<TDuplicateResult>;
  enqueueWrite: DocumentWriteQueue['enqueue'];
  flushPendingTitle: (documentId: string) => void;
  move: (params: DocumentMoveParams) => Promise<boolean>;
  onArchiveSuccess: (result: TArchiveResult, documentId: string) => void;
  onDuplicateSuccess: (created: TDuplicateResult) => void;
  onUpdateError: (documentId: string) => void;
  onUpdateSettled: (rawInput: TUpdateInput) => void;
  onUpdateSuccess: (
    pendingHistoryActions?: readonly WorkspaceDocumentHistoryAction[]
  ) => void;
  persistUpdate: (rawInput: TUpdateInput) => Promise<unknown>;
  prepareArchive: (documentId: string) => Promise<() => void>;
  prepareUpdate: (rawInput: TUpdateInput) => Readonly<{
    normalized: TUpdateInput;
    pendingHistoryActions: readonly WorkspaceDocumentHistoryAction[];
  }>;
  recordArchiveHistory: (documentId: string) => string;
  recordCreateHistory: (documentId: string, label?: string) => string;
  recordRestoreHistory: (documentId: string) => string;
  replayArchive: (documentId: string) => Promise<DocumentReplayResult>;
  replayFieldPatch: (input: TUpdateInput) => Promise<DocumentReplayResult>;
  replayHeaderPatch: (
    documentId: string,
    patch: THeaderPatch
  ) => Promise<DocumentReplayResult>;
  replayRestore: (documentId: string) => Promise<DocumentReplayResult>;
  runReplay: (
    options: Omit<
      RunDocumentReplayOptions,
      'allowOffline' | 'classifyError' | 'isOnline' | 'notifyError'
    > & { allowOffline?: boolean }
  ) => Promise<DocumentReplayResult>;
}>;

/**
 * Creates a transport-agnostic dual-mode (cloud / local guest) document lifecycle
 * controller unifying per-document write queues, optimistic cache patching,
 * header/setting/archive/move history replay, and coalesced title edits.
 */
export const createDocumentLifecycleController = <
  TUpdateInput extends { id: string; title?: string | null },
  THeader extends Record<string, unknown>,
  THeaderPatch extends Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput & string,
  TDoc extends Record<string, unknown>,
  TListDoc extends {
    isFavorite?: boolean;
    isTemplate?: boolean;
  } & Record<string, unknown>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends { id: string },
  TMoveInput extends {
    id: string;
    index?: number;
    parentDocumentId?: string | null;
  },
  TMoveResult extends {
    previousIndex?: number;
    previousParentId?: string | null;
  } | void,
>(
  options: DocumentLifecycleControllerOptions<
    TUpdateInput,
    THeader,
    THeaderPatch,
    TSettingKey,
    TDoc,
    TListDoc,
    TArchiveResult,
    TRestoreResult,
    TDuplicateResult,
    TMoveInput,
    TMoveResult
  >
): DocumentLifecycleController<
  TUpdateInput,
  THeaderPatch,
  TArchiveResult,
  TDuplicateResult
> => {
  const {
    activeTitleFlushSlot = { current: null },
    cache,
    classifyError = classifyDocumentReplayError,
    header,
    history,
    isLocalMode,
    isOnline,
    notifyError,
    settings,
    transport,
    waitBeforeCloudWrite,
    whileSettled = (_id, task) => task(),
    writeQueue = createDocumentWriteQueue(),
  } = options;

  const updateTransport = async (data: TUpdateInput) => {
    if (isLocalMode()) return transport.local.update(data);
    await waitBeforeCloudWrite?.(data.id);
    return transport.cloud.update(data);
  };

  const archiveTransport = async (documentId: string) => {
    if (isLocalMode()) return transport.local.archive(documentId);
    await waitBeforeCloudWrite?.(documentId);
    return transport.cloud.archive(documentId);
  };

  const restoreTransport = async (documentId: string) => {
    if (isLocalMode()) return transport.local.restore(documentId);
    await waitBeforeCloudWrite?.(documentId);
    return transport.cloud.restore(documentId);
  };

  const moveTransport = async (input: TMoveInput) => {
    if (isLocalMode()) return transport.local.move(input);
    await waitBeforeCloudWrite?.(input.id);
    if (input.parentDocumentId) {
      await waitBeforeCloudWrite?.(input.parentDocumentId);
    }
    return transport.cloud.move(input);
  };

  const runReplay: DocumentLifecycleController<
    TUpdateInput,
    THeaderPatch,
    TArchiveResult,
    TDuplicateResult
  >['runReplay'] = (replayOptions) =>
    runDocumentReplay({
      allowOffline: replayOptions.allowOffline ?? isLocalMode(),
      classifyError,
      errorMessage: replayOptions.errorMessage,
      isOnline,
      notifyError,
      offlineMessage: replayOptions.offlineMessage,
      onError: replayOptions.onError,
      run: replayOptions.run,
    });

  const flushPendingTitle = (documentId: string) => {
    if (activeTitleFlushSlot.current?.documentId === documentId) {
      activeTitleFlushSlot.current.flush();
    }
  };

  const replayFieldPatch = (input: TUpdateInput) => {
    const normalized = header.normalizeInput(input);

    return runReplay({
      errorMessage: 'Could not save page change.',
      onError: () => cache.invalidateError(normalized.id),
      run: async () => {
        await cache.cancelDocument(normalized.id);
        cache.applyPatch(normalized);
        await writeQueue.enqueue(normalized.id, () =>
          updateTransport(normalized)
        );
        cache.invalidateUpdate(normalized);
      },
    });
  };

  const replayHeaderPatch = (documentId: string, patch: THeaderPatch) => {
    const normalized = header.normalizeInput(
      header.toUpdateInput(documentId, patch)
    );

    return runReplay({
      errorMessage: 'Could not save page header change.',
      onError: () => cache.invalidateError(documentId),
      run: async () => {
        void cache.cancelDocument(documentId);
        cache.applyPatch(normalized);
        await header.scheduleWrite(documentId, normalized, updateTransport);
        cache.invalidateUpdate(normalized);
      },
    });
  };

  const createFallbackHeaderAction = (
    documentId: string,
    label: string,
    before: THeaderPatch,
    after: THeaderPatch
  ): WorkspaceDocumentHistoryAction => {
    const mergeKey = headerPatchMergeKey(documentId, after);

    return {
      label,
      ...(mergeKey ? { mergeKey } : {}),
      redo: () => replayHeaderPatch(documentId, after),
      scopeKey: documentId,
      undo: () => replayHeaderPatch(documentId, before),
    };
  };

  const replayArchive = (documentId: string) =>
    runReplay({
      errorMessage: 'Could not move page to Trash.',
      onError: () => cache.invalidateArchive(documentId),
      run: async () => {
        const result = await writeQueue.enqueue(documentId, () =>
          archiveTransport(documentId)
        );
        cache.onArchived?.(result, documentId);
        cache.invalidateArchive(documentId);
      },
    });

  const replayRestore = (documentId: string) =>
    runReplay({
      errorMessage: 'Could not restore page.',
      onError: () => cache.invalidateArchive(documentId),
      run: async () => {
        const result = await writeQueue.enqueue(documentId, () =>
          restoreTransport(documentId)
        );
        cache.onRestored?.(result, documentId);
        cache.invalidateArchive(documentId);
      },
    });

  const recordCreateHistory = (documentId: string, label = 'Create page') =>
    history.record({
      label,
      redo: () => replayRestore(documentId),
      scopeKey: documentId,
      undo: () => replayArchive(documentId),
    });

  const recordRestoreHistory = (documentId: string) =>
    history.record({
      label: 'Restore page',
      redo: () => replayRestore(documentId),
      scopeKey: documentId,
      undo: () => replayArchive(documentId),
    });

  const recordArchiveHistory = (documentId: string) =>
    history.record({
      label: 'Move page to Trash',
      redo: () => replayArchive(documentId),
      scopeKey: documentId,
      undo: () => replayRestore(documentId),
    });

  const persistUpdate = (rawInput: TUpdateInput) => {
    const data = header.normalizeInput(rawInput);

    if (header.hasFields(data)) {
      return header.scheduleWrite(data.id, data, updateTransport);
    }

    return writeQueue.enqueue(data.id, () => updateTransport(data));
  };

  const prepareUpdate = (rawInput: TUpdateInput) => {
    const input = header.normalizeInput(rawInput);
    const touchesHeader = header.hasFields(input);

    if (touchesHeader && input.title === undefined) {
      flushPendingTitle(input.id);
    }

    const beforeDoc = cache.getDocument(input.id);
    const beforeListItem = beforeDoc ? null : cache.findListDocument(input.id);
    const beforeHeader = touchesHeader
      ? header.normalizeMetadata(beforeDoc ?? beforeListItem)
      : null;

    const beforeSettings: Partial<Pick<TUpdateInput, TSettingKey>> = {};
    const afterSettings: Partial<Pick<TUpdateInput, TSettingKey>> = {};

    for (const key of settings.keys) {
      if (input[key] === undefined) continue;
      const nextVal = input[key];
      const prevVal = settings.readBeforeValue(beforeDoc, beforeListItem, key);

      if (prevVal !== undefined && prevVal !== nextVal) {
        (beforeSettings as Record<string, unknown>)[key] = prevVal;
        (afterSettings as Record<string, unknown>)[key] = nextVal;
      }
    }

    void cache.cancelList?.();
    void cache.cancelDocument(input.id);
    cache.applyPatch(input);

    const pendingHistoryActions: WorkspaceDocumentHistoryAction[] = [];

    if (touchesHeader && beforeHeader) {
      const afterHeader = header.normalizeMetadata({
        ...beforeHeader,
        ...input,
      } as Partial<TDoc>);

      const recordedOnEditor = header.recordEditorStep(
        input.id,
        beforeHeader,
        afterHeader
      );

      if (!recordedOnEditor) {
        const diff = header.diffPatch(beforeHeader, afterHeader);

        if (diff) {
          const afterKeys = Object.keys(diff.after);
          const label =
            afterKeys.length === 1 && afterKeys[0] === 'title'
              ? 'Rename page'
              : 'Update page';

          pendingHistoryActions.push(
            createFallbackHeaderAction(input.id, label, diff.before, diff.after)
          );
        }
      }
    }

    if (Object.keys(afterSettings).length > 0) {
      pendingHistoryActions.push({
        label: settings.labelForPatch(afterSettings),
        redo: () =>
          replayFieldPatch({
            ...afterSettings,
            id: input.id,
          } as TUpdateInput),
        scopeKey: input.id,
        undo: () =>
          replayFieldPatch({
            ...beforeSettings,
            id: input.id,
          } as TUpdateInput),
      });
    }

    return { normalized: input, pendingHistoryActions };
  };

  const onUpdateSuccess = (
    pendingHistoryActions?: readonly WorkspaceDocumentHistoryAction[]
  ) => {
    for (const action of pendingHistoryActions ?? []) {
      history.record(action);
    }
  };

  const onUpdateError = (documentId: string) => {
    cache.invalidateError(documentId);
  };

  const onUpdateSettled = (rawInput: TUpdateInput) => {
    const input = header.normalizeInput(rawInput);

    if (header.hasFields(input) && header.hasPendingWrites(input.id)) {
      return;
    }

    cache.invalidateUpdate(input);
  };

  const archive = async (documentId: string) => {
    const result = await writeQueue.enqueue(documentId, () =>
      archiveTransport(documentId)
    );
    const actionId = recordArchiveHistory(documentId);

    return {
      ...result,
      actionId,
    };
  };

  const onArchiveSuccess = (result: TArchiveResult, documentId: string) => {
    cache.onArchived?.(result, documentId);
    cache.invalidateArchive(documentId);
  };

  const duplicate = async (documentId: string) => {
    if (isLocalMode()) {
      return whileSettled(documentId, () =>
        transport.local.duplicate(documentId)
      );
    }
    await waitBeforeCloudWrite?.(documentId);

    return whileSettled(documentId, () =>
      transport.cloud.duplicate(documentId)
    );
  };

  const onDuplicateSuccess = (created: TDuplicateResult) => {
    cache.invalidateDuplicate?.(created);
    recordCreateHistory(created.id, 'Duplicate page');
  };

  const move = async (params: DocumentMoveParams): Promise<boolean> => {
    const { previousIndex, rollback } =
      await cache.prepareMoveOptimistic(params);

    try {
      const movedResult = await moveTransport({
        id: params.id,
        index: params.index,
        parentDocumentId: params.parentDocumentId ?? null,
      } as TMoveInput);

      const nextParent = params.parentDocumentId ?? null;
      const prevParent =
        movedResult && movedResult.previousParentId !== undefined
          ? movedResult.previousParentId
          : (params.from ?? null);
      const restoredIndex =
        movedResult && movedResult.previousIndex !== undefined
          ? movedResult.previousIndex
          : previousIndex >= 0
            ? previousIndex
            : undefined;

      const replayMove = (
        targetParent: string | null,
        targetIndex?: number
      ): Promise<DocumentReplayResult> =>
        runReplay({
          errorMessage: 'Could not move page.',
          onError: () => cache.invalidateMove(params),
          run: async () => {
            await moveTransport({
              id: params.id,
              index: targetIndex,
              parentDocumentId: targetParent,
            } as TMoveInput);
            cache.invalidateMove(params);
          },
        });

      history.record({
        label: 'Move page',
        redo: () => replayMove(nextParent, params.index),
        scopeKey: params.id,
        undo: () => replayMove(prevParent, restoredIndex),
      });

      return true;
    } catch (error) {
      rollback();
      notifyError?.(
        (error instanceof Error && error.message) || 'Failed to move page.'
      );
      return false;
    } finally {
      cache.invalidateMove(params);
    }
  };

  const createTitleBurst = (burstOptions?: { debounceMs?: number }) =>
    createDocumentTitleBurstController({
      activeSlot: activeTitleFlushSlot,
      applyOptimistic: ({ id, title }) => {
        cache.applyPatch({ id, title } as TUpdateInput);
      },
      createFallbackAction: (documentId, beforeTitle, afterTitle) =>
        createFallbackHeaderAction(
          documentId,
          'Rename page',
          header.toTitlePatch(beforeTitle),
          header.toTitlePatch(afterTitle)
        ),
      debounceMs: burstOptions?.debounceMs,
      normalizeTitle: header.normalizeTitle,
      persistTitle: (documentId, title, fallbackAction) => {
        const payload = { id: documentId, title } as TUpdateInput;

        void header.scheduleWrite(documentId, payload, updateTransport).then(
          () => {
            if (fallbackAction) history.record(fallbackAction);
            cache.invalidateUpdate(payload);
          },
          () => {
            cache.invalidateError(documentId);
          }
        );
      },
      readCachedTitle: (documentId) => {
        const doc = cache.getDocument(documentId);
        const listDoc = doc ? null : cache.findListDocument(documentId);
        const raw = (doc ?? listDoc)?.title;

        return typeof raw === 'string' || raw === null ? raw : undefined;
      },
      recordEditorStep: (documentId, beforeTitle, afterTitle) => {
        const cached =
          cache.getDocument(documentId) ?? cache.findListDocument(documentId);
        const currentHeader = header.normalizeMetadata(cached);

        return header.recordEditorStep(
          documentId,
          { ...currentHeader, title: beforeTitle },
          { ...currentHeader, title: afterTitle }
        );
      },
      registerHistoryFlush: header.registerFlush,
    });

  return {
    archive,
    createTitleBurst,
    duplicate,
    enqueueWrite: writeQueue.enqueue,
    flushPendingTitle,
    move,
    onArchiveSuccess,
    onDuplicateSuccess,
    onUpdateError,
    onUpdateSettled,
    onUpdateSuccess,
    persistUpdate,
    prepareArchive: cache.prepareArchiveOptimistic,
    prepareUpdate,
    recordArchiveHistory,
    recordCreateHistory,
    recordRestoreHistory,
    replayArchive,
    replayFieldPatch,
    replayHeaderPatch,
    replayRestore,
    runReplay,
  };
};
