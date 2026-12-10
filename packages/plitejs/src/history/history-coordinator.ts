import { jsonEqual } from '../core/change/json';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import {
  dispatchMountedEditorHistory,
  documentReplacement,
  getEditorDocumentValue,
  hasEditorHistoryRuntime,
  hasEditorPendingHistoryReplay,
  isEditorHistoryRestore,
  mintEditorCommitHistoryStep,
  type MountedEditorHistoryOutcome,
  readCoordinatorHistoryReplayContext,
  readEditorCommitHistoryEntry,
  readEditorHistoryReplayReceipt,
  registerEditorHistoryCoordinator,
  registerHistoryTargetShortcutBridge,
  settleMountedEditorHistoryInput,
  withCoordinatorHistoryReplayContext,
} from '../core/public-state';
import { areEditorSchemaIdentitiesEqual } from '../core/schema-compiler';
import { isProposeOnlyView } from '../editor-runtime-view';
import type {
  AnyEditor,
  Editor,
  EditorCommit,
  EditorDocumentValue,
  HistoryReplayOptions,
} from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { History, type HistoryJSON } from './history';
import {
  hasHistorySessionFlushOwners,
  withPreFlushedHistorySession,
} from './history-owners';
import {
  clearEditorHistoryForCoordinator,
  type HistoryStateApi,
  type HistoryTxApi,
  readLiveEditorHistoryStepIds,
  replayEditorHistorySingleStep,
} from './history-plugin';
import { historyBatchStepId, historyStepId } from './history-step-id';

/** Outcome returned by a coordinated external undo or redo callback. */
export type HistoryCoordinatorActionResult =
  | 'applied'
  | 'blocked'
  | 'skipped'
  | boolean
  | void;
/** External undoable action interleaved with attached editors on one timeline. */
export type HistoryCoordinatorAction = Readonly<{
  id?: string;
  label?: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
  scopeKey?: string;
  undo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
}>;
/** Read-only summary of one entry on a history coordinator stack. */
export type HistoryCoordinatorEntry = Readonly<{
  id: string;
  key?: string;
  kind: 'action' | 'editor';
  label?: string;
  timestamp: number;
}>;
/** Notification emitted after a coordinated undo or redo step settles. */
export type HistoryCoordinatorStepEvent = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'failed' | 'skipped';
}>;
/** Options for attaching an editor to a history coordinator. */
export type HistoryCoordinatorAttachOptions = Readonly<{
  label?: string;
  preserve?: boolean;
}>;
/** Options for replaying one coordinated undo or redo step. */
export type HistoryCoordinatorReplayOptions = HistoryReplayOptions &
  Readonly<{ editorId?: string }>;
