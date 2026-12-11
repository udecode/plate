import type {
  Editor,
  EditorEffectHistoryReplayContext as Ctx,
  EditorEffectHistoryReplayResult as Res,
} from '../../../core';
import {
  type DatabaseWriteStep as Step,
  databaseWriteEffect,
} from './BaseDatabasePlugin';
import type { DatabaseRowValues, SchemaChange } from './databaseTypes';

/** Replay outcome compatible with `HistoryCoordinatorAction` callbacks. */
export type DatabaseHistoryActionStatus = 'applied' | 'blocked' | 'skipped';

/** Deadline state exposed to `createAction` undo and redo callbacks. */
export type DatabaseHistoryActionContext = Readonly<{
  isTimedOut: () => boolean;
}>;

/** Input for creating a taint-tracked undo/redo database action. */
export type DatabaseHistoryActionInput = Readonly<{
  databaseId: string;
  forward?: Promise<boolean>;
  keys: readonly string[];
  label: string;
  redo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
  scopeKey?: string;
  undo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
}>;

/** Return taint keys covering the schema entities mutated by `change`. */
export function schemaChangeHistoryKeys(
  databaseId: string,
  change: SchemaChange
): readonly string[] {
  const propId =
    change.type === 'addProperty' ? change.property.id : change.propertyId;
  const keys = [`p:${databaseId}\0${propId}`];
  if (
    change.type === 'addProperty' ||
    change.type === 'deleteProperty' ||
    change.type === 'moveProperty'
  ) {
    keys.push(`po:${databaseId}`);
  }
  return keys;
}

/** Return taint keys covering a database view mutation. */
export const viewHistoryKeys = (
  databaseId: string,
  viewId: string
): readonly string[] => [`v:${databaseId}\0${viewId}`];

/** Return taint keys covering database row archive/restore mutations. */
export const rowArchiveHistoryKeys = (
  databaseId: string,
  rowIds: readonly string[]
): readonly string[] => rowIds.map((rowId) => `r:${databaseId}\0${rowId}`);

/** Return taint key covering database row ordering mutations. */
export const rowOrderHistoryKey = (databaseId: string): string =>
  `ro:${databaseId}`;

/** Return taint key covering database view ordering mutations. */
export const viewOrderHistoryKey = (databaseId: string): string =>
  `vo:${databaseId}`;

/** Return taint key covering a database row template mutation. */
export const templateHistoryKey = (
  databaseId: string,
  templateId: string
): string => `tpl:${databaseId}\0${templateId}`;

/** Default wait before an unanswered replay skips without cascading. */
export const REPLAY_TIMEOUT_MS = 10_000;
/** Default grace period before an in-flight replay request aborts. */
export const REPLAY_ABORT_MS = 30_000;
/** Prefix attached to replay tags generated for database undo and redo. */
export const DATABASE_REPLAY_TAG_PREFIX = 'undo:';
/** Payload sent to persist a database undo or redo replay step. */
export type DatabaseReplayRequest = {
  databaseId: string;
  expect?: DatabaseRowValues[];
  reorder?: { afterRowId: string | null; rowId: string };
  replayTag?: string;
  restore?: DatabaseRowValues[];
  rows?: DatabaseRowValues[];
  trash?: DatabaseRowValues[];
};
/** Classified persistence failure returned by `classifyError`. */
export type DatabaseHistoryError =
  | { kind: 'blocked' | 'conflict' | 'error' | 'not_found'; reason?: string }
  | { kind: 'unanswered' };
