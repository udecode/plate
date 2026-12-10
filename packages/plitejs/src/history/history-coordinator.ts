import { getEditorRuntimeOwner } from '../core/editor-runtime';
import type {
  AnyEditor,
  EditorCommit,
  HistoryReplayOptions,
} from '../interfaces/editor';
import {
  clearEditorRedos,
  clearEditorStack,
  type CoordinatorAttachment,
  decodeAndRestoreRetainedHistory,
  editorCanRun,
  encodeRetainedHistory,
  type HistoryCoordinator,
  type HistoryCoordinatorAction,
  type HistoryCoordinatorActionResult,
  type HistoryCoordinatorAttachOptions,
  type HistoryCoordinatorEntry,
  type HistoryCoordinatorOptions,
  type HistoryCoordinatorReplayOptions,
  type HistoryCoordinatorResult,
  isEditorPending,
  isEditorWritable,
  isPromiseLike,
  normalizeActionOutcome,
  popEditorNode,
  readEditorHistory,
  readStoreSnapshot,
  removeFromStack,
  type RetainedHistory,
  type TimelineEditorNode,
  type TimelineNode,
  updateRecordSnapshot,
} from './history-coordinator-helpers';
import {
  hasHistorySessionFlushOwners,
  withPreFlushedHistorySession,
} from './history-owners';
import { peekHistoryRuntime } from './history-store';

export type {
  HistoryCoordinator,
  HistoryCoordinatorAction,
  HistoryCoordinatorActionResult,
  HistoryCoordinatorAttachOptions,
  HistoryCoordinatorEntry,
  HistoryCoordinatorOptions,
  HistoryCoordinatorReplayOptions,
  HistoryCoordinatorResult,
  HistoryCoordinatorStepEvent,
} from './history-coordinator-helpers';

/**
 * Create a neutral `HistoryCoordinator` that coordinates chronological undo/redo
 * across attached editors and app-level workspace actions, while preserving
 * detached editor history stacks via validated JSON snapshots across navigation.
 */
