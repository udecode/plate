import { type Editor, historyOf, stepsOf } from '../../../core';
import {
  type DatabaseWriteStep as Step,
  databaseWriteEffect,
} from './BaseDatabasePlugin';
import type { DatabaseRowValues, SchemaChange } from './databaseTypes';

type DatabaseReplayContext<T> = Readonly<{
  direction?: 'redo' | 'undo';
  editor?: Editor;
  firstWrite?: Promise<DatabaseReplayResult<T>>;
}>;

type DatabaseReplayResult<T> =
  | Readonly<{ status: 'applied'; value: T }>
  | Readonly<{
      cascade?: false;
      reason: string;
      status: 'blocked' | 'skipped';
    }>;

type Ctx<T> = DatabaseReplayContext<T>;
type Res<T> = DatabaseReplayResult<T>;

type ReplayHandler = (
  step: Step,
  ctx: Ctx<Step>
) => Res<Step> | Promise<Res<Step>>;

type DbHistoryTurnResult = Readonly<{
  status: 'applied' | 'blocked' | 'busy' | 'empty' | 'failed';
}>;

type DbHistoryEntry = {
  firstWrite?: Promise<Res<Step>>;
  frozenDocRedoCleared?: boolean;
  frozenRedoTimeline?: DbTimelineItem[];
  step: Step;
};

type DbTimelineItem =
  | { readonly entry: DbHistoryEntry; readonly kind: 'db' }
  | { first?: string; readonly kind: 'doc'; last?: string };

const editorReplayHandlers =
  /*#__PURE__*/
  new WeakMap<Editor, Set<ReplayHandler>>();

type DbHistoryBridge = {
  docRedoCleared: boolean;
  epoch: number;
  inReplay: boolean;
  readonly listeners: Set<() => void>;
  readonly notify: () => void;
  readonly redoTimeline: DbTimelineItem[];
  readonly timeline: DbTimelineItem[];
};

const editorHistoryBridges =
  /*#__PURE__*/
  new WeakMap<Editor, DbHistoryBridge>();

const isPromiseLike = <T>(value: unknown): value is PromiseLike<T> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PromiseLike<T>).then === 'function';

