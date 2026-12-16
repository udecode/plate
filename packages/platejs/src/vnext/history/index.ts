import {
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  type Editor,
  type HistoryEffectRegistration,
  type HistoryEntryView,
  type HistoryReadSnapshot,
  type HistoryReplayExtensions,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  invertSteps,
  isSafeObjectKey,
  mapPath,
  mapSelection,
  pathEquals,
  pathIsAncestor,
  type Selection,
  type Step,
  transformSpliceInterval,
  transformTextSplice,
} from '../core';
import {
  isDenseArrayOf,
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
  isSafeStructuredValue,
  isValidSelectionValue,
  isValidStep,
} from '../core/step-validate';
import { isTrustedRemoteActive } from '../core/trusted-remote';

export interface HistoryOptions {
  readonly enabled?: boolean;
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
}

interface RecordedEffect {
  readonly label: string;
  readonly redo: () => void;
  readonly trusted?: boolean;
  readonly type?: unknown;
  readonly undo: () => void;
  readonly value?: unknown;
}

interface HistoryEntry {
  readonly effects: RecordedEffect[];
  readonly origin?: string;
  rebased?: boolean;
  selectionAfter: Selection | null;
  selectionBefore: Selection | null;
  /** Steps to apply directly when this entry is replayed (already inverted on undoStack). */
  steps: Step[];
  timestamp: number;
  readonly userId?: string;
}

export interface HistoryState {
  readonly effectHandlers: Map<unknown, HistoryEffectRegistration>;
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
  pendingDirection: 'redo' | 'undo' | null;
  pendingEffects: RecordedEffect[];
  readonly redoStack: HistoryEntry[];
  readonly undoStack: HistoryEntry[];
}

export const HISTORY_CAPABILITY_ID = Symbol.for('platejs.vnext.history');

const HISTORY_STATE_BY_PORT = new WeakMap<HistoryReplayPortApi, HistoryState>();
const SUBSCRIBE_BY_PORT = new WeakMap<
  HistoryReplayPortApi,
  (listener: (commit: Commit) => void) => () => void
>();
const NOOP_EFFECT = () => {};

export interface HistoryJSON {
  readonly redos: readonly unknown[];
  readonly schema: Readonly<Record<string, unknown>>;
  readonly undos: readonly unknown[];
  readonly version: 9;
}

export interface HistorySnapshot {
  readonly redos: readonly unknown[];
  readonly revision: number;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly undos: readonly unknown[];
}

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

const hasSafeKeys = (rec: Record<string, unknown>): boolean =>
  Object.keys(rec).every(isSafeObjectKey);

const hasEntryContent = (entry: HistoryEntry): boolean =>
  entry.steps.length > 0 || entry.effects.length > 0;

const sameTarget = (
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
): boolean => a.root === b.root && pathEquals(a.path, b.path);

const nextSibPath = (p: readonly number[]): number[] => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

function getEffectKey(effect: unknown): string | undefined {
  if (typeof effect === 'string') return effect;
  if (
    effect &&
    typeof effect === 'object' &&
    typeof (effect as { key?: unknown }).key === 'string'
  ) {
    return (effect as { key: string }).key;
  }
  return undefined;
}

function pushBoundedEntry(
  stack: HistoryEntry[],
  entry: HistoryEntry,
  maxDepth: number
): void {
  if (maxDepth <= 0) return;
  stack.push(entry);
  while (stack.length > maxDepth) stack.shift();
}

function filterPropStep<
  T extends Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>,
>(local: T, remote: T): Step[] {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of new Set([
    ...Object.keys(local.prev),
    ...Object.keys(local.next),
  ])) {
    if (Object.hasOwn(remote.next, k) || Object.hasOwn(remote.prev, k)) {
      continue;
    }
    prev[k] = local.prev[k];
    next[k] = Object.hasOwn(local.next, k) ? local.next[k] : undefined;
    hasChanges = true;
  }
  return hasChanges ? [{ ...local, next, prev }] : [];
}

