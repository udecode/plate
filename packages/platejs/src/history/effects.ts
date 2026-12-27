import type { Editor } from '../core/editor-types';
import { asObject, asString, isObj } from '../core/plugin-utils';
import type {
  Commit,
  HistoryEffectRegistration,
  HistoryRecordResult,
  Step,
} from '../core/types';
import {
  type HistorySessionContext,
  sessionCanMutate,
  sessionDiscardRedos,
  sessionEditor,
  sessionInternals,
  sessionPushCapped,
  sessionRefusalReason,
  sessionSetPendingDirection,
} from './session-ctx';
import {
  allocEntryId,
  dirName,
  dirOrigin,
  getEffectKey,
  type HistoryEntry,
  isThenable,
  NOOP_EFFECT,
  type RecordedEffect,
  type ReplayOutcome,
} from './types';

const effectInvert = (effect: unknown): RecordedEffect['invert'] => {
  const inv = asObject(effect)?.invert;
  return typeof inv === 'function'
    ? (inv as NonNullable<RecordedEffect['invert']>)
    : undefined;
};

function normalizeReplayOutcome(raw: unknown): ReplayOutcome {
  if (raw === false) return { status: 'blocked' };
  if (raw === 'applied' || raw === 'blocked' || raw === 'skipped') {
    return { status: raw };
  }
  if (
    isObj(raw) &&
    (raw.status === 'applied' ||
      raw.status === 'blocked' ||
      raw.status === 'failed' ||
      raw.status === 'skipped')
  ) {
    return {
      cascade: typeof raw.cascade === 'boolean' ? raw.cascade : undefined,
      reason: asString(raw.reason),
      status: raw.status,
      value: raw.value,
    };
  }
  return { status: 'applied' };
}

export const clearDeferredEffects = (ctx: HistorySessionContext): void => {
  ctx.dir = null;
  ctx.epoch = -1;
  const { unsub } = ctx;
  ctx.unsub = null;
  unsub?.();
};

const armDeferred = (
  ctx: HistorySessionContext,
  direction: 'redo' | 'undo',
  epoch: number
): void => {
  const editor = sessionEditor(ctx);
  if (!editor) return;
  clearDeferredEffects(ctx);
  ctx.dir = direction;
  ctx.epoch = epoch;
  sessionSetPendingDirection(ctx, direction);
  let active = true;
  ctx.unsub = editor.subscribe(() => {
    if (!active) return;
    active = false;
    clearDeferredEffects(ctx);
    if (!ctx.inReplay) sessionSetPendingDirection(ctx, null);
  });
};

const lookupByKey = <V>(map: Map<unknown, V>, effect: unknown) => {
  const key = getEffectKey(effect);
  return map.get(effect) ?? (key !== undefined ? map.get(key) : undefined);
};

const replayValue = (
  ctx: HistorySessionContext,
  eff: RecordedEffect,
  isUndo: boolean,
  value: unknown
) => {
  const regInv = ctx.defs.get(getEffectKey(eff.type) ?? eff.label)?.invert;
  const inv =
    typeof regInv === 'function'
      ? regInv
      : eff.trusted === true
        ? typeof eff.invert === 'function'
          ? eff.invert
          : effectInvert(eff.type)
        : undefined;
  return isUndo && inv ? inv(value) : value;
};

const invokeSingleEffect = (
  ctx: HistorySessionContext,
  eff: RecordedEffect,
  isUndo: boolean,
  appliedOut: Array<{ readonly type: unknown; readonly value: unknown }>
): ReplayOutcome | Promise<ReplayOutcome> => {
  const { host, state } = ctx;
  const plainFn = isUndo ? eff.undo : eff.redo;
  if (
    !eff.registered &&
    typeof plainFn === 'function' &&
    plainFn !== NOOP_EFFECT
  ) {
    try {
      const res = plainFn();
      if (isThenable(res)) {
        return res.then(
          () => ({ status: 'applied' as const }),
          () => ({ status: 'applied' as const })
        );
      }
    } catch {
      // Plain effect errors do not block remaining replay steps.
    }
    return { status: 'applied' };
  }
  const resolveFn = (e: unknown) => {
    const fn =
      lookupByKey(state.replayHandlers, e) ??
      lookupByKey(state.effectHandlers, e)?.replay;
    return typeof fn === 'function' ? fn : undefined;
  };
  const replayFn =
    (eff.type !== undefined ? resolveFn(eff.type) : undefined) ??
    resolveFn(eff.label);
  if (!replayFn) {
    return eff.registered ? { status: 'skipped' } : { status: 'applied' };
  }
  const payload = replayValue(ctx, eff, isUndo, eff.value);
  const finish = (raw: unknown) => {
    const outcome = normalizeReplayOutcome(raw);
    if (outcome.status === 'applied') {
      if (outcome.value !== undefined) {
        eff.value = replayValue(ctx, eff, isUndo, outcome.value);
      }
      appliedOut.push({
        type: eff.type,
        value: outcome.value !== undefined ? outcome.value : payload,
      });
    }
    return outcome;
  };
  const failed = (error: unknown): ReplayOutcome => {
    host.reportError?.(error);
    return { status: 'failed' };
  };
  try {
    const raw = replayFn(payload, {
      direction: dirName(isUndo),
      editor: sessionEditor(ctx) ?? host,
      firstWrite: eff.firstWrite ?? null,
    });
    return isThenable(raw) ? raw.then(finish, failed) : finish(raw);
  } catch (error) {
    return failed(error);
  }
};