function ensureDbHistoryBridge(editor: Editor): DbHistoryBridge {
  const existing = editorHistoryBridges.get(editor);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };

  const bridge: DbHistoryBridge = {
    docRedoCleared: false,
    epoch: 0,
    inReplay: false,
    listeners,
    notify,
    redoTimeline: [],
    timeline: [],
  };
  editorHistoryBridges.set(editor, bridge);

  const history = historyOf(editor);
  if (!history) return bridge;

  const prevRoute = history.route;
  const readDocSteps = () => stepsOf(history.save());
  const isDocItemOver = (
    item: Extract<DbTimelineItem, { kind: 'doc' }>,
    direction: 'redo' | 'undo'
  ): boolean => {
    const { redo, undo } = readDocSteps();
    return direction === 'undo'
      ? undo.length === 0 ||
          (item.first !== undefined && redo.includes(item.first))
      : redo.length === 0 ||
          (item.last !== undefined && undo.includes(item.last));
  };

  if (history.canUndo || history.canRedo) {
    const { redo, undo } = readDocSteps();
    if (undo.length > 0) {
      bridge.timeline.push({ first: undo[0], kind: 'doc' });
    }
    if (redo.length > 0) {
      bridge.redoTimeline.push({ kind: 'doc', last: redo[0] });
    }
  }

  editor.subscribe(({ change }) => {
    if (bridge.inReplay) return;
    if (
      change.origin === 'user' &&
      change.steps.some((step) => step.kind !== 'selection') &&
      !change.effects.some((e) => e.key === databaseWriteEffect.key)
    ) {
      bridge.epoch += 1;
      bridge.redoTimeline.length = 0;
      bridge.docRedoCleared = false;
      if (bridge.timeline.at(-1)?.kind !== 'doc') {
        bridge.timeline.push({ first: change.id, kind: 'doc' });
      }
      notify();
    }
  });

  const finishDocItem = (
    item: Extract<DbTimelineItem, { kind: 'doc' }>,
    direction: 'redo' | 'undo',
    source: DbTimelineItem[],
    dest: DbTimelineItem[]
  ): void => {
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    if (isDocItemOver(item, direction)) {
      const idx = source.lastIndexOf(item);
      if (idx !== -1) source.splice(idx, 1);
    }
    if (!isDocItemOver(item, opposite) && !dest.includes(item)) {
      dest.push(item);
    }
    if (direction === 'undo') bridge.docRedoCleared = false;
    notify();
  };

  const runDocItem = (
    item: Extract<DbTimelineItem, { kind: 'doc' }>,
    direction: 'redo' | 'undo',
    source: DbTimelineItem[],
    dest: DbTimelineItem[]
  ): DbHistoryTurnResult | Promise<DbHistoryTurnResult> => {
    if (direction === 'undo' && !dest.includes(item)) {
      item.last = readDocSteps().undo.at(-1);
    }
    const raw =
      direction === 'undo'
        ? prevRoute
          ? prevRoute.undo()
          : history.undo()
        : prevRoute
          ? prevRoute.redo()
          : history.redo();
    if (isPromiseLike<unknown>(raw)) {
      return Promise.resolve(raw).then(() => {
        finishDocItem(item, direction, source, dest);
        return { status: 'applied' as const };
      });
    }
    finishDocItem(item, direction, source, dest);
    const ok =
      typeof raw === 'object' && raw !== null && 'ok' in raw
        ? Boolean(raw.ok)
        : true;
    return { status: ok ? 'applied' : 'empty' };
  };

  const runDbTurn = async (
    direction: 'redo' | 'undo',
    source: DbTimelineItem[],
    dest: DbTimelineItem[]
  ): Promise<DbHistoryTurnResult> => {
    bridge.inReplay = true;
    const startEpoch = bridge.epoch;
    try {
      while (source.length > 0) {
        const top = source.at(-1);
        if (!top) break;
        if (top.kind === 'doc') {
          if (isDocItemOver(top, direction)) {
            source.pop();
            continue;
          }
          bridge.inReplay = false;
          return await runDocItem(top, direction, source, dest);
        }

        source.pop();
        notify();
        const handlers = editorReplayHandlers.get(editor);
        const replayStep =
          direction === 'undo'
            ? databaseWriteEffect.invert(top.entry.step)
            : top.entry.step;

        let result: Res<Step> = { status: 'applied', value: replayStep };
        if (handlers && handlers.size > 0) {
          try {
            for (const handler of handlers) {
              result = await handler(replayStep, {
                direction,
                editor,
                firstWrite: top.entry.firstWrite,
              });
            }
          } catch {
            if (bridge.epoch === startEpoch) {
              source.push(top);
            }
            notify();
            return { status: 'failed' };
          }
        }

        if (result.status === 'applied') {
          top.entry.step = {
            ...result.value,
            target: 'after',
          };
          if (bridge.epoch === startEpoch) {
            dest.push(top);
          }
          notify();
          return { status: 'applied' };
        }

        if (result.status === 'blocked') {
          if (bridge.epoch === startEpoch) {
            source.push(top);
          }
          notify();
          return { status: 'blocked' };
        }

        // Skipped steps are dropped from both undo and redo stacks.
        notify();
        if (result.cascade === false) {
          return { status: 'empty' };
        }
      }
      return { status: 'empty' };
    } finally {
      bridge.inReplay = false;
      notify();
    }
  };

  const turn = (direction: 'redo' | 'undo'): unknown => {
    if (bridge.inReplay) return { status: 'busy' as const };
    const source = direction === 'undo' ? bridge.timeline : bridge.redoTimeline;
    const dest = direction === 'undo' ? bridge.redoTimeline : bridge.timeline;

    while (source.length > 0) {
      const top = source.at(-1);
      if (!top) break;
      if (top.kind === 'doc') {
        if (isDocItemOver(top, direction)) {
          source.pop();
          continue;
        }
        return runDocItem(top, direction, source, dest);
      }
      return runDbTurn(direction, source, dest);
    }

    if (direction === 'undo') {
      if (prevRoute ? prevRoute.canUndo() : history.canUndo) {
        return prevRoute ? prevRoute.undo() : history.undo();
      }
      return { status: 'empty' as const };
    }
    if (
      !bridge.docRedoCleared &&
      (prevRoute ? prevRoute.canRedo() : history.canRedo)
    ) {
      return prevRoute ? prevRoute.redo() : history.redo();
    }
    return { status: 'empty' as const };
  };

  history.route = {
    canRedo: () =>
      bridge.redoTimeline.some((item) => item.kind === 'db') ||
      (!bridge.docRedoCleared &&
        (prevRoute ? prevRoute.canRedo() : history.canRedo)),
    canUndo: () =>
      bridge.timeline.some((item) => item.kind === 'db') ||
      (prevRoute ? prevRoute.canUndo() : history.canUndo),
    redo: () => turn('redo'),
    subscribe: (listener) => {
      bridge.listeners.add(listener);
      const unsubBase = prevRoute
        ? prevRoute.subscribe(listener)
        : history.subscribe(listener);
      return () => {
        bridge.listeners.delete(listener);
        unsubBase();
      };
    },
    undo: () => turn('undo'),
  };

  return bridge;
}