function updateRemovedChildForRemote(
  local: Extract<Step, { kind: 'spliceChildren' }>,
  remote: Step
): Extract<Step, { kind: 'spliceChildren' }> {
  if (
    local.removed.length === 0 ||
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    ('root' in remote ? remote.root : undefined) !== local.root ||
    remote.path.length <= local.path.length ||
    (local.path.length > 0 && !pathIsAncestor(local.path, remote.path))
  ) {
    return local;
  }
  const childIdx = remote.path[local.path.length];
  if (
    childIdx < local.index ||
    childIdx >= local.index + local.removed.length
  ) {
    return local;
  }
  const localIdx = childIdx - local.index;
  const relCopy: Record<string, unknown> = {
    ...(remote as Record<string, unknown>),
    path: [0, ...remote.path.slice(local.path.length + 1)],
  };
  delete relCopy.root;
  try {
    const updated = applyStepsToValue(
      { children: [cloneValue(local.removed[localIdx])] },
      [relCopy as Step]
    );
    if (updated.children[0]) {
      return {
        ...local,
        removed: local.removed.map((n, idx) =>
          idx === localIdx ? updated.children[0] : n
        ),
      };
    }
  } catch {
    // Keep original removed node if relative replay does not apply cleanly
  }
  return local;
}

function mapHistoryStepOverRemote(local: Step, remote: Step): Step[] {
  const rk = remote.kind;
  const lk = local.kind;
  if (rk === 'setSelection') return [local];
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
    if (lk === 'moveNode') {
      return local.fromRoot === remote.root || local.toRoot === remote.root
        ? []
        : [local];
    }
    return ('root' in local ? local.root : undefined) === remote.root
      ? []
      : [local];
  }

  if (lk === 'spliceText' && rk === 'spliceText' && sameTarget(local, remote)) {
    return transformTextSplice(
      {
        insert: local.insert,
        offset: local.offset,
        remove: local.removed.length,
      },
      {
        insert: remote.insert,
        offset: remote.offset,
        remove: remote.removed.length,
      },
      false
    ).map((t) => {
      const start = t.removedOffset ?? 0;
      return {
        ...local,
        insert: t.insert,
        offset: t.offset,
        removed: local.removed.slice(start, start + t.remove),
      };
    });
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
    ).map((op) => ({
      ...local,
      index: op.offset,
      insert: op.insertCount > 0 ? local.insert : [],
      removed: local.removed.slice(
        op.removedOffset,
        op.removedOffset + op.removeCount
      ),
    }));
  }

  if (
    (lk === 'setProps' || lk === 'setLeafMarks') &&
    rk === lk &&
    sameTarget(local, remote)
  ) {
    return filterPropStep(local, remote);
  }

  switch (lk) {
    case 'spliceText': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      if (rk === 'splitNode' && sameTarget(local, remote)) {
        const sPos = remote.position;
        const start = local.offset;
        const end = start + local.removed.length;
        const rightPath = nextSibPath(local.path);
        if (end <= sPos) return [local];
        if (start >= sPos) {
          return [{ ...local, offset: start - sPos, path: rightPath }];
        }
        const leftRemLen = sPos - start;
        return [
          { ...local, removed: local.removed.slice(0, leftRemLen) },
          {
            ...local,
            insert: '',
            offset: 0,
            path: rightPath,
            removed: local.removed.slice(leftRemLen),
          },
        ];
      }
      if (rk === 'joinNodes' && sameTarget(local, remote)) {
        return [
          { ...local, offset: local.offset + remote.position, path: mapped },
        ];
      }
      return [{ ...local, path: mapped }];
    }
    case 'setLeafMarks':
    case 'setProps':
    case 'splitNode':
    case 'joinNodes': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      if (
        lk === 'splitNode' &&
        rk === 'splitNode' &&
        sameTarget(local, remote)
      ) {
        if (local.position === remote.position) return [];
        if (local.position > remote.position) {
          return [
            {
              ...local,
              path: nextSibPath(local.path),
              position: local.position - remote.position,
            },
          ];
        }
        return [local];
      }
      if (
        lk === 'joinNodes' &&
        rk === 'joinNodes' &&
        sameTarget(local, remote)
      ) {
        return [];
      }
      if (
        lk === 'joinNodes' &&
        (rk === 'spliceChildren' || rk === 'spliceText') &&
        remote.root === local.root
      ) {
        const lastIdx = local.path.at(-1) ?? 0;
        if (lastIdx > 0) {
          const parentPath = local.path.slice(0, -1);
          if (
            rk === 'spliceChildren' &&
            pathEquals(remote.path, parentPath) &&
            ((remote.index <= lastIdx - 1 &&
              remote.index + remote.removed.length > lastIdx - 1) ||
              (remote.index === lastIdx && remote.insert.length > 0))
          ) {
            return [];
          }
          if (pathEquals(remote.path, [...parentPath, lastIdx - 1])) {
            return [
              {
                ...local,
                path: mapped,
                position: Math.max(
                  0,
                  local.position - remote.removed.length + remote.insert.length
                ),
              },
            ];
          }
        }
      }
      return [{ ...local, path: mapped }];
    }
    case 'spliceChildren': {
      const mapped = mapPath(local.path, remote, local.root);
      return mapped
        ? [{ ...updateRemovedChildForRemote(local, remote), path: mapped }]
        : [];
    }
    case 'moveNode': {
      const nextFrom = mapPath(local.from, remote, local.fromRoot);
      const nextTo = mapPath(local.to, remote, local.toRoot);
      if (
        !nextFrom ||
        !nextTo ||
        (local.fromRoot === local.toRoot && pathEquals(nextFrom, nextTo))
      ) {
        return [];
      }
      return [{ ...local, from: nextFrom, to: nextTo }];
    }
    default: {
      return [local];
    }
  }
}

