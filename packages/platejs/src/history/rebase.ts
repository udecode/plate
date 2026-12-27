import {
  applyStep,
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  type Editor,
  type HistoryEffectRegistration,
  type HistoryRecordResult,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  isTextNode,
  mapPath,
  pathEquals,
  pathIsAncestor,
  provide,
  type Selection,
  type SessionHost,
  type Step,
  transformSpliceInterval,
} from '../core';
import {
  asObject,
  asString,
  isObj,
  isString,
  nonEmptyString,
} from '../core/plugin-utils';
import {
  isDenseArrayOf,
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
  isSafeStructuredValue,
  isValidSelectionValue,
  isValidStep,
} from '../core/step-validate';
import {
  pruneOrphanedInkEntries,
  restoreLinearRecorder,
  serializeLinearRecorder,
} from './linear-snapshot';
import { PlateHistoryPlugin } from './plate-linear';
import {
  type HistoryOptions,
  HistoryRuntimePort,
  linearRecorders,
} from './runtime';
import type { HistoryJSON, HistorySnapshot } from './snapshot-types';
import {
  allocEntryId,
  type CollabExtContext,
  type CollabExtInstance,
  createBaseHistoryCapability,
  dirName,
  dirOrigin,
  type EditorEffectHistoryReplayContext,
  type EditorEffectHistoryReplayResult,
  entryMeta,
  type ExtendedHistoryPort,
  getEffectKey,
  HISTORY_STATE_BY_PORT,
  type HistoryEntry,
  type HistoryReplayOutcomeEvent,
  type HistoryState,
  isHistoryRecord,
  isThenable,
  NOOP_EFFECT,
  ownProp,
  propKeys,
  type RecordedEffect,
  type ReplayOutcome,
  sameTarget,
  syncHistoryRecorders,
} from './sync-history';

export type {
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
  HistoryJSON,
  HistoryReplayOutcomeEvent,
  HistorySnapshot,
  HistoryState,
};

const nextSibPath = (p: readonly number[]): number[] => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

const isPrimitiveProp = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  typeof v === 'number' ||
  isString(v) ||
  typeof v === 'boolean';

const isPrimitiveArray = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every(isPrimitiveProp);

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

function extractAuthorFilter(
  options?: Readonly<Record<string, unknown>>
): ReadonlySet<string> | null {
  const authors = asObject(options?.filter)?.authors;
  if (!Array.isArray(authors) || !authors.length) return null;
  const set = new Set<string>(authors.filter(nonEmptyString));
  return set.size ? set : null;
}

function findNextEntryIndex(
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

function filterPropStep<
  T extends Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>,
>(local: T, remote: T): Step[] {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of propKeys(local)) {
    if (Object.hasOwn(remote.next, k) || Object.hasOwn(remote.prev, k)) {
      const lP = local.prev[k];
      const lN = ownProp(local.next, k);
      const rP = remote.prev[k];
      const rN = ownProp(remote.next, k);
      if (
        isPrimitiveArray(lP) &&
        isPrimitiveArray(lN) &&
        isPrimitiveArray(rP) &&
        isPrimitiveArray(rN) &&
        lP.length === lN.length &&
        lP.length === rP.length &&
        lP.length === rN.length
      ) {
        const nextP = [...lP];
        const nextN = [...lN];
        let diff = false;
        for (let i = 0; i < lP.length; i += 1) {
          if (!Object.is(rP[i], rN[i])) {
            nextP[i] = rN[i];
            nextN[i] = rN[i];
          } else if (!Object.is(lP[i], lN[i])) {
            diff = true;
          }
        }
        if (diff) {
          prev[k] = nextP;
          next[k] = nextN;
          hasChanges = true;
        }
      }
      continue;
    }
    prev[k] = local.prev[k];
    next[k] = ownProp(local.next, k);
    hasChanges = true;
  }
  return hasChanges ? [{ ...local, next, prev }] : [];
}

