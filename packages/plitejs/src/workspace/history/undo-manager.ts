import { canonicalDocumentDigest } from '../../core/canonical-digest';
import { cloneJson } from '../../core/change/json';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { registerHistoryTargetShortcutBridge } from '../../core/history-bridge';
import type {
  AnyEditor,
  EditorDocumentValue,
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryRevertOptions,
  HistoryScopeFilter,
} from '../../interfaces/editor';
import type { DocId, Workspace } from '../types';
import {
  getWorkspaceHost,
  type WorkspaceRecordedCohort,
} from '../workspace-host';
import {
  executeUndoEntries,
  matchesScope,
  type MutableDeletedRecord,
  sameEntryScope,
  type StoredCohortEntry,
  summarizeEntry,
} from './undo-replay';
import type {
  WorkspaceUndoEntrySummary,
  WorkspaceUndoManager,
  WorkspaceUndoManagerOptions,
  WorkspaceUndoResult,
  WorkspaceUndoRevertTarget,
} from './undo-types';

const DEFAULT_MAX_DEPTH = 100;

type WorkspaceUndoInternal = Readonly<{
  isBusy: () => boolean;
  registerEditor: (editor: AnyEditor) => () => void;
  runShortcut: (
    direction: 'redo' | 'undo',
    options?: Readonly<{
      editorId?: string;
      filter?: HistoryScopeFilter;
      repeat?: boolean;
    }>
  ) => boolean;
}>;

const WORKSPACE_UNDO_INTERNALS = new WeakMap<
  WorkspaceUndoManager,
  WorkspaceUndoInternal
>();

/** Intra-workspace helper binding a composite editor (such as MultiBuffer) to a `WorkspaceUndoManager`. */
export const registerWorkspaceUndoEditor = (
  undoManager: WorkspaceUndoManager,
  editor: AnyEditor
): (() => void) =>
  WORKSPACE_UNDO_INTERNALS.get(undoManager)?.registerEditor(editor) ??
  (() => {});

/** Intra-workspace helper checking whether a `WorkspaceUndoManager` has an async replay in flight. */
export const isWorkspaceUndoManagerBusy = (
  undoManager: WorkspaceUndoManager
): boolean => WORKSPACE_UNDO_INTERNALS.get(undoManager)?.isBusy() ?? false;

/** Intra-workspace helper dispatching a sync-claimed shortcut step through a `WorkspaceUndoManager`. */
export const runWorkspaceUndoShortcut = (
  undoManager: WorkspaceUndoManager,
  direction: 'redo' | 'undo',
  options?: Readonly<{
    editorId?: string;
    filter?: HistoryScopeFilter;
    repeat?: boolean;
  }>
): boolean =>
  WORKSPACE_UNDO_INTERNALS.get(undoManager)?.runShortcut(direction, options) ??
  false;

/**
 * Creates a cross-document atomic undo, redo, and selective revert manager
 * over a `#6 Workspace`. Captures multi-document `WorkspaceBranch.merge()`
 * cohorts, suppresses duplicate per-document
 * `HistoryPlugin` recording for tracked cohorts, fences doc IDs by monotonic
 * incarnation, hydrates evicted docs during replay, and settles every replay
 * atomically via `WorkspaceBranch`.
 */
export const createWorkspaceUndoManager = <
  TEditor extends EditorRuntimeCarrier = AnyEditor,