function rebaseHistoryStepsOverRemote(
  entrySteps: readonly Step[],
  remoteSteps: readonly Step[]
): Step[] {
  let out = entrySteps.slice();
  for (const remote of remoteSteps) {
    if (remote.kind === 'setSelection') continue;
    const next: Step[] = [];
    for (const local of out) {
      next.push(...mapHistoryStepOverRemote(local, remote));
    }
    out = next;
    if (out.length === 0) break;
  }
  return out;
}

function mapSelectionsOverSteps(
  pair: {
    selectionAfter: Selection | null;
    selectionBefore: Selection | null;
  },
  steps: readonly Step[]
): void {
  for (const r of steps) {
    pair.selectionBefore = mapSelection(pair.selectionBefore, r);
    pair.selectionAfter = mapSelection(pair.selectionAfter, r);
  }
}

function rebaseStack(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[]
): void {
  let write = 0;
  for (const entry of stack) {
    entry.steps = rebaseHistoryStepsOverRemote(entry.steps, remoteSteps);
    entry.rebased = true;
    mapSelectionsOverSteps(entry, remoteSteps);
    if (hasEntryContent(entry)) {
      stack[write] = entry;
      write += 1;
    }
  }
  stack.length = write;
}

function mergeUndoSpliceText(
  prev: Extract<Step, { kind: 'spliceText' }>,
  cur: Extract<Step, { kind: 'spliceText' }>
): Extract<Step, { kind: 'spliceText' }> | null {
  if (!sameTarget(prev, cur)) return null;
  // Forward inserts have undo = pure delete (insert === '', removed.length > 0)
  if (!prev.insert && prev.removed && cur.insert && !cur.removed) {
    return prev.offset + prev.removed.length === cur.offset
      ? { ...prev, removed: prev.removed + cur.insert }
      : null;
  }
  // Forward deletes have undo = pure insert (insert.length > 0, removed === '')
  if (prev.insert && !prev.removed && cur.removed && !cur.insert) {
    if (cur.offset + cur.removed.length === prev.offset) {
      return {
        ...prev,
        insert: cur.removed + prev.insert,
        offset: cur.offset,
      };
    }
    if (cur.offset === prev.offset) {
      return { ...prev, insert: prev.insert + cur.removed };
    }
  }
  return null;
}