function rebaseSameLeafText(
  local: Extract<Step, { kind: 'spliceText' }>,
  remote: Extract<Step, { kind: 'spliceText' }>
): Step[] {
  const l0 = local.offset;
  const lRem = local.removed.length;
  const r0 = remote.offset;
  const rRem = remote.removed.length;
  if (l0 + lRem < r0 || (l0 + lRem === r0 && lRem > 0)) return [local];
  if (r0 + rRem <= l0) {
    const d = remote.insert.length - rRem;
    return [d ? { ...local, offset: l0 + d } : local];
  }
  const ops = transformSpliceInterval(
    l0,
    lRem,
    local.insert.length,
    r0,
    rRem,
    remote.insert.length,
    false
  );
  const out: Step[] = [];
  let cumDelta = 0;
  for (const op of ops) {
    const ins = op.insertCount > 0 ? local.insert : '';
    const rem = local.removed.slice(
      op.removedOffset,
      op.removedOffset + op.removeCount
    );
    if (ins.length > 0 || rem.length > 0) {
      out.push({
        ...local,
        insert: ins,
        offset: op.offset + cumDelta,
        removed: rem,
      });
      cumDelta += ins.length - rem.length;
    }
  }
  return out;
}

function rebaseRemovedChildren(
  local: Extract<Step, { kind: 'spliceChildren' }>,
  remote: Step
): typeof local | undefined {
  if (
    !local.removed.length ||
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    remote.root !== local.root ||
    !pathIsAncestor(local.path, remote.path)
  ) {
    return undefined;
  }
  const depth = local.path.length;
  const index = remote.path[depth] - local.index;
  if (
    remote.kind === 'joinNodes' &&
    remote.position === 0 &&
    remote.path.length === depth + 1 &&
    index > 0
  ) {
    const left = local.removed[index - 1];
    if (
      left &&
      isTextNode(left) &&
      left.text === '' &&
      Object.keys(left).length === 1
    ) {
      return {
        ...local,
        removed: local.removed.filter((_, i) => i !== index - 1),
      };
    }
  }
  if (index < 0 || index >= local.removed.length) return undefined;
  const { root: _root, ...relative } = remote;
  try {
    const updated = applyStep(
      { children: [cloneValue(local.removed[index])] },
      { ...relative, path: [0, ...remote.path.slice(depth + 1)] }
    ).children[0];
    if (updated) {
      return {
        ...local,
        removed: local.removed.map((n, i) => (i === index ? updated : n)),
      };
    }
  } catch {
    // Ignore failed speculative apply against removed subtree.
  }
  return undefined;
}

const shiftJoinPosition = (
  local: Extract<Step, { kind: 'joinNodes' }>,
  delta: number,
  path: readonly number[] = local.path
): Step[] => [
  { ...local, path, position: Math.max(0, local.position + delta) },
];

