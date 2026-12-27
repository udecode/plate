import type { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { Editor } from '../core/editor-types';
import {
  asObject,
  asString,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import type { SessionHost } from '../core/ports';
import { isPlainRecord } from '../core/step-validate';
import type {
  Commit,
  HistoryEffectRegistration,
  HistoryRecordResult,
  HistoryResult,
  Step,
} from '../core/types';
import {
  makeHistoryJSON,
  pruneOrphanedInkEntries,
  restoreHistoryIntoState,
} from './snapshot';
import {
  allocEntryId,
  dirName,
  dirOrigin,
  type ExtendedHistoryPort,
  getEffectKey,
  type HistoryEntry,
  type HistoryJSON,
  type HistoryState,
  isThenable,
  NOOP_EFFECT,
  type RecordedEffect,
  type ReplayOutcome,
} from './types';

export interface EffectsRuntimeContext {
  readonly canMutate: () => boolean;
  readonly clearHistory: () => void;
  readonly discardRedos: () => void;
  readonly executeDirection: (
    isUndo: boolean,
    opts?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
  readonly getEditor: () => Editor | undefined;
  readonly getInternals: () =>
    | ReturnType<typeof EDITOR_INTERNALS.get>
    | undefined;
  readonly getReplayEpoch: () => number;
  readonly host: SessionHost;
  readonly isDestroyed: () => boolean;
  readonly isInReplay: () => boolean;
  readonly isReplayCommitInFlight: () => boolean;
  readonly notifyHistory: () => void;
  readonly pushCapped: (stack: HistoryEntry[], entry: HistoryEntry) => void;
  readonly refusalReason: () => string | undefined;
  readonly setMergeBreak: (v: boolean) => void;
  readonly setPendingDirection: (next: 'redo' | 'undo' | null) => void;
  readonly state: HistoryState;
}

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

export function extractAuthorFilter(
  options?: Readonly<Record<string, unknown>>
): ReadonlySet<string> | null {
  const authors = asObject(options?.filter)?.authors;
  if (!Array.isArray(authors) || !authors.length) return null;
  const set = new Set<string>(authors.filter(nonEmptyString));
  return set.size ? set : null;
}

export function findNextEntryIndex(
  stack: readonly HistoryEntry[],
  floor: number,
  authorFilter: ReadonlySet<string> | null
): number {
  if (floor <= 0) return -1;
  if (authorFilter === null) return floor - 1;
  for (let i = Math.min(floor, stack.length) - 1; i >= 0; i -= 1) {
    const uid = stack[i]?.userId;
    if (uid !== undefined && authorFilter.has(uid)) return i;
  }
  return -1;
}

export function createEffectsRuntime(ctx: EffectsRuntimeContext) {
  const { host, state } = ctx;
  const {
    effectHandlers,
    flushHandlers,
    pendingEffects,
    provisionalEntries,
    redoStack,
    replayHandlers,
    undoStack,
  } = state;
  const registeredEffectDefs = new Map<
    string,
    { readonly invert?: (v: unknown) => unknown }
  >();
  const deferredReplayCommits = new WeakMap<
    Commit,
    { readonly direction: 'redo' | 'undo'; readonly epoch: number }
  >();
  const deferredReactiveStepArrays = new WeakMap<
    readonly Step[],
    'redo' | 'undo'
  >();
  let deferredReactiveDirection: 'redo' | 'undo' | null = null;
  let deferredReactiveEpoch = -1;
  let deferredTailUnsub: (() => void) | null = null;

  const clearDeferred = (): void => {
    deferredReactiveDirection = null;
    deferredReactiveEpoch = -1;
    const unsub = deferredTailUnsub;
    deferredTailUnsub = null;
    unsub?.();
  };

  const armDeferred = (direction: 'redo' | 'undo', epoch: number): void => {
    const editor = ctx.getEditor();
    if (!editor) return;
    clearDeferred();
    deferredReactiveDirection = direction;
    deferredReactiveEpoch = epoch;
    ctx.setPendingDirection(direction);
    let active = true;
    deferredTailUnsub = editor.subscribe(() => {
      if (!active) return;
      active = false;
      clearDeferred();
      if (!ctx.isInReplay()) ctx.setPendingDirection(null);
    });
  };

  const lookupByKey = <V>(map: Map<unknown, V>, effect: unknown) => {
    const key = getEffectKey(effect);
    return map.get(effect) ?? (key !== undefined ? map.get(key) : undefined);
  };

  const resolveReplayHandler = (effect: unknown) => {
    const fn =
      lookupByKey(replayHandlers, effect) ??
      lookupByKey(effectHandlers, effect)?.replay;
    return typeof fn === 'function' ? fn : undefined;
  };

  const replayValue = (
    eff: RecordedEffect,
    isUndo: boolean,
    value: unknown
  ) => {
    const regInv = registeredEffectDefs.get(
      getEffectKey(eff.type) ?? eff.label
    )?.invert;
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
    eff: RecordedEffect,
    isUndo: boolean,
    appliedOut: Array<{ readonly type: unknown; readonly value: unknown }>
  ): ReplayOutcome | Promise<ReplayOutcome> => {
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
    const replayFn =
      (eff.type !== undefined ? resolveReplayHandler(eff.type) : undefined) ??
      resolveReplayHandler(eff.label);
    if (!replayFn) {
      return eff.registered ? { status: 'skipped' } : { status: 'applied' };
    }
    const payload = replayValue(eff, isUndo, eff.value);
    const finish = (raw: unknown) => {
      const outcome = normalizeReplayOutcome(raw);
      if (outcome.status === 'applied') {
        if (outcome.value !== undefined) {
          eff.value = replayValue(eff, isUndo, outcome.value);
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
        editor: ctx.getEditor() ?? host,
        firstWrite: eff.firstWrite ?? null,
      });
      return isThenable(raw) ? raw.then(finish, failed) : finish(raw);
    } catch (error) {
      return failed(error);
    }
  };

  const runEffects = (
    entry: HistoryEntry,
    isUndo: boolean,
    expectedEpoch: number
  ): ReplayOutcome | Promise<ReplayOutcome> => {
    if (!entry.effects.length) return { status: 'applied' };
    let effects = isUndo ? entry.effects.slice().reverse() : entry.effects;
    const applied: Array<{ type: unknown; value: unknown }> = [];
    let index = 0;
    const advance = (): ReplayOutcome | Promise<ReplayOutcome> => {
      while (index < effects.length) {
        if (ctx.isDestroyed() || ctx.getReplayEpoch() !== expectedEpoch) {
          return { status: 'applied' };
        }
        const eff = effects[index];
        index += 1;
        const res = invokeSingleEffect(eff, isUndo, applied);
        if (isThenable(res) || res.status !== 'applied') return res;
      }
      if (
        !ctx.isDestroyed() &&
        ctx.getReplayEpoch() === expectedEpoch &&
        applied.length
      ) {
        host.emitEffectCommit?.({
          effects: applied,
          meta: { origin: dirOrigin(isUndo), save: false },
          tags: ['historic'],
        });
      }
      return { status: 'applied' };
    };
    const first = advance();
    if (!isThenable(first)) return first;
    effects = effects.slice(index);
    index = 0;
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

  const nextIndex = (
    stack: HistoryEntry[],
    opts?: Readonly<Record<string, unknown>>
  ) => findNextEntryIndex(stack, stack.length, extractAuthorFilter(opts));

  return {
    beforeExecute: () => {
      for (const reg of [...flushHandlers]) {
        try {
          reg.flush();
        } catch (error) {
          host.reportError?.(error);
        }
      }
    },
    canApplySteps: (entry: HistoryEntry, allSteps: Step[]) => {
      const hostEd = ctx.getEditor();
      if (!entry.effects.some((e) => e.registered) || !hostEd) return true;
      return hostEd.can((tx) => {
        for (const step of allSteps) tx.pushStep(step);
      });
    },
    checkDeferredOnCommit: (commit: Commit) => {
      const deferredRec = deferredReplayCommits.get(commit);
      if (!deferredRec) return false;
      deferredReplayCommits.delete(commit);
      if (deferredRec.epoch === ctx.getReplayEpoch() && !ctx.isDestroyed()) {
        armDeferred(deferredRec.direction, deferredRec.epoch);
      }
      return true;
    },
    checkEffectRefusal: (entry: HistoryEntry, isUndo: boolean) => {
      if (entry.steps.length || !entry.effects.some((e) => e.registered)) {
        return undefined;
      }
      const admitted = ctx.getInternals()?.admitStandaloneChange?.({
        effects: entry.effects.map(({ type, value }) => ({ type, value })),
        origin: dirOrigin(isUndo),
        save: false,
        tags: ['historic'],
      });
      return admitted === false
        ? (ctx.refusalReason() ?? 'blocked')
        : undefined;
    },
    clearDeferred,
    extendApi: (): Partial<ExtendedHistoryPort> => ({
      allowsReplay: (editor, direction, replayOptions) => {
        const stack = direction === 'undo' ? undoStack : redoStack;
        return (
          stack[nextIndex(stack, replayOptions)]?.visible?.(editor) ?? true
        );
      },
      record: (effect, value, recordOpts): HistoryRecordResult => {
        if (host.isInTransaction?.()) {
          throw new Error(
            'Cannot call history.record() inside an active transaction'
          );
        }
        if (ctx.isInReplay() || !ctx.canMutate()) return { status: 'skipped' };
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
          const editor = ctx.getEditor();
          if (!editor) return { status: 'skipped' };
          pendingEffects.push(recorded);
          try {
            const commit = editor.tx((tx) => update(tx), { merge: false });
            if (!commit) {
              const reason = ctx.refusalReason();
              return reason
                ? { reason, status: 'blocked' }
                : { status: 'skipped' };
            }
            return {
              status:
                state.maxDepth > 0 &&
                undoStack.at(-1)?.effects.includes(recorded)
                  ? 'recorded'
                  : 'skipped',
            };
          } finally {
            const idx = pendingEffects.indexOf(recorded);
            if (idx !== -1) pendingEffects.splice(idx, 1);
          }
        }
        if (state.maxDepth === 0) {
          ctx.discardRedos();
          ctx.notifyHistory();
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
        ctx.pushCapped(undoStack, entry);
        ctx.setMergeBreak(true);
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
            ctx.notifyHistory();
          };
          void firstWrite.then(
            (resolved) => {
              const outcome = normalizeReplayOutcome(resolved);
              settle(outcome.status === 'blocked', outcome.reason);
            },
            (error: unknown) =>
              settle(
                true,
                error instanceof Error ? error.message : String(error)
              )
          );
        } else {
          ctx.discardRedos();
        }
        ctx.notifyHistory();
        return { status: 'recorded' };
      },
      register: <T = any>(
        effect: unknown,
        regOptions: HistoryEffectRegistration<T>
      ): (() => void) => {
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
            registeredEffectDefs.set(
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
                registeredEffectDefs.delete(effectKey);
              }
            }
          }
        };
      },
      restore: (snapshot: unknown): boolean => {
        if (!ctx.canMutate() || !restoreHistoryIntoState(state, snapshot)) {
          return false;
        }
        const baseCopies = Object.keys(
          host.getValue().records?.['ink-copies'] ?? {}
        );
        for (const stack of [undoStack, redoStack]) {
          pruneOrphanedInkEntries(stack, baseCopies);
        }
        clearDeferred();
        provisionalEntries.clear();
        state.onRestore?.(host);
        return true;
      },
      revert: (target) =>
        !isPlainRecord(target) ||
        target.kind !== 'author' ||
        !nonEmptyString(target.author)
          ? { status: 'empty' }
          : ctx.executeDirection(true, {
              filter: { authors: [target.author] },
            }),
      toJSON: (): HistoryJSON => makeHistoryJSON(state),
    }),
    hasDeferredReactive: () => deferredReactiveDirection !== null,
    isBusy: (isUndo: boolean) =>
      deferredReactiveDirection !== null ||
      (!isUndo && provisionalEntries.size > 0),
    onDeferredCommit: (
      commit: Commit,
      direction: 'redo' | 'undo',
      epoch: number
    ) => {
      deferredReplayCommits.set(commit, { direction, epoch });
    },
    onDeferredReactive: (dir: 'redo' | 'undo') => {
      if (!ctx.isDestroyed()) armDeferred(dir, ctx.getReplayEpoch());
    },
    onDestroy: () => {
      clearDeferred();
      effectHandlers.clear();
      replayHandlers.clear();
      flushHandlers.clear();
      registeredEffectDefs.clear();
    },
    prepareCommit: (draft: { readonly steps: readonly Step[] }) => {
      if (
        !ctx.isReplayCommitInFlight() &&
        deferredReactiveDirection !== null &&
        deferredReactiveEpoch === ctx.getReplayEpoch() &&
        !ctx.isDestroyed()
      ) {
        deferredReactiveStepArrays.set(draft.steps, deferredReactiveDirection);
      }
    },
    runEffects,
    takeDeferredReactiveDir: (steps: readonly Step[]) => {
      const dir = deferredReactiveStepArrays.get(steps);
      if (dir !== undefined) deferredReactiveStepArrays.delete(steps);
      return dir;
    },
  };
}
