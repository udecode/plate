import type { Editor } from '../core/editor-types';
import { AuthoredPolicyPort, type HistoryReplayPortApi } from '../core/ports';
import { invertSteps } from '../core/step-invert';
import { runWithTrustedInternalOrigin } from '../core/trusted-remote';
import type {
  Commit,
  HistoryResult,
  HistorySettlement,
  Step,
} from '../core/types';
import {
  canApplyEffectSteps,
  checkEffectRefusal,
  flushEffectHandlers,
  runEntryEffects,
} from './effects';
import {
  extractAuthorFilter,
  findNextEntryIndex,
  rebaseStackTopDown,
} from './rebase';
import {
  buildReplaySteps,
  captureLiveInverseSteps,
  hasDivergedRootDelete,
} from './replay-steps';
import {
  type HistorySessionContext,
  sessionCanMutate,
  sessionPushCapped,
  sessionRefusalReason,
  sessionSetPendingDirection,
} from './session-ctx';
import {
  dirName,
  dirOrigin,
  type ExtendedHistoryPort,
  hasEntryContent,
  HISTORY_STATE_BY_PORT,
  type HistoryEntry,
  isThenable,
  NOOP_EFFECT,
  type ReplayOutcome,
  trimStackToMaxDepth,
} from './types';

export function attachWrapForView(port: ExtendedHistoryPort): void {
  Object.defineProperty(port, 'wrapForView', {
    configurable: true,
    value: (
      wrapPlainPort: (
        raw: object,
        overrides: Record<PropertyKey, unknown>
      ) => unknown,
      view: unknown,
      isBlocked: () => boolean,
      hasActiveProjection: () => boolean,
      getActiveProjectionMode: () => unknown,
      isDead: () => boolean,
      trackCleanup: (fn: () => void) => () => void,
      runInWriteGate: <R>(fn: () => R) => R
    ) => {
      const raw = port as ExtendedHistoryPort & Record<string, unknown>;
      const admin =
        <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
        (...args: A): R =>
          isBlocked() || hasActiveProjection() || !fn
            ? fb
            : runInWriteGate(() => fn.apply(raw, args));
      const allowed = (
        dir: 'redo' | 'undo',
        opts?: Readonly<Record<string, unknown>>
      ) =>
        !isBlocked() && (raw.allowsReplay?.(view as Editor, dir, opts) ?? true);
      const blk = <R extends string>(reason: R) =>
        ({ reason, status: 'blocked' }) as const;
      const blocked = blk('read-only');
      const resultFn = (dir: 'redo' | 'undo') => {
        const fn = dir === 'undo' ? raw.undoResult : raw.redoResult;
        return (
          fn &&
          ((opts?: Readonly<Record<string, unknown>>) => {
            const access = allowed(dir, opts);
            if (access === 'unavailable') {
              return {
                settled: Promise.resolve(blocked),
                status: 'pending',
              } as const;
            }
            return access ? runInWriteGate(() => fn(opts)) : blocked;
          })
        );
      };
      const dirFn =
        (dir: 'redo' | 'undo', run: boolean) =>
        (opts?: Readonly<Record<string, unknown>>) =>
          allowed(dir, opts) === true &&
          (run
            ? runInWriteGate(() => raw[dir](opts))
            : raw[dir === 'undo' ? 'canUndo' : 'canRedo'](opts));
      const { record, register, restore, subscribe, toJSON } = raw;
      const wrapped = wrapPlainPort(raw, {
        canRedo: dirFn('redo', false),
        canUndo: dirFn('undo', false),
        clear: admin(raw.clear, undefined),
        hasActiveProjection,
        ...(record && {
          record: (
            effect: unknown,
            value: unknown,
            opts?: Readonly<Record<string, unknown>>
          ) =>
            isBlocked() || Boolean(getActiveProjectionMode())
              ? blk('readOnly')
              : (runInWriteGate(() => record.call(raw, effect, value, opts)) ??
                blk('unavailable')),
        }),
        recordEffect: admin(raw.recordEffect, undefined),
        redo: dirFn('redo', true),
        redoResult: resultFn('redo'),
        ...(register && { register: admin(register, NOOP_EFFECT) }),
        ...(restore && { restore: admin(restore, false) }),
        ...(subscribe && {
          subscribe: (l: () => void) =>
            isDead()
              ? NOOP_EFFECT
              : trackCleanup(subscribe(() => !isDead() && l())),
        }),
        ...(toJSON && { toJSON }),
        undo: dirFn('undo', true),
        undoResult: resultFn('undo'),
      });
      const st = HISTORY_STATE_BY_PORT.get(raw);
      if (st) HISTORY_STATE_BY_PORT.set(wrapped as HistoryReplayPortApi, st);
      return wrapped;
    },
  });
}