export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const maxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 200;
  const mergeWindowMs = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;

  return {
    createSessionState: (host) => {
      const undoStack: HistoryEntry[] = [];
      const redoStack: HistoryEntry[] = [];
      const pendingEffects: RecordedEffect[] = [];
      const effectHandlers = new Map<unknown, HistoryEffectRegistration>();
      const state: HistoryState = {
        effectHandlers,
        maxDepth,
        mergeWindowMs,
        pendingDirection: null,
        pendingEffects,
        redoStack,
        undoStack,
      };

      const registeredEffectDefs = new Map<
        string,
        { readonly invert?: (v: unknown) => unknown }
      >();
      let pendingReactiveSteps: Step[] | null = null;
      let replayEpoch = 0;
      let destroyed = false;
      let inReplay = false;
      let replayCommitInFlight = false;
      let replayCommitted = false;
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

      const canMutate = (): boolean =>
        !destroyed && (host.canMutate ? host.canMutate() : true);
      const clearPending = () => {
        pendingEffects.length = 0;
      };
      const resetStacks = () => {
        undoStack.length = 0;
        redoStack.length = 0;
        clearPending();
      };
      const clearDeferredState = (): void => {
        deferredReactiveDirection = null;
        deferredReactiveEpoch = -1;
        const unsub = deferredTailUnsub;
        deferredTailUnsub = null;
        unsub?.();
      };

      const armDeferred = (
        direction: 'redo' | 'undo',
        epoch: number,
        port: HistoryReplayPortApi
      ): void => {
        deferredReactiveDirection = direction;
        deferredReactiveEpoch = epoch;
        state.pendingDirection = direction;
        const sub = SUBSCRIBE_BY_PORT.get(port);
        if (!sub) return;
        const prevUnsub = deferredTailUnsub;
        deferredTailUnsub = null;
        prevUnsub?.();
        let active = true;
        const unsub = sub(() => {
          if (!active) return;
          active = false;
          deferredReactiveDirection = null;
          deferredReactiveEpoch = -1;
          if (!inReplay) state.pendingDirection = null;
          if (deferredTailUnsub === unsub) deferredTailUnsub = null;
          unsub();
        });
        deferredTailUnsub = unsub;
      };

      const rebaseBothStacks = (steps: readonly Step[]): void => {
        if (steps.length === 0) return;
        rebaseStack(undoStack, steps);
        rebaseStack(redoStack, steps);
      };

      const resolveEffectHandler = (
        effect: unknown
      ): HistoryEffectRegistration | undefined => {
        const direct = effectHandlers.get(effect);
        if (direct) return direct;
        const key = getEffectKey(effect);
        return key !== undefined ? effectHandlers.get(key) : undefined;
      };

      const replayRegisteredEffect = (
        eff: RecordedEffect,
        isUndo: boolean
      ): void => {
        const handler =
          (eff.type !== undefined
            ? resolveEffectHandler(eff.type)
            : undefined) ?? resolveEffectHandler(eff.label);
        if (!handler) return;
        if (!isUndo) {
          handler.replay(eff.value, { direction: 'redo' });
          return;
        }
        const effectDesc =
          eff.type && typeof eff.type === 'object'
            ? (eff.type as { readonly invert?: (v: unknown) => unknown })
            : null;
        const invertFn =
          registeredEffectDefs.get(getEffectKey(eff.type) ?? eff.label)
            ?.invert ??
          (eff.trusted === true && typeof effectDesc?.invert === 'function'
            ? effectDesc.invert
            : undefined);
        handler.replay(
          typeof invertFn === 'function' ? invertFn(eff.value) : eff.value,
          { direction: 'undo' }
        );
      };

      const runEffectsSafely = (
        entry: HistoryEntry,
        isUndo: boolean,
        expectedEpoch: number
      ): void => {
        if (!Array.isArray(entry.effects) || entry.effects.length === 0) return;
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        for (const eff of effects) {
          if (destroyed || replayEpoch !== expectedEpoch) break;
          try {
            const fn = isUndo ? eff?.undo : eff?.redo;
            if (typeof fn === 'function' && fn !== NOOP_EFFECT) {
              fn();
            } else if (eff) {
              replayRegisteredEffect(eff, isUndo);
            }
          } catch {
            // Isolate side-effect errors so already-published history replay cannot brick the stack
          }
        }
      };

      const executeReplay = (direction: 'redo' | 'undo'): boolean => {
        if (!canMutate() || inReplay || deferredReactiveDirection !== null) {
          return false;
        }
        const isUndo = direction === 'undo';
        const srcStack = isUndo ? undoStack : redoStack;
        const dstStack = isUndo ? redoStack : undoStack;
        while (srcStack.length > 0) {
          const entry = srcStack.pop();
          if (!entry) break;
          if (!hasEntryContent(entry)) continue;
          const startEpoch = replayEpoch;
          inReplay = true;
          state.pendingDirection = direction;
          const reactiveBuf: Step[] = [];
          pendingReactiveSteps = reactiveBuf;
          replayCommitted = false;
          try {
            let committedCommit: Commit | null = null;
            let published = true;
            if (entry.steps.length > 0) {
              replayCommitInFlight = true;
              try {
                const targetSel = isUndo
                  ? entry.selectionBefore
                  : entry.selectionAfter;
                const allSteps: Step[] =
                  targetSel !== undefined
                    ? [
                        ...entry.steps,
                        {
                          kind: 'setSelection',
                          next: targetSel,
                          prev: isUndo
                            ? entry.selectionAfter
                            : entry.selectionBefore,
                        },
                      ]
                    : entry.steps;
                committedCommit = host.applySteps(allSteps, {
                  origin: isUndo ? 'history:undo' : 'history:redo',
                  save: false,
                });
                published = committedCommit !== null || replayCommitted;
              } catch {
                published = replayCommitted;
              } finally {
                replayCommitInFlight = false;
              }
            }
            if (!published) {
              if (!destroyed && replayEpoch === startEpoch) {
                if (reactiveBuf.length > 0) {
                  entry.steps = rebaseHistoryStepsOverRemote(
                    entry.steps,
                    reactiveBuf
                  );
                }
                if (hasEntryContent(entry)) srcStack.push(entry);
              }
              return false;
            }
            if (destroyed || replayEpoch !== startEpoch) return true;
            const nextEntry: HistoryEntry = {
              ...entry,
              rebased: true,
              steps: invertSteps(entry.steps),
            };
            if (reactiveBuf.length > 0) {
              nextEntry.steps = rebaseHistoryStepsOverRemote(
                nextEntry.steps,
                reactiveBuf
              );
              mapSelectionsOverSteps(nextEntry, reactiveBuf);
            }
            // Stop buffering before runEffectsSafely so any reactive commits from effects rebase dstStack directly.
            pendingReactiveSteps = null;
            if (hasEntryContent(nextEntry)) {
              pushBoundedEntry(dstStack, nextEntry, maxDepth);
            }
            if (committedCommit !== null && !replayCommitted) {
              deferredReplayCommits.set(committedCommit, {
                direction,
                epoch: startEpoch,
              });
            }
            runEffectsSafely(entry, isUndo, startEpoch);
            return true;
          } finally {
            replayCommitInFlight = false;
            pendingReactiveSteps = null;
            inReplay = false;
            if (deferredReactiveDirection === null) {
              state.pendingDirection = null;
            }
          }
        }
        return false;
      };

      const api: HistoryReplayPortApi & HistoryReplayExtensions = {
        canRedo: () => canMutate() && redoStack.length > 0,
        canUndo: () => canMutate() && undoStack.length > 0,
        clear: () => {
          if (!canMutate()) return;
          replayEpoch += 1;
          clearDeferredState();
          resetStacks();
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: () => state.pendingDirection,
          redos: toEntryViews(redoStack),
          undos: toEntryViews(undoStack),
        }),
        pending: () => state.pendingDirection,
        record: (effect, value) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pushBoundedEntry(
            undoStack,
            {
              effects: [
                {
                  label: getEffectKey(effect) ?? 'effect',
                  redo: NOOP_EFFECT,
                  trusted: true,
                  type: effect,
                  undo: NOOP_EFFECT,
                  value,
                },
              ],
              origin: 'history:effect',
              selectionAfter: null,
              selectionBefore: null,
              steps: [],
              timestamp: Date.now(),
              userId: host.userId,
            },
            maxDepth
          );
          redoStack.length = 0;
        },
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: () => executeReplay('redo'),
        register: <T = any>(
          effect: unknown,
          regOptions: HistoryEffectRegistration<T>
        ): (() => void) => {
          const registration = regOptions as HistoryEffectRegistration;
          effectHandlers.set(effect, registration);
          const effectKey =
            typeof effect === 'object' && effect !== null
              ? getEffectKey(effect)
              : undefined;
          if (effectKey !== undefined) {
            effectHandlers.set(effectKey, registration);
            registeredEffectDefs.set(
              effectKey,
              effect as { readonly invert?: (v: unknown) => unknown }
            );
          }
          return () => {
            if (effectHandlers.get(effect) === registration) {
              effectHandlers.delete(effect);
            }
            if (
              effectKey !== undefined &&
              effectHandlers.get(effectKey) === registration
            ) {
              effectHandlers.delete(effectKey);
              registeredEffectDefs.delete(effectKey);
            }
          };
        },
        restore: (snapshot: unknown): boolean => {
          if (!canMutate()) return false;
          const ok = restoreHistoryIntoState(state, snapshot);
          if (ok) {
            replayEpoch += 1;
            clearDeferredState();
          }
          return ok;
        },
        toJSON: (): HistoryJSON => makeHistoryJSON(state),
        undo: () => executeReplay('undo'),
      };

      HISTORY_STATE_BY_PORT.set(api, state);
      host.registerPort(HistoryReplayPort, api);

      return {
        api,
        onAbort: clearPending,
        onCommit: (commit: Commit) => {
          if (commit.sessionSwapped === true) {
            clearPending();
            return;
          }
          if (replayCommitInFlight) {
            replayCommitInFlight = false;
            replayCommitted = true;
            clearPending();
            return;
          }
          const deferredRec = deferredReplayCommits.get(commit);
          if (deferredRec) {
            deferredReplayCommits.delete(commit);
            clearPending();
            if (deferredRec.epoch === replayEpoch && !destroyed) {
              armDeferred(deferredRec.direction, deferredRec.epoch, api);
            }
            return;
          }
          const docSteps = commit.steps.filter(
            (s) => s.kind !== 'setSelection'
          );
          const deferredDir = deferredReactiveStepArrays.get(commit.steps);
          if (deferredDir !== undefined) {
            deferredReactiveStepArrays.delete(commit.steps);
            clearPending();
            rebaseBothStacks(docSteps);
            if (!destroyed) armDeferred(deferredDir, replayEpoch, api);
            return;
          }
          if (inReplay || state.pendingDirection !== null) {
            clearPending();
            rebaseBothStacks(docSteps);
            if (docSteps.length > 0 && pendingReactiveSteps !== null) {
              pendingReactiveSteps.push(...docSteps);
            }
            return;
          }
          if (
            commit.meta.save === false ||
            (commit.meta.origin === 'sync:remote' &&
              isTrustedRemoteActive(host))
          ) {
            clearPending();
            rebaseBothStacks(docSteps);
            return;
          }
          if (docSteps.length === 0) {
            clearPending();
            return;
          }
          if (maxDepth === 0) {
            clearPending();
            redoStack.length = 0;
            return;
          }

          const now = Date.now();
          const effects = pendingEffects.splice(0);
          const prev = undoStack.at(-1);
          const curStep = docSteps[0];
          const prevLast = prev?.steps.at(-1);
          const merged =
            commit.meta.merge === true &&
            prev !== undefined &&
            !prev.rebased &&
            now - prev.timestamp <= mergeWindowMs &&
            prev.userId === commit.meta.userId &&
            prev.origin === commit.meta.origin &&
            docSteps.length === 1 &&
            curStep.kind === 'spliceText' &&
            prev.steps.length > 0 &&
            prev.steps.every((s) => s.kind === 'spliceText') &&
            prevLast?.kind === 'spliceText'
              ? mergeUndoSpliceText(prevLast, curStep)
              : null;

          if (merged && prev) {
            prev.steps[prev.steps.length - 1] = merged;
            prev.effects.push(...effects);
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else {
            pushBoundedEntry(
              undoStack,
              {
                effects,
                origin: commit.meta.origin,
                selectionAfter: commit.selectionAfter,
                selectionBefore: commit.selectionBefore,
                steps: invertSteps(docSteps),
                timestamp: now,
                userId: commit.meta.userId,
              },
              maxDepth
            );
          }
          redoStack.length = 0;
        },
        onDestroy: () => {
          destroyed = true;
          replayEpoch += 1;
          clearDeferredState();
          HISTORY_STATE_BY_PORT.delete(api);
          SUBSCRIBE_BY_PORT.delete(api);
          effectHandlers.clear();
          registeredEffectDefs.clear();
          resetStacks();
          state.pendingDirection = null;
        },
        prepareCommit: (draft) => {
          if (
            !replayCommitInFlight &&
            deferredReactiveDirection !== null &&
            deferredReactiveEpoch === replayEpoch &&
            !destroyed
          ) {
            deferredReactiveStepArrays.set(
              draft.steps,
              deferredReactiveDirection
            );
          }
        },
        state,
      };
    },
    hookMask: HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

