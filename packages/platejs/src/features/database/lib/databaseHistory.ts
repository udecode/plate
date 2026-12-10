import type {
  Editor,
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
} from '../../../core';
import {
  getInternalEditorRuntimeOwner,
  isEditorLensView,
} from '../../../facade';
import {
  type DatabaseWriteStep,
  databaseWriteEffect,
} from './BaseDatabasePlugin';
import type { DatabaseRowValues } from './databaseTypes';

/** Default timeout in milliseconds before an unanswered history replay step is skipped. */
export const REPLAY_TIMEOUT_MS = 10_000;
/** Default abort timeout in milliseconds for an in-flight database write request. */
export const REPLAY_ABORT_MS = 30_000;
/** Prefix stamped onto replay tags when trashing or restoring rows during undo and redo. */
export const DATABASE_REPLAY_TAG_PREFIX = 'undo:';

/** Expected-value guarded write payload sent to a backend during undo or redo replay. */
export type DatabaseReplayRequest = {
  databaseId: string;
  expect?: DatabaseRowValues[];
  replayTag?: string;
  restore?: DatabaseRowValues[];
  rows?: DatabaseRowValues[];
  trash?: DatabaseRowValues[];
};

/** Adapter-classified error category guiding history block and skip messages. */
export type DatabaseHistoryError =
  | { kind: 'blocked'; reason?: string }
  | { kind: 'conflict'; reason?: string }
  | { kind: 'error'; reason?: string }
  | { kind: 'not_found'; reason?: string }
  | { kind: 'unanswered' };

/** Transport, queueing, online-state, and error-classification hooks for `createDatabaseHistory`. */
export type DatabaseHistoryOptions = {
  apply: (request: DatabaseReplayRequest) => void;
  classifyError: (error: unknown) => DatabaseHistoryError;
  isOnline: () => boolean;
  notify: (message: string) => void;
  queue: <T>(databaseId: string, task: () => Promise<T>) => Promise<T>;
  send: (
    request: DatabaseReplayRequest,
    signal: AbortSignal
  ) => Promise<unknown>;
  abortMs?: number;
  timeoutMs?: number;
};

/** Controller that records database writes into editor history and replays them in order. */
export type DatabaseHistory = {
  isReplaying: (databaseId: string) => boolean;
  prune: (history: ReturnType<Editor['read']['history']>) => void;
  record: (input: {
    editor: Editor;
    save: () => Promise<{ old: DatabaseRowValues[] }>;
    step: DatabaseWriteStep;
  }) => void;
  rememberWrite: (step: DatabaseWriteStep) => void;
  replayWrite: (
    original: DatabaseWriteStep,
    context: EditorEffectHistoryReplayContext<DatabaseWriteStep>
  ) => Promise<EditorEffectHistoryReplayResult<DatabaseWriteStep>>;
  subscribe: (listener: () => void) => () => void;
};

