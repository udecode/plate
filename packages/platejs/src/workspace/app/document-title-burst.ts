import type { WorkspaceDocumentHistoryAction } from './document-mutations';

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