function mapHistoryStepOverRemote(local: Step, remote: Step): Step[] {
  const rk = remote.kind;
  const lk = local.kind;
  if (rk === 'recordOp') {
    return lk === 'recordOp' &&
      local.collection === remote.collection &&
      local.id === remote.id
      ? []
      : [local];
  }
  if (rk === 'setMeta') {
    return lk === 'setMeta' ? filterPropStep(local, remote) : [local];
  }
  if (rk === 'rootOp') {
    return lk === 'moveNode'
      ? local.fromRoot === remote.root || local.toRoot === remote.root
        ? []
        : [local]
      : ('root' in local ? local.root : undefined) === remote.root
        ? []
        : [local];
  }
  if (rk === 'spliceText' || rk === 'setProps' || rk === 'setLeafMarks') {
    if (lk === rk && sameTarget(local, remote)) {
      return lk === 'spliceText'
        ? rebaseSameLeafText(
            local,
            remote as Extract<Step, { kind: 'spliceText' }>
          )
        : filterPropStep(
            local,
            remote as Extract<Step, { kind: 'setLeafMarks' | 'setProps' }>
          );
    }
    if (
      lk === 'joinNodes' &&
      rk === 'spliceText' &&
      remote.root === local.root
    ) {
      const lastIdx = local.path.at(-1) ?? 0;
      if (
        lastIdx > 0 &&
        pathEquals(remote.path, [...local.path.slice(0, -1), lastIdx - 1])
      ) {
        return shiftJoinPosition(
          local,
          remote.insert.length - remote.removed.length
        );
      }
    }
    return [local];
  }
  if (
    lk === 'spliceChildren' &&
    rk === 'spliceChildren' &&
    sameTarget(local, remote)
  ) {
    return transformSpliceInterval(
      local.index,
      local.removed.length,
      local.insert.length,
      remote.index,
      remote.removed.length,
      remote.insert.length,
      false
    ).map(({ offset, insertCount, removedOffset, removeCount }) => ({
      ...local,
      index: offset,
      insert: insertCount ? local.insert : [],
      removed: local.removed.slice(removedOffset, removedOffset + removeCount),
    }));
  }
  if (lk === 'moveNode') {
    const nf = mapPath(local.from, remote, local.fromRoot);
    const nt = mapPath(local.to, remote, local.toRoot);
    return !nf || !nt || (local.fromRoot === local.toRoot && pathEquals(nf, nt))
      ? []
      : [{ ...local, from: nf, to: nt }];
  }
  if (!('path' in local)) return [local];
  const mapped = mapPath(local.path, remote, local.root);
  if (!mapped) return [];
  if (
    lk === 'spliceText' &&
    (rk === 'splitNode' || rk === 'joinNodes') &&
    sameTarget(local, remote)
  ) {
    if (rk === 'splitNode') {
      const sPos = remote.position;
      const start = local.offset;
      const rightPath = nextSibPath(local.path);
      if (start + local.removed.length <= sPos) return [local];
      if (start >= sPos) {
        return [{ ...local, offset: start - sPos, path: rightPath }];
      }
      const leftLen = sPos - start;
      return [
        { ...local, removed: local.removed.slice(0, leftLen) },
        {
          ...local,
          insert: '',
          offset: 0,
          path: rightPath,
          removed: local.removed.slice(leftLen),
        },
      ];
    }
    return [{ ...local, offset: local.offset + remote.position, path: mapped }];
  }
  if (lk === 'splitNode' && rk === 'splitNode' && sameTarget(local, remote)) {
    return local.position === remote.position
      ? []
      : local.position > remote.position
        ? [
            {
              ...local,
              path: nextSibPath(local.path),
              position: local.position - remote.position,
            },
          ]
        : [local];
  }
  if (lk === 'joinNodes' && rk === 'joinNodes' && sameTarget(local, remote)) {
    return [];
  }
  if (
    lk === 'joinNodes' &&
    rk === 'spliceChildren' &&
    remote.root === local.root
  ) {
    const lastIdx = local.path.at(-1) ?? 0;
    if (lastIdx > 0) {
      const parentPath = local.path.slice(0, -1);
      if (
        pathEquals(remote.path, parentPath) &&
        ((remote.index <= lastIdx - 1 &&
          remote.index + remote.removed.length > lastIdx - 1) ||
          (remote.index === lastIdx && remote.insert.length > 0))
      ) {
        return [];
      }
      if (pathEquals(remote.path, [...parentPath, lastIdx - 1])) {
        return shiftJoinPosition(
          local,
          remote.insert.length - remote.removed.length,
          mapped
        );
      }
    }
  }
  return pathEquals(mapped, local.path)
    ? [local]
    : [{ ...local, path: mapped }];
}

const isPathInvariantRemote = (s: Step): boolean =>
  s.kind === 'spliceText' ||
  s.kind === 'setProps' ||
  s.kind === 'setLeafMarks' ||
  s.kind === 'setMeta' ||
  s.kind === 'recordOp' ||
  s.kind === 'setSelection';

