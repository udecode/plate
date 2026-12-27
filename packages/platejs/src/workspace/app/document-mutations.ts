/** Classification of an error thrown during a history-replayed document mutation. */
export type DocumentReplayErrorKind = 'blocked' | 'not_found';

/** Outcome returned to a history coordinator after replaying a document mutation. */
export type DocumentReplayResult = 'applied' | 'blocked' | 'skipped';

/** Structural undo/redo action compatible with `platejs/history`'s `HistoryCoordinatorAction`. */
export type WorkspaceDocumentHistoryAction = Readonly<{
  label?: string;
  mergeKey?: string;
  redo: () =>
    | boolean
    | DocumentReplayResult
    | Promise<boolean | DocumentReplayResult | void>
    | void;
  scopeKey: string | null;
  undo: () =>
    | boolean
    | DocumentReplayResult
    | Promise<boolean | DocumentReplayResult | void>
    | void;
}>;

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
    'code' in error &&
    error.code === 'NOT_FOUND'
    ? 'not_found'
    : 'blocked';
};

/** Options for executing a history-replayed document mutation with offline/error handling. */
export type RunDocumentReplayOptions = Readonly<{
  allowOffline?: boolean;
  classifyError?: (error: unknown) => DocumentReplayErrorKind;
  errorMessage?: string;
  isOnline?: () => boolean;
  notifyError?: (message: string) => void;
  offlineMessage?: string;
  onError?: () => unknown;
  run: () => Promise<void>;
}>;

/** Runs a document replay step with offline gating, error cleanup, and `'skipped'`/`'blocked'` mapping. */
export const runDocumentReplay = async ({
  allowOffline = false,
  classifyError = classifyDocumentReplayError,
  errorMessage,
  isOnline,
  notifyError,
  offlineMessage,
  onError,
  run,
}: RunDocumentReplayOptions): Promise<DocumentReplayResult> => {
  if (!allowOffline && isOnline && !isOnline()) {
    if (offlineMessage) notifyError?.(offlineMessage);
    return 'blocked';
  }

  try {
    await run();
  } catch (error) {
    await onError?.();
    if (classifyError(error) === 'not_found') {
      return 'skipped';
    }
    if (errorMessage) notifyError?.(errorMessage);
    return 'blocked';
  }

  return 'applied';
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

/** Computes minimal `before` and `after` field patches for undo/redo history recording. */
export const diffDocumentFields = <
  TFields extends Record<string, unknown>,
  TKey extends keyof TFields,
>(
  keys: readonly TKey[],
  readPrevious: (key: TKey) => TFields[TKey] | undefined,
  patch: Partial<Pick<TFields, TKey>>
): Readonly<{
  after: Partial<Pick<TFields, TKey>>;
  before: Partial<Pick<TFields, TKey>>;
  hasChanges: boolean;
}> => {
  const before: Partial<Pick<TFields, TKey>> = {};
  const after: Partial<Pick<TFields, TKey>> = {};
  let hasChanges = false;

  for (const key of keys) {
    const nextVal = patch[key];
    if (nextVal === undefined) continue;

    const prevVal = readPrevious(key);
    if (prevVal !== undefined && !Object.is(prevVal, nextVal)) {
      before[key] = prevVal;
      after[key] = nextVal;
      hasChanges = true;
    }
  }

  return { after, before, hasChanges };
};

/** Server or local move response supplying canonical pre-move position for undo and invalidation. */
export type WorkspaceDocumentMoveResult = Readonly<{
  previousIndex?: number;
  previousParentId?: string | null;
}>;

/** Options configuring `executeWorkspaceDocumentMove`. */
export type ExecuteWorkspaceDocumentMoveOptions<TItem extends { id: string }> =
  Readonly<{
    applyLists: (
      update: Readonly<{
        nextFrom: Array<NoInfer<TItem>> | undefined;
        nextTo: Array<NoInfer<TItem>> | undefined;
      }>
    ) => void;
    cancelLists?: () => Promise<void> | void;
    enqueue: <T>(id: string, task: () => Promise<T>) => Promise<T>;
    fromParentId?: string | null;
    id: string;
    index?: number;
    invalidateParents: (parentIds: ReadonlyArray<string | null>) => void;
    moveLabel?: string;
    moveTransport: (
      input: Readonly<{
        id: string;
        index?: number;
        parentDocumentId: string | null;
      }>
    ) => Promise<WorkspaceDocumentMoveResult | null | undefined>;
    onError?: (error: unknown) => void;
    readLists: () => Readonly<{
      fromList: readonly TItem[] | undefined;
      rollback: () => void;
      toList: readonly TItem[] | undefined;
    }>;
    recordHistory: (action: WorkspaceDocumentHistoryAction) => void;
    runReplay: (
      options: Readonly<{
        onError: () => void;
        run: () => Promise<void>;
      }>
    ) => Promise<DocumentReplayResult>;
    toParentId?: string | null;
  }>;

/**
 * Executes an optimistic document move across or within parent lists, serializing
 * transport and undo/redo replays on `enqueue`, rolling back cached lists on failure,
 * and invalidating server-resolved parent lists.
 */
export const executeWorkspaceDocumentMove = async <
  TItem extends { id: string },
>({
  applyLists,
  cancelLists,
  enqueue,
  fromParentId,
  id,
  index,
  invalidateParents,
  moveLabel,
  moveTransport,
  onError,
  readLists,
  recordHistory,
  runReplay,
  toParentId,
}: ExecuteWorkspaceDocumentMoveOptions<TItem>): Promise<boolean> => {
  const fromParent = fromParentId ?? null;
  const toParent = toParentId ?? null;
  const sameParent = fromParent === toParent;

  await cancelLists?.();

  const { fromList, rollback, toList } = readLists();
  const { nextFrom, nextTo, previousIndex } = moveDocumentInLists(
    fromList,
    toList,
    { id, index, sameParent }
  );

  applyLists({
    nextFrom: sameParent ? undefined : nextFrom,
    nextTo,
  });

  let resolvedPrevParent = fromParent;

  try {
    const movedResult = await enqueue(id, () =>
      moveTransport({
        id,
        index,
        parentDocumentId: toParent,
      })
    );

    const prevParent =
      movedResult?.previousParentId !== undefined
        ? movedResult.previousParentId
        : fromParent;
    resolvedPrevParent = prevParent;
    const restoredIndex =
      movedResult?.previousIndex !== undefined
        ? movedResult.previousIndex
        : previousIndex >= 0
          ? previousIndex
          : undefined;

    const replayParents =
      prevParent === toParent ? [prevParent] : [prevParent, toParent];

    const replayMove = (
      targetParent: string | null,
      targetIndex?: number
    ): Promise<DocumentReplayResult> =>
      runReplay({
        onError: () => invalidateParents(replayParents),
        run: async () => {
          await enqueue(id, () =>
            moveTransport({
              id,
              index: targetIndex,
              parentDocumentId: targetParent,
            })
          );
          invalidateParents(replayParents);
        },
      });

    recordHistory({
      ...(moveLabel ? { label: moveLabel } : {}),
      redo: () => replayMove(toParent, index),
      scopeKey: id,
      undo: () => replayMove(prevParent, restoredIndex),
    });

    return true;
  } catch (error) {
    rollback();
    onError?.(error);

    return false;
  } finally {
    invalidateParents([...new Set([fromParent, toParent, resolvedPrevParent])]);
  }
};
