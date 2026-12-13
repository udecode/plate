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
export type DocumentTitleBurstOptions<
  TFallbackAction = WorkspaceDocumentHistoryAction,
> = Readonly<{
  activeSlot?: ActiveTitleFlushSlot;
  applyOptimistic: (input: { id: string; title: string }) => void;
  createFallbackAction: (
    documentId: string,
    beforeTitle: string | null,
    afterTitle: string | null
  ) => TFallbackAction;
  debounceMs?: number;
  normalizeTitle: (title: string | null | undefined) => string | null;
  persistTitle: (
    documentId: string,
    title: string,
    fallbackAction?: TFallbackAction | null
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
 * flushing cleanly across document switches, header edits, and cancellations.
 */
export const createDocumentTitleBurstController = <
  TFallbackAction = WorkspaceDocumentHistoryAction,
>({
  activeSlot,
  applyOptimistic,
  createFallbackAction,
  debounceMs = 500,
  normalizeTitle,
  persistTitle,
  readCachedTitle,
  recordEditorStep,
  registerHistoryFlush,
}: DocumentTitleBurstOptions<TFallbackAction>): DocumentTitleBurstController => {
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

  const releaseActiveSlot = () => {
    if (activeSlot?.current?.flush === flush) {
      activeSlot.current = null;
    }
  };

  const commitBurst = () => {
    disposeHistoryFlush?.();
    disposeHistoryFlush = null;
    const burst = pendingBurst;
    if (!burst) {
      releaseActiveSlot();
      return;
    }

    pendingBurst = null;
    releaseActiveSlot();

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
    if (pendingBurst && pendingBurst.documentId !== input.id) {
      flush();
    }

    cancelTimer();
    disposeHistoryFlush?.();
    disposeHistoryFlush = null;

    const burst = pendingBurst;
    pendingBurst = null;
    releaseActiveSlot();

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
