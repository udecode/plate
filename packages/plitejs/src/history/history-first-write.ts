import type {
  Editor,
  EditorEffectHistoryReplayResult,
  HistorySettlement,
  Value,
} from '..';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { enterEditorRead } from '../core/owner-store';
import { countCoreWork } from '../core/work';
import type { AnyEditor } from '../interfaces/editor';
import { getKernelLensSession } from '../kernel/editor-kernel';
import type { Batch, History } from './history';
import { createEmptyLensHistory } from './history-confinement';
import {
  addMapping,
  captureHistoryState,
  getHistory,
  type HistoryBranch,
  type HistoryStore,
  journalEntries,
  publish,
  relinkBranchNode,
  resolveAll,
  setStore,
  withPublishedHistoryState,
} from './history-state';
import { setStepFirstWrite, stepFirstWriteOf } from './history-step-id';
import { type DropSink, withDrops } from './history-store';

/**
 * Where a session step's first write stands: `recording` until History
 * publishes the step, `running` until the write answers, then `confirmed` or
 * `withdrawn`.
 */
type FirstWriteState = 'confirmed' | 'recording' | 'running' | 'withdrawn';

export type FirstWriteOutcome =
  | Readonly<{ kind: 'applied' }>
  | Readonly<{ kind: 'blocked'; reason: string }>
  | Readonly<{ cascade: boolean; kind: 'skipped'; reason: string }>
  | Readonly<{ cause: unknown; kind: 'failed' }>;

export type FirstWriteWithdrawal =
  | Extract<HistorySettlement, { status: 'blocked' }>
  | Readonly<{ cascade: boolean; reason: string; status: 'skipped' }>;

export type FirstWrite = {
  readonly parsed: Promise<EditorEffectHistoryReplayResult>;
  identity: object | null;
  onEnd?: ((end: 'confirmed' | 'withdrawn') => void) | null;
  state: FirstWriteState;
  /** The waiting undo of the step, which a withdrawal settles `blocked` or `skipped`. */
  settleUndo: ((settlement: FirstWriteWithdrawal) => void) | null;
};

/** Redo arrays a read handed out while redo was frozen, which encode as no redo. */
const FROZEN_REDOS = new WeakSet<readonly Batch[]>();
const RESOLVED_REDOS = new WeakSet<HistoryBranch<Value>>();

/** Run app mappers as a read runs them, so a mapper cannot write. */
const inRead = <T>(editor: AnyEditor, fn: () => T): T => {
  const exitRead = enterEditorRead(getEditorRuntimeOwner(editor));

  try {
    return fn();
  } finally {
    exitRead();
  }
};

const MALFORMED_SESSION_RESULT =
  'A session history replay must resolve to an applied, blocked, or skipped result.';

/** Read an app's session replay or first-write answer once; a throwing getter makes it malformed. */
export const parseSessionReplayResult = (
  result: unknown,
  message = MALFORMED_SESSION_RESULT
): EditorEffectHistoryReplayResult => {
  let parsed: EditorEffectHistoryReplayResult | null = null;

  try {
    if (typeof result === 'object' && result !== null && 'status' in result) {
      const { status } = result;

      if (status === 'applied' && 'value' in result) {
        parsed = Object.freeze({ status, value: result.value });
      } else if (status === 'blocked' && 'reason' in result) {
        const { reason } = result;

        if (typeof reason === 'string') {
          parsed = Object.freeze({ reason, status });
        }
      } else if (status === 'skipped') {
        const reason = 'reason' in result ? result.reason : undefined;
        const cascade = 'cascade' in result ? result.cascade : undefined;

        if (
          (reason === undefined || typeof reason === 'string') &&
          (cascade === undefined || typeof cascade === 'boolean')
        ) {
          parsed = Object.freeze({
            ...(cascade === undefined ? {} : { cascade }),
            ...(reason === undefined ? {} : { reason }),
            status,
          });
        }
      }
    }
  } catch (error) {
    throw new Error(message, { cause: error });
  }
  if (!parsed) throw new Error(message);

  return parsed;
};

const MALFORMED_FIRST_WRITE =
  'A session step first write must resolve to an applied or blocked replay result.';

const parseFirstWrite = (result: unknown): EditorEffectHistoryReplayResult =>
  parseSessionReplayResult(result, MALFORMED_FIRST_WRITE);

const noop = () => {};

/**
 * Observe a first write before anything can throw, so its rejection is never
 * unhandled, and hand each answer to `answer` once, in the answer's own
 * reaction, so an owner that answers later cannot settle first. The owner's
 * replay gets History's own promise, which a malformed answer rejects, so an
 * owner that skips on a rejection adds no second report.
 */