function getEditorHistoryPort(
  editor: unknown
): (HistoryReplayPortApi & HistoryReplayExtensions) | undefined {
  if (!editor || typeof editor !== 'object') return undefined;
  return (
    editor as {
      readonly getPort?: (
        token: typeof HistoryReplayPort
      ) => (HistoryReplayPortApi & HistoryReplayExtensions) | undefined;
    }
  ).getPort?.(HistoryReplayPort);
}

const runShortcutRedo = ({ editor }: { readonly editor: Editor }) =>
  getEditorHistoryPort(editor)?.redo() ?? false;

export const HistoryPlugin = definePlugin({
  activate: (ctx) => {
    const editor = ctx.editor as Editor;
    const port = getEditorHistoryPort(editor);
    if (!port) return;
    const sub = (listener: (commit: Commit) => void) =>
      editor.subscribe(listener);
    SUBSCRIBE_BY_PORT.set(port, sub);
    (ctx.onCleanup as (fn: () => void) => void)(() => {
      if (SUBSCRIBE_BY_PORT.get(port) === sub) SUBSCRIBE_BY_PORT.delete(port);
    });
  },
  api: ({ editor }) => {
    const port = () => getEditorHistoryPort(editor);
    return {
      canRedo: () => port()?.canRedo() ?? false,
      canUndo: () => port()?.canUndo() ?? false,
      clear: () => {
        port()?.clear();
      },
      pending: () => port()?.pending?.() ?? null,
      record: (
        effect: unknown,
        value: unknown,
        options?: Readonly<Record<string, unknown>>
      ) => {
        port()?.record?.(effect, value, options);
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        port()?.recordEffect?.(label, undo, redo);
      },
      register: <T = any>(
        effect: unknown,
        options: HistoryEffectRegistration<T>
      ) => port()?.register?.(effect, options) ?? NOOP_EFFECT,
    };
  },
  capabilities: (options) => [createHistoryCapability(options)],
  commands: ({ editor }) => {
    const getBoundPort = () => {
      const port = getEditorHistoryPort(editor);
      if (port && !SUBSCRIBE_BY_PORT.has(port)) {
        SUBSCRIBE_BY_PORT.set(port, (l) => editor.subscribe(l));
      }
      return port;
    };
    return {
      redo: () => getBoundPort()?.redo() ?? false,
      undo: () => getBoundPort()?.undo() ?? false,
    };
  },
  key: 'history',
  options: {
    maxDepth: 200,
    mergeWindowMs: 500,
  },
  shortcuts: {
    'Mod+Shift+z': runShortcutRedo,
    'Mod+y': runShortcutRedo,
    'Mod+z': ({ editor }) => getEditorHistoryPort(editor)?.undo() ?? false,
  },
});