export function registerDatabaseWriteReplay(
  editor: Editor,
  handler: ReplayHandler
): () => void {
  ensureDbHistoryBridge(editor);
  let set = editorReplayHandlers.get(editor);
  if (!set) {
    set = new Set();
    editorReplayHandlers.set(editor, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
    if (set && set.size === 0) editorReplayHandlers.delete(editor);
  };
}

export function recordDatabaseWriteStep(
  editor: Editor,
  step: Step,
  options?: Readonly<{ firstWrite?: Promise<Res<Step>> }>
): void {
  const bridge = ensureDbHistoryBridge(editor);
  historyOf(editor)?.boundary();

  const firstWrite = options?.firstWrite;
  const entry: DbHistoryEntry = {
    step,
    ...(firstWrite
      ? {
          firstWrite,
          frozenDocRedoCleared: bridge.docRedoCleared,
          frozenRedoTimeline: [...bridge.redoTimeline],
        }
      : {}),
  };
  const item: DbTimelineItem = { entry, kind: 'db' };
  bridge.epoch += 1;
  const pushedEpoch = bridge.epoch;

  bridge.timeline.push(item);
  bridge.redoTimeline.length = 0;
  bridge.docRedoCleared = true;
  bridge.notify();

  if (firstWrite) {
    void firstWrite.then(
      (res) => {
        const frozenRedo = entry.frozenRedoTimeline;
        const frozenDocCleared = entry.frozenDocRedoCleared;
        entry.frozenRedoTimeline = undefined;
        entry.frozenDocRedoCleared = undefined;

        if (res.status === 'applied') {
          entry.step = res.value;
          bridge.notify();
          return;
        }

        const idx = bridge.timeline.lastIndexOf(item);
        if (idx !== -1) bridge.timeline.splice(idx, 1);

        if (
          res.status === 'blocked' &&
          bridge.epoch === pushedEpoch &&
          bridge.redoTimeline.length === 0
        ) {
          if (frozenRedo?.length) {
            bridge.redoTimeline.push(...frozenRedo);
          }
          bridge.docRedoCleared = frozenDocCleared ?? false;
        }
        bridge.notify();
      },
      () => {
        entry.frozenRedoTimeline = undefined;
        entry.frozenDocRedoCleared = undefined;
      }
    );
  }
}

/** Replay outcome compatible with `HistoryCoordinatorAction` callbacks. */
export type DatabaseHistoryActionStatus = 'applied' | 'blocked' | 'skipped';

/** Deadline state exposed to `createAction` undo and redo callbacks. */
export type DatabaseHistoryActionContext = Readonly<{
  isTimedOut: () => boolean;
}>;

/** Input for creating a taint-tracked undo/redo database action. */
export type DatabaseHistoryActionInput = Readonly<{
  databaseId: string;
  forward?: Promise<boolean> | (() => Promise<boolean>);
  keys: readonly string[];
  label: string;
  mergeKey?: string;
  mergeWindowMs?: number;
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
  if (
    step.reorder &&
    !(undo && step.added.some((row) => row.rowId === step.reorder?.rowId))
  ) {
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

  const markTainted = (keys: readonly string[], mark: number) => {
    for (const k of keys) {
      if (mark > (taint.get(k) ?? 0)) taint.set(k, mark);
    }
  };
  const taintHit = (keys: readonly string[], seq: number) => {
    const hit = Math.max(0, ...keys.map((k) => taint.get(k) ?? 0));
    return hit && hit >= seq ? hit : 0;
  };
  const notifySkip = (verb: 'redone' | 'undone', cause: string) => {
    const reason = cause.trim() || 'Could not save the database.';
    opt.notify(`Skipped a change that can no longer be ${verb}: ${reason}`);
    return reason;
  };
  const bump = (id: string, delta: number) => {
    const n = (pending.get(id) ?? 0) + delta;
    if (n) pending.set(id, n);
    else pending.delete(id);
    for (const fn of listeners) fn();
  };
  const runGuarded = async <T>(cfg: {
    databaseId: string;
    keys: () => readonly string[];
    onOffline: () => T;
    onTimeout: () => T;
    prepare?: () => Promise<T | null>;
    run: (signal: AbortSignal, isTimedOut: () => boolean) => Promise<T>;
    seq: number;
    skip: (cause: string, mark?: number) => T;
  }): Promise<T> => {
    const checkReady = () => {
      const hit = taintHit(cfg.keys(), cfg.seq);
      if (hit) return cfg.skip(MSG.overlap, hit);
      return opt.isOnline() ? null : cfg.onOffline();
    };
    const early = checkReady();
    if (early !== null) return early;

    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let timedOutResult: T | null = null;
    const ac = new AbortController();
    const isTimedOut = () => timedOutResult !== null || Date.now() >= deadline;
    const giveUp = () => {
      if (timedOutResult === null) {
        if (!started) ac.abort();
        timedOutResult = cfg.onTimeout();
      }
      return timedOutResult;
    };

    let pendingReleased = false;
    const releasePending = () => {
      if (pendingReleased) return;
      pendingReleased = true;
      bump(cfg.databaseId, -1);
    };

    const runQueued = async (): Promise<T> => {
      if (isTimedOut()) return giveUp();
      if (cfg.prepare) {
        const prepared = await cfg.prepare();
        const settled = timedOutResult ?? prepared;
        if (settled !== null) return settled;
      }
      if (isTimedOut()) return giveUp();
      const ready = checkReady();
      if (ready !== null) return ready;

      started = true;
      const abortTimer = setTimeout(() => ac.abort(), abortMs);
      try {
        const result = await cfg.run(ac.signal, isTimedOut);
        return timedOutResult ?? result;
      } catch (error) {
        if (timedOutResult !== null) return timedOutResult;
        const c = opt.classifyError(error);
        return cfg.skip(errMsg(c) || MSG[c.kind] || '');
      } finally {
        clearTimeout(abortTimer);
        releasePending();
      }
    };

    bump(cfg.databaseId, 1);
    let queuedSettled = false;
    const queued = opt.queue(cfg.databaseId, runQueued).finally(() => {
      queuedSettled = true;
    });
    try {
      // Arm timeoutMs ahead of opt.queue so timeout beats abortMs on synchronous queues.
      const limit = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(giveUp()), timeoutMs);
      });
      return await Promise.race([limit, queued]);
    } finally {
      clearTimeout(timer);
      if (!started || queuedSettled) releasePending();
    }
  };

  const replayWrite = async (initial: Step, { firstWrite }: Ctx<Step>) => {
    let step = initial;
    const mark = nextSeq;
    let phase = step.before === null && firstWrite ? 'save' : 'queue';
    let applied: DatabaseReplayRequest | null = null;
    const saved = firstWrite?.catch(() => null);
    void saved?.then(() => void (phase = phase === 'save' ? 'queue' : phase));
    const skipStep = (cause: string, taintMark = mark, cascade?: false) => {
      markTainted(stepKeys(step, true), taintMark);
      const reason = notifySkip(
        step.target === 'before' ? 'undone' : 'redone',
        cause
      );
      return cascade === false
        ? { cascade, reason, status: 'skipped' as const }
        : { reason, status: 'skipped' as const };
    };

    const res = await runGuarded<Res<Step>>({
      databaseId: step.databaseId,
      keys: () => stepKeys(step),
      onOffline: () => skipStep('offline'),
      onTimeout: () => skipStep(MSG[phase], mark, false),
      prepare:
        step.before === null
          ? async () => {
              const first = await saved;
              if (first && first.status !== 'applied') {
                return { reason: first.reason ?? 'skipped', status: 'skipped' };
              }
              const b =
                first && !first.value.unanswered ? first.value.before : null;
              if (b === null) return skipStep(MSG.unsaved);
              step = {
                ...step,
                before: b,
                ...(first?.value.reorder
                  ? { reorder: first.value.reorder }
                  : { reorder: undefined }),
              };
              return null;
            }
          : undefined,
      run: async (signal) => {
        const req = buildRequest(step);
        phase = 'send';
        await opt.send(req, signal);
        applied = req;
        return { status: 'applied', value: step };
      },
      seq: step.seq ?? 0,
      skip: skipStep,
    });

    if (applied && res.status === 'applied') {
      try {
        opt.apply(applied);
      } catch {
        // ignore optimistic cache errors
      }
    }
    return res;
  };

  const createAction = (input: DatabaseHistoryActionInput) => {
    nextSeq += 1;
    const seq = nextSeq;
    const runSide = (
      direction: 'redo' | 'undo',
      run: DatabaseHistoryActionInput['undo']
    ): Promise<DatabaseHistoryActionStatus> => {
      const mark = nextSeq;
      const verb = direction === 'undo' ? 'undone' : 'redone';
      const skipAction = (cause: string, taintMark = mark) => {
        markTainted(input.keys, taintMark);
        notifySkip(verb, cause);
        return 'skipped' as const;
      };

      const { forward } = input;
      return runGuarded<DatabaseHistoryActionStatus>({
        databaseId: input.databaseId,
        keys: () => input.keys,
        onOffline: () => {
          notifySkip(verb, 'offline');
          return 'blocked';
        },
        onTimeout: () => skipAction(MSG.send),
        prepare: forward
          ? async () => {
              const p = typeof forward === 'function' ? forward() : forward;
              return (await p.catch(() => false)) ? null : 'skipped';
            }
          : undefined,
        run: async (signal, isTimedOut) => {
          const status = (await run(signal, { isTimedOut })) ?? 'applied';
          if (status === 'skipped' && !isTimedOut()) {
            markTainted(input.keys, mark);
          }
          return status;
        },
        seq,
        skip: skipAction,
      });
    };

    return {
      label: input.label,
      ...(input.mergeKey ? { mergeKey: input.mergeKey } : {}),
      ...(input.mergeWindowMs !== undefined
        ? { mergeWindowMs: input.mergeWindowMs }
        : {}),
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
      save: () => Promise<{
        old: DatabaseRowValues[];
        reorderFailed?: boolean;
      }>;
      step: Step;
    }) => {
      const rec: Step = { ...input.step, seq: (nextSeq += 1) };
      const firstWrite: Promise<Res<Step>> = input.save().then(
        ({ old, reorderFailed }) => {
          const { reorder, ...rest } = rec;
          return {
            status: 'applied',
            value: {
              ...rest,
              before: old,
              ...(!reorderFailed && reorder ? { reorder } : {}),
            },
          };
        },
        (error: unknown) => {
          const c = opt.classifyError(error);
          return c.kind !== 'error' && c.kind !== 'unanswered'
            ? { reason: errMsg(c) || c.kind, status: 'blocked' }
            : { status: 'applied', value: { ...rec, unanswered: true } };
        }
      );
      recordDatabaseWriteStep(input.editor, rec, { firstWrite });
    },
    replayWrite,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