>(
  workspace: Workspace<TEditor>,
  options: WorkspaceUndoManagerOptions = {}
): WorkspaceUndoManager => {
  const host = getWorkspaceHost<TEditor>(workspace);

  if (!host) {
    throw new Error(
      'createWorkspaceUndoManager requires a Workspace created by createWorkspace or openWorkspace.'
    );
  }

  const maxDepth =
    options.maxDepth === undefined
      ? DEFAULT_MAX_DEPTH
      : Math.max(1, Math.floor(options.maxDepth));
  const mergeWindowMs = options.mergeWindowMs ?? 0;

  if (
    typeof mergeWindowMs !== 'number' ||
    !Number.isFinite(mergeWindowMs) ||
    mergeWindowMs < 0
  ) {
    throw new RangeError(
      `Expected non-negative finite mergeWindowMs, received ${String(mergeWindowMs)}.`
    );
  }
  const defaultMissingParent: HistoryMissingParentPolicy =
    options.onMissingParent ?? 'block';
  const trackedDocsSet = options.trackedDocs
    ? new Set<DocId>(options.trackedDocs)
    : null;
  const trackedAuthorsSet = options.trackedAuthors
    ? new Set<string>(options.trackedAuthors)
    : null;
  const trackedOriginsSet = options.trackedOrigins
    ? new Set<string>(options.trackedOrigins)
    : null;
  const ignoredOriginsSet = options.ignoredOrigins
    ? new Set<string>(options.ignoredOrigins)
    : null;

  const isTrackedCohort = (
    meta: Readonly<{
      author?: string;
      docIds: readonly DocId[];
      origin?: string;
    }>
  ): boolean => {
    if (
      trackedDocsSet !== null &&
      !meta.docIds.some((docId) => trackedDocsSet.has(docId))
    ) {
      return false;
    }
    if (
      trackedAuthorsSet !== null &&
      (meta.author === undefined || !trackedAuthorsSet.has(meta.author))
    ) {
      return false;
    }
    if (
      trackedOriginsSet !== null &&
      (meta.origin === undefined || !trackedOriginsSet.has(meta.origin))
    ) {
      return false;
    }
    if (
      ignoredOriginsSet !== null &&
      meta.origin !== undefined &&
      ignoredOriginsSet.has(meta.origin)
    ) {
      return false;
    }

    return true;
  };

  const replayToken = Symbol('workspace-undo-replay');
  const boundEditors = new Set<AnyEditor>();
  const listeners = new Set<() => void>();
  const undoStack: StoredCohortEntry[] = [];
  const redoStack: StoredCohortEntry[] = [];
  let entrySeq = 0;
  let replaySeq = 0;
  let clearEpoch = 0;
  let inFlight = false;
  let destroyed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors from undo state transitions.
      }
    }
  };

  const mintEntryId = (): string => {
    entrySeq += 1;

    return `wundo-${entrySeq}`;
  };

  const mintReplayTxId = (prefix: string): string => {
    replaySeq += 1;

    return `${prefix}-${replaySeq}`;
  };

  const onCohort = (cohort: WorkspaceRecordedCohort): void => {
    if (destroyed || cohort.replayToken === replayToken) return;

    const allDocIds: DocId[] = [
      ...cohort.modified.map((item) => item.docId),
      ...cohort.created.map((item) => item.docId),
      ...cohort.deleted.map((item) => item.docId),
    ];

    if (
      allDocIds.length === 0 ||
      !isTrackedCohort({
        author: cohort.author,
        docIds: allDocIds,
        origin: cohort.origin,
      })
    ) {
      return;
    }

    const entry: StoredCohortEntry = {
      ...(cohort.author !== undefined ? { author: cohort.author } : {}),
      created: cohort.created.map((item) => ({
        afterDoc: cloneJson(item.afterDoc),
        ...(item.baseSummaryMeta !== undefined
          ? { baseSummaryMeta: item.baseSummaryMeta }
          : {}),
        docId: item.docId,
        incarnation: item.incarnation,
      })),
      deleted: cohort.deleted.map((item) => {
        const record: MutableDeletedRecord = {
          ...(item.baseSummaryMeta !== undefined
            ? { baseSummaryMeta: item.baseSummaryMeta }
            : {}),
          beforeDoc: item.beforeDoc ? cloneJson(item.beforeDoc) : null,
          ...(item.beforeDoc === null && item.beforeDocPromise !== undefined
            ? { beforeDocPromise: item.beforeDocPromise }
            : {}),
          docId: item.docId,
          incarnation: item.incarnation,
        };

        if (record.beforeDoc === null && record.beforeDocPromise) {
          void record.beforeDocPromise.then((doc) => {
            if (doc !== null && record.beforeDoc === null) {
              record.beforeDoc = cloneJson(doc);
            }
            record.beforeDocPromise = undefined;
          });
        }

        return record;
      }),
      id: mintEntryId(),
      modified: cohort.modified.map((item) => ({
        afterDoc: cloneJson(item.afterDoc),
        beforeDoc: cloneJson(item.beforeDoc),
        change: item.change,
        docId: item.docId,
        incarnation: item.incarnation,
        inverse: item.inverse,
      })),
      ...(cohort.origin !== undefined ? { origin: cohort.origin } : {}),
      timestamp: cohort.timestamp,
      txid: cohort.txid,
    };

    const top = undoStack.at(-1);
    const topModifiedByDocId =
      top && mergeWindowMs > 0
        ? new Map(top.modified.map((item) => [item.docId, item]))
        : null;
    const canCoalesce =
      !inFlight &&
      topModifiedByDocId !== null &&
      top !== undefined &&
      top.created.length === 0 &&
      top.deleted.length === 0 &&
      entry.created.length === 0 &&
      entry.deleted.length === 0 &&
      entry.modified.length > 0 &&
      top.modified.length === entry.modified.length &&
      sameEntryScope(top, entry) &&
      entry.timestamp - top.timestamp >= 0 &&
      entry.timestamp - top.timestamp <= mergeWindowMs &&
      entry.modified.every((nextDoc) => {
        const prevDoc = topModifiedByDocId.get(nextDoc.docId);

        return (
          prevDoc !== undefined &&
          prevDoc.incarnation === nextDoc.incarnation &&
          canonicalDocumentDigest(prevDoc.afterDoc) ===
            canonicalDocumentDigest(nextDoc.beforeDoc)
        );
      });

    if (canCoalesce && top && topModifiedByDocId) {
      for (const nextDoc of entry.modified) {
        const prevDoc = topModifiedByDocId.get(nextDoc.docId);

        if (prevDoc) {
          prevDoc.change = prevDoc.change.compose(
            nextDoc.change,
            prevDoc.beforeDoc
          );
          prevDoc.inverse = nextDoc.inverse.compose(
            prevDoc.inverse,
            nextDoc.afterDoc
          );
          prevDoc.afterDoc = nextDoc.afterDoc;
        }
      }
      top.timestamp = entry.timestamp;
      top.txid = entry.txid;
    } else {
      undoStack.push(entry);
      while (undoStack.length > maxDepth) {
        undoStack.shift();
      }
    }

    // Clear only redos sharing the same attribution scope so foreign redos survive.
    for (let i = redoStack.length - 1; i >= 0; i -= 1) {
      if (sameEntryScope(redoStack[i], entry)) {
        redoStack.splice(i, 1);
      }
    }

    notify();
  };

  const stopTracker = host.registerTracker(isTrackedCohort);
  const stopCohortSub = host.subscribeCohorts(onCohort);

  const hasEntry = (
    branch: 'redo' | 'undo',
    filter?: HistoryScopeFilter
  ): boolean => {
    if (destroyed) return false;
    const stack = branch === 'redo' ? redoStack : undoStack;

    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (matchesScope(stack[i], filter)) return true;
    }

    return false;
  };

  const editorMatchesId = (editor: AnyEditor, editorId: string): boolean =>
    editor.id === editorId || getEditorRuntimeOwner(editor).id === editorId;

  const matchesEditorId = (editorId: string): boolean => {
    if (destroyed) return false;
    if (options.id !== undefined && options.id === editorId) return true;
    for (const editor of boundEditors) {
      if (editorMatchesId(editor, editorId)) return true;
    }

    return false;
  };

  const listEntries = (
    branch: 'redo' | 'undo' = 'undo',
    filter?: HistoryScopeFilter
  ): readonly WorkspaceUndoEntrySummary[] => {
    const stack = branch === 'redo' ? redoStack : undoStack;
    const out: WorkspaceUndoEntrySummary[] = [];

    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const entry = stack[i];

      if (matchesScope(entry, filter)) {
        out.push(summarizeEntry(entry));
      }
    }

    return Object.freeze(out);
  };

  const remapIncarnationAcrossStacks = (
    docId: DocId,
    oldIncarnation: number,
    newIncarnation: number
  ): void => {
    if (oldIncarnation === newIncarnation) return;
    for (const stack of [undoStack, redoStack]) {
      for (const stackEntry of stack) {
        for (const mod of stackEntry.modified) {
          if (mod.docId === docId && mod.incarnation === oldIncarnation) {
            (mod as { incarnation: number }).incarnation = newIncarnation;
          }
        }
        for (const created of stackEntry.created) {
          if (
            created.docId === docId &&
            created.incarnation === oldIncarnation
          ) {
            created.incarnation = newIncarnation;
          }
        }
        for (const deleted of stackEntry.deleted) {
          if (
            deleted.docId === docId &&
            deleted.incarnation === oldIncarnation
          ) {
            deleted.incarnation = newIncarnation;
          }
        }
      }
    }
  };

  const executeEntries = (
    direction: 'redo' | 'undo',
    targetEntries: readonly StoredCohortEntry[],
    mode: HistoryMissingParentPolicy,
    meta: Readonly<{ author?: string; origin: string; txid: string }>,
    startClearEpoch: number
  ) =>
    executeUndoEntries({
      direction,
      getClearEpoch: () => clearEpoch,
      host,
      isDestroyed: () => destroyed,
      meta,
      mode,
      replayToken,
      sourceStack: direction === 'undo' ? undoStack : redoStack,
      startClearEpoch,
      targetEntries,
      workspace,
    });

  const replaySingle = async (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ): Promise<WorkspaceUndoResult> => {
    if (destroyed || !host.isAlive()) {
      return Object.freeze({ status: 'failed' });
    }
    if (inFlight) {
      return Object.freeze({ status: 'busy' });
    }

    const sourceStack = direction === 'undo' ? undoStack : redoStack;
    const destStack = direction === 'undo' ? redoStack : undoStack;
    let targetIndex = -1;

    for (let i = sourceStack.length - 1; i >= 0; i -= 1) {
      if (matchesScope(sourceStack[i], replayOptions)) {
        targetIndex = i;
        break;
      }
    }

    if (targetIndex === -1) {
      return Object.freeze({ status: 'empty' });
    }

    const entry = sourceStack[targetIndex];
    const entryId = entry.id;
    const startClearEpoch = clearEpoch;
    const mode = replayOptions?.onMissingParent ?? defaultMissingParent;
    const txid = mintReplayTxId(
      direction === 'undo' ? 'wundo-replay' : 'wredo-replay'
    );

    inFlight = true;
    notify();
    try {
      const outcome = await executeEntries(
        direction,
        [entry],
        mode,
        {
          ...(entry.author !== undefined ? { author: entry.author } : {}),
          origin: direction === 'undo' ? 'workspace-undo' : 'workspace-redo',
          txid,
        },
        startClearEpoch
      );

      if (outcome.status !== 'applied') {
        return outcome;
      }

      if (destroyed || clearEpoch !== startClearEpoch) {
        return Object.freeze({
          docIds: outcome.docIds,
          entryId,
          status: 'applied',
          txid,
        });
      }

      const liveIndex = sourceStack.findIndex((item) => item.id === entryId);

      if (liveIndex !== -1) {
        sourceStack.splice(liveIndex, 1);
      }

      for (const mod of entry.modified) {
        const appliedPair = outcome.appliedModDocs.get(
          `${entry.id}:${mod.docId}`
        );

        if (appliedPair) {
          mod.afterDoc = appliedPair.afterDoc;
          mod.beforeDoc = appliedPair.beforeDoc;
          mod.change = appliedPair.change;
          mod.inverse = appliedPair.inverse;
        }
      }

      if (direction === 'undo') {
        for (const created of entry.created) {
          const liveSnap = outcome.createdLiveSnapshots.get(created.docId);

          if (liveSnap) {
            (created as { afterDoc: EditorDocumentValue }).afterDoc = liveSnap;
          }
        }
        for (const deleted of entry.deleted) {
          const oldInc = deleted.incarnation;
          const newInc = host.getIncarnation(deleted.docId);

          deleted.incarnation = newInc;
          remapIncarnationAcrossStacks(deleted.docId, oldInc, newInc);
        }
      } else {
        for (const created of entry.created) {
          const oldInc = created.incarnation;
          const newInc = host.getIncarnation(created.docId);

          created.incarnation = newInc;
          remapIncarnationAcrossStacks(created.docId, oldInc, newInc);
        }
        for (const deleted of entry.deleted) {
          const liveSnap = outcome.deletedLiveSnapshots.get(deleted.docId);

          if (liveSnap) {
            deleted.beforeDoc = liveSnap;
            deleted.beforeDocPromise = undefined;
          }
        }
      }

      destStack.push(entry);
      while (destStack.length > maxDepth) {
        destStack.shift();
      }

      return Object.freeze({
        docIds: outcome.docIds,
        entryId,
        status: 'applied',
        txid,
      });
    } finally {
      inFlight = false;
      notify();
    }
  };

  const revert = async (
    target: WorkspaceUndoRevertTarget,
    revertOptions?: HistoryRevertOptions
  ): Promise<WorkspaceUndoResult> => {
    if (destroyed || !host.isAlive()) {
      return Object.freeze({ status: 'failed' });
    }
    if (inFlight) {
      return Object.freeze({ status: 'busy' });
    }

    const matchedEntries: StoredCohortEntry[] = [];

    for (let i = undoStack.length - 1; i >= 0; i -= 1) {
      const entry = undoStack[i];
      const hit =
        (target.kind === 'author' && entry.author === target.author) ||
        (target.kind === 'origin' && entry.origin === target.origin) ||
        (target.kind === 'txid' && entry.txid === target.txid) ||
        (target.kind === 'entryIds' && target.entryIds.includes(entry.id));

      if (hit) matchedEntries.push(entry);
    }

    if (matchedEntries.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const matchedIdSet = new Set(matchedEntries.map((entry) => entry.id));
    const startClearEpoch = clearEpoch;
    const mode = revertOptions?.onMissingParent ?? defaultMissingParent;
    const txid = mintReplayTxId('wrevert');
    const revertOrigin = revertOptions?.revertOrigin ?? 'workspace-revert';

    inFlight = true;
    notify();
    try {
      const outcome = await executeEntries(
        'undo',
        matchedEntries,
        mode,
        {
          ...(revertOptions?.revertAuthor !== undefined
            ? { author: revertOptions.revertAuthor }
            : {}),
          origin: revertOrigin,
          txid,
        },
        startClearEpoch
      );

      if (outcome.status !== 'applied') {
        return outcome;
      }

      if (destroyed || clearEpoch !== startClearEpoch) {
        return Object.freeze({
          docIds: outcome.docIds,
          entryId: matchedEntries[0].id,
          status: 'applied',
          txid,
        });
      }

      for (let i = undoStack.length - 1; i >= 0; i -= 1) {
        if (matchedIdSet.has(undoStack[i].id)) {
          undoStack.splice(i, 1);
        }
      }

      // `matchedEntries` is newest-first (`[t2, t1]`). Push in forward order
      // first so every matched entry is already on `redoStack` before
      // incarnation remapping runs (so older edit entries sharing a restored
      // doc receive the new incarnation too).
      for (const entry of matchedEntries) {
        for (const mod of entry.modified) {
          const appliedPair = outcome.appliedModDocs.get(
            `${entry.id}:${mod.docId}`
          );

          if (appliedPair) {
            (mod as { afterDoc: EditorDocumentValue }).afterDoc =
              appliedPair.afterDoc;
            (mod as { beforeDoc: EditorDocumentValue }).beforeDoc =
              appliedPair.beforeDoc;
          }
        }
        for (const created of entry.created) {
          const liveSnap = outcome.createdLiveSnapshots.get(created.docId);

          if (liveSnap) {
            (created as { afterDoc: EditorDocumentValue }).afterDoc = liveSnap;
          }
        }
        redoStack.push(entry);
      }
      for (const entry of matchedEntries) {
        for (const deleted of entry.deleted) {
          const oldInc = deleted.incarnation;
          const newInc = host.getIncarnation(deleted.docId);

          deleted.incarnation = newInc;
          remapIncarnationAcrossStacks(deleted.docId, oldInc, newInc);
        }
      }
      while (redoStack.length > maxDepth) {
        redoStack.shift();
      }

      return Object.freeze({
        docIds: outcome.docIds,
        entryId: matchedEntries[0].id,
        status: 'applied',
        txid,
      });
    } finally {
      inFlight = false;
      notify();
    }
  };

  const runShortcut = (
    direction: 'redo' | 'undo',
    shortcutOptions?: Readonly<{
      editorId?: string;
      filter?: HistoryScopeFilter;
      repeat?: boolean;
    }>
  ): boolean => {
    if (destroyed || !host.isAlive()) return false;
    if (
      shortcutOptions?.editorId !== undefined &&
      !matchesEditorId(shortcutOptions.editorId)
    ) {
      return false;
    }
    if (!hasEntry(direction, shortcutOptions?.filter)) return false;
    if (inFlight || shortcutOptions?.repeat) return true;
    void replaySingle(direction, shortcutOptions?.filter);

    return true;
  };

  const manager: WorkspaceUndoManager = Object.freeze({
    canRedo: (filter) => hasEntry('redo', filter),
    canUndo: (filter) => hasEntry('undo', filter),
    clear: () => {
      if (destroyed) return;
      clearEpoch += 1;
      if (undoStack.length === 0 && redoStack.length === 0) return;
      undoStack.length = 0;
      redoStack.length = 0;
      notify();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clearEpoch += 1;
      stopTracker();
      stopCohortSub();
      boundEditors.clear();
      undoStack.length = 0;
      redoStack.length = 0;
      listeners.clear();
    },
    entries: listEntries,
    ...(options.id !== undefined ? { id: options.id } : {}),
    matchesEditorId,
    redo: (replayOptions) => replaySingle('redo', replayOptions),
    revert,
    subscribe: (listener) => {
      if (destroyed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    undo: (replayOptions) => replaySingle('undo', replayOptions),
  });

  WORKSPACE_UNDO_INTERNALS.set(manager, {
    isBusy: () => !destroyed && inFlight,
    registerEditor: (editor) => {
      if (destroyed) return () => {};
      boundEditors.add(editor);

      return () => {
        boundEditors.delete(editor);
      };
    },
    runShortcut,
  });

  registerHistoryTargetShortcutBridge(manager, {
    runShortcut: (direction, { editorId, filter, repeat }) =>
      runShortcut(direction, {
        ...(editorId !== undefined ? { editorId } : {}),
        ...(filter !== undefined ? { filter } : {}),
        ...(repeat ? { repeat: true } : {}),
      }),
  });

  return manager;
};