export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly undos?: readonly HistoryEntry[];
};

const entryMeta = (entry: HistoryEntry) => ({
  ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
  timestamp: entry.timestamp,
  ...(entry.userId !== undefined ? { userId: entry.userId } : {}),
});

const toEntryViews = (
  stack: readonly HistoryEntry[]
): readonly HistoryEntryView[] =>
  stack.map((entry) => ({
    effects: entry.effects.map((eff) => ({
      label: eff.label,
      ...(eff.type !== undefined ? { type: eff.type } : {}),
      ...(eff.value !== undefined ? { value: eff.value } : {}),
    })),
    ...entryMeta(entry),
  }));

function serializeHistoryStack(stack: readonly HistoryEntry[]): unknown[] {
  return stack.map((entry) => ({
    effects: entry.effects.map((eff) => {
      const key = getEffectKey(eff.type);
      const serializedType =
        typeof eff.type === 'string'
          ? eff.type
          : key !== undefined
            ? { key }
            : undefined;
      return {
        label: eff.label,
        ...(serializedType !== undefined ? { type: serializedType } : {}),
        ...(eff.value !== undefined ? { value: cloneValue(eff.value) } : {}),
      };
    }),
    ...entryMeta(entry),
    ...(entry.rebased !== undefined ? { rebased: entry.rebased } : {}),
    selectionAfter: cloneValue(entry.selectionAfter),
    selectionBefore: cloneValue(entry.selectionBefore),
    steps: cloneValue(entry.steps),
  }));
}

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
    const normalized = fn(item);
    if (!normalized) return false;
    out.push(normalized);
    return true;
  })
    ? out
    : null;
}