export function createHistoryCoordinator(
  options: HistoryCoordinatorOptions = {}
): HistoryCoordinator {
  const maxDepth = Math.max(1, options.maxDepth ?? 100);
  const maxRetainedEditors = Math.max(0, options.maxRetainedEditors ?? 24);
  const attached = new Map<string, CoordinatorAttachment>();
  const retained = new Map<string, RetainedHistory>();
  const suppressedRedoStepIds = new Set<string>();
  const focusOrder: string[] = [];
  const listeners = new Set<() => void>();
  let undos: TimelineNode[] = [];
  let redos: TimelineNode[] = [];
  let busy = false;
  let destroyed = false;
  let mutationEpoch = 0;
  let clearEpoch = 0;
  let replayingEditorKey: string | null = null;
  let nextSeq = 0;

  const allocSeq = () => {
    nextSeq += 1;

    return nextSeq;
  };

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const trim = (stack: TimelineNode[]) => {
    if (stack.length > maxDepth) {
      stack.splice(0, stack.length - maxDepth);
    }
  };

  const touchFocus = (key: string) => {
    const idx = focusOrder.indexOf(key);

    if (idx !== -1) focusOrder.splice(idx, 1);
    focusOrder.push(key);
  };

  const removeFocus = (key: string) => {
    const idx = focusOrder.indexOf(key);

    if (idx !== -1) focusOrder.splice(idx, 1);
  };

  const getActiveAttachment = (): CoordinatorAttachment | null => {
    for (let i = focusOrder.length - 1; i >= 0; i -= 1) {
      const candidate = attached.get(focusOrder[i]);

      if (candidate) return candidate;
    }

    return null;
  };

  const findAttachmentByEditorId = (
    editorId: string
  ): CoordinatorAttachment | null => {
    for (const item of attached.values()) {
      if (
        item.editor.id === editorId ||
        getEditorRuntimeOwner(item.editor).id === editorId
      ) {
        return item;
      }
    }

    return null;
  };

  const pruneEditorNodes = (key: string) => {
    undos = undos.filter((n) => n.kind !== 'editor' || n.key !== key);
    redos = redos.filter((n) => n.kind !== 'editor' || n.key !== key);
  };

  const reconcileEditorTimelineNodes = (
    key: string,
    liveUndoIds: ReadonlySet<string>,
    liveRedoIds: ReadonlySet<string>
  ) => {
    undos = undos.filter(
      (n) =>
        n.kind !== 'editor' ||
        n.key !== key ||
        n.stepId === undefined ||
        liveUndoIds.has(n.stepId)
    );
    redos = redos.filter(
      (n) =>
        n.kind !== 'editor' ||
        n.key !== key ||
        n.stepId === undefined ||
        liveRedoIds.has(n.stepId)
    );
  };

  const isTopRedoSuppressed = (record: CoordinatorAttachment): boolean => {
    const topRedoId = record.redoIds[0];

    return topRedoId !== undefined && suppressedRedoStepIds.has(topRedoId);
  };

  const setRetained = (key: string, value: RetainedHistory) => {
    if (maxRetainedEditors <= 0) return;

    retained.delete(key);
    retained.set(key, value);

    while (retained.size > maxRetainedEditors) {
      const oldest = retained.keys().next().value;

      if (oldest === undefined) break;
      retained.delete(oldest);
      pruneEditorNodes(oldest);
    }
  };

  const tryRestoreRetained = (key: string, editor: AnyEditor) => {
    const saved = retained.get(key);

    if (!saved) return;

    retained.delete(key);
    const result = decodeAndRestoreRetainedHistory(editor, saved);

    if (result === 'skip') return;
    if (result === 'prune') {
      pruneEditorNodes(key);

      return;
    }

    reconcileEditorTimelineNodes(key, result.undoIds, result.redoIds);
  };

  const captureForRetention = (record: CoordinatorAttachment) => {
    if (!record.preserve || maxRetainedEditors <= 0) return;

    const encoded = encodeRetainedHistory(record.editor);

    if (!encoded) {
      retained.delete(record.key);
      pruneEditorNodes(record.key);

      return;
    }

    // Drop timeline nodes whose batches (such as session-only effects) did
    // not survive JSON serialization so remounting cannot consume the wrong step.
    reconcileEditorTimelineNodes(record.key, encoded.undoIds, encoded.redoIds);
    setRetained(record.key, encoded.retained);
  };

  const makeEditorEntry = (record: CoordinatorAttachment) =>
    Object.freeze({
      id: `editor:${record.key}:${allocSeq()}`,
      key: record.key,
      kind: 'editor' as const,
      ...(record.label ? { label: record.label } : {}),
      timestamp: Date.now(),
    });

  const handleEditorCommit = (
    record: CoordinatorAttachment,
    commit?: EditorCommit
  ) => {
    if (destroyed) return;

    const prevUndoIds = record.undoIds;
    const prevRedoIds = record.redoIds;
    const prevUndoTopId = record.undoTopId;
    const prevUndoTopBatch = record.undoTopBatch;
    const snap = updateRecordSnapshot(record);
    const liveUndoSet = new Set(snap.undoIds);
    const liveRedoSet = new Set(snap.redoIds);
    const tags = commit?.tags ?? [];
    const origin = commit?.origin;

    if (tags.includes('history-restore')) {
      reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
      notify();

      return;
    }

    // While the coordinator itself drives an editor undo/redo, ignore only the
    // replay's own history-undo/redo commit. New user edits typed during an
    // async pending replay still commit with a normal origin and must be tracked.
    if (
      replayingEditorKey === record.key &&
      (origin === 'history-undo' || origin === 'history-redo')
    ) {
      notify();

      return;
    }

    if (origin === 'history-undo') {
      const movedId = prevUndoIds.find((id) => !liveUndoSet.has(id));
      const moved = popEditorNode(undos, record.key, movedId);

      if (movedId) suppressedRedoStepIds.delete(movedId);
      if (moved) {
        if (movedId) moved.stepId = movedId;
        redos.push(moved);
        trim(redos);
      }
      reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
      notify();

      return;
    }

    if (origin === 'history-redo') {
      const movedId = prevRedoIds.find((id) => !liveRedoSet.has(id));
      const moved = popEditorNode(redos, record.key, movedId);

      if (moved) {
        if (movedId) moved.stepId = movedId;
        undos.push(moved);
        trim(undos);
      }
      reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
      notify();

      return;
    }

    if (tags.includes('history-skip')) {
      reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
      notify();

      return;
    }

    const prevUndoSet = new Set(prevUndoIds);
    const pushedNew =
      snap.undoTopId !== null &&
      snap.undoTopId !== prevUndoTopId &&
      !prevUndoSet.has(snap.undoTopId);
    // `queueHistoryMapping` (remote edits, ignoredOrigins, skipHistoryIfOnlyProperties)
    // replaces the HistoryBranch wrapper but keeps `branch.batch` identical.
    // A real merge into the current top batch always allocates a new `Batch`.
    const mergedNew =
      snap.undoTopId !== null &&
      snap.undoTopId === prevUndoTopId &&
      snap.undoTopBatch !== prevUndoTopBatch;

    if (pushedNew || mergedNew) {
      if (attached.size <= 1) touchFocus(record.key);

      const stepId = snap.undoTopId ?? undefined;
      const top = undos.at(-1);

      if (
        mergedNew &&
        top?.kind === 'editor' &&
        top.key === record.key &&
        top.stepId === stepId
      ) {
        top.entry = Object.freeze({ ...top.entry, timestamp: Date.now() });
      } else if (mergedNew && stepId !== undefined) {
        const existing = popEditorNode(undos, record.key, stepId);

        if (existing) {
          existing.entry = Object.freeze({
            ...existing.entry,
            timestamp: Date.now(),
          });
          undos.push(existing);
        } else {
          undos.push({
            entry: makeEditorEntry(record),
            key: record.key,
            kind: 'editor',
            stepId,
          });
        }
        trim(undos);
      } else {
        undos.push({
          entry: makeEditorEntry(record),
          key: record.key,
          kind: 'editor',
          stepId,
        });
        trim(undos);
      }

      reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
      redos = [];
      mutationEpoch += 1;
      notify();

      return;
    }

    reconcileEditorTimelineNodes(record.key, liveUndoSet, liveRedoSet);
  };

  const attach = (
    key: string,
    editor: AnyEditor,
    attachOptions: HistoryCoordinatorAttachOptions = {}
  ): (() => void) => {
    if (destroyed) return () => {};

    const existing = attached.get(key);

    if (existing) {
      if (existing.editor === editor) {
        touchFocus(key);
        notify();

        return () => {};
      }
      existing.unsubscribe();
      captureForRetention(existing);
      attached.delete(key);
    }

    const preserve = attachOptions.preserve !== false;

    if (preserve) tryRestoreRetained(key, editor);

    const initial = readStoreSnapshot(editor);
    const record: CoordinatorAttachment = {
      editor,
      key,
      label: attachOptions.label,
      preserve,
      redoDepth: initial.redoDepth,
      redoIds: initial.redoIds,
      undoDepth: initial.undoDepth,
      undoIds: initial.undoIds,
      undoTopBatch: initial.undoTopBatch,
      undoTopId: initial.undoTopId,
      unsubscribe: () => {},
    };

    record.unsubscribe = editor.subscribeCommit((commit) => {
      handleEditorCommit(record, commit);
    });
    attached.set(key, record);
    touchFocus(key);
    notify();

    let detached = false;

    return () => {
      if (detached) return;
      detached = true;

      if (attached.get(key) !== record) return;

      record.unsubscribe();
      captureForRetention(record);
      attached.delete(key);
      removeFocus(key);
      notify();
    };
  };

  const findNextRunnable = (
    stack: readonly TimelineNode[],
    direction: 'redo' | 'undo',
    filter?: HistoryReplayOptions
  ): { index: number; pendingBusy: boolean } => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const node = stack[i];

      if (node.kind === 'action') return { index: i, pendingBusy: false };

      const mounted = attached.get(node.key);

      if (!mounted) continue;
      if (isEditorPending(mounted.editor)) {
        return { index: -1, pendingBusy: true };
      }
      if (direction === 'redo' && isTopRedoSuppressed(mounted)) continue;
      if (
        node.stepId !== undefined &&
        direction === 'redo' &&
        suppressedRedoStepIds.has(node.stepId)
      ) {
        continue;
      }
      if (editorCanRun(mounted.editor, direction, filter)) {
        return { index: i, pendingBusy: false };
      }
    }

    return { index: -1, pendingBusy: false };
  };

  const canRun = (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryCoordinatorReplayOptions
  ): boolean => {
    if (destroyed || busy) return false;

    if (replayOptions?.editorId !== undefined) {
      const targeted = findAttachmentByEditorId(replayOptions.editorId);

      if (!targeted) return false;
      if (direction === 'redo' && isTopRedoSuppressed(targeted)) return false;

      return editorCanRun(targeted.editor, direction, replayOptions);
    }

    const stack = direction === 'undo' ? undos : redos;
    const found = findNextRunnable(stack, direction, replayOptions);

    if (found.pendingBusy) return false;
    if (found.index !== -1) return true;

    const active = getActiveAttachment();

    if (!active) return false;
    if (direction === 'redo' && isTopRedoSuppressed(active)) return false;

    return editorCanRun(active.editor, direction, replayOptions);
  };

  const runEditorStep = async (
    record: CoordinatorAttachment,
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ): Promise<{
    movedStepId?: string;
    status: 'applied' | 'blocked' | 'busy' | 'empty' | 'failed';
  }> => {
    const historyApi = readEditorHistory(record.editor).api.history;

    if (!historyApi || !isEditorWritable(record.editor)) {
      return { status: 'empty' };
    }

    const beforeSnap = readStoreSnapshot(record.editor);
    const beforeSrcIds =
      direction === 'undo' ? beforeSnap.undoIds : beforeSnap.redoIds;

    replayingEditorKey = record.key;
    try {
      const raw = withPreFlushedHistorySession(record.editor, direction, () =>
        direction === 'undo'
          ? historyApi.undo(replayOptions)
          : historyApi.redo(replayOptions)
      );
      const outcome = raw.status === 'pending' ? await raw.settled : raw;
      const afterSnap = updateRecordSnapshot(record);
      const afterSrcSet = new Set(
        direction === 'undo' ? afterSnap.undoIds : afterSnap.redoIds
      );
      const movedStepId = beforeSrcIds.find((id) => !afterSrcSet.has(id));

      if (outcome.status === 'applied') {
        return { movedStepId, status: 'applied' };
      }
      if (outcome.status === 'busy') return { status: 'busy' };
      if (outcome.status === 'blocked') return { status: 'blocked' };
      if (outcome.status === 'empty') return { status: 'empty' };

      return { status: 'failed' };
    } catch {
      updateRecordSnapshot(record);

      return { status: 'failed' };
    } finally {
      updateRecordSnapshot(record);
      replayingEditorKey = null;
    }
  };

  const pushSettledNode = (
    direction: 'redo' | 'undo',
    node: TimelineNode,
    startEpoch: number,
    startClearEpoch: number,
    undosLenAtStart: number
  ) => {
    if (clearEpoch !== startClearEpoch) return;

    if (direction === 'undo') {
      if (mutationEpoch === startEpoch) {
        redos.push(node);
        trim(redos);
      }

      return;
    }

    if (mutationEpoch === startEpoch) {
      undos.push(node);
    } else {
      undos.splice(Math.min(undosLenAtStart, undos.length), 0, node);
    }
    trim(undos);
  };

  const stepTargetedEditor = async (
    direction: 'redo' | 'undo',
    editorId: string,
    replayOptions: HistoryCoordinatorReplayOptions
  ): Promise<HistoryCoordinatorResult> => {
    const targeted = findAttachmentByEditorId(editorId);

    if (!targeted) return Object.freeze({ status: 'empty' });
    if (isEditorPending(targeted.editor)) {
      return Object.freeze({ status: 'busy' });
    }
    if (
      (direction === 'redo' && isTopRedoSuppressed(targeted)) ||
      !editorCanRun(targeted.editor, direction, replayOptions)
    ) {
      return Object.freeze({ status: 'empty' });
    }

    const startEpoch = mutationEpoch;
    const startClearEpoch = clearEpoch;
    const undosLenAtStart = undos.length;
    const { movedStepId, status } = await runEditorStep(
      targeted,
      direction,
      replayOptions
    );

    if (status !== 'applied') return Object.freeze({ status });

    if (direction === 'undo' && movedStepId) {
      suppressedRedoStepIds.delete(movedStepId);
    }

    const src = direction === 'undo' ? undos : redos;
    const moved = popEditorNode(src, targeted.key, movedStepId);
    const entry: HistoryCoordinatorEntry =
      moved?.entry ?? makeEditorEntry(targeted);
    const nextNode: TimelineEditorNode = moved ?? {
      entry,
      key: targeted.key,
      kind: 'editor',
      stepId: movedStepId,
    };

    if (movedStepId) nextNode.stepId = movedStepId;
    pushSettledNode(
      direction,
      nextNode,
      startEpoch,
      startClearEpoch,
      undosLenAtStart
    );
    options.onStep?.({ direction, entry, status: 'applied' });
    notify();

    return Object.freeze({ entry, status: 'applied' });
  };

  const step = async (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryCoordinatorReplayOptions
  ): Promise<HistoryCoordinatorResult> => {
    if (destroyed) return Object.freeze({ status: 'empty' });
    if (busy) return Object.freeze({ status: 'busy' });

    busy = true;

    try {
      if (replayOptions?.editorId !== undefined) {
        return await stepTargetedEditor(
          direction,
          replayOptions.editorId,
          replayOptions
        );
      }

      while (true) {
        const active = getActiveAttachment();

        if (
          direction === 'undo' &&
          active &&
          isEditorWritable(active.editor) &&
          hasHistorySessionFlushOwners(active.editor)
        ) {
          withPreFlushedHistorySession(active.editor, 'undo', () => {});
        }

        const currentSource = direction === 'undo' ? undos : redos;
        const found = findNextRunnable(currentSource, direction, replayOptions);

        if (found.pendingBusy) return Object.freeze({ status: 'busy' });

        const idx = found.index;

        if (idx === -1) {
          if (active && isEditorPending(active.editor)) {
            return Object.freeze({ status: 'busy' });
          }
          if (
            active &&
            (direction === 'undo' || !isTopRedoSuppressed(active)) &&
            editorCanRun(active.editor, direction, replayOptions)
          ) {
            const startEpoch = mutationEpoch;
            const startClearEpoch = clearEpoch;
            const undosLenAtStart = undos.length;
            const { movedStepId, status } = await runEditorStep(
              active,
              direction,
              replayOptions
            );

            if (status === 'applied') {
              if (direction === 'undo' && movedStepId) {
                suppressedRedoStepIds.delete(movedStepId);
              }
              const entry = makeEditorEntry(active);

              pushSettledNode(
                direction,
                { entry, key: active.key, kind: 'editor', stepId: movedStepId },
                startEpoch,
                startClearEpoch,
                undosLenAtStart
              );
              options.onStep?.({ direction, entry, status: 'applied' });
              notify();

              return Object.freeze({ entry, status: 'applied' });
            }

            if (
              status === 'busy' ||
              status === 'blocked' ||
              status === 'failed'
            ) {
              return Object.freeze({ status });
            }
          }

          return Object.freeze({ status: 'empty' });
        }

        const node = currentSource[idx];
        const startEpoch = mutationEpoch;
        const startClearEpoch = clearEpoch;
        const undosLenAtStart = undos.length;

        if (node.kind === 'editor') {
          const target = attached.get(node.key);

          if (
            !target ||
            !editorCanRun(target.editor, direction, replayOptions)
          ) {
            removeFromStack(currentSource, node);
            continue;
          }

          const { movedStepId, status } = await runEditorStep(
            target,
            direction,
            replayOptions
          );

          if (status === 'busy' || status === 'blocked') {
            return Object.freeze({ entry: node.entry, status });
          }

          const liveSrc = direction === 'undo' ? undos : redos;
          let movedNode: TimelineEditorNode = node;

          if (
            status === 'applied' &&
            movedStepId !== undefined &&
            node.stepId !== undefined &&
            movedStepId !== node.stepId
          ) {
            const matched = popEditorNode(liveSrc, target.key, movedStepId);

            if (matched) {
              movedNode = matched;
            } else {
              removeFromStack(liveSrc, node);
              movedNode = {
                entry: makeEditorEntry(target),
                key: target.key,
                kind: 'editor',
                stepId: movedStepId,
              };
            }
          } else {
            removeFromStack(liveSrc, node);
          }

          if (status === 'applied') {
            if (direction === 'undo' && movedStepId) {
              suppressedRedoStepIds.delete(movedStepId);
            }
            if (movedStepId) movedNode.stepId = movedStepId;
            pushSettledNode(
              direction,
              movedNode,
              startEpoch,
              startClearEpoch,
              undosLenAtStart
            );
            options.onStep?.({
              direction,
              entry: movedNode.entry,
              status: 'applied',
            });
            notify();

            return Object.freeze({ entry: movedNode.entry, status: 'applied' });
          }

          if (status === 'empty') continue;

          options.onStep?.({ direction, entry: node.entry, status: 'failed' });
          notify();

          return Object.freeze({ entry: node.entry, status: 'failed' });
        }

        try {
          const raw =
            direction === 'undo' ? node.action.undo() : node.action.redo();
          const result = isPromiseLike<HistoryCoordinatorActionResult>(raw)
            ? await raw
            : raw;
          const normalized = normalizeActionOutcome(result);

          if (normalized === 'blocked') {
            options.onStep?.({
              direction,
              entry: node.entry,
              status: 'blocked',
            });
            notify();

            return Object.freeze({ entry: node.entry, status: 'blocked' });
          }

          const wasPresent = removeFromStack(
            direction === 'undo' ? undos : redos,
            node
          );

          if (normalized === 'skipped') {
            options.onStep?.({
              direction,
              entry: node.entry,
              status: 'skipped',
            });
            notify();

            if (
              mutationEpoch !== startEpoch ||
              clearEpoch !== startClearEpoch
            ) {
              return Object.freeze({ entry: node.entry, status: 'skipped' });
            }
            continue;
          }

          if (wasPresent) {
            pushSettledNode(
              direction,
              node,
              startEpoch,
              startClearEpoch,
              undosLenAtStart
            );
          }
          options.onStep?.({ direction, entry: node.entry, status: 'applied' });
          notify();

          return Object.freeze({ entry: node.entry, status: 'applied' });
        } catch {
          removeFromStack(direction === 'undo' ? undos : redos, node);
          options.onStep?.({ direction, entry: node.entry, status: 'failed' });
          notify();

          return Object.freeze({ entry: node.entry, status: 'failed' });
        }
      }
    } finally {
      busy = false;
    }
  };

  const record = (action: HistoryCoordinatorAction): string => {
    if (destroyed) return action.id ?? '';

    for (const item of attached.values()) {
      const runtime = peekHistoryRuntime(item.editor);

      if (runtime) runtime.lastAutomaticGroupTime = undefined;
      clearEditorRedos(item, suppressedRedoStepIds);
    }

    for (const [retainedKey, saved] of [...retained.entries()]) {
      if (saved.json.redos.length > 0) {
        if (saved.json.undos.length === 0) {
          retained.delete(retainedKey);
        } else {
          saved.json = Object.freeze({ ...saved.json, redos: [] });
        }
      }
    }

    const id = action.id ?? `action:${allocSeq()}`;
    const entry: HistoryCoordinatorEntry = Object.freeze({
      id,
      kind: 'action',
      ...(action.label ? { label: action.label } : {}),
      timestamp: Date.now(),
    });

    undos.push({ action, entry, kind: 'action' });
    trim(undos);
    redos = [];
    mutationEpoch += 1;
    notify();

    return id;
  };

  const remove = (id: string): boolean => {
    const undoIdx = undos.findIndex((n) => n.entry.id === id);

    if (undoIdx !== -1) {
      undos.splice(undoIdx, 1);
      mutationEpoch += 1;
      notify();

      return true;
    }

    const redoIdx = redos.findIndex((n) => n.entry.id === id);

    if (redoIdx !== -1) {
      redos.splice(redoIdx, 1);
      mutationEpoch += 1;
      notify();

      return true;
    }

    return false;
  };

  const matchesEditorId = (editorId: string): boolean =>
    options.id === editorId || findAttachmentByEditorId(editorId) !== null;

  const clear = (key?: string) => {
    mutationEpoch += 1;
    clearEpoch += 1;

    if (key !== undefined) {
      retained.delete(key);
      pruneEditorNodes(key);
      const item = attached.get(key);

      if (item) {
        for (const id of item.redoIds) suppressedRedoStepIds.delete(id);
        clearEditorStack(item);
      }
      notify();

      return;
    }

    retained.clear();
    suppressedRedoStepIds.clear();
    undos = [];
    redos = [];
    for (const item of attached.values()) {
      clearEditorStack(item);
    }
    notify();
  };

  return Object.freeze({
    attach,
    canRedo: (replayOptions) => canRun('redo', replayOptions),
    canUndo: (replayOptions) => canRun('undo', replayOptions),
    clear,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const item of attached.values()) {
        item.unsubscribe();
      }
      attached.clear();
      retained.clear();
      suppressedRedoStepIds.clear();
      focusOrder.length = 0;
      undos = [];
      redos = [];
      listeners.clear();
    },
    entries: (branch: 'redo' | 'undo' = 'undo') =>
      Object.freeze(
        (branch === 'redo' ? redos : undos)
          .slice()
          .reverse()
          .map((n) => n.entry)
      ),
    getActiveKey: () => getActiveAttachment()?.key ?? null,
    getRetainedKeys: () => Object.freeze([...retained.keys()]),
    ...(options.id !== undefined ? { id: options.id } : {}),
    matchesEditorId,
    record,
    redo: (replayOptions) => step('redo', replayOptions),
    remove,
    setActive: (key) => {
      if (key === null) {
        focusOrder.length = 0;
      } else if (attached.has(key)) {
        touchFocus(key);
      }
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    undo: (replayOptions) => step('undo', replayOptions),
  });
}