/** Persistence callbacks and timeouts for `createDatabaseHistory`. */
export type DatabaseHistoryOptions = {
  apply: (request: DatabaseReplayRequest) => void;
  classifyError: (error: unknown) => DatabaseHistoryError;
  isOnline: () => boolean;
  notify: (message: string) => void;
  queue: <T>(databaseId: string, task: () => Promise<T>) => Promise<T>;
  send: (req: DatabaseReplayRequest, signal: AbortSignal) => Promise<unknown>;
  abortMs?: number;
  timeoutMs?: number;
};
/** Controller coordinating database writes with editor undo and redo history. */
export type DatabaseHistory = ReturnType<typeof createDatabaseHistory>;
const MSG: Record<string, string> = {
  conflict: 'someone else changed it',
  not_found: 'the row or database is no longer available',
  overlap: 'someone else changed the same cells',
  queue: 'an earlier change is still saving',
  save: 'the save did not answer',
  send: 'the request did not answer',
  unsaved: 'the change was not saved',
};
let nextSeq = 1;
const stepKeys = ({ added, after, databaseId: db }: Step, w?: boolean) => [
  ...added.map((a) => `r:${db}\0${a.rowId}`),
  ...(w ? [] : added.map((a) => `c:${db}\0${a.rowId}`)),
  ...after.flatMap(({ cells, rowId, title }) => {
    const r = `${db}\0${rowId}`;
    const keys = Object.keys(cells ?? {}).map((col) => `f:${r}\0${col}`);
    if (title !== undefined) keys.push(`t:${r}`);
    if (keys.length) keys.push(`${w ? 'c' : 'r'}:${r}`);
    return keys;
  }),
];
const buildRequest = (step: Step): DatabaseReplayRequest => {
  const undo = step.target === 'before';
  const before = step.before ?? [];
  const [rows, expect] = undo ? [before, step.after] : [step.after, before];
  const req: DatabaseReplayRequest = { databaseId: step.databaseId };
  if (rows.length) req.rows = rows;
  if (expect.length) req.expect = expect;
  if (step.added.length) {
    req.replayTag = `${DATABASE_REPLAY_TAG_PREFIX}${step.writeId}`;
    req[undo ? 'trash' : 'restore'] = step.added;
  }
  if (step.reorder) {
    req.reorder = {
      afterRowId: undo
        ? step.reorder.beforeAfterRowId
        : step.reorder.afterRowId,
      rowId: step.reorder.rowId,
    };
  }
  return req;
};
const errMsg = (c: DatabaseHistoryError) =>
  ('reason' in c && c.reason?.trim()) || '';