function normalizeSerializedEffect(raw: unknown): RecordedEffect | null {
  if (
    !isPlainRecord(raw) ||
    !hasSafeKeys(raw) ||
    !isSafeNonEmptyKey(raw.label) ||
    (raw.undo !== undefined && raw.undo !== NOOP_EFFECT) ||
    (raw.redo !== undefined && raw.redo !== NOOP_EFFECT)
  ) {
    return null;
  }

  let normalizedType: string | { readonly key: string } | undefined;
  if (raw.type !== undefined) {
    if (isSafeNonEmptyKey(raw.type)) {
      normalizedType = raw.type;
    } else if (
      isPlainRecord(raw.type) &&
      isSafeStructuredValue(raw.type) &&
      isSafeNonEmptyKey(raw.type.key)
    ) {
      normalizedType = { key: raw.type.key };
    } else {
      return null;
    }
  }
  if (raw.value !== undefined && !isSafeStructuredValue(raw.value)) return null;

  return {
    label: raw.label,
    redo: NOOP_EFFECT,
    ...(normalizedType !== undefined ? { type: normalizedType } : {}),
    undo: NOOP_EFFECT,
    ...(raw.value !== undefined ? { value: cloneValue(raw.value) } : {}),
  };
}

function normalizeHistoryEntry(raw: unknown): HistoryEntry | null {
  if (
    !isPlainRecord(raw) ||
    !hasSafeKeys(raw) ||
    !isDenseArrayOf(raw.steps, isValidStep) ||
    (raw.timestamp !== undefined &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))) ||
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter) ||
    (raw.origin !== undefined && typeof raw.origin !== 'string') ||
    (raw.userId !== undefined && typeof raw.userId !== 'string') ||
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
    ...(raw.origin !== undefined ? { origin: raw.origin } : {}),
    ...(raw.rebased !== undefined ? { rebased: raw.rebased } : {}),
    selectionAfter: raw.selectionAfter ? cloneValue(raw.selectionAfter) : null,
    selectionBefore: raw.selectionBefore
      ? cloneValue(raw.selectionBefore)
      : null,
    steps: cloneValue(raw.steps as Step[]),
    timestamp: raw.timestamp ?? 0,
    ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
  };
}

