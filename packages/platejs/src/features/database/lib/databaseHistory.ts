import type {
  Editor,
  EditorEffectHistoryReplayContext as Ctx,
  EditorEffectHistoryReplayResult as Res,
} from '../../../core';
import {
  type DatabaseWriteStep as Step,
  databaseWriteEffect,
} from './BaseDatabasePlugin';
import type { DatabaseRowValues } from './databaseTypes';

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
  return {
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