export const runEntryEffects = (
  ctx: HistorySessionContext,
  entry: HistoryEntry,
  isUndo: boolean,
  expectedEpoch: number
): ReplayOutcome | Promise<ReplayOutcome> => {
  if (!entry.effects.length) return { status: 'applied' };
  const effects = isUndo ? entry.effects.slice().reverse() : entry.effects;
  const applied: Array<{ type: unknown; value: unknown }> = [];
  let index = 0;
  const advance = (): ReplayOutcome | Promise<ReplayOutcome> => {
    while (index < effects.length) {
      if (ctx.destroyed || ctx.replayEpoch !== expectedEpoch) {
        return { status: 'applied' };
      }
      const eff = effects[index];
      index += 1;
      const res = invokeSingleEffect(ctx, eff, isUndo, applied);
      if (isThenable(res) || res.status !== 'applied') return res;
    }
    if (!ctx.destroyed && ctx.replayEpoch === expectedEpoch && applied.length) {
      ctx.host.emitEffectCommit?.({
        effects: applied,
        meta: { origin: dirOrigin(isUndo), save: false },
        tags: ['historic'],
      });
    }
    return { status: 'applied' };
  };
  const first = advance();
  if (!isThenable(first)) return first;
  return (async () => {
    let res = await first;
    while (res.status === 'applied') {
      const next = advance();
      if (!isThenable(next)) return next;
      res = await next;
    }
    return res;
  })();
};

export function recordHistoryEffect(
  ctx: HistorySessionContext,
  effect: unknown,
  value: unknown,
  recordOpts?: Readonly<Record<string, unknown>>
): HistoryRecordResult {
  const { host, state } = ctx;
  const { pendingEffects, provisionalEntries, redoStack, undoStack } = state;
  if (host.isInTransaction?.()) {
    throw new Error(
      'Cannot call history.record() inside an active transaction'
    );
  }
  if (ctx.inReplay || !sessionCanMutate(ctx)) return { status: 'skipped' };
  const invert = effectInvert(effect);
  const firstWrite =
    recordOpts && isThenable(recordOpts.firstWrite)
      ? recordOpts.firstWrite
      : undefined;
  const recorded: RecordedEffect = {
    ...(firstWrite ? { firstWrite } : {}),
    ...(invert ? { invert } : {}),
    label: getEffectKey(effect) ?? 'effect',
    redo: NOOP_EFFECT,
    registered: true,
    trusted: true,
    type: effect,
    undo: NOOP_EFFECT,
    value,
  };
  const update = recordOpts?.update;
  if (typeof update === 'function') {
    const editor = sessionEditor(ctx);
    if (!editor) return { status: 'skipped' };
    pendingEffects.push(recorded);
    try {
      const commit = editor.tx((tx) => update(tx), { merge: false });
      if (!commit) {
        const reason = sessionRefusalReason(ctx);
        return reason ? { reason, status: 'blocked' } : { status: 'skipped' };
      }
      return {
        status:
          state.maxDepth > 0 && undoStack.at(-1)?.effects.includes(recorded)
            ? 'recorded'
            : 'skipped',
      };
    } finally {
      const idx = pendingEffects.indexOf(recorded);
      if (idx !== -1) pendingEffects.splice(idx, 1);
    }
  }
  if (state.maxDepth === 0) {
    sessionDiscardRedos(ctx);
    ctx.historyBus.notify();
    return { status: 'skipped' };
  }
  const entry: HistoryEntry = {
    effects: [recorded],
    id: allocEntryId(),
    origin: 'history:effect',
    ...(firstWrite ? { provisional: true } : {}),
    selectionAfter: null,
    selectionBefore: null,
    steps: [],
    timestamp: Date.now(),
    userId: host.userId,
    ...(typeof recordOpts?.visible === 'function'
      ? { visible: recordOpts.visible as (editor: Editor) => boolean }
      : {}),
  };
  sessionPushCapped(ctx, undoStack, entry);
  ctx.mergeBreak = true;
  if (firstWrite) {
    const previousRedo = redoStack.at(-1);
    provisionalEntries.add(entry);
    const settle = (isBlocked: boolean, reason?: string): void => {
      entry.firstWriteSettled = true;
      provisionalEntries.delete(entry);
      if (isBlocked) {
        entry.firstWriteBlockedReason = reason ?? 'blocked';
        for (const stack of [undoStack, redoStack]) {
          const idx = stack.findIndex((item) => item.id === entry.id);
          if (idx !== -1) stack.splice(idx, 1);
        }
      } else if (previousRedo) {
        redoStack.splice(0, redoStack.indexOf(previousRedo) + 1);
      }
      ctx.historyBus.notify();
    };
    void firstWrite.then(
      (resolved) => {
        const outcome = normalizeReplayOutcome(resolved);
        settle(outcome.status === 'blocked', outcome.reason);
      },
      (error: unknown) =>
        settle(true, error instanceof Error ? error.message : String(error))
    );
  } else {
    sessionDiscardRedos(ctx);
  }
  ctx.historyBus.notify();
  return { status: 'recorded' };
}