export function executeHistoryDirection(
  ctx: HistorySessionContext,
  isUndo: boolean,
  replayOptions?: Readonly<Record<string, unknown>>
): HistoryResult {
  const { historyBus, host, outcomeBus, state } = ctx;
  const { redoStack, undoStack } = state;

  const replayEntrySteps = (entry: HistoryEntry, reactiveBuf: Step[]) => {
    const guard =
      entry.replayGuard ??
      host.getPort(AuthoredPolicyPort)?.captureReplayGuard?.();
    if (guard && !guard.allow(host.getValue(), entry.steps, isUndo)) {
      return { committedCommit: null, published: false };
    }
    const liveInverseSteps = captureLiveInverseSteps(
      host.getValue(),
      entry.steps
    );
    const allSteps = buildReplaySteps(host, entry, isUndo);
    if (!canApplyEffectSteps(ctx, entry, allSteps)) {
      return {
        blocked: sessionRefusalReason(ctx) ?? 'blocked',
        committedCommit: null,
        published: false,
      };
    }
    let committedCommit: Commit | null = null;
    let published = false;
    ctx.inReplay = true;
    state.pendingDirection = dirName(isUndo);
    ctx.pendingReactiveSteps = reactiveBuf;
    ctx.replayCommitted = false;
    ctx.replayCommitInFlight = true;
    try {
      const replayOrigin = dirOrigin(isUndo);
      committedCommit = runWithTrustedInternalOrigin(host, replayOrigin, () =>
        host.applySteps(allSteps, {
          origin: replayOrigin,
          save: false,
          tags: ['historic'],
        })
      );
      published = committedCommit !== null || ctx.replayCommitted;
    } catch {
      published = ctx.replayCommitted;
    } finally {
      ctx.replayCommitInFlight = false;
      ctx.pendingReactiveSteps = null;
      ctx.inReplay = false;
    }
    return {
      blocked: published ? undefined : sessionRefusalReason(ctx),
      committedCommit,
      liveInverseSteps,
      published,
    };
  };

  if (!sessionCanMutate(ctx)) return { status: 'empty' };
  const authorFilter = extractAuthorFilter(replayOptions);
  const direction = dirName(isUndo);
  if (
    state.pendingDirection !== null ||
    ctx.inReplay ||
    ctx.dir !== null ||
    (!isUndo && state.provisionalEntries.size > 0)
  ) {
    outcomeBus.notify({ direction, status: 'busy' });
    return { status: 'busy' };
  }
  flushEffectHandlers(ctx);
  const sourceStack = isUndo ? undoStack : redoStack;
  const targetInsertIdx = (isUndo ? redoStack : undoStack).length;
  const startWriteGen = state.writeGeneration;
  const startEpoch = ctx.replayEpoch;
  const current = () => !ctx.destroyed && ctx.replayEpoch === startEpoch;
  const report = (result: HistorySettlement) => {
    outcomeBus.notify({ direction, ...result });
    return result;
  };
  const isBlocked = (reason: string) => report({ reason, status: 'blocked' });
  let cascadeFloor = sourceStack.length;
  const restoreEntry = (entry: HistoryEntry) =>
    sourceStack.splice(cascadeFloor, 0, entry);
  const clearDirection = () => {
    if (ctx.dir === null) sessionSetPendingDirection(ctx, null);
  };

  const commitOpposite = (
    entry: HistoryEntry,
    reactiveBuf: readonly Step[],
    liveInverseSteps?: readonly Step[]
  ) => {
    const inverted: HistoryEntry = {
      ...entry,
      rebased: true,
      steps: liveInverseSteps
        ? liveInverseSteps.slice()
        : invertSteps(entry.steps),
    };
    if (reactiveBuf.length) {
      rebaseStackTopDown([inverted], reactiveBuf, !isUndo);
    }
    if (
      !hasEntryContent(inverted) ||
      (isUndo &&
        (state.writeGeneration !== startWriteGen || state.maxDepth <= 0))
    ) {
      return;
    }
    const stack = isUndo ? redoStack : undoStack;
    if (isUndo) sessionPushCapped(ctx, stack, inverted);
    else {
      stack.splice(targetInsertIdx, 0, inverted);
      trimStackToMaxDepth(stack, state.maxDepth, state.provisionalEntries);
    }
    if (state.maxDepth > 0) historyBus.notify();
  };

  const finishEntry = (
    entry: HistoryEntry,
    outcome: ReplayOutcome,
    reactiveBuf: readonly Step[],
    liveInverseSteps?: readonly Step[]
  ): HistorySettlement | undefined => {
    if (!current()) return { status: 'applied' };
    if (entry.firstWriteBlockedReason !== undefined) {
      return isBlocked(entry.firstWriteBlockedReason);
    }
    if (outcome.status === 'applied') {
      commitOpposite(entry, reactiveBuf, liveInverseSteps);
      return report({ status: 'applied' });
    }
    if (outcome.status === 'skipped') {
      if (outcome.cascade !== false) return undefined;
      historyBus.notify();
      report(
        outcome.reason === undefined
          ? { status: 'skipped' }
          : { reason: outcome.reason, status: 'skipped' }
      );
      return { status: 'empty' };
    }
    restoreEntry(entry);
    historyBus.notify();
    if (outcome.status === 'blocked') {
      return isBlocked(outcome.reason ?? 'blocked');
    }
    const reason = sessionRefusalReason(ctx);
    return reason ? isBlocked(reason) : report({ status: 'failed' });
  };

  type Pending = {
    effects: Promise<ReplayOutcome>;
    entry: HistoryEntry;
    liveInverseSteps?: Step[];
    reactiveBuf: Step[];
  };

  const advance = (resuming: boolean): HistorySettlement | Pending => {
    while (cascadeFloor > 0) {
      if (resuming && !current()) return { status: 'applied' };
      const nextIdx = findNextEntryIndex(
        sourceStack,
        cascadeFloor,
        authorFilter
      );
      if (nextIdx < 0) break;
      const effRefusal = checkEffectRefusal(ctx, sourceStack[nextIdx], isUndo);
      if (effRefusal !== undefined) return isBlocked(effRefusal);
      cascadeFloor = nextIdx;
      const entry =
        nextIdx === sourceStack.length - 1
          ? sourceStack.pop()
          : sourceStack.splice(nextIdx, 1)[0];
      if (!entry) break;
      ctx.mergeBreak = true;
      const saved =
        authorFilter && nextIdx < sourceStack.length
          ? {
              selectionAfter: entry.selectionAfter,
              selectionBefore: entry.selectionBefore,
              steps: entry.steps,
            }
          : null;
      if (saved) {
        for (let i = nextIdx; i < sourceStack.length; i += 1) {
          const inv = invertSteps(sourceStack[i].steps);
          if (inv.length) rebaseStackTopDown([entry], inv, isUndo);
        }
      }
      if (!hasEntryContent(entry)) continue;
      if (!resuming) state.pendingDirection = direction;
      const reactiveBuf: Step[] = [];
      let liveInverseSteps: Step[] | undefined;
      if (entry.steps.length) {
        if (
          !resuming &&
          isUndo &&
          hasDivergedRootDelete(entry, () => host.getValue())
        ) {
          if (saved) Object.assign(entry, saved);
          restoreEntry(entry);
          state.pendingDirection = null;
          historyBus.notify();
          return isBlocked('root-content-diverged');
        }
        const above =
          saved && nextIdx < sourceStack.length
            ? sourceStack.splice(nextIdx)
            : null;
        const {
          blocked: reason,
          committedCommit,
          liveInverseSteps: capturedInverse,
          published,
        } = replayEntrySteps(entry, reactiveBuf);
        liveInverseSteps = capturedInverse;
        if (!published) {
          const active = current();
          if (active) {
            if (above) {
              if (reactiveBuf.length) {
                rebaseStackTopDown(above, reactiveBuf, isUndo);
              }
              sourceStack.push(...above);
            }
            if (saved) Object.assign(entry, saved);
            if (reactiveBuf.length) {
              rebaseStackTopDown([entry], reactiveBuf, isUndo);
            }
            if (hasEntryContent(entry)) restoreEntry(entry);
          }
          if (!resuming) clearDirection();
          if (!resuming || active) historyBus.notify();
          return reason ? isBlocked(reason) : report({ status: 'failed' });
        }
        if (above) {
          rebaseStackTopDown(
            above,
            reactiveBuf.length ? [...entry.steps, ...reactiveBuf] : entry.steps,
            isUndo
          );
          sourceStack.push(...above);
        }
        if (committedCommit !== null && !ctx.replayCommitted) {
          ctx.replayCommits.set(committedCommit, {
            direction,
            epoch: startEpoch,
          });
        }
      }
      const effects = runEntryEffects(ctx, entry, isUndo, startEpoch);
      if (isThenable(effects)) {
        return { effects, entry, liveInverseSteps, reactiveBuf };
      }
      const settled = finishEntry(
        entry,
        effects,
        reactiveBuf,
        liveInverseSteps
      );
      if (settled) {
        if (!resuming) clearDirection();
        return settled;
      }
    }
    if (!resuming) clearDirection();
    return { status: 'empty' };
  };

  const resume = async (pending: Pending): Promise<HistorySettlement> => {
    try {
      let next: Pending | HistorySettlement = pending;
      while ('effects' in next) {
        next =
          finishEntry(
            next.entry,
            await next.effects,
            next.reactiveBuf,
            next.liveInverseSteps
          ) ?? advance(true);
      }
      return next;
    } finally {
      clearDirection();
    }
  };
  const result = advance(false);
  if ('effects' in result) {
    historyBus.notify();
    return { settled: resume(result), status: 'pending' };
  }
  return result;
}