/** Create a database history controller that serializes saves and conflict-checked undo/redo replays. */
export function createDatabaseHistory({
  abortMs = REPLAY_ABORT_MS,
  apply,
  classifyError,
  isOnline,
  notify,
  queue,
  send,
  timeoutMs = REPLAY_TIMEOUT_MS,
}: DatabaseHistoryOptions): DatabaseHistory {
  const writes = new Map<
    string,
    {
      databaseId: string;
      keys: Map<string, Set<string> | null>;
      boundary?: Set<string>;
      skipped?: string;
    }
  >();
  const replaying = new Set<string>();
  const pending = new Map<string, number>();
  const listeners = new Set<() => void>();

  const changePending = (databaseId: string, delta: number) => {
    const count = (pending.get(databaseId) ?? 0) + delta;

    if (count) pending.set(databaseId, count);
    else pending.delete(databaseId);
    listeners.forEach((listener) => {
      listener();
    });
  };

  const skip = (
    step: DatabaseWriteStep,
    cause: string,
    known: Set<string>,
    cascade = true
  ): EditorEffectHistoryReplayResult<DatabaseWriteStep> => {
    const reason = cause.trim() ? cause : 'Could not save the database.';
    const current = writes.get(step.writeId);

    if (current) {
      const boundary = current.boundary ?? known;

      current.skipped ??= reason;
      current.boundary = boundary;
      for (const [writeId, other] of writes) {
        if (
          !boundary.has(writeId) ||
          writeId === step.writeId ||
          other.databaseId !== step.databaseId
        ) {
          continue;
        }

        for (const [rowId, keys] of current.keys) {
          const prior = other.keys.get(rowId);

          if (
            prior !== undefined &&
            (prior === null ||
              keys === null ||
              [...keys].some((key) => prior.has(key)))
          ) {
            other.skipped ??= 'someone else changed the same cells';
            other.boundary ??= boundary;
            break;
          }
        }
      }
    }
    const action = step.target === 'before' ? 'undone' : 'redone';
    notify(`Skipped a change that can no longer be ${action}: ${reason}`);

    return cascade
      ? { reason, status: 'skipped' }
      : { cascade: false, reason, status: 'skipped' };
  };

  const rememberWrite = (step: DatabaseWriteStep) => {
    const keys = new Map<string, Set<string> | null>(
      step.after.map((row) => [
        row.rowId,
        new Set([
          ...(row.title !== undefined ? ['title'] : []),
          ...Object.keys(row.cells ?? {}).map((id) => `cell:${id}`),
        ]),
      ])
    );

    for (const row of step.added) keys.set(row.rowId, null);
    writes.set(step.writeId, { databaseId: step.databaseId, keys });
  };

  const prune = (history: ReturnType<Editor['read']['history']>) => {
    const retained = new Set<string>();

    for (const entry of [...history.undos, ...history.redos]) {
      for (const effect of entry.effects) {
        if (effect.type === databaseWriteEffect) {
          retained.add(effect.value.writeId);
        }
      }
    }
    for (const writeId of writes.keys()) {
      if (!retained.has(writeId) && !replaying.has(writeId)) {
        writes.delete(writeId);
      }
    }
  };

  const record: DatabaseHistory['record'] = ({ editor, save, step }) => {
    const firstWrite = save().then(
      (response): EditorEffectHistoryReplayResult<DatabaseWriteStep> => ({
        status: 'applied',
        value: { ...step, before: response.old },
      }),
      (error: unknown): EditorEffectHistoryReplayResult<DatabaseWriteStep> => {
        const classified = classifyError(error);

        if (
          classified.kind === 'blocked' ||
          classified.kind === 'conflict' ||
          classified.kind === 'not_found'
        ) {
          return {
            reason: classified.reason?.trim() || classified.kind,
            status: 'blocked',
          };
        }

        return { status: 'applied', value: { ...step, unanswered: true } };
      }
    );
    const result = editor.api.history.record(databaseWriteEffect, step, {
      firstWrite,
    });

    if (result.status === 'recorded') {
      rememberWrite(step);
      const historySource = isEditorLensView(editor)
        ? getInternalEditorRuntimeOwner(editor)
        : editor;
      prune(historySource.read.history());
    }
  };

  return {
    isReplaying: (databaseId: string) => pending.has(databaseId),
    prune,
    record,
    rememberWrite,
    replayWrite: async (
      original: DatabaseWriteStep,
      context: EditorEffectHistoryReplayContext<DatabaseWriteStep>
    ): Promise<EditorEffectHistoryReplayResult<DatabaseWriteStep>> => {
      const known = new Set(writes.keys());
      const skipReplay = (
        step: DatabaseWriteStep,
        cause: string,
        cascade = true
      ) => skip(step, cause, known, cascade);
      const { firstWrite } = context;
      const skipped = writes.get(original.writeId)?.skipped;
      let saveSettled = original.before !== null || !firstWrite;
      void firstWrite?.then(
        () => {
          saveSettled = true;
        },
        () => {
          saveSettled = true;
        }
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      let step = original;
      let givenUp = false;
      let counted = false;
      const deadline = Date.now() + timeoutMs;
      let giveUp: () => EditorEffectHistoryReplayResult<DatabaseWriteStep>;
      let sent = false;

      replaying.add(original.writeId);
      try {
        if (skipped !== undefined) return skipReplay(original, skipped);
        if (!isOnline()) return skipReplay(original, 'offline');

        changePending(original.databaseId, 1);
        counted = true;
        let timeoutResult: EditorEffectHistoryReplayResult<DatabaseWriteStep> | null =
          null;
        const timeout = new Promise<
          EditorEffectHistoryReplayResult<DatabaseWriteStep>
        >((resolve) => {
          giveUp = () => {
            if (givenUp && timeoutResult) return timeoutResult;
            givenUp = true;
            timeoutResult = skipReplay(
              step,
              sent
                ? 'the request did not answer'
                : saveSettled
                  ? 'an earlier change is still saving'
                  : 'the save did not answer',
              false
            );
            resolve(timeoutResult);

            return timeoutResult;
          };
          timer = setTimeout(giveUp, timeoutMs);
        });
        const replay = queue(
          original.databaseId,
          async (): Promise<
            | {
                kind: 'applied';
                request: DatabaseReplayRequest;
                step: DatabaseWriteStep;
              }
            | {
                kind: 'result';
                result: EditorEffectHistoryReplayResult<DatabaseWriteStep>;
              }
          > => {
            if (givenUp || Date.now() >= deadline) {
              return { kind: 'result', result: giveUp() };
            }

            if (step.before === null) {
              if (!firstWrite) {
                return {
                  kind: 'result',
                  result: skipReplay(step, 'the change was not saved'),
                };
              }
              let settled: EditorEffectHistoryReplayResult<DatabaseWriteStep>;
              try {
                settled = await firstWrite;
              } catch {
                return {
                  kind: 'result',
                  result: givenUp
                    ? giveUp()
                    : skipReplay(step, 'the change was not saved'),
                };
              }
              if (settled.status !== 'applied') {
                return {
                  kind: 'result',
                  result: {
                    reason:
                      settled.status === 'blocked'
                        ? settled.reason
                        : (settled.reason ?? 'skipped'),
                    status: 'skipped',
                  },
                };
              }
              if (settled.value.unanswered || settled.value.before === null) {
                return {
                  kind: 'result',
                  result: givenUp
                    ? giveUp()
                    : skipReplay(step, 'the change was not saved'),
                };
              }
              step = { ...step, before: settled.value.before };
            }
            if (givenUp || Date.now() >= deadline) {
              return { kind: 'result', result: giveUp() };
            }
            const marked = writes.get(step.writeId)?.skipped;
            if (marked !== undefined) {
              return { kind: 'result', result: skipReplay(step, marked) };
            }
            if (!isOnline()) {
              return { kind: 'result', result: skipReplay(step, 'offline') };
            }

            const undo = step.target === 'before';
            const before = step.before ?? [];
            const rows = undo ? before : step.after;
            const expect = undo ? step.after : before;
            const request: DatabaseReplayRequest = {
              databaseId: step.databaseId,
              ...(rows.length ? { rows } : {}),
              ...(expect.length ? { expect } : {}),
              ...(step.added.length
                ? {
                    replayTag: `${DATABASE_REPLAY_TAG_PREFIX}${step.writeId}`,
                    ...(undo ? { trash: step.added } : { restore: step.added }),
                  }
                : {}),
            };

            sent = true;
            const controller = new AbortController();
            const abortTimer = setTimeout(() => controller.abort(), abortMs);
            try {
              await send(request, controller.signal);
            } catch (error) {
              if (!givenUp) {
                const classified = classifyError(error);
                const detail =
                  'reason' in classified
                    ? classified.reason?.trim()
                    : undefined;
                const reason =
                  classified.kind === 'not_found'
                    ? detail || 'the row or database is no longer available'
                    : classified.kind === 'conflict'
                      ? detail || 'someone else changed it'
                      : detail || 'Could not save the database.';

                return { kind: 'result', result: skipReplay(step, reason) };
              }

              return { kind: 'result', result: giveUp() };
            } finally {
              clearTimeout(abortTimer);
            }

            return { kind: 'applied', request, step };
          }
        ).then(
          (outcome): EditorEffectHistoryReplayResult<DatabaseWriteStep> => {
            if (outcome.kind === 'result') return outcome.result;
            if (!givenUp) {
              try {
                apply(outcome.request);
              } catch {
                // Ignore optimistic cache apply errors after replay succeeds.
              }
            }

            return { status: 'applied', value: outcome.step };
          }
        );

        return await Promise.race([replay, timeout]);
      } finally {
        clearTimeout(timer);
        replaying.delete(original.writeId);
        if (counted) changePending(original.databaseId, -1);
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