export const observeFirstWrite = (
  promise: Promise<EditorEffectHistoryReplayResult>,
  answer: (write: FirstWrite, outcome: FirstWriteOutcome) => void
): FirstWrite => {
  // Release `pending` and `onAnswer` as soon as the write settles so JSC's
  // cached `.then` reaction closure cannot retain `write`, `parsed`, or
  // `editor` past step eviction.
  let pending: FirstWrite | null = null;
  let onAnswer:
    | ((write: FirstWrite, outcome: FirstWriteOutcome) => void)
    | null = answer;
  const finish = (outcome: FirstWriteOutcome) => {
    const target = pending;
    const notify = onAnswer;

    pending = null;
    onAnswer = null;
    if (target && notify) notify(target, outcome);
  };
  const fail = (cause: unknown): never => {
    finish({ cause, kind: 'failed' });
    throw cause;
  };
  const parsed = Promise.resolve(promise).then((result) => {
    let value: EditorEffectHistoryReplayResult;

    try {
      value = parseFirstWrite(result);
    } catch (error) {
      return fail(error);
    }
    finish(
      value.status === 'blocked'
        ? { kind: 'blocked', reason: value.reason }
        : value.status === 'skipped'
          ? {
              cascade: value.cascade !== false,
              kind: 'skipped',
              reason: value.reason ?? 'skipped',
            }
          : { kind: 'applied' }
    );

    return value;
  }, fail);
  const write: FirstWrite = {
    identity: null,
    parsed,
    settleUndo: null,
    state: 'recording',
  };

  pending = write;
  parsed.catch(noop);

  return write;
};

export const startFirstWrite = (write: FirstWrite, identity: object) => {
  if (write.state !== 'recording') return;
  write.identity = identity;
  write.state = 'running';
  setStepFirstWrite(identity, write);
};

export const firstWriteOf = (identity: object) => stepFirstWriteOf(identity);

export const endFirstWrite = (
  write: FirstWrite,
  end: 'confirmed' | 'withdrawn',
  undo: FirstWriteWithdrawal | null = null
) => {
  if (write.state !== 'running') return;
  write.state = end;
  if (end === 'withdrawn' && write.identity) {
    setStepFirstWrite(write.identity, undefined);
  }
  const waiting = write.settleUndo;
  const { onEnd } = write;

  write.settleUndo = null;
  write.onEnd = null;
  if (undo) waiting?.(undo);
  onEnd?.(end);
};

export const releaseFirstWrite = (identity: object) => {
  const write = stepFirstWriteOf(identity);

  if (!write) return;
  endFirstWrite(write, 'confirmed');
  setStepFirstWrite(identity, undefined);
};

export const isRedoFrozen = (editor: AnyEditor) =>
  !!captureHistoryState(editor)?.redoFreeze;

/**
 * Drop a redo list the step froze, with its freeze, as the step's record
 * dropped it at the base.
 */
export const dropFrozenRedos = (editor: AnyEditor, identity: object) => {
  const store = captureHistoryState(editor);

  if (store?.redoFreeze?.steps.includes(identity)) {
    publish(editor, store, { redos: null });
  }
};

const mapFrozenRedos = (
  editor: AnyEditor,
  drops: DropSink,
  store: HistoryStore<Value>
) => {
  const frozenDrops: DropSink = [];

  try {
    const { branch } = resolveAll(editor, frozenDrops, store.redos);

    drops.push(...frozenDrops);

    return { branch };
  } catch {
    return null;
  }
};

/**
 * Resolve a frozen redo list whole, as a read does, and answer whether an
 * entry survives, so `redo()` answers the same with or without a read first.
 * A list whose entry cannot map drops with its freeze.
 */
export const resolveFrozenRedo = (editor: AnyEditor) =>
  withPublishedHistoryState(editor, () => {
    const store = captureHistoryState(editor);

    if (!store?.redoFreeze) return false;
    if (store.snapshot) return store.snapshot.redos.length > 0;
    if (store.redos && RESOLVED_REDOS.has(store.redos)) return true;

    const drops: DropSink = [];
    const resolved = inRead(editor, () => mapFrozenRedos(editor, drops, store));

    if (!resolved) {
      publish(editor, store, { redos: null });
      return false;
    }
    if (resolved.branch) RESOLVED_REDOS.add(resolved.branch);
    setStore(
      editor,
      withDrops(
        Object.freeze({ ...store, redos: resolved.branch, snapshot: null }),
        drops
      )
    );

    return resolved.branch !== null;
  });

export const joinRedoFreeze = (editor: AnyEditor, identity: object) => {
  const store = captureHistoryState(editor);

  if (!store?.redos) return;
  setStore(
    editor,
    Object.freeze({
      ...store,
      redoFreeze: Object.freeze({
        steps: Object.freeze([...(store.redoFreeze?.steps ?? []), identity]),
      }),
      snapshot: null,
    })
  );
};

export const readHistory = <V extends Value>(editor: Editor<V>): History<V> =>
  withPublishedHistoryState(editor, () => {
    const lensSession = getKernelLensSession(editor);

    if (lensSession) {
      return createEmptyLensHistory<V>(
        getEditorRuntimeOwner(editor),
        lensSession
      );
    }

    // A frozen list resolves on its own first, so only its own entries can
    // drop it; an undo entry that cannot map throws as at the base.
    if (isRedoFrozen(editor)) resolveFrozenRedo(editor);

    const history = getHistory(editor);

    if (isRedoFrozen(editor) && history.redos.length > 0) {
      FROZEN_REDOS.add(history.redos);
    }

    return history;
  });