export function registerHistoryEffect(
  ctx: HistorySessionContext,
  effect: unknown,
  regOptions: unknown
): () => void {
  const { effectHandlers, flushHandlers, replayHandlers } = ctx.state;
  const registration = regOptions as HistoryEffectRegistration;
  const effectKey = isObj(effect) ? getEffectKey(effect) : undefined;
  const flushEntry =
    typeof registration.flush === 'function'
      ? { effect, flush: registration.flush }
      : null;
  if (flushEntry) flushHandlers.add(flushEntry);
  const keys = effectKey === undefined ? [effect] : [effect, effectKey];
  if (typeof registration.replay === 'function') {
    for (const key of keys) {
      replayHandlers.set(key, registration.replay);
      effectHandlers.set(key, registration);
    }
    if (effectKey !== undefined) {
      ctx.defs.set(
        effectKey,
        effect as { readonly invert?: (v: unknown) => unknown }
      );
    }
  }
  return () => {
    if (flushEntry) flushHandlers.delete(flushEntry);
    if (typeof registration.replay !== 'function') return;
    for (const key of keys) {
      if (replayHandlers.get(key) === registration.replay) {
        replayHandlers.delete(key);
      }
      if (effectHandlers.get(key) === registration) {
        effectHandlers.delete(key);
        if (effectKey !== undefined && key === effectKey) {
          ctx.defs.delete(effectKey);
        }
      }
    }
  };
}

export const flushEffectHandlers = (ctx: HistorySessionContext): void => {
  for (const reg of [...ctx.state.flushHandlers]) {
    try {
      reg.flush();
    } catch (error) {
      ctx.host.reportError?.(error);
    }
  }
};

export const canApplyEffectSteps = (
  ctx: HistorySessionContext,
  entry: HistoryEntry,
  allSteps: Step[]
): boolean => {
  const hostEd = sessionEditor(ctx);
  if (!entry.effects.some((e) => e.registered) || !hostEd) return true;
  return hostEd.can((tx) => {
    for (const step of allSteps) tx.pushStep(step);
  });
};

export const checkDeferredOnCommit = (
  ctx: HistorySessionContext,
  commit: Commit
): boolean => {
  const deferredRec = ctx.replayCommits.get(commit);
  if (!deferredRec) return false;
  ctx.replayCommits.delete(commit);
  if (deferredRec.epoch === ctx.replayEpoch && !ctx.destroyed) {
    armDeferred(ctx, deferredRec.direction, deferredRec.epoch);
  }
  return true;
};

export const checkEffectRefusal = (
  ctx: HistorySessionContext,
  entry: HistoryEntry,
  isUndo: boolean
): string | undefined => {
  if (entry.steps.length || !entry.effects.some((e) => e.registered)) {
    return undefined;
  }
  const admitted = sessionInternals(ctx)?.admitStandaloneChange?.({
    effects: entry.effects.map(({ type, value }) => ({ type, value })),
    origin: dirOrigin(isUndo),
    save: false,
    tags: ['historic'],
  });
  return admitted === false
    ? (sessionRefusalReason(ctx) ?? 'blocked')
    : undefined;
};

export const onDeferredReactive = (
  ctx: HistorySessionContext,
  dir: 'redo' | 'undo'
): void => {
  if (!ctx.destroyed) armDeferred(ctx, dir, ctx.replayEpoch);
};

export const prepareEffectCommit = (
  ctx: HistorySessionContext,
  draft: { readonly steps: readonly Step[] }
): void => {
  if (
    !ctx.replayCommitInFlight &&
    ctx.dir !== null &&
    ctx.epoch === ctx.replayEpoch &&
    !ctx.destroyed
  ) {
    ctx.stepArrays.set(draft.steps, ctx.dir);
  }
};

export const takeDeferredReactiveDir = (
  ctx: HistorySessionContext,
  steps: readonly Step[]
): 'redo' | 'undo' | undefined => {
  const dir = ctx.stepArrays.get(steps);
  if (dir !== undefined) ctx.stepArrays.delete(steps);
  return dir;
};

export const destroyEffectsState = (ctx: HistorySessionContext): void => {
  clearDeferredEffects(ctx);
  ctx.state.effectHandlers.clear();
  ctx.state.replayHandlers.clear();
  ctx.state.flushHandlers.clear();
  ctx.defs.clear();
};