function canAffectEntryStep(local: Step, remote: Step): boolean {
  const rk = remote.kind;
  const lk = local.kind;
  if (rk === 'setSelection') return false;
  if (rk === 'recordOp') {
    return (
      lk === 'recordOp' &&
      local.collection === remote.collection &&
      local.id === remote.id
    );
  }
  if (rk === 'setMeta') return lk === 'setMeta';
  if (rk === 'spliceText' || rk === 'setProps' || rk === 'setLeafMarks') {
    if (lk === rk) return sameTarget(local, remote);
    if (lk === 'spliceChildren') {
      return (
        local.removed.length > 0 &&
        local.root === remote.root &&
        pathIsAncestor(local.path, remote.path)
      );
    }
    if (lk === 'joinNodes' && rk === 'spliceText') {
      return local.root === remote.root;
    }
    return false;
  }
  if (rk === 'spliceChildren') {
    if (lk === 'setMeta' || lk === 'recordOp') return false;
    if (lk === 'moveNode') {
      return local.fromRoot === remote.root || local.toRoot === remote.root;
    }
    if (!('path' in local)) return true;
    if (local.root !== remote.root) return false;
    if (lk === 'spliceChildren') {
      if (pathEquals(local.path, remote.path)) {
        return local.index + local.removed.length >= remote.index;
      }
      if (pathIsAncestor(local.path, remote.path)) {
        return local.removed.length > 0;
      }
    }
    const rDepth = remote.path.length;
    if (local.path.length <= rDepth) return false;
    for (let i = 0; i < rDepth; i += 1) {
      if (local.path[i] !== remote.path[i]) return false;
    }
    return local.path[rDepth] >= remote.index;
  }
  return true;
}

function rebaseHistoryStepsOverRemote(
  entrySteps: Step[],
  remoteSteps: readonly Step[]
): Step[] {
  if (entrySteps.length === 0) return entrySteps;
  let anyAffected = false;
  for (const remote of remoteSteps) {
    if (remote.kind === 'setSelection') continue;
    for (const local of entrySteps) {
      if (canAffectEntryStep(local, remote)) {
        anyAffected = true;
        break;
      }
    }
    if (anyAffected) break;
  }
  if (!anyAffected) return entrySteps;

  let out = entrySteps;
  for (const remote of remoteSteps) {
    if (remote.kind === 'setSelection') continue;
    const next: Step[] = [];
    let absorbed = false;
    for (const local of out) {
      if (absorbed) {
        next.push(local);
      } else if (
        local.kind === 'spliceChildren' &&
        !(remote.kind === 'spliceChildren' && sameTarget(local, remote))
      ) {
        const path = isPathInvariantRemote(remote)
          ? local.path
          : mapPath(local.path, remote, local.root);
        if (!path) continue;
        const updated = rebaseRemovedChildren(local, remote);
        absorbed = updated !== undefined;
        if (!updated || updated.insert.length || updated.removed.length) {
          next.push(
            updated || !pathEquals(path, local.path)
              ? { ...(updated ?? local), path }
              : local
          );
        }
      } else {
        next.push(...mapHistoryStepOverRemote(local, remote));
      }
    }
    out = next;
    if (!out.length) break;
  }
  return out;
}