export const withoutFrozenRedos = <H extends Pick<History, 'redos'>>(
  history: H
): H => (FROZEN_REDOS.has(history.redos) ? { ...history, redos: [] } : history);

type Splice = Readonly<{ undos: HistoryBranch<Value> | null }>;

const CHECKED_SPLICES = new WeakMap<
  HistoryBranch<Value>,
  Readonly<{ identity: object; splice: Splice | null }>
>();

const relink = (
  step: HistoryBranch<Value>,
  next: HistoryBranch<Value> | null
): HistoryBranch<Value> => {
  countCoreWork('historyBranchRebuilds');

  return relinkBranchNode(step, next);
};

const spliceStep = (
  undos: HistoryBranch<Value> | null,
  identity: object
): Splice | null => {
  if (!undos) return null;

  const cached = CHECKED_SPLICES.get(undos);

  if (cached?.identity === identity) return cached.splice;

  const above: Array<HistoryBranch<Value>> = [];
  let step: HistoryBranch<Value> | null = undos;

  for (; step; step = step.next) {
    countCoreWork('historyBranchVisits');
    if (step.identity === identity) break;
    above.push(step);
  }

  let splice: Splice | null = null;

  if (step) {
    let { next } = step;

    if (step.mappings) {
      for (const entry of journalEntries(step.mappings)) {
        next = addMapping(next, entry);
      }
    }
    for (let index = above.length - 1; index >= 0; index -= 1) {
      next = relink(above[index], next);
    }
    splice = Object.freeze({ undos: next });
  }
  CHECKED_SPLICES.set(undos, Object.freeze({ identity, splice }));

  return splice;
};

type Settlement = Readonly<{
  endsUndo: boolean;
  patch: Partial<HistoryStore<Value>>;
  thaws: boolean;
  splice: Splice | null;
}>;

const settlementOf = (
  store: HistoryStore<Value>,
  identity: object,
  end: 'confirmed' | 'withdrawn'
): Settlement | null => {
  const frozen = store.redoFreeze?.steps.includes(identity) ?? false;

  if (end === 'confirmed') {
    return frozen
      ? {
          endsUndo: false,
          patch: { redoFreeze: null, redos: null },
          thaws: false,
          splice: null,
        }
      : null;
  }

  const pending = store.pendingReplay;
  const splice = spliceStep(store.undos, identity);
  // A claim that a replace, a restore or a schema change dropped stays with
  // its owner, whose answer settles the caller once.
  const endsUndo =
    pending?.direction === 'undo' &&
    pending.phase !== 'dropped' &&
    pending.identity === identity;

  if (!frozen && !splice && !endsUndo) return null;

  const steps =
    store.redoFreeze?.steps.filter((step) => step !== identity) ?? [];

  return {
    endsUndo,
    patch: {
      ...(splice ? { undos: splice.undos } : {}),
      ...(frozen
        ? {
            redoFreeze:
              steps.length > 0
                ? Object.freeze({ steps: Object.freeze(steps) })
                : null,
          }
        : {}),
      pendingReplay: pending && endsUndo ? null : pending,
    },
    thaws: frozen && steps.length === 0,
    splice,
  };
};

/**
 * Whether a first write's end changes a list, the freeze or a waiting undo,
 * so its settlement needs a commit.
 */
export const firstWriteChanges = (
  editor: AnyEditor,
  identity: object,
  end: 'confirmed' | 'withdrawn'
) =>
  withPublishedHistoryState(editor, () => {
    const store = captureHistoryState(editor);

    return !!store && settlementOf(store, identity, end) !== null;
  });

/**
 * Settle a first write's end in the commit's store draft. A confirmation
 * clears a redo list the step froze; a withdrawal splices the step out of
 * undo and leaves the freeze, and the last frozen step resolves the redo it
 * releases, dropping a list whose entry cannot map. It moves `revision` only
 * when a list changes, and answers whether it ended the step's waiting undo.
 */
export const settleFirstWrite = (
  editor: AnyEditor,
  identity: object,
  end: 'confirmed' | 'withdrawn'
) => {
  const store = captureHistoryState(editor);
  const drops: DropSink = [];
  const settlement = store && settlementOf(store, identity, end);

  if (!store || !settlement) return false;

  const redos = settlement.thaws
    ? (mapFrozenRedos(editor, drops, store)?.branch ?? null)
    : settlement.patch.redos === undefined
      ? store.redos
      : settlement.patch.redos;

  const next = withDrops(
    Object.freeze({ ...store, ...settlement.patch, redos }),
    drops
  );

  if (settlement.splice || (store.redos && !redos)) {
    publish(editor, next, {});
  } else {
    setStore(editor, Object.freeze({ ...next, snapshot: null }));
  }

  return settlement.endsUndo;
};