/** Configuration options for {@link createHistoryCoordinator}. */
export type HistoryCoordinatorOptions = Readonly<{
  id?: string;
  maxDepth?: number;
  maxRetainedBytes?: number;
  maxRetainedEditors?: number;
  onStep?: (event: HistoryCoordinatorStepEvent) => void;
}>;
/** Settled result returned by `HistoryCoordinator.undo` and `redo`. */
export type HistoryCoordinatorResult = Readonly<{
  entry?: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'busy' | 'empty' | 'failed' | 'skipped';
}>;
/** Coordinates one undo and redo timeline across mounted editors and app actions. */
export interface HistoryCoordinator {
  readonly attach: (
    key: string,
    editor: AnyEditor,
    options?: HistoryCoordinatorAttachOptions
  ) => () => void;
  readonly canRedo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly canUndo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly clear: (key?: string) => void;
  readonly destroy: () => void;
  readonly entries: (
    branch?: 'redo' | 'undo'
  ) => readonly HistoryCoordinatorEntry[];
  readonly getActiveKey: () => string | null;
  readonly getRetainedKeys: () => readonly string[];
  readonly id?: string;
  readonly matchesEditorId: (editorId: string) => boolean;
  readonly record: (action: HistoryCoordinatorAction) => string;
  readonly redo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  readonly remove: (id: string) => boolean;
  readonly setActive: (key: string | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
}

type ActionNode = Readonly<{
  action: HistoryCoordinatorAction;
  entry: HistoryCoordinatorEntry;
  kind: 'action';
}>;
type EditorNode = {
  entry: HistoryCoordinatorEntry;
  key: string;
  kind: 'editor';
  stepId?: string;
};
type TimelineNode = ActionNode | EditorNode;
type Attachment = {
  editor: AnyEditor;
  key: string;
  label?: string;
  preserve: boolean;
  unregister: () => void;
  unsubscribe: () => void;
};
type Retained = {
  bytes: number;
  document: EditorDocumentValue;
  json: HistoryJSON;
  schema: EditorSchemaIdentity;
};
type StepOutcome = {
  cascade?: false;
  movedStepId?: string;
  status: HistoryCoordinatorResult['status'];
};
const historyOf = (editor: AnyEditor) =>
  editor as unknown as {
    read: { history?: HistoryStateApi };
    update: (fn: (tx: { history?: HistoryTxApi }) => void) => void;
  };
const isWritable = (editor: AnyEditor) =>
  hasEditorHistoryRuntime(editor) &&
  !editor.read.view.isReadOnly() &&
  !isProposeOnlyView(editor) &&
  !editor.read.view.isComposing();
const editorCanRun = (
  editor: AnyEditor,
  direction: 'redo' | 'undo',
  filter?: HistoryReplayOptions
) => {
  const h = isWritable(editor) ? historyOf(editor).read.history : undefined;
  return Boolean(
    h &&
    h.pending() === null &&
    (direction === 'undo' ? h.hasUndo(filter) : h.hasRedo(filter))
  );
};
const snapshotBytes = (doc: EditorDocumentValue, json: HistoryJSON) =>
  (JSON.stringify(json).length + JSON.stringify(doc).length) * 2;
const popEditorNode = (
  stack: TimelineNode[],
  key: string,
  stepId?: string
): EditorNode | null => {
  for (const exact of stepId !== undefined ? [true, false] : [false]) {
    const idx = stack.findLastIndex(
      (n) =>
        n.kind === 'editor' && n.key === key && (!exact || n.stepId === stepId)
    );
    if (idx !== -1) return stack.splice(idx, 1)[0] as EditorNode;
  }
  return null;
};

/** Create a chronological coordinator across attached editors and app-level workspace actions. */
export function createHistoryCoordinator(
  options: HistoryCoordinatorOptions = {}
): HistoryCoordinator {
  const maxDepth = Math.max(1, options.maxDepth ?? 100);
  const maxRetainedEditors = Math.max(0, options.maxRetainedEditors ?? 24);
  const maxRetainedBytes = Math.max(
    0,
    options.maxRetainedBytes ?? 4 * 1024 * 1024
  );
  const attached = new Map<string, Attachment>();
  const retained = new Map<string, Retained>();
  const keyClearEpochs = new Map<string, number>();
  const focusOrder: string[] = [];
  const listeners = new Set<() => void>();
  let retainedBytes = 0;
  let undos: TimelineNode[] = [];
  let redos: TimelineNode[] = [];
  let busy = false;
  let activeRunId = 0;
  let stepRunId = 0;
  let destroyed = false;
  let mutationEpoch = 0;
  let clearAllEpoch = 0;
  let replayingKey: string | null = null;
  let inFlightNode: TimelineNode | null = null;
  let inFlightRemoved = false;
  let nextSeq = 0;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const subscribeListener = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const clearRun = (runId: number) => {
    if (activeRunId !== runId) return false;
    activeRunId = 0;
    inFlightNode = null;
    inFlightRemoved = false;
    busy = false;
    return true;
  };
  const trim = (stack: TimelineNode[]) => {
    if (stack.length > maxDepth) stack.splice(0, stack.length - maxDepth);
  };
  const touchFocus = (key: string) => {
    const idx = focusOrder.indexOf(key);
    if (idx !== -1) focusOrder.splice(idx, 1);
    focusOrder.push(key);
  };
  const activeAttachment = (): Attachment | null => {
    const key = focusOrder.findLast((k) => attached.has(k));
    return key !== undefined ? (attached.get(key) ?? null) : null;
  };
  const findByEditorId = (editorId: string): Attachment | null =>
    [...attached.values()].find(
      (item) =>
        item.editor.id === editorId ||
        getEditorRuntimeOwner(item.editor).id === editorId
    ) ?? null;
  const reconcileKey = (
    key: string,
    live?: Readonly<{
      redoIds: ReadonlySet<string>;
      undoIds: ReadonlySet<string>;
    }>
  ) => {
    const keep = (ids: ReadonlySet<string> | undefined) => (n: TimelineNode) =>
      n.kind !== 'editor' ||
      n.key !== key ||
      (ids !== undefined && (n.stepId === undefined || ids.has(n.stepId)));
    undos = undos.filter(keep(live?.undoIds));
    redos = redos.filter(keep(live?.redoIds));
  };
  const dropRetained = (key: string, prune = false) => {
    const prev = retained.get(key);
    if (prev) {
      retained.delete(key);
      retainedBytes = Math.max(0, retainedBytes - prev.bytes);
    }
    if (prune) reconcileKey(key);
  };
  const captureRetention = (item: Attachment) => {
    if (!item.preserve || maxRetainedEditors <= 0 || maxRetainedBytes <= 0) {
      return;
    }
    if (
      !hasEditorHistoryRuntime(item.editor) ||
      hasEditorPendingHistoryReplay(item.editor)
    ) {
      dropRetained(item.key, true);
      return;
    }
    try {
      const json = History.toJSON(item.editor as Editor);
      if (json.undos.length === 0 && json.redos.length === 0) {
        dropRetained(item.key, true);
        return;
      }
      const decoded = History.fromJSON(item.editor as Editor, json);
      const document = getEditorDocumentValue(item.editor);
      const bytes = snapshotBytes(document, json);
      reconcileKey(item.key, {
        redoIds: new Set(decoded.redos.map(historyBatchStepId)),
        undoIds: new Set(decoded.undos.map(historyBatchStepId)),
      });
      dropRetained(item.key);
      if (bytes > maxRetainedBytes) {
        dropRetained(item.key, true);
        return;
      }
      retained.set(item.key, {
        bytes,
        document,
        json,
        schema: item.editor.read.schema.identity(),
      });
      retainedBytes += bytes;
      for (const oldest of [...retained.keys()]) {
        if (
          retained.size <= maxRetainedEditors &&
          retainedBytes <= maxRetainedBytes
        ) {
          break;
        }
        dropRetained(oldest, true);
      }
    } catch {
      dropRetained(item.key, true);
    }
  };
  const restoreRetention = (key: string, editor: AnyEditor) => {
    const saved = retained.get(key);
    if (!saved) return;
    dropRetained(key);
    const h = hasEditorHistoryRuntime(editor)
      ? historyOf(editor).read.history
      : undefined;
    if (!h || h.hasUndo() || h.hasRedo()) return;
    if (
      !areEditorSchemaIdentitiesEqual(
        saved.schema,
        editor.read.schema.identity()
      ) ||
      !jsonEqual(saved.document, getEditorDocumentValue(editor))
    ) {
      reconcileKey(key);
      return;
    }
    try {
      const decoded = History.fromJSON(editor as Editor, saved.json);
      historyOf(editor).update((tx) => tx.history?.restore(decoded));
      reconcileKey(key, {
        redoIds: new Set(decoded.redos.map(historyBatchStepId)),
        undoIds: new Set(decoded.undos.map(historyBatchStepId)),
      });
    } catch {
      reconcileKey(key);
    }
  };
  const makeEditorNode = (item: Attachment, stepId?: string): EditorNode => ({
    entry: Object.freeze({
      id: `editor:${item.key}:${(nextSeq += 1)}`,
      key: item.key,
      kind: 'editor' as const,
      ...(item.label ? { label: item.label } : {}),
      timestamp: Date.now(),
    }),
    key: item.key,
    kind: 'editor',
    stepId,
  });
  const reconcileLive = (item: Attachment) =>
    reconcileKey(item.key, readLiveEditorHistoryStepIds(item.editor));
  const handleCommit = (item: Attachment, commit?: EditorCommit) => {
    if (destroyed || !commit) return;
    if (
      isEditorHistoryRestore(item.editor, commit) ||
      commit.annotations[documentReplacement.key] === true
    ) {
      reconcileLive(item);
      notify();
      return;
    }
    if (
      replayingKey === item.key &&
      (commit.origin === 'history-undo' || commit.origin === 'history-redo')
    ) {
      notify();
      return;
    }
    const commitEntry = readEditorCommitHistoryEntry(item.editor, commit);
    const commitStep = mintEditorCommitHistoryStep(item.editor, commit);
    if (commitStep?.how === 'undo' || commitStep?.how === 'redo') {
      const moved = popEditorNode(
        commitStep.how === 'undo' ? undos : redos,
        item.key,
        commitStep.id
      );
      if (moved) {
        moved.stepId = commitStep.id;
        const dst = commitStep.how === 'undo' ? redos : undos;
        dst.push(moved);
        trim(dst);
      }
      reconcileLive(item);
      notify();
      return;
    }
    if (
      !commitEntry ||
      (commitEntry.how !== 'push' && commitEntry.how !== 'merge')
    ) {
      return;
    }
    if (attached.size <= 1) touchFocus(item.key);
    const stepId = commitStep?.id ?? historyStepId(commitEntry.entry);
    const reused =
      commitEntry.how === 'merge'
        ? popEditorNode(undos, item.key, stepId)
        : null;
    undos.push(
      reused
        ? Object.assign(reused, {
            entry: Object.freeze({ ...reused.entry, timestamp: Date.now() }),
          })
        : makeEditorNode(item, stepId)
    );
    trim(undos);
    reconcileLive(item);
    redos = [];
    mutationEpoch += 1;
    notify();
  };
  const doneTarget = (status: 'busy' | 'empty') => ({
    kind: 'done' as const,
    status,
  });
  const resolveTarget = (
    direction: 'redo' | 'undo',
    opts?: HistoryCoordinatorReplayOptions
  ) => {
    const check = (target: Attachment, node: EditorNode | null) =>
      hasEditorPendingHistoryReplay(target.editor)
        ? doneTarget('busy')
        : editorCanRun(target.editor, direction, opts)
          ? { kind: 'editor' as const, node, target }
          : null;
    const editorId = opts?.editorId;
    const target =
      editorId !== undefined ? findByEditorId(editorId) : activeAttachment();
    if (editorId !== undefined && !target) return doneTarget('empty');
    const hasFilter = Boolean(
      opts?.authors || opts?.origins || opts?.ignoredOrigins
    );
    const stack = direction === 'undo' ? undos : redos;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const node = stack[i];
      if (node.kind === 'action') {
        if (
          !hasFilter &&
          (editorId === undefined || node.action.scopeKey === target?.key)
        ) {
          return { kind: 'action' as const, node };
        }
        continue;
      }
      if (!target || node.key !== target.key) continue;
      const found = check(target, node);
      if (found) return found;
    }
    return (target && check(target, null)) ?? doneTarget('empty');
  };
  const isCleared = (node: TimelineNode, clearAll: number, keyClear: number) =>
    destroyed ||
    clearAllEpoch !== clearAll ||
    (node.kind === 'editor' &&
      (keyClearEpochs.get(node.key) ?? 0) !== keyClear);
  const finishEditorOutcome = (
    outcome: MountedEditorHistoryOutcome
  ): StepOutcome => {
    replayingKey = null;
    if (outcome.status === 'applied') {
      const receipt = readEditorHistoryReplayReceipt(outcome);
      return {
        movedStepId: receipt ? historyStepId(receipt.group) : undefined,
        status: 'applied',
      };
    }
    if (outcome.status === 'unavailable') {
      const blocked =
        outcome.reason === 'composing' ||
        outcome.reason === 'hidden' ||
        outcome.reason === 'read-only';
      return { status: blocked ? 'blocked' : 'empty' };
    }
    return outcome.status === 'skipped' && outcome.cascade === false
      ? { cascade: false, status: 'skipped' }
      : { status: outcome.status };
  };
  const startEditorReplay = (
    target: Attachment,
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions,
    onStarted?: (s: boolean) => void
  ): Promise<StepOutcome> => {
    const ctx = readCoordinatorHistoryReplayContext() ?? {
      focusPolicy: 'restore-root' as const,
      origin: 'control' as const,
    };
    replayingKey = target.key;
    const onErr = (): StepOutcome => {
      replayingKey = null;
      return { status: 'failed' };
    };
    try {
      const mounted = dispatchMountedEditorHistory(target.editor, direction, {
        ...ctx,
        onStarted,
        replayOptions,
        singleStep: true,
      });
      if (mounted) return mounted.then(finishEditorOutcome, onErr);
      if (!isWritable(target.editor)) {
        replayingKey = null;
        onStarted?.(false);
        return Promise.resolve({ status: 'empty' });
      }
      const raw = replayEditorHistorySingleStep(
        target.editor,
        direction,
        replayOptions
      );
      onStarted?.(
        raw.status === 'applied' ||
          raw.status === 'pending' ||
          raw.status === 'busy'
      );
      return raw.status === 'pending'
        ? raw.settled.then(finishEditorOutcome, onErr)
        : Promise.resolve(finishEditorOutcome(raw));
    } catch {
      onStarted?.(false);
      return Promise.resolve(onErr());
    }
  };
  const runAction = async (
    node: ActionNode,
    direction: 'redo' | 'undo'
  ): Promise<StepOutcome> => {
    try {
      const raw =
        direction === 'undo' ? node.action.undo() : node.action.redo();
      const isAsync = Boolean(
        raw && typeof (raw as PromiseLike<unknown>).then === 'function'
      );
      if (isAsync) notify();
      const res = isAsync
        ? await (raw as PromiseLike<HistoryCoordinatorActionResult>)
        : (raw as HistoryCoordinatorActionResult);
      const status =
        res === 'blocked'
          ? 'blocked'
          : res === false || res === 'skipped'
            ? 'skipped'
            : 'applied';
      return { status };
    } catch {
      return { status: 'failed' };
    }
  };
  const withPreFlush = <T>(
    editor: AnyEditor | undefined,
    direction: 'redo' | 'undo',
    fn: () => T
  ): T =>
    direction === 'undo' &&
    editor &&
    isWritable(editor) &&
    hasHistorySessionFlushOwners(editor)
      ? withPreFlushedHistorySession(editor, 'undo', fn)
      : fn();
  const settle = (
    runId: number,
    direction: 'redo' | 'undo',
    status: HistoryCoordinatorStepEvent['status'],
    entry?: HistoryCoordinatorEntry
  ) => {
    clearRun(runId);
    if (entry) options.onStep?.({ direction, entry, status });
    notify();
    return Object.freeze({ ...(entry ? { entry } : {}), status });
  };
  const step = async (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryCoordinatorReplayOptions,
    onStarted?: (s: boolean) => void,
    repeat = false
  ): Promise<HistoryCoordinatorResult> => {
    if (destroyed || busy) {
      onStarted?.(false);
      return Object.freeze({ status: destroyed ? 'empty' : 'busy' });
    }
    stepRunId += 1;
    const runId = stepRunId;
    activeRunId = runId;
    busy = true;
    let firstPass = true;
    try {
      while (true) {
        const startEpoch = mutationEpoch;
        const startClearAll = clearAllEpoch;
        const anchor = undos.at(-1) ?? null;
        const notifyStart = firstPass ? onStarted : undefined;
        const preTarget =
          replayOptions?.editorId !== undefined
            ? findByEditorId(replayOptions.editorId)
            : activeAttachment();
        firstPass = false;
        const picked = withPreFlush(preTarget?.editor, direction, () => {
          const next = resolveTarget(direction, replayOptions);
          if (next.kind === 'done') {
            notifyStart?.(false);
            return next;
          }
          inFlightNode = next.node;
          inFlightRemoved = false;
          if (next.kind === 'action') {
            notifyStart?.(true);
            if (repeat) return doneTarget('empty');
            return {
              ...next,
              promise: runAction(next.node, direction),
              startKeyClear: 0,
            };
          }
          return {
            ...next,
            promise: startEditorReplay(
              next.target,
              direction,
              replayOptions,
              notifyStart
            ),
            startKeyClear: keyClearEpochs.get(next.target.key) ?? 0,
          };
        });
        if (picked.kind === 'done') {
          return Object.freeze({ status: picked.status });
        }
        const { cascade, movedStepId, status } = await picked.promise;
        const { startKeyClear } = picked;
        if (status === 'busy' || status === 'blocked') {
          if (picked.kind === 'action' && status === 'blocked') {
            return settle(runId, direction, 'blocked', picked.node.entry);
          }
          return Object.freeze({
            ...(picked.node ? { entry: picked.node.entry } : {}),
            status,
          });
        }
        const src = direction === 'undo' ? undos : redos;
        const idx = picked.node ? src.indexOf(picked.node) : -1;
        if (idx !== -1) src.splice(idx, 1);
        if (status === 'skipped' || status === 'empty') {
          if (picked.kind === 'editor') reconcileLive(picked.target);
          if (status === 'skipped') {
            if (picked.kind === 'action') {
              options.onStep?.({
                direction,
                entry: picked.node.entry,
                status: 'skipped',
              });
            }
            if (cascade === false) {
              return settle(runId, direction, 'skipped', picked.node?.entry);
            }
            notify();
            if (
              picked.node &&
              (mutationEpoch !== startEpoch ||
                isCleared(picked.node, startClearAll, startKeyClear))
            ) {
              return Object.freeze({
                entry: picked.node.entry,
                status: 'skipped',
              });
            }
            continue;
          }
          if (picked.node) continue;
          return Object.freeze({ status: 'empty' });
        }
        if (status !== 'applied') {
          return settle(runId, direction, 'failed', picked.node?.entry);
        }
        let settledNode: TimelineNode = picked.node as TimelineNode;
        if (picked.kind === 'editor') {
          const edNode =
            picked.node &&
            (!movedStepId ||
              !picked.node.stepId ||
              movedStepId === picked.node.stepId)
              ? picked.node
              : (popEditorNode(src, picked.target.key, movedStepId) ??
                makeEditorNode(picked.target, movedStepId));
          if (movedStepId) edNode.stepId = movedStepId;
          settledNode = edNode;
        }
        if (
          !inFlightRemoved &&
          !isCleared(settledNode, startClearAll, startKeyClear)
        ) {
          if (direction === 'undo') {
            if (mutationEpoch === startEpoch) {
              redos.push(settledNode);
              trim(redos);
            }
          } else {
            if (mutationEpoch === startEpoch) undos.push(settledNode);
            else {
              undos.splice(
                anchor ? undos.indexOf(anchor) + 1 : 0,
                0,
                settledNode
              );
            }
            trim(undos);
          }
        }
        return settle(runId, direction, 'applied', settledNode.entry);
      }
    } finally {
      if (clearRun(runId)) notify();
    }
  };
  const clearAllState = () => {
    keyClearEpochs.clear();
    retained.clear();
    retainedBytes = 0;
    undos = [];
    redos = [];
  };
  const detachItem = (item: Attachment, retain: boolean) => {
    item.unsubscribe();
    item.unregister();
    if (retain) captureRetention(item);
  };
  const runControlledStep = (
    direction: 'redo' | 'undo',
    preTarget: Attachment | null,
    replayOptions: HistoryCoordinatorReplayOptions | undefined,
    focusPolicy: 'none' | 'preserve' | 'restore-root',
    repeat = false
  ): boolean => {
    if (destroyed || busy) return false;
    if (preTarget && isWritable(preTarget.editor)) {
      settleMountedEditorHistoryInput(preTarget.editor);
    }
    return withPreFlush(preTarget?.editor, direction, () => {
      const target = resolveTarget(direction, replayOptions);
      if (target.kind === 'done') return false;
      let started = false;
      const mark = (s: boolean) => {
        started = s;
      };
      withCoordinatorHistoryReplayContext(
        { focusPolicy, origin: 'control' },
        () => {
          void step(direction, replayOptions, mark, repeat);
        }
      );
      return started;
    });
  };
  const coordinator: HistoryCoordinator = Object.freeze<HistoryCoordinator>({
    attach: (key, editor, attachOptions = {}) => {
      if (destroyed) return () => {};
      const existing = attached.get(key);
      if (existing) {
        if (existing.editor === editor) {
          touchFocus(key);
          notify();
          return () => {};
        }
        detachItem(existing, true);
        attached.delete(key);
      }
      const preserve = attachOptions.preserve !== false;
      if (preserve) restoreRetention(key, editor);
      const item: Attachment = {
        editor,
        key,
        label: attachOptions.label,
        preserve,
        unregister: () => {},
        unsubscribe: () => {},
      };
      item.unsubscribe = editor.subscribeCommit((commit) =>
        handleCommit(item, commit)
      );
      const scopedOptionsFor = (replayOptions?: HistoryReplayOptions) =>
        attached.size > 1 && focusOrder.at(-1) !== key
          ? { ...replayOptions, editorId: editor.id }
          : replayOptions;
      item.unregister = registerEditorHistoryCoordinator(editor, {
        canRun: (direction, replayOptions) => {
          if (destroyed || busy) return false;
          const target = resolveTarget(
            direction,
            scopedOptionsFor(replayOptions)
          );
          if (target.kind === 'done') return false;
          return target.kind === 'action' ? 'action' : 'editor';
        },
        dispatchControl: (direction, ctx) =>
          runControlledStep(
            direction,
            item,
            scopedOptionsFor(ctx.replayOptions),
            ctx.focusPolicy,
            ctx.repeat
          ),
        dispatchFromEditable: (direction, ctx) => {
          if (destroyed) return false;
          if (!ctx.editorId) touchFocus(key);
          const opts = ctx.editorId ? { editorId: ctx.editorId } : undefined;
          withCoordinatorHistoryReplayContext(
            { focusPolicy: ctx.focusPolicy, origin: ctx.origin },
            () => {
              void step(direction, opts, undefined, ctx.repeat);
            }
          );
          return true;
        },
        isBusy: () => busy,
        subscribe: subscribeListener,
      });
      attached.set(key, item);
      touchFocus(key);
      notify();
      let detached = false;
      return () => {
        if (detached || attached.get(key) !== item) return;
        detached = true;
        detachItem(item, true);
        attached.delete(key);
        const idx = focusOrder.indexOf(key);
        if (idx !== -1) focusOrder.splice(idx, 1);
        notify();
      };
    },
    canRedo: (o) =>
      !destroyed && !busy && resolveTarget('redo', o).kind !== 'done',
    canUndo: (o) =>
      !destroyed && !busy && resolveTarget('undo', o).kind !== 'done',
    clear: (key) => {
      if (key !== undefined) {
        keyClearEpochs.set(key, (keyClearEpochs.get(key) ?? 0) + 1);
        dropRetained(key, true);
        const item = attached.get(key);
        if (item) clearEditorHistoryForCoordinator(item.editor, 'all');
        notify();
        return;
      }
      mutationEpoch += 1;
      clearAllEpoch += 1;
      clearAllState();
      for (const item of attached.values()) {
        clearEditorHistoryForCoordinator(item.editor, 'all');
      }
      notify();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const item of attached.values()) detachItem(item, false);
      attached.clear();
      clearAllState();
      focusOrder.length = 0;
      listeners.clear();
    },
    entries: (branch = 'undo') =>
      Object.freeze(
        [...(branch === 'redo' ? redos : undos)].reverse().map((n) => n.entry)
      ),
    getActiveKey: () => activeAttachment()?.key ?? null,
    getRetainedKeys: () => Object.freeze([...retained.keys()]),
    ...(options.id !== undefined ? { id: options.id } : {}),
    matchesEditorId: (editorId) =>
      options.id === editorId || findByEditorId(editorId) !== null,
    record: (action) => {
      if (destroyed) return action.id ?? '';
      for (const item of attached.values()) {
        clearEditorHistoryForCoordinator(item.editor, 'redos');
      }
      for (const [k, saved] of [...retained.entries()]) {
        if (saved.json.redos.length === 0) continue;
        if (saved.json.undos.length === 0) {
          dropRetained(k);
          continue;
        }
        const nextJson: HistoryJSON = Object.freeze({
          ...saved.json,
          redos: [],
        });
        const nextBytes = snapshotBytes(saved.document, nextJson);
        retainedBytes = Math.max(0, retainedBytes - saved.bytes + nextBytes);
        saved.json = nextJson;
        saved.bytes = nextBytes;
      }
      const now = Date.now();
      const prev = undos.at(-1);
      const canMerge =
        action.mergeKey !== undefined &&
        redos.length === 0 &&
        prev !== inFlightNode &&
        prev?.kind === 'action' &&
        prev.action.mergeKey === action.mergeKey &&
        prev.action.scopeKey === action.scopeKey &&
        now - prev.entry.timestamp <= (action.mergeWindowMs ?? 500);
      const id = canMerge
        ? prev.entry.id
        : (action.id ?? `action:${(nextSeq += 1)}`);
      const label = action.label ?? (canMerge ? prev.entry.label : undefined);
      const entry = Object.freeze({
        id,
        kind: 'action' as const,
        ...(label ? { label } : {}),
        timestamp: now,
      });
      if (canMerge) {
        const nextAction = {
          ...action,
          ...(label ? { label } : {}),
          undo: prev.action.undo,
        };
        undos[undos.length - 1] = { action: nextAction, entry, kind: 'action' };
      } else {
        undos.push({ action, entry, kind: 'action' });
        trim(undos);
        redos = [];
      }
      mutationEpoch += 1;
      notify();
      return id;
    },
    redo: (replayOptions) => step('redo', replayOptions),
    remove: (id) => {
      let removed = false;
      for (const stack of [undos, redos]) {
        const idx = stack.findIndex((n) => n.entry.id === id);
        if (idx !== -1) {
          stack.splice(idx, 1);
          removed = true;
          break;
        }
      }
      if (inFlightNode?.entry.id === id) {
        inFlightRemoved = true;
        removed = true;
      }
      if (removed) notify();
      return removed;
    },
    setActive: (key) => {
      if (key === null) focusOrder.length = 0;
      else if (attached.has(key)) touchFocus(key);
      notify();
    },
    subscribe: subscribeListener,
    undo: (replayOptions) => step('undo', replayOptions),
  });

  registerHistoryTargetShortcutBridge(coordinator, {
    runShortcut: (direction, { editorId, filter, focusPolicy, repeat }) =>
      runControlledStep(
        direction,
        editorId !== undefined ? findByEditorId(editorId) : activeAttachment(),
        filter || editorId !== undefined
          ? { ...filter, ...(editorId !== undefined ? { editorId } : {}) }
          : undefined,
        focusPolicy,
        repeat
      ),
  });

  return coordinator;
}
