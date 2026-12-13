import {
  getLastDeliveredCommitVersion,
  getLastStartedCommit,
} from '../core/commit-observers';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import {
  hasEditorHistoryRuntime,
  hasEditorPendingHistoryReplay,
  isEditorHistoryRestore,
  mintEditorCommitHistoryStep,
  readCoordinatorHistoryReplayContext,
  readEditorCommitHistoryEntry,
  registerHistoryTargetShortcutBridge,
  settleMountedEditorHistoryInput,
  withCoordinatorHistoryReplayContext,
} from '../core/history-bridge';
import {
  canBindEditorHistoryCoordinator,
  registerEditorHistoryCoordinator,
} from '../core/history-coordinator';
import { documentReplacement } from '../core/owner-store';
import type {
  AnyEditor,
  Editor,
  EditorCommit,
  HistoryReplayOptions,
} from '../interfaces/editor';
import {
  clearEditorHistoryForCoordinator,
  observeCommitProvisionalFirstWrite,
  readLiveEditorHistoryHeadStepId,
  readLiveEditorHistoryStepIds,
} from './history-coordinator-bridge';
import {
  editorCanRun,
  type EnsureMountedOutcome,
  hasRawHistoryStep,
  isWritable,
  popCoordinatorEditorNode,
  recordCoordinatorAction,
  type ReplayContext,
  runCoordinatorAction,
  runCoordinatorEnsureMounted,
  runTargetedActionUndo,
  startEditorHistoryReplay,
  type StepOutcome,
  withPreFlush,
} from './history-coordinator-replay';
import { createHistoryCoordinatorRetention } from './history-coordinator-retention';
import type {
  HistoryCoordinator,
  HistoryCoordinatorAction,
  HistoryCoordinatorEntry,
  HistoryCoordinatorOptions,
  HistoryCoordinatorReplayOptions,
  HistoryCoordinatorResult,
  HistoryCoordinatorStepEvent,
} from './history-coordinator-types';
import { historyStepId } from './history-step-id';