function parseHistoryPayload(
  raw: unknown,
  opts: { readonly limit?: number; readonly requireVersion: boolean }
):
  | {
      readonly ok: true;
      readonly redos: HistoryEntry[];
      readonly revision: number;
      readonly schema: Record<string, unknown>;
      readonly undos: HistoryEntry[];
    }
  | { readonly error: string; readonly ok: false } {
  const fail = (msg: string) => ({
    error: `History.fromJSON ${msg}`,
    ok: false as const,
  });
  if (!isPlainRecord(raw) || !hasSafeKeys(raw)) {
    return fail('requires a history JSON object');
  }
  if (
    opts.requireVersion
      ? raw.version !== 9
      : raw.version !== undefined && raw.version !== 9
  ) {
    return fail('requires version 9');
  }
  if (
    raw.schema !== undefined &&
    (!isPlainRecord(raw.schema) || !isSafeStructuredValue(raw.schema))
  ) {
    return fail('requires a plain schema object');
  }
  if (!Array.isArray(raw.undos) || !Array.isArray(raw.redos)) {
    return fail('requires "undos" and "redos" arrays');
  }
  if (raw.revision !== undefined && !isNonNegativeSafeInt(raw.revision)) {
    return fail('requires a non-negative integer revision');
  }
  const { limit } = opts;
  const sliceToLimit = (arr: readonly unknown[]) =>
    limit === undefined ? arr : limit <= 0 ? [] : arr.slice(-limit);
  const undos = normalizeDense(sliceToLimit(raw.undos), normalizeHistoryEntry);
  const redos = normalizeDense(sliceToLimit(raw.redos), normalizeHistoryEntry);
  if (!undos || !redos) return fail('encountered malformed history entry');
  return {
    ok: true,
    redos,
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    schema: raw.schema !== undefined ? cloneValue(raw.schema) : {},
    undos,
  };
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  const parsed = parseHistoryPayload(snapshot, {
    limit: Math.max(0, st.maxDepth),
    requireVersion: false,
  });
  if (!parsed.ok) return false;
  st.undoStack.length = 0;
  st.redoStack.length = 0;
  st.pendingEffects.length = 0;
  st.undoStack.push(...parsed.undos);
  st.redoStack.push(...parsed.redos);
  return true;
}

export const History = Object.freeze({
  fromJSON(
    _editor: unknown,
    json: unknown,
    _options?: Readonly<Record<string, unknown>>
  ): HistorySnapshot {
    const parsed = parseHistoryPayload(json, { requireVersion: true });
    if (!parsed.ok) throw new TypeError(parsed.error);
    return {
      redos: parsed.redos,
      revision: parsed.revision,
      schema: parsed.schema,
      undos: parsed.undos,
    };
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
    if (port?.restore) return port.restore(snapshot);
    const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
    return st ? restoreHistoryIntoState(st, snapshot) : false;
  },
  toJSON(editor: unknown): HistoryJSON {
    const port = getEditorHistoryPort(editor);
    if (port?.toJSON) return port.toJSON() as HistoryJSON;
    return makeHistoryJSON(port ? HISTORY_STATE_BY_PORT.get(port) : undefined);
  },
});

export function history(options?: HistoryOptions) {
  return options ? HistoryPlugin.configure(options) : HistoryPlugin;
}

export {
  createHistoryCoordinator,
  type HistoryCoordinator,
  type HistoryCoordinatorEnsureMountedResult,
  type HistoryCoordinatorResult,
} from './coordinator';