function createCollabExtension(ctx: CollabExtContext): CollabExtInstance {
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
    canApplySteps: (entry, allSteps) => {
      const hostEd = ctx.getEditor();
      if (!entry.effects.some((e) => e.registered) || !hostEd) return true;
      return hostEd.can((tx) => {
        for (const step of allSteps) tx.pushStep(step);
      });
    },
    checkDeferredOnCommit: (commit) => {
      const deferredRec = deferredReplayCommits.get(commit);
      if (!deferredRec) return false;
      deferredReplayCommits.delete(commit);
      if (deferredRec.epoch === ctx.getReplayEpoch() && !ctx.isDestroyed()) {
        armDeferred(deferredRec.direction, deferredRec.epoch);
      }
      return true;
    },
    checkEffectRefusal: (entry, isUndo) => {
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
    emptyJSON: () => makeHistoryJSON(),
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
          pruneOrphanedInkEntries(stack, baseCopies, (e) => e.steps);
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
    extractAuthorFilter,
    findNextIndex: findNextEntryIndex,
    hasDeferredReactive: () => deferredReactiveDirection !== null,
    isBusy: (isUndo) =>
      deferredReactiveDirection !== null ||
      (!isUndo && provisionalEntries.size > 0),
    onDeferredCommit: (commit, direction, epoch) => {
      deferredReplayCommits.set(commit, { direction, epoch });
    },
    onDeferredReactive: (dir) => {
      if (!ctx.isDestroyed()) armDeferred(dir, ctx.getReplayEpoch());
    },
    onDestroy: () => {
      clearDeferred();
      effectHandlers.clear();
      replayHandlers.clear();
      flushHandlers.clear();
      registeredEffectDefs.clear();
    },
    prepareCommit: (draft) => {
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
    takeDeferredReactiveDir: (steps) => {
      const dir = deferredReactiveStepArrays.get(steps);
      if (dir !== undefined) deferredReactiveStepArrays.delete(steps);
      return dir;
    },
  };
}

/** Creates the undo/redo history capability slot for an editor session. */
export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  return createBaseHistoryCapability(options, {
    createCollabExt: createCollabExtension,
    rebaseSteps: rebaseHistoryStepsOverRemote,
  });
}

function getEditorHistoryPort(
  editor: unknown
): ExtendedHistoryPort | undefined {
  return isObj(editor)
    ? (
        editor as {
          readonly getPort?: (
            token: typeof HistoryReplayPort
          ) => ExtendedHistoryPort | undefined;
        }
      ).getPort?.(HistoryReplayPort)
    : undefined;
}

export function registerCollabHistory(host: SessionHost): void {
  const existing = host.getPort(HistoryRuntimePort);
  if (existing?.create === createHistoryCapability) return;
  host.registerPort(HistoryRuntimePort, { create: createHistoryCapability });
  const api = host.getPort(HistoryReplayPort);
  const oldSync = api && syncHistoryRecorders.get(api);
  if (oldSync) {
    const next = createBaseHistoryCapability(oldSync.options, {
      createCollabExt: createCollabExtension,
      rebaseSteps: rebaseHistoryStepsOverRemote,
      sync: oldSync,
    }).createSessionState(oldSync.host);
    Object.assign(oldSync.instance, next);
    syncHistoryRecorders.delete(oldSync.instance.api);
    return;
  }
  const oldLinear = api && linearRecorders.get(api);
  if (!oldLinear) return;
  const next = createBaseHistoryCapability(oldLinear.options, {
    createCollabExt: createCollabExtension,
    linear: oldLinear,
    rebaseSteps: rebaseHistoryStepsOverRemote,
  }).createSessionState(oldLinear.host);
  Object.assign(oldLinear.instance, next);
  linearRecorders.delete(oldLinear.instance.api);
}

/** Rebase local history across concurrent edits and replay persisted effects. */
export const CollabHistoryPlugin =
  /*#__PURE__*/
  definePlugin<HistoryOptions>({
    build: ({ options }) => {
      const historyPatch = Object.fromEntries(
        (['initialState', 'maxDepth', 'mergeWindowMs'] as const)
          .filter((k) => options[k] !== undefined)
          .map((k) => [k, options[k]])
      ) as HistoryOptions;
      return [
        ...(Object.keys(historyPatch).length
          ? [PlateHistoryPlugin.configure(historyPatch)]
          : []),
        provide(capabilityFacet, {
          createSessionState: (host: SessionHost) => {
            registerCollabHistory(host);
            return { state: null };
          },
          hookMask: 0,
          id: HistoryRuntimePort.id,
        }),
      ];
    },
    key: 'collabHistory',
    options: { maxDepth: undefined, mergeWindowMs: undefined },
    requires: [PlateHistoryPlugin],
  });