export type {
  HistoryCoordinator,
  HistoryCoordinatorAction,
  HistoryCoordinatorActionResult,
  HistoryCoordinatorAttachOptions,
  HistoryCoordinatorEnsureMountedInfo,
  HistoryCoordinatorEnsureMountedResult,
  HistoryCoordinatorEntry,
  HistoryCoordinatorOptions,
  HistoryCoordinatorReplayOptions,
  HistoryCoordinatorResult,
  HistoryCoordinatorStepEvent,
} from './history-coordinator-types';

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
  attachCount: number;
  editor: AnyEditor;
  key: string;
  label?: string;
  preserve: boolean;
  unregister: () => void;
  unsubscribe: () => void;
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
  const attachGenerations = new Map<string, number>();
  const keyClearEpochs = new Map<string, number>();
  const provisionalFirstWrites = new Map<string, string>();
  const focusOrder: string[] = [];
  const listeners = new Set<() => void>();
  let undos: TimelineNode[] = [];
  let redos: TimelineNode[] = [];
  let busy = false;
  let activeRunId = 0;
  let stepRunId = 0;
  let destroyed = false;
  let mutationEpoch = 0;
  let clearAllEpoch = 0;
  let provisionalClearEpoch = 0;
  let pauseRepeatAfterReveal = false;
  let replayingKey: string | null = null;
  let replayingRunId = 0;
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
    if (replayingRunId === runId) {
      replayingKey = null;
      replayingRunId = 0;
    }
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
  const findByEditorId = (editorId: string): Attachment | null => {
    let bindableOwnerMatch: Attachment | null = null;
    let confinedExactMatch: Attachment | null = null;
    for (const item of attached.values()) {
      const bindable = canBindEditorHistoryCoordinator(item.editor);
      if (bindable && item.editor.id === editorId) return item;
      if (
        bindable &&
        !bindableOwnerMatch &&
        getEditorRuntimeOwner(item.editor).id === editorId
      ) {
        bindableOwnerMatch = item;
      } else if (
        !bindable &&
        !confinedExactMatch &&
        item.editor.id === editorId
      ) {
        confinedExactMatch = item;
      }
    }
    return bindableOwnerMatch ?? confinedExactMatch;
  };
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
  const retention = createHistoryCoordinatorRetention({
    maxRetainedBytes,
    maxRetainedEditors,
    reconcileKey,
  });
  const clearOtherRedos = (exceptKey?: string) => {
    for (const item of attached.values()) {
      if (item.key !== exceptKey) {
        clearEditorHistoryForCoordinator(item.editor, 'redos');
      }
    }
    retention.clearRedos();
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
    reconcileKey(
      item.key,
      hasEditorHistoryRuntime(item.editor)
        ? readLiveEditorHistoryStepIds(item.editor as Editor)
        : undefined
    );
  const clearProvisionalForKey = (key: string) => {
    for (const [stepId, ownerKey] of [...provisionalFirstWrites.entries()]) {
      if (ownerKey === key) provisionalFirstWrites.delete(stepId);
    }
  };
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
      const moved = popCoordinatorEditorNode(
        commitStep.how === 'undo' ? undos : redos,
        item.key,
        commitStep.id
      ) as EditorNode | null;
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
        ? (popCoordinatorEditorNode(
            undos,
            item.key,
            stepId
          ) as EditorNode | null)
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
    pauseRepeatAfterReveal = false;
    const startClearAll = clearAllEpoch;
    const startKeyClear = keyClearEpochs.get(item.key) ?? 0;
    const startProvisionalClear = provisionalClearEpoch;
    let provisionalStepId: string | null = null;
    provisionalStepId = observeCommitProvisionalFirstWrite(commit, (end) => {
      if (destroyed) return;
      const current = attached.get(item.key);
      if (!current || current.editor !== item.editor) return;
      const wasProvisional =
        provisionalStepId !== null &&
        provisionalFirstWrites.delete(provisionalStepId);
      const stillEligible =
        wasProvisional ||
        (clearAllEpoch === startClearAll &&
          (keyClearEpochs.get(item.key) ?? 0) === startKeyClear &&
          provisionalClearEpoch === startProvisionalClear);
      if (end === 'confirmed') {
        if (stillEligible) {
          pauseRepeatAfterReveal = false;
          clearOtherRedos(item.key);
          redos = [];
          mutationEpoch += 1;
        }
        notify();
        return;
      }
      reconcileLive(current);
      notify();
    });
    if (provisionalStepId !== null) {
      provisionalFirstWrites.set(provisionalStepId, item.key);
    } else {
      provisionalFirstWrites.clear();
      provisionalClearEpoch += 1;
      clearOtherRedos(item.key);
      redos = [];
    }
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
    if (direction === 'redo' && provisionalFirstWrites.size > 0) {
      return doneTarget('empty');
    }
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
    if (target && hasEditorPendingHistoryReplay(target.editor)) {
      return doneTarget('busy');
    }
    const hasFilter = Boolean(
      opts?.authors || opts?.origins || opts?.ignoredOrigins
    );
    const canMountRetained =
      Boolean(options.ensureMounted) && editorId === undefined && !hasFilter;
    let blockedByNewerOther = false;
    const stack = direction === 'undo' ? undos : redos;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const node = stack[i];
      if (node.kind === 'action') {
        if (
          !hasFilter &&
          (editorId === undefined || node.action.scopeKey === target?.key)
        ) {
          if (editorId === undefined && blockedByNewerOther) continue;
          return { kind: 'action' as const, node };
        }
        continue;
      }
      if (target && node.key === target.key) {
        const found = check(target, node);
        if (found) return found;
        if (
          !hasFilter &&
          !isWritable(target.editor) &&
          hasRawHistoryStep(target.editor, direction)
        ) {
          return doneTarget('empty');
        }
        continue;
      }
      const peer = attached.get(node.key);
      if (peer) {
        if (
          !hasFilter &&
          editorId === undefined &&
          hasRawHistoryStep(peer.editor, direction)
        ) {
          blockedByNewerOther = true;
        }
        continue;
      }
      if (
        canMountRetained &&
        !blockedByNewerOther &&
        retention.canRun(node.key, direction)
      ) {
        return { kind: 'retained' as const, key: node.key, node };
      }
    }
    return doneTarget('empty');
  };
  const isCleared = (node: TimelineNode, clearAll: number, keyClear: number) =>
    destroyed ||
    clearAllEpoch !== clearAll ||
    (node.kind === 'editor' &&
      (keyClearEpochs.get(node.key) ?? 0) !== keyClear) ||
    (node.kind === 'action' &&
      node.action.scopeKey !== undefined &&
      (keyClearEpochs.get(node.action.scopeKey) ?? 0) !== keyClear);
  const startEditorReplay = (
    runId: number,
    target: Attachment,
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions,
    onStarted?: (s: boolean) => void,
    replayCtx?: ReplayContext | null,
    startOnHiddenRoot = false
  ): Promise<StepOutcome> =>
    startEditorHistoryReplay({
      clearReplaying: () => {
        if (replayingRunId === runId) {
          replayingKey = null;
          replayingRunId = 0;
        }
      },
      direction,
      editor: target.editor,
      onStarted,
      replayCtx,
      replayOptions,
      setReplaying: () => {
        replayingKey = target.key;
        replayingRunId = runId;
      },
      startOnHiddenRoot,
    });
  const runAction = (node: ActionNode, direction: 'redo' | 'undo') =>
    runCoordinatorAction(node.action, direction, notify);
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
  const finishSettledStep = (
    runId: number,
    direction: 'redo' | 'undo',
    picked:
      | Readonly<{ kind: 'action'; node: ActionNode; startKeyClear: number }>
      | Readonly<{
          kind: 'editor';
          node: EditorNode | null;
          startKeyClear: number;
          target: Attachment;
        }>,
    outcome: StepOutcome,
    startEpoch: number,
    startClearAll: number,
    anchor: TimelineNode | null
  ): HistoryCoordinatorResult | 'continue' => {
    const { cascade, movedStepId, status } = outcome;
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
    if (status !== 'applied' && status !== 'skipped' && status !== 'empty') {
      if (picked.kind === 'editor') {
        reconcileLive(picked.target);
      } else {
        const idx = src.indexOf(picked.node);
        if (idx !== -1) src.splice(idx, 1);
      }
      return settle(runId, direction, 'failed', picked.node?.entry);
    }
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
        return 'continue';
      }
      if (picked.node) return 'continue';
      return Object.freeze({ status: 'empty' });
    }
    let settledNode: TimelineNode = picked.node as TimelineNode;
    if (picked.kind === 'editor') {
      const edNode =
        picked.node &&
        (!movedStepId ||
          !picked.node.stepId ||
          movedStepId === picked.node.stepId)
          ? picked.node
          : ((popCoordinatorEditorNode(
              src,
              picked.target.key,
              movedStepId
            ) as EditorNode | null) ??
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
          undos.splice(anchor ? undos.indexOf(anchor) + 1 : 0, 0, settledNode);
        }
        trim(undos);
      }
    }
    return settle(runId, direction, 'applied', settledNode.entry);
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
    if (repeat && pauseRepeatAfterReveal) {
      onStarted?.(true);
      return Object.freeze({ status: 'empty' });
    }
    if (!repeat) pauseRepeatAfterReveal = false;
    const replayCtx = readCoordinatorHistoryReplayContext();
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
            const startKeyClear =
              next.node.action.scopeKey !== undefined
                ? (keyClearEpochs.get(next.node.action.scopeKey) ?? 0)
                : 0;
            return {
              ...next,
              promise: runAction(next.node, direction),
              startKeyClear,
            };
          }
          if (next.kind === 'retained') {
            notifyStart?.(true);
            if (repeat) return doneTarget('empty');
            const startKeyClear = keyClearEpochs.get(next.key) ?? 0;
            return {
              ...next,
              promise: runCoordinatorEnsureMounted(
                options.ensureMounted,
                next.key,
                direction,
                next.node.entry,
                notify
              ),
              startKeyClear,
            };
          }
          const startKeyClear = keyClearEpochs.get(next.target.key) ?? 0;
          return {
            ...next,
            promise: startEditorReplay(
              runId,
              next.target,
              direction,
              replayOptions,
              notifyStart,
              replayCtx,
              Boolean(options.ensureMounted)
            ),
            startKeyClear,
          };
        });
        if (picked.kind === 'done') {
          return Object.freeze({ status: picked.status });
        }

        let revealKey: string;
        let revealNode: EditorNode | null;
        let revealEntry: HistoryCoordinatorEntry;
        let mountedPromise: Promise<EnsureMountedOutcome>;
        let retainedMount: boolean;
        const { startKeyClear } = picked;
        const isStale = (node: EditorNode | null) =>
          activeRunId !== runId ||
          inFlightRemoved ||
          mutationEpoch !== startEpoch ||
          Boolean(node && isCleared(node, startClearAll, startKeyClear));

        if (picked.kind === 'retained') {
          revealKey = picked.key;
          revealNode = picked.node;
          revealEntry = picked.node.entry;
          mountedPromise = picked.promise;
          retainedMount = true;
        } else {
          const outcome = await picked.promise;
          if (destroyed) return Object.freeze({ status: 'empty' });
          if (activeRunId !== runId) {
            return Object.freeze({
              ...(picked.node ? { entry: picked.node.entry } : {}),
              status: 'skipped',
            });
          }
          if (
            picked.kind !== 'editor' ||
            outcome.hiddenRoot === undefined ||
            !options.ensureMounted
          ) {
            const settled = finishSettledStep(
              runId,
              direction,
              picked,
              outcome,
              startEpoch,
              startClearAll,
              anchor
            );
            if (settled !== 'continue') return settled;
            continue;
          }
          if (repeat) return Object.freeze({ status: 'empty' });
          revealKey = picked.target.key;
          revealNode = picked.node;
          revealEntry =
            picked.node?.entry ?? makeEditorNode(picked.target).entry;
          if (isStale(revealNode)) {
            return Object.freeze({ entry: revealEntry, status: 'skipped' });
          }
          mountedPromise = runCoordinatorEnsureMounted(
            options.ensureMounted,
            revealKey,
            direction,
            revealEntry,
            notify,
            outcome.hiddenRoot
          );
          retainedMount = false;
        }

        while (true) {
          const mounted = await mountedPromise;
          if (destroyed) return Object.freeze({ status: 'empty' });
          if (isStale(revealNode)) {
            return Object.freeze({ entry: revealEntry, status: 'skipped' });
          }
          if (mounted.kind === 'failed') {
            if (retainedMount) retention.drop(revealKey, true);
            return settle(runId, direction, 'failed', revealEntry);
          }
          if (mounted.value === 'revealed') {
            pauseRepeatAfterReveal = true;
            if (attached.has(revealKey)) touchFocus(revealKey);
            return settle(runId, direction, 'revealed', revealEntry);
          }
          if (!mounted.value) {
            return settle(runId, direction, 'blocked', revealEntry);
          }
          const mountedTarget = attached.get(revealKey);
          if (!mountedTarget) {
            return settle(runId, direction, 'blocked', revealEntry);
          }
          if (hasEditorPendingHistoryReplay(mountedTarget.editor)) {
            return Object.freeze({ entry: revealEntry, status: 'busy' });
          }
          if (!isWritable(mountedTarget.editor)) {
            return settle(runId, direction, 'blocked', revealEntry);
          }
          touchFocus(revealKey);
          if (retainedMount && revealNode) {
            const src = direction === 'undo' ? undos : redos;
            const headStepId = readLiveEditorHistoryHeadStepId(
              mountedTarget.editor as Editor,
              direction
            );
            if (
              !src.includes(revealNode) ||
              !editorCanRun(mountedTarget.editor, direction, replayOptions) ||
              (revealNode.stepId !== undefined &&
                headStepId !== revealNode.stepId)
            ) {
              const idx = src.indexOf(revealNode);
              if (idx !== -1) src.splice(idx, 1);
              reconcileLive(mountedTarget);
              notify();
              break;
            }
          } else if (
            !editorCanRun(mountedTarget.editor, direction, replayOptions)
          ) {
            return settle(runId, direction, 'blocked', revealEntry);
          }
          const canChainHiddenRoot =
            retainedMount && Boolean(options.ensureMounted);
          const outcome = await startEditorReplay(
            runId,
            mountedTarget,
            direction,
            replayOptions,
            undefined,
            replayCtx,
            canChainHiddenRoot
          );
          if (destroyed) return Object.freeze({ status: 'empty' });
          if (activeRunId !== runId) {
            return Object.freeze({ entry: revealEntry, status: 'skipped' });
          }
          if (outcome.hiddenRoot !== undefined) {
            if (!canChainHiddenRoot || !options.ensureMounted) {
              return settle(runId, direction, 'blocked', revealEntry);
            }
            if (isStale(revealNode)) {
              return Object.freeze({ entry: revealEntry, status: 'skipped' });
            }
            retainedMount = false;
            mountedPromise = runCoordinatorEnsureMounted(
              options.ensureMounted,
              revealKey,
              direction,
              revealEntry,
              notify,
              outcome.hiddenRoot
            );
            continue;
          }
          const settled = finishSettledStep(
            runId,
            direction,
            {
              kind: 'editor',
              node: revealNode,
              startKeyClear,
              target: mountedTarget,
            },
            outcome,
            startEpoch,
            startClearAll,
            anchor
          );
          if (settled !== 'continue') return settled;
          break;
        }
      }
    } finally {
      if (clearRun(runId)) notify();
    }
  };
  const clearAllState = () => {
    keyClearEpochs.clear();
    retention.clearAll();
    undos = [];
    redos = [];
  };
  const detachItem = (item: Attachment, retain: boolean) => {
    clearProvisionalForKey(item.key);
    item.unsubscribe();
    item.unregister();
    if (retain) retention.capture(item);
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
  const createDetachHandle = (key: string, item: Attachment) => {
    let detached = false;

    return () => {
      if (detached || attached.get(key) !== item) return;
      detached = true;
      item.attachCount -= 1;
      if (item.attachCount > 0) return;
      detachItem(item, true);
      attached.delete(key);
      const idx = focusOrder.indexOf(key);
      if (idx !== -1) focusOrder.splice(idx, 1);
      notify();
    };
  };
  const coordinator: HistoryCoordinator = Object.freeze<HistoryCoordinator>({
    attach: (key, editor, attachOptions = {}) => {
      if (destroyed) return () => {};
      const existing = attached.get(key);
      if (existing) {
        if (existing.editor === editor) {
          existing.attachCount += 1;
          touchFocus(key);
          notify();
          return createDetachHandle(key, existing);
        }
        detachItem(existing, true);
        attached.delete(key);
      }
      const preserve = attachOptions.preserve !== false;
      const gen = (attachGenerations.get(key) ?? 0) + 1;
      attachGenerations.set(key, gen);
      if (preserve) {
        retention.restore(key, editor);
      } else {
        retention.drop(key);
        reconcileKey(
          key,
          hasEditorHistoryRuntime(editor)
            ? readLiveEditorHistoryStepIds(editor as Editor)
            : undefined
        );
      }
      if (destroyed || attachGenerations.get(key) !== gen) return () => {};
      const item: Attachment = {
        attachCount: 1,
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
        ...(options.ensureMounted ? { canRevealHiddenRoot: true } : {}),
        canRun: (direction, replayOptions) => {
          if (destroyed || busy) return false;
          const target = resolveTarget(
            direction,
            scopedOptionsFor(replayOptions)
          );
          if (target.kind === 'done') return false;
          return target.kind;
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
          if (busy) return true;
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
      const startedCommit = getLastStartedCommit(editor as Editor);
      if (
        startedCommit &&
        startedCommit.version > getLastDeliveredCommitVersion(editor as Editor)
      ) {
        handleCommit(item, startedCommit);
      } else {
        notify();
      }
      return createDetachHandle(key, item);
    },
    canRedo: (o) =>
      !destroyed && !busy && resolveTarget('redo', o).kind !== 'done',
    canUndo: (o) =>
      !destroyed && !busy && resolveTarget('undo', o).kind !== 'done',
    clear: (key) => {
      pauseRepeatAfterReveal = false;
      if (key !== undefined) {
        keyClearEpochs.set(key, (keyClearEpochs.get(key) ?? 0) + 1);
        clearProvisionalForKey(key);
        if (
          (inFlightNode?.kind === 'editor' && inFlightNode.key === key) ||
          (inFlightNode?.kind === 'action' &&
            inFlightNode.action.scopeKey === key)
        ) {
          clearRun(activeRunId);
        }
        const keepAction = (n: TimelineNode) =>
          n.kind !== 'action' || n.action.scopeKey !== key;
        undos = undos.filter(keepAction);
        redos = redos.filter(keepAction);
        retention.drop(key, true);
        const item = attached.get(key);
        if (item) clearEditorHistoryForCoordinator(item.editor, 'all');
        notify();
        return;
      }
      provisionalFirstWrites.clear();
      clearRun(activeRunId);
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
      pauseRepeatAfterReveal = false;
      provisionalFirstWrites.clear();
      clearRun(activeRunId);
      for (const item of attached.values()) detachItem(item, false);
      attached.clear();
      attachGenerations.clear();
      clearAllState();
      focusOrder.length = 0;
      listeners.clear();
    },
    entries: (branch = 'undo') =>
      Object.freeze(
        [...(branch === 'redo' ? redos : undos)].reverse().map((n) => n.entry)
      ),
    getActiveKey: () => activeAttachment()?.key ?? null,
    getRetainedKeys: () => retention.keys(),
    ...(options.id !== undefined ? { id: options.id } : {}),
    matchesEditorId: (editorId) =>
      options.id === editorId || findByEditorId(editorId) !== null,
    record: (action) => {
      if (destroyed) return action.id ?? '';
      pauseRepeatAfterReveal = false;
      provisionalFirstWrites.clear();
      provisionalClearEpoch += 1;
      clearOtherRedos();
      const { clearRedos, id } = recordCoordinatorAction<
        ActionNode,
        TimelineNode
      >({
        action,
        inFlightNode,
        nextId: () => `action:${(nextSeq += 1)}`,
        redosEmpty: redos.length === 0,
        trim,
        undos,
      });
      if (clearRedos) redos = [];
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
    undoAction: (id) => {
      if (destroyed || busy) {
        return Promise.resolve(
          Object.freeze({ status: destroyed ? 'empty' : 'busy' })
        );
      }
      const idx = undos.findIndex(
        (n) => n.kind === 'action' && n.entry.id === id
      );
      if (idx === -1) {
        return Promise.resolve(Object.freeze({ status: 'empty' }));
      }
      pauseRepeatAfterReveal = false;
      const node = undos[idx] as ActionNode;
      const [isTop, startEpoch, startClearAll, startKeyClear, runId] = [
        idx === undos.length - 1,
        mutationEpoch,
        clearAllEpoch,
        node.action.scopeKey !== undefined
          ? (keyClearEpochs.get(node.action.scopeKey) ?? 0)
          : 0,
        (stepRunId += 1),
      ];
      activeRunId = runId;
      busy = true;
      inFlightNode = node;
      inFlightRemoved = false;
      return runTargetedActionUndo({
        isActiveRun: () => activeRunId === runId,
        isDestroyed: () => destroyed,
        isRemoved: () => inFlightRemoved,
        isTop,
        node,
        notify,
        onFinally: () => {
          if (activeRunId === runId) {
            clearRun(runId);
            notify();
          }
        },
        pushRedo: (n) => {
          redos.push(n);
          trim(redos);
        },
        sameClearAll: () =>
          startClearAll === clearAllEpoch &&
          (node.action.scopeKey === undefined ||
            (keyClearEpochs.get(node.action.scopeKey) ?? 0) === startKeyClear),
        sameEpoch: () => startEpoch === mutationEpoch,
        settle: (s, entry) => settle(runId, 'undo', s, entry),
        undos,
      });
    },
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