/** Create a history controller that records and replays database writes on editor undo/redo. */
export function createDatabaseHistory(opt: DatabaseHistoryOptions) {
  const { abortMs = REPLAY_ABORT_MS, timeoutMs = REPLAY_TIMEOUT_MS } = opt;
  const taint = new Map<string, number>();
  const pending = new Map<string, number>();
  const listeners = new Set<() => void>();
  const skip = (step: Step, cause: string, mark: number, cascade?: false) => {
    const reason = cause.trim() || 'Could not save the database.';
    for (const k of stepKeys(step, true)) {
      if (mark > (taint.get(k) ?? 0)) taint.set(k, mark);
    }
    const verb = step.target === 'before' ? 'undone' : 'redone';
    opt.notify(`Skipped a change that can no longer be ${verb}: ${reason}`);
    const base = { reason, status: 'skipped' as const };
    return cascade === false ? { ...base, cascade } : base;
  };
  const precheck = (step: Step, mark: number) => {
    const hit = Math.max(0, ...stepKeys(step).map((k) => taint.get(k) ?? 0));
    if (hit && hit >= (step.seq ?? 0)) return skip(step, MSG.overlap, hit);
    return opt.isOnline() ? null : skip(step, 'offline', mark);
  };
  const bump = (id: string, delta: number) => {
    const n = (pending.get(id) ?? 0) + delta;
    if (n) pending.set(id, n);
    else pending.delete(id);
    for (const fn of listeners) fn();
  };
  const replayWrite = async (initial: Step, { firstWrite }: Ctx<Step>) => {
    let step = initial;
    const mark = nextSeq;
    const early = precheck(step, mark);
    if (early) return early;
    let phase = step.before === null && firstWrite ? 'save' : 'queue';
    let out: Res<Step> | null = null;
    let applied: DatabaseReplayRequest | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + timeoutMs;
    const saved = firstWrite?.catch(() => null);
    void saved?.then(() => void (phase = phase === 'save' ? 'queue' : phase));
    const giveUp = () => (out ??= skip(step, MSG[phase], mark, false));
    const runQueued = async (): Promise<Res<Step>> => {
      if (out || Date.now() >= deadline) return giveUp();
      if (step.before === null) {
        const res = await saved;
        if (res && res.status !== 'applied') {
          return out ?? { reason: res.reason ?? 'skipped', status: 'skipped' };
        }
        const b = res && !res.value.unanswered ? res.value.before : null;
        if (out || b === null) return out ?? skip(step, MSG.unsaved, mark);
        step = { ...step, before: b };
      }
      if (out || Date.now() >= deadline) return giveUp();
      const hit = precheck(step, mark);
      if (hit) return hit;
      const req = buildRequest(step);
      phase = 'send';
      const ac = new AbortController();
      const abortTimer = setTimeout(() => ac.abort(), abortMs);
      try {
        await opt.send(req, ac.signal);
        applied = req;
      } catch (error) {
        if (out) return out;
        const c = opt.classifyError(error);
        return skip(step, errMsg(c) || MSG[c.kind] || '', mark);
      } finally {
        clearTimeout(abortTimer);
      }
      return out ?? { status: 'applied', value: step };
    };
    const db = step.databaseId;
    bump(db, 1);
    try {
      const limit = new Promise<Res<Step>>((resolve) => {
        timer = setTimeout(() => resolve(giveUp()), timeoutMs);
      });
      const res = await Promise.race([limit, opt.queue(db, runQueued)]);
      if (!applied || out) return res;
      try {
        opt.apply(applied);
      } catch {
        // ignore optimistic cache errors
      }
      return res;
    } finally {
      clearTimeout(timer);
      bump(db, -1);
    }
  };
  const markTainted = (keys: readonly string[], mark: number) => {
    for (const k of keys) {
      if (mark > (taint.get(k) ?? 0)) taint.set(k, mark);
    }
  };
  const createAction = (input: DatabaseHistoryActionInput) => {
    nextSeq += 1;
    const seq = nextSeq;
    const runSide = async (
      direction: 'redo' | 'undo',
      run: DatabaseHistoryActionInput['undo']
    ): Promise<DatabaseHistoryActionStatus> => {
      const mark = nextSeq;
      const verb = direction === 'undo' ? 'undone' : 'redone';
      const skipAction = (cause: string, taintMark = mark) => {
        const reason = cause.trim() || 'Could not save the database.';
        markTainted(input.keys, taintMark);
        opt.notify(`Skipped a change that can no longer be ${verb}: ${reason}`);
        return 'skipped' as const;
      };
      const checkTaint = () => {
        const hit = Math.max(0, ...input.keys.map((k) => taint.get(k) ?? 0));
        return hit && hit >= seq ? skipAction(MSG.overlap, hit) : null;
      };

      const early = checkTaint();
      if (early) return early;
      if (!opt.isOnline()) {
        opt.notify(`Skipped a change that can no longer be ${verb}: offline`);
        return 'blocked';
      }

      const deadline = Date.now() + timeoutMs;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let started = false;
      let out: DatabaseHistoryActionStatus | null = null;
      const ac = new AbortController();
      const giveUp = () => {
        if (!out) {
          timedOut = true;
          if (!started) ac.abort();
          out = skipAction(MSG.send);
        }
        return out;
      };

      const runQueued = async (): Promise<DatabaseHistoryActionStatus> => {
        if (timedOut || Date.now() >= deadline) return giveUp();
        if (input.forward) {
          const forwardOk = await input.forward.catch(() => false);
          if (timedOut || Date.now() >= deadline) return giveUp();
          if (!forwardOk) return 'skipped';
        }
        const postForward = checkTaint();
        if (postForward) return postForward;
        if (!opt.isOnline()) {
          opt.notify(`Skipped a change that can no longer be ${verb}: offline`);
          return 'blocked';
        }
        if (timedOut || Date.now() >= deadline) return giveUp();

        started = true;
        const abortTimer = setTimeout(() => ac.abort(), abortMs);
        try {
          const raw = await run(ac.signal, {
            isTimedOut: () => timedOut || Date.now() >= deadline,
          });
          const status: DatabaseHistoryActionStatus = timedOut
            ? 'skipped'
            : (raw ?? 'applied');
          if (!timedOut && status === 'skipped') {
            markTainted(input.keys, mark);
          }
          return status;
        } catch (error) {
          if (timedOut) return 'skipped';
          const c = opt.classifyError(error);
          return skipAction(errMsg(c) || MSG[c.kind] || '');
        } finally {
          clearTimeout(abortTimer);
        }
      };

      bump(input.databaseId, 1);
      try {
        const limit = new Promise<DatabaseHistoryActionStatus>((resolve) => {
          timer = setTimeout(() => resolve(giveUp()), timeoutMs);
        });
        return await Promise.race([
          limit,
          opt.queue(input.databaseId, runQueued),
        ]);
      } finally {
        clearTimeout(timer);
        bump(input.databaseId, -1);
      }
    };

    return {
      label: input.label,
      redo: () => runSide('redo', input.redo),
      ...(input.scopeKey ? { scopeKey: input.scopeKey } : {}),
      undo: () => runSide('undo', input.undo),
    };
  };
  return {
    createAction,
    isReplaying: (databaseId: string) => pending.has(databaseId),
    record: (input: {
      editor: Editor;
      save: () => Promise<{ old: DatabaseRowValues[] }>;
      step: Step;
    }) => {
      const rec: Step = { ...input.step, seq: (nextSeq += 1) };
      const firstWrite: Promise<Res<Step>> = input.save().then(
        ({ old }) => ({ status: 'applied', value: { ...rec, before: old } }),
        (error: unknown) => {
          const c = opt.classifyError(error);
          return c.kind !== 'error' && c.kind !== 'unanswered'
            ? { reason: errMsg(c) || c.kind, status: 'blocked' }
            : { status: 'applied', value: { ...rec, unanswered: true } };
        }
      );
      input.editor.api.history.record(databaseWriteEffect, rec, { firstWrite });
    },
    replayWrite,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