/** Runtime history interface extending the replay port with stack inspection and listeners. */
export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly subscribeReplayOutcome?: (
    listener: (event: HistoryReplayOutcomeEvent) => void
  ) => () => void;
  readonly undos?: readonly HistoryEntry[];
};

const snapshotSteps = (e: {
  readonly rebased?: boolean;
  readonly selectionAfter?: Selection | null;
  readonly selectionBefore?: Selection | null;
  readonly steps: Step[];
}) => ({
  ...(e.rebased !== undefined ? { rebased: e.rebased } : {}),
  selectionAfter: cloneValue(e.selectionAfter ?? null),
  selectionBefore: cloneValue(e.selectionBefore ?? null),
  steps: cloneValue(e.steps),
});

const serializeHistoryStack = (stack: readonly HistoryEntry[]): unknown[] =>
  stack.map((e) => ({
    effects: e.effects.map((eff) => {
      const key = getEffectKey(eff.type);
      const t = isString(eff.type)
        ? eff.type
        : key !== undefined
          ? { key }
          : undefined;
      return {
        label: eff.label,
        ...(t !== undefined ? { type: t } : {}),
        ...(eff.value !== undefined ? { value: cloneValue(eff.value) } : {}),
      };
    }),
    ...entryMeta(e),
    ...snapshotSteps(e),
  }));

const makeHistoryJSON = (st?: HistoryState): HistoryJSON => ({
  redos: serializeHistoryStack(st?.redoStack ?? []),
  schema: {},
  undos: serializeHistoryStack(st?.undoStack ?? []),
  version: 9,
});

function normalizeDense<T>(
  raw: unknown,
  fn: (item: unknown) => T | null
): T[] | null {
  const out: T[] = [];
  return isDenseArrayOf(raw, (item) => {
    const n = fn(item);
    if (!n) return false;
    out.push(n);
    return true;
  })
    ? out
    : null;
}

function normalizeSerializedEffect(raw: unknown): RecordedEffect | null {
  if (
    !isHistoryRecord(raw) ||
    !isSafeNonEmptyKey(raw.label) ||
    (raw.undo !== undefined && raw.undo !== NOOP_EFFECT) ||
    (raw.redo !== undefined && raw.redo !== NOOP_EFFECT)
  ) {
    return null;
  }
  let type: string | { readonly key: string } | undefined;
  const { type: rawType } = raw;
  if (rawType !== undefined) {
    if (isSafeNonEmptyKey(rawType)) type = rawType;
    else if (
      isPlainRecord(rawType) &&
      isSafeStructuredValue(rawType) &&
      isSafeNonEmptyKey(rawType.key)
    ) {
      type = { key: rawType.key };
    } else return null;
  }
  if (raw.value !== undefined && !isSafeStructuredValue(raw.value)) return null;
  return {
    label: raw.label,
    redo: NOOP_EFFECT,
    ...(type !== undefined ? { type } : {}),
    undo: NOOP_EFFECT,
    ...(raw.value !== undefined ? { value: cloneValue(raw.value) } : {}),
  };
}

function normalizeHistoryEntry(raw: unknown): HistoryEntry | null {
  if (
    !isHistoryRecord(raw) ||
    !isDenseArrayOf(raw.steps, isValidStep) ||
    (raw.timestamp !== undefined &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))) ||
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter) ||
    (raw.origin !== undefined && !isString(raw.origin)) ||
    (raw.userId !== undefined && !isString(raw.userId)) ||
    (raw.rebased !== undefined && typeof raw.rebased !== 'boolean')
  ) {
    return null;
  }
  const effects =
    raw.effects === undefined
      ? []
      : normalizeDense(raw.effects, normalizeSerializedEffect);
  if (!effects) return null;
  return {
    effects,
    id: allocEntryId(),
    ...entryMeta({
      origin: raw.origin,
      timestamp: raw.timestamp ?? 0,
      userId: raw.userId,
    }),
    ...snapshotSteps({
      rebased: raw.rebased,
      selectionAfter: raw.selectionAfter,
      selectionBefore: raw.selectionBefore,
      steps: raw.steps as Step[],
    }),
  };
}

const historyErrors = {
  entry: 'encountered malformed history entry',
  payload: 'requires a history JSON object',
  revision: 'requires a non-negative integer revision',
  schema: 'requires a plain schema object',
  stacks: 'requires "undos" and "redos" arrays',
  version: 'requires version 9',
};

function parseHistoryPayload(raw: unknown, limit?: number) {
  if (!isHistoryRecord(raw)) return 'payload' as const;
  if (raw.version !== 9 && (limit === undefined || raw.version !== undefined)) {
    return 'version' as const;
  }
  if (
    raw.schema !== undefined &&
    (!isPlainRecord(raw.schema) || !isSafeStructuredValue(raw.schema))
  ) {
    return 'schema' as const;
  }
  if (!Array.isArray(raw.undos) || !Array.isArray(raw.redos)) {
    return 'stacks' as const;
  }
  if (raw.revision !== undefined && !isNonNegativeSafeInt(raw.revision)) {
    return 'revision' as const;
  }
  const parseStack = (items: readonly unknown[]) =>
    normalizeDense(
      limit === undefined ? items : limit <= 0 ? [] : items.slice(-limit),
      normalizeHistoryEntry
    );
  const undos = parseStack(raw.undos);
  const redos = parseStack(raw.redos);
  return !undos || !redos
    ? ('entry' as const)
    : {
        redos,
        revision: raw.revision ?? 0,
        schema: cloneValue(raw.schema ?? {}),
        undos,
      };
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  const parsed = parseHistoryPayload(snapshot, Math.max(0, st.maxDepth));
  if (isString(parsed)) return false;
  st.undoStack.length = 0;
  st.redoStack.length = 0;
  st.pendingEffects.length = 0;
  st.undoStack.push(...parsed.undos);
  st.redoStack.push(...parsed.redos);
  return true;
}

/** Helper namespace for serializing and restoring editor history snapshots. */
export const History =
  /*#__PURE__*/
  Object.freeze({
    fromJSON(
      _editor: unknown,
      json: unknown,
      _options?: Readonly<Record<string, unknown>>
    ): HistorySnapshot {
      const parsed = parseHistoryPayload(json);
      if (isString(parsed)) {
        throw new TypeError(`History.fromJSON ${historyErrors[parsed]}`);
      }
      return parsed;
    },
    isHistory(value: unknown): value is HistorySnapshot {
      return (
        isPlainRecord(value) &&
        Array.isArray(value.undos) &&
        Array.isArray(value.redos)
      );
    },
    restore(editor: unknown, snapshot: HistorySnapshot): boolean {
      const port = getEditorHistoryPort(editor);
      if (
        port &&
        syncHistoryRecorders.has(port) &&
        isString(parseHistoryPayload(snapshot))
      ) {
        return false;
      }
      if (port?.restore) return port.restore(snapshot);
      const linear = port ? linearRecorders.get(port) : undefined;
      if (linear) return restoreLinearRecorder(linear, snapshot);
      const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
      return Boolean(st && restoreHistoryIntoState(st, snapshot));
    },
    toJSON(editor: unknown): HistoryJSON {
      const port = getEditorHistoryPort(editor);
      if (port?.toJSON) return port.toJSON() as HistoryJSON;
      const linear = port ? linearRecorders.get(port) : undefined;
      if (linear) return serializeLinearRecorder(linear);
      return makeHistoryJSON(
        port ? HISTORY_STATE_BY_PORT.get(port) : undefined
      );
    },
  });

/** Install history with effect handlers, snapshot restore and rebasing. */
export function history(options?: HistoryOptions) {
  return options ? CollabHistoryPlugin.configure(options) : CollabHistoryPlugin;
}
