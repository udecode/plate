import {
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  type HistoryEffectRegistration,
  type HistoryEntryView,
  type HistoryReadSnapshot,
  type HistoryReplayExtensions,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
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
  isNonNegativeSafeInt,
  isPlainRecord,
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

function filterLocalPropPatchAgainstRemote(
  localPrev: Readonly<Record<string, unknown>>,
  localNext: Readonly<Record<string, unknown>>,
  remotePrev: Readonly<Record<string, unknown>>,
  remoteNext: Readonly<Record<string, unknown>>
): {
  readonly hasChanges: boolean;
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  const keys = new Set([...Object.keys(localPrev), ...Object.keys(localNext)]);
  for (const k of keys) {
    if (Object.hasOwn(remoteNext, k) || Object.hasOwn(remotePrev, k)) {
      continue;
    }
    prev[k] = localPrev[k];
    next[k] = Object.hasOwn(localNext, k) ? localNext[k] : undefined;
    hasChanges = true;
  }
  return { hasChanges, next, prev };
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
  const relPath = [0, ...remote.path.slice(local.path.length + 1)];
  const relCopy: Record<string, unknown> = {
    ...(remote as Record<string, unknown>),
    path: relPath,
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
  if (remote.kind === 'setSelection') return [local];

  if (remote.kind === 'recordOp') {
    if (
      local.kind === 'recordOp' &&
      local.collection === remote.collection &&
      local.id === remote.id
    ) {
      return [];
    }
    return [local];
  }

  if (remote.kind === 'setMeta') {
    if (local.kind === 'setMeta') {
      const m = filterLocalPropPatchAgainstRemote(
        local.prev,
        local.next,
        remote.prev,
        remote.next
      );
      return m.hasChanges ? [{ ...local, next: m.next, prev: m.prev }] : [];
    }
    return [local];
  }

  if (
    local.kind === 'spliceText' &&
    remote.kind === 'spliceText' &&
    local.root === remote.root &&
    pathEquals(local.path, remote.path)
  ) {
    const transformed = transformTextSplice(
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
    );
    return transformed.map((t) => {
      const sliceStart = t.removedOffset ?? 0;
      return {
        insert: t.insert,
        kind: 'spliceText' as const,
        offset: t.offset,
        path: local.path,
        removed: local.removed.slice(sliceStart, sliceStart + t.remove),
        ...(local.root !== undefined ? { root: local.root } : {}),
      };
    });
  }

  if (
    local.kind === 'spliceChildren' &&
    remote.kind === 'spliceChildren' &&
    local.root === remote.root &&
    pathEquals(local.path, remote.path)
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
    (local.kind === 'setProps' || local.kind === 'setLeafMarks') &&
    remote.kind === local.kind &&
    local.root === remote.root &&
    pathEquals(local.path, remote.path)
  ) {
    const m = filterLocalPropPatchAgainstRemote(
      local.prev,
      local.next,
      remote.prev,
      remote.next
    );
    return m.hasChanges ? [{ ...local, next: m.next, prev: m.prev }] : [];
  }

  if (remote.kind === 'rootOp') {
    if (local.kind === 'rootOp' && local.root === remote.root) return [];
    if (local.kind === 'moveNode') {
      if (local.fromRoot === remote.root || local.toRoot === remote.root) {
        return [];
      }
      return [local];
    }
    const localRoot = 'root' in local ? local.root : undefined;
    if (localRoot === remote.root) return [];
    return [local];
  }

  switch (local.kind) {
    case 'spliceText': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      if (
        remote.kind === 'splitNode' &&
        remote.root === local.root &&
        pathEquals(remote.path, local.path)
      ) {
        const sPos = remote.position;
        const start = local.offset;
        const end = local.offset + local.removed.length;
        const rightPath = [
          ...local.path.slice(0, -1),
          (local.path.at(-1) ?? 0) + 1,
        ];
        if (end <= sPos) return [local];
        if (start >= sPos) {
          return [{ ...local, offset: start - sPos, path: rightPath }];
        }
        const leftRemLen = sPos - start;
        const out: Step[] = [
          {
            ...local,
            insert: local.insert,
            offset: start,
            removed: local.removed.slice(0, leftRemLen),
          },
        ];
        if (end > sPos) {
          out.push({
            ...local,
            insert: '',
            offset: 0,
            path: rightPath,
            removed: local.removed.slice(leftRemLen),
          });
        }
        return out;
      }
      if (
        remote.kind === 'joinNodes' &&
        remote.root === local.root &&
        pathEquals(remote.path, local.path)
      ) {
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
        local.kind === 'splitNode' &&
        remote.kind === 'splitNode' &&
        remote.root === local.root &&
        pathEquals(remote.path, local.path)
      ) {
        if (local.position === remote.position) return [];
        if (local.position > remote.position) {
          const rightPath = [
            ...local.path.slice(0, -1),
            (local.path.at(-1) ?? 0) + 1,
          ];
          return [
            {
              ...local,
              path: rightPath,
              position: local.position - remote.position,
            },
          ];
        }
        return [local];
      }
      if (
        local.kind === 'joinNodes' &&
        remote.kind === 'joinNodes' &&
        remote.root === local.root &&
        pathEquals(remote.path, local.path)
      ) {
        return [];
      }
      if (
        local.kind === 'joinNodes' &&
        remote.kind === 'spliceText' &&
        remote.root === local.root
      ) {
        const prevSib = [
          ...local.path.slice(0, -1),
          (local.path.at(-1) ?? 1) - 1,
        ];
        if (pathEquals(remote.path, prevSib)) {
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
      return [{ ...local, path: mapped }];
    }
    case 'spliceChildren': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      const updated = updateRemovedChildForRemote(local, remote);
      return [{ ...updated, path: mapped }];
    }
    case 'moveNode': {
      const nextFrom = mapPath(local.from, remote, local.fromRoot);
      const nextTo = mapPath(local.to, remote, local.toRoot);
      if (!nextFrom || !nextTo) return [];
      if (local.fromRoot === local.toRoot && pathEquals(nextFrom, nextTo)) {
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

function rebaseStack(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[]
): void {
  let write = 0;
  for (const entry of stack) {
    entry.steps = rebaseHistoryStepsOverRemote(entry.steps, remoteSteps);
    entry.rebased = true;
    for (const r of remoteSteps) {
      entry.selectionBefore = mapSelection(entry.selectionBefore, r);
      entry.selectionAfter = mapSelection(entry.selectionAfter, r);
    }
    if (entry.steps.length > 0 || entry.effects.length > 0) {
      stack[write] = entry;
      write += 1;
    }
  }
  stack.length = write;
}

function canMergeUndoSpliceText(
  prevUndo: Extract<Step, { kind: 'spliceText' }>,
  curForward: Extract<Step, { kind: 'spliceText' }>
): boolean {
  if (
    prevUndo.root !== curForward.root ||
    !pathEquals(prevUndo.path, curForward.path)
  ) {
    return false;
  }
  // Forward inserts have undo = pure delete (insert === '', removed.length > 0)
  const prevWasInsert =
    prevUndo.insert.length === 0 && prevUndo.removed.length > 0;
  const curIsInsert =
    curForward.insert.length > 0 && curForward.removed.length === 0;
  if (prevWasInsert && curIsInsert) {
    return prevUndo.offset + prevUndo.removed.length === curForward.offset;
  }
  // Forward deletes have undo = pure insert (insert.length > 0, removed === '')
  const prevWasDelete =
    prevUndo.insert.length > 0 && prevUndo.removed.length === 0;
  const curIsDelete =
    curForward.removed.length > 0 && curForward.insert.length === 0;
  if (prevWasDelete && curIsDelete) {
    return (
      curForward.offset + curForward.removed.length === prevUndo.offset ||
      curForward.offset === prevUndo.offset
    );
  }
  return false;
}

export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const maxDepth =
    typeof options.maxDepth === 'number' &&
    Number.isFinite(options.maxDepth) &&
    options.maxDepth >= 0
      ? Math.floor(options.maxDepth)
      : 200;
  const mergeWindowMs =
    typeof options.mergeWindowMs === 'number' &&
    Number.isFinite(options.mergeWindowMs) &&
    options.mergeWindowMs >= 0
      ? options.mergeWindowMs
      : 500;

  return {
    createSessionState: (host) => {
      const state: HistoryState = {
        effectHandlers: new Map(),
        maxDepth,
        mergeWindowMs,
        pendingDirection: null,
        pendingEffects: [],
        redoStack: [],
        undoStack: [],
      };

      const replay = (entry: HistoryEntry, isUndo: boolean): boolean => {
        const stepsToApply = entry.steps;
        const targetSel = isUndo ? entry.selectionBefore : entry.selectionAfter;
        const allSteps: Step[] =
          targetSel !== undefined
            ? [
                ...stepsToApply,
                {
                  kind: 'setSelection',
                  next: targetSel,
                  prev: isUndo ? entry.selectionAfter : entry.selectionBefore,
                },
              ]
            : stepsToApply;
        const committed = host.applySteps(allSteps, {
          origin: isUndo ? 'history:undo' : 'history:redo',
          save: false,
        });
        return committed !== null;
      };

      const registeredEffectDefs = new Map<
        string,
        { readonly invert?: (v: unknown) => unknown }
      >();
      let pendingReactiveSteps: Step[] | null = null;
      const canMutate = (): boolean =>
        host.canMutate ? host.canMutate() : true;

      const resolveEffectHandler = (
        effect: unknown
      ): HistoryEffectRegistration | undefined => {
        const direct = state.effectHandlers.get(effect);
        if (direct) return direct;
        if (
          effect &&
          typeof effect === 'object' &&
          typeof (effect as { key?: unknown }).key === 'string'
        ) {
          return state.effectHandlers.get((effect as { key: string }).key);
        }
        return undefined;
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
        const effectDesc =
          eff.type && typeof eff.type === 'object'
            ? (eff.type as {
                readonly invert?: (v: unknown) => unknown;
                readonly key?: string;
              })
            : null;
        const effectKey =
          typeof eff.type === 'string'
            ? eff.type
            : (effectDesc?.key ?? eff.label);
        if (isUndo) {
          const invertFn =
            registeredEffectDefs.get(effectKey)?.invert ??
            (eff.trusted === true && typeof effectDesc?.invert === 'function'
              ? effectDesc.invert
              : undefined);
          const payload =
            typeof invertFn === 'function' ? invertFn(eff.value) : eff.value;
          handler.replay(payload, { direction: 'undo' });
        } else {
          handler.replay(eff.value, { direction: 'redo' });
        }
      };

      const runEffectsSafely = (entry: HistoryEntry, isUndo: boolean): void => {
        if (!Array.isArray(entry.effects) || entry.effects.length === 0) return;
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        for (const eff of effects) {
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

      const toEntryViews = (
        stack: readonly HistoryEntry[]
      ): readonly HistoryEntryView[] =>
        stack.map((entry) => ({
          effects: entry.effects.map((eff) => ({
            label: eff.label,
            ...(eff.type !== undefined ? { type: eff.type } : {}),
            ...(eff.value !== undefined ? { value: eff.value } : {}),
          })),
          ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
          timestamp: entry.timestamp,
          ...(entry.userId !== undefined ? { userId: entry.userId } : {}),
        }));

      const executeReplay = (direction: 'redo' | 'undo'): boolean => {
        if (!canMutate()) return false;
        const isUndo = direction === 'undo';
        const srcStack = isUndo ? state.undoStack : state.redoStack;
        const dstStack = isUndo ? state.redoStack : state.undoStack;
        while (srcStack.length > 0) {
          const entry = srcStack.pop();
          if (!entry) break;
          if (entry.steps.length === 0 && entry.effects.length === 0) {
            continue;
          }
          state.pendingDirection = direction;
          const reactiveBuf: Step[] = [];
          pendingReactiveSteps = reactiveBuf;
          try {
            let ok = true;
            if (entry.steps.length > 0) {
              try {
                ok = replay(entry, isUndo);
              } catch {
                if (reactiveBuf.length > 0) {
                  entry.steps = rebaseHistoryStepsOverRemote(
                    entry.steps,
                    reactiveBuf
                  );
                }
                srcStack.push(entry);
                return false;
              }
            }
            if (!ok) {
              if (reactiveBuf.length > 0) {
                entry.steps = rebaseHistoryStepsOverRemote(
                  entry.steps,
                  reactiveBuf
                );
              }
              srcStack.push(entry);
              return false;
            }
            let nextSteps = invertSteps(entry.steps);
            let nextSelBefore = entry.selectionBefore;
            let nextSelAfter = entry.selectionAfter;
            if (reactiveBuf.length > 0) {
              nextSteps = rebaseHistoryStepsOverRemote(nextSteps, reactiveBuf);
              for (const r of reactiveBuf) {
                nextSelBefore = mapSelection(nextSelBefore, r);
                nextSelAfter = mapSelection(nextSelAfter, r);
              }
            }
            // Stop buffering before runEffectsSafely so any reactive commits from effects rebase dstStack directly.
            pendingReactiveSteps = null;
            dstStack.push({
              ...entry,
              rebased: true,
              selectionAfter: nextSelAfter,
              selectionBefore: nextSelBefore,
              steps: nextSteps,
            });
            runEffectsSafely(entry, isUndo);
            return true;
          } finally {
            pendingReactiveSteps = null;
            state.pendingDirection = null;
          }
        }
        return false;
      };

      const api: HistoryReplayPortApi & HistoryReplayExtensions = {
        canRedo: () => canMutate() && state.redoStack.length > 0,
        canUndo: () => canMutate() && state.undoStack.length > 0,
        clear: () => {
          if (!canMutate()) return;
          state.undoStack.length = 0;
          state.redoStack.length = 0;
          state.pendingEffects.length = 0;
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: () => state.pendingDirection,
          redos: toEntryViews(state.redoStack),
          undos: toEntryViews(state.undoStack),
        }),
        pending: () => state.pendingDirection,
        record: (effect, value, _recordOpts) => {
          if (state.pendingDirection !== null || !canMutate()) {
            return;
          }
          const effectDesc =
            effect && typeof effect === 'object'
              ? (effect as {
                  readonly invert?: (v: unknown) => unknown;
                  readonly key?: string;
                })
              : null;
          const label =
            typeof effect === 'string' ? effect : (effectDesc?.key ?? 'effect');
          const recorded: RecordedEffect = {
            label,
            redo: NOOP_EFFECT,
            trusted: true,
            type: effect,
            undo: NOOP_EFFECT,
            value,
          };
          if (state.maxDepth === 0) {
            state.redoStack.length = 0;
            return;
          }
          state.undoStack.push({
            effects: [recorded],
            origin: 'history:effect',
            selectionAfter: null,
            selectionBefore: null,
            steps: [],
            timestamp: Date.now(),
            userId: host.userId,
          });
          if (state.undoStack.length > state.maxDepth) {
            state.undoStack.shift();
          }
          state.redoStack.length = 0;
        },
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) {
            return;
          }
          state.pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: () => executeReplay('redo'),
        register: <T = any>(
          effect: unknown,
          regOptions: HistoryEffectRegistration<T>
        ): (() => void) => {
          const registration = regOptions as HistoryEffectRegistration;
          state.effectHandlers.set(effect, registration);
          const effectKey =
            effect &&
            typeof effect === 'object' &&
            typeof (effect as { key?: unknown }).key === 'string'
              ? (effect as { key: string }).key
              : undefined;
          if (effectKey !== undefined) {
            state.effectHandlers.set(effectKey, registration);
            if (effect && typeof effect === 'object') {
              registeredEffectDefs.set(effectKey, effect);
            }
          }
          return () => {
            if (state.effectHandlers.get(effect) === registration) {
              state.effectHandlers.delete(effect);
            }
            if (
              effectKey !== undefined &&
              state.effectHandlers.get(effectKey) === registration
            ) {
              state.effectHandlers.delete(effectKey);
              registeredEffectDefs.delete(effectKey);
            }
          };
        },
        restore: (snapshot: unknown): boolean => {
          if (!canMutate()) return false;
          return restoreHistoryIntoState(state, snapshot);
        },
        toJSON: (): HistoryJSON => ({
          redos: serializeHistoryStack(state.redoStack),
          schema: {},
          undos: serializeHistoryStack(state.undoStack),
          version: 9,
        }),
        undo: () => executeReplay('undo'),
      };

      HISTORY_STATE_BY_PORT.set(api, state);
      host.registerPort(HistoryReplayPort, api);

      return {
        api,
        onAbort: () => {
          state.pendingEffects.length = 0;
        },
        onCommit: (commit: Commit) => {
          const docSteps = commit.steps.filter(
            (s) => s.kind !== 'setSelection'
          );
          if (
            commit.meta.origin === 'history:undo' ||
            commit.meta.origin === 'history:redo' ||
            commit.meta.origin === 'session:swap'
          ) {
            state.pendingEffects.length = 0;
            return;
          }
          if (state.pendingDirection !== null) {
            state.pendingEffects.length = 0;
            if (docSteps.length > 0) {
              rebaseStack(state.undoStack, docSteps);
              rebaseStack(state.redoStack, docSteps);
              if (pendingReactiveSteps !== null) {
                pendingReactiveSteps.push(...docSteps);
              }
            }
            return;
          }
          const isTrustedRemote =
            commit.meta.origin === 'sync:remote' && isTrustedRemoteActive(host);
          if (commit.meta.save === false || isTrustedRemote) {
            state.pendingEffects.length = 0;
            if (docSteps.length > 0) {
              rebaseStack(state.undoStack, docSteps);
              rebaseStack(state.redoStack, docSteps);
            }
            return;
          }
          if (docSteps.length === 0) {
            state.pendingEffects.length = 0;
            return;
          }

          if (state.maxDepth === 0) {
            state.pendingEffects.length = 0;
            state.redoStack.length = 0;
            return;
          }

          const now = Date.now();
          const effects = state.pendingEffects.splice(0);
          const prev = state.undoStack.at(-1);
          const curStep = docSteps[0];
          const prevLast = prev?.steps.at(-1);
          const canMerge =
            commit.meta.merge === true &&
            prev !== undefined &&
            !prev.rebased &&
            now - prev.timestamp <= state.mergeWindowMs &&
            prev.userId === commit.meta.userId &&
            prev.origin === commit.meta.origin &&
            docSteps.length === 1 &&
            curStep.kind === 'spliceText' &&
            prev.steps.length > 0 &&
            prev.steps.every((s) => s.kind === 'spliceText') &&
            prevLast?.kind === 'spliceText' &&
            canMergeUndoSpliceText(prevLast, curStep);

          if (canMerge && prev && prevLast?.kind === 'spliceText') {
            // Coalesce contiguous spliceText into a single canonical undo step so undo/redo replays O(1)
            const prevWasInsert =
              prevLast.insert.length === 0 && prevLast.removed.length > 0;
            const curIsInsert =
              curStep.insert.length > 0 && curStep.removed.length === 0;
            if (
              prevWasInsert &&
              curIsInsert &&
              prevLast.offset + prevLast.removed.length === curStep.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                removed: prevLast.removed + curStep.insert,
              };
            } else if (
              !prevWasInsert &&
              !curIsInsert &&
              curStep.offset + curStep.removed.length === prevLast.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                insert: curStep.removed + prevLast.insert,
                offset: curStep.offset,
              };
            } else if (
              !prevWasInsert &&
              !curIsInsert &&
              curStep.offset === prevLast.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                insert: prevLast.insert + curStep.removed,
              };
            } else {
              prev.steps.unshift(...invertSteps([curStep]));
            }
            prev.effects.push(...effects);
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else {
            state.undoStack.push({
              effects,
              origin: commit.meta.origin,
              selectionAfter: commit.selectionAfter,
              selectionBefore: commit.selectionBefore,
              steps: invertSteps(docSteps),
              timestamp: now,
              userId: commit.meta.userId,
            });
            if (state.undoStack.length > state.maxDepth) {
              state.undoStack.shift();
            }
          }
          state.redoStack.length = 0;
        },
        onDestroy: () => {
          HISTORY_STATE_BY_PORT.delete(api);
          state.effectHandlers.clear();
          registeredEffectDefs.clear();
          state.undoStack.length = 0;
          state.redoStack.length = 0;
          state.pendingEffects.length = 0;
          state.pendingDirection = null;
        },
        state,
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

export const HistoryPlugin = definePlugin({
  api: ({ editor }) => {
    const getPort = ():
      | (HistoryReplayPortApi & HistoryReplayExtensions)
      | undefined => editor.getPort(HistoryReplayPort);
    return {
      canRedo: () => getPort()?.canRedo() ?? false,
      canUndo: () => getPort()?.canUndo() ?? false,
      clear: () => {
        getPort()?.clear();
      },
      pending: () => getPort()?.pending?.() ?? null,
      record: (
        effect: unknown,
        value: unknown,
        options?: Readonly<Record<string, unknown>>
      ) => {
        getPort()?.record?.(effect, value, options);
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        getPort()?.recordEffect?.(label, undo, redo);
      },
      register: <T = any>(
        effect: unknown,
        options: HistoryEffectRegistration<T>
      ) => getPort()?.register?.(effect, options) ?? (() => {}),
    };
  },
  capabilities: (options) => [createHistoryCapability(options)],
  commands: ({ editor }) => ({
    redo: () => editor.getPort(HistoryReplayPort)?.redo() ?? false,
    undo: () => editor.getPort(HistoryReplayPort)?.undo() ?? false,
  }),
  key: 'history',
  options: {
    maxDepth: 200,
    mergeWindowMs: 500,
  },
  shortcuts: {
    'Mod+Shift+z': ({ editor }) =>
      editor.getPort(HistoryReplayPort)?.redo() ?? false,
    'Mod+y': ({ editor }) => editor.getPort(HistoryReplayPort)?.redo() ?? false,
    'Mod+z': ({ editor }) => editor.getPort(HistoryReplayPort)?.undo() ?? false,
  },
});

export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly undos?: readonly HistoryEntry[];
};

function getEditorHistoryPort(
  editor: unknown
): HistoryReplayPortApi | undefined {
  if (!editor || typeof editor !== 'object') return undefined;
  const ed = editor as {
    readonly getPort?: (
      token: typeof HistoryReplayPort
    ) => HistoryReplayPortApi | undefined;
  };
  return ed.getPort?.(HistoryReplayPort);
}

const NOOP_EFFECT = () => {};

function serializeHistoryStack(stack: readonly HistoryEntry[]): unknown[] {
  return stack.map((entry) => ({
    effects: entry.effects.map((eff) => {
      const serializedType =
        typeof eff.type === 'string'
          ? eff.type
          : eff.type &&
              typeof eff.type === 'object' &&
              typeof (eff.type as { key?: unknown }).key === 'string'
            ? { key: (eff.type as { key: string }).key }
            : undefined;
      return {
        label: eff.label,
        ...(serializedType !== undefined ? { type: serializedType } : {}),
        ...(eff.value !== undefined ? { value: cloneValue(eff.value) } : {}),
      };
    }),
    ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
    ...(entry.rebased !== undefined ? { rebased: entry.rebased } : {}),
    selectionAfter: cloneValue(entry.selectionAfter),
    selectionBefore: cloneValue(entry.selectionBefore),
    steps: cloneValue(entry.steps),
    timestamp: entry.timestamp,
    ...(entry.userId !== undefined ? { userId: entry.userId } : {}),
  }));
}

function normalizeSerializedEffect(raw: unknown): RecordedEffect | null {
  if (!isPlainRecord(raw)) return null;
  if (!Object.keys(raw).every(isSafeObjectKey)) return null;
  if (
    typeof raw.label !== 'string' ||
    raw.label.length === 0 ||
    !isSafeObjectKey(raw.label)
  ) {
    return null;
  }
  if (raw.undo !== undefined && raw.undo !== NOOP_EFFECT) return null;
  if (raw.redo !== undefined && raw.redo !== NOOP_EFFECT) return null;

  let normalizedType: string | { readonly key: string } | undefined;
  if (raw.type !== undefined) {
    if (typeof raw.type === 'string') {
      if (raw.type.length === 0 || !isSafeObjectKey(raw.type)) return null;
      normalizedType = raw.type;
    } else if (isPlainRecord(raw.type)) {
      if (!isSafeStructuredValue(raw.type)) return null;
      if (
        typeof raw.type.key !== 'string' ||
        raw.type.key.length === 0 ||
        !isSafeObjectKey(raw.type.key)
      ) {
        return null;
      }
      normalizedType = { key: raw.type.key };
    } else {
      return null;
    }
  }

  if (raw.value !== undefined && !isSafeStructuredValue(raw.value)) {
    return null;
  }

  return {
    label: raw.label,
    redo: NOOP_EFFECT,
    ...(normalizedType !== undefined ? { type: normalizedType } : {}),
    undo: NOOP_EFFECT,
    ...(raw.value !== undefined ? { value: cloneValue(raw.value) } : {}),
  };
}

function normalizeHistoryEntry(raw: unknown): HistoryEntry | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.steps)) return null;
  if (!Object.keys(raw).every(isSafeObjectKey)) return null;
  for (const step of raw.steps) {
    if (!isValidStep(step)) return null;
  }

  let effects: RecordedEffect[];
  if (raw.effects === undefined) {
    effects = [];
  } else if (Array.isArray(raw.effects)) {
    effects = [];
    for (const eff of raw.effects) {
      const normalized = normalizeSerializedEffect(eff);
      if (!normalized) return null;
      effects.push(normalized);
    }
  } else {
    return null;
  }

  if (
    raw.timestamp !== undefined &&
    (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))
  ) {
    return null;
  }
  if (
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter)
  ) {
    return null;
  }
  if (raw.origin !== undefined && typeof raw.origin !== 'string') return null;
  if (raw.userId !== undefined && typeof raw.userId !== 'string') return null;
  if (raw.rebased !== undefined && typeof raw.rebased !== 'boolean') {
    return null;
  }

  return {
    effects,
    ...(raw.origin !== undefined ? { origin: raw.origin } : {}),
    ...(raw.rebased !== undefined ? { rebased: raw.rebased } : {}),
    selectionAfter:
      raw.selectionAfter === undefined || raw.selectionAfter === null
        ? null
        : cloneValue(raw.selectionAfter),
    selectionBefore:
      raw.selectionBefore === undefined || raw.selectionBefore === null
        ? null
        : cloneValue(raw.selectionBefore),
    steps: cloneValue(raw.steps as Step[]),
    timestamp: raw.timestamp ?? 0,
    ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
  };
}

function normalizeHistoryStack(raw: readonly unknown[]): HistoryEntry[] | null {
  const out: HistoryEntry[] = [];
  for (const item of raw) {
    const normalized = normalizeHistoryEntry(item);
    if (!normalized) return null;
    out.push(normalized);
  }
  return out;
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  if (!isPlainRecord(snapshot)) return false;
  if (!Object.keys(snapshot).every(isSafeObjectKey)) return false;
  if (snapshot.version !== undefined && snapshot.version !== 9) return false;
  if (
    snapshot.schema !== undefined &&
    (!isPlainRecord(snapshot.schema) || !isSafeStructuredValue(snapshot.schema))
  ) {
    return false;
  }
  if (
    snapshot.revision !== undefined &&
    !isNonNegativeSafeInt(snapshot.revision)
  ) {
    return false;
  }
  if (!Array.isArray(snapshot.undos) || !Array.isArray(snapshot.redos)) {
    return false;
  }
  const limit = Math.max(0, st.maxDepth);
  const slicedUndos = limit === 0 ? [] : snapshot.undos.slice(-limit);
  const slicedRedos = limit === 0 ? [] : snapshot.redos.slice(-limit);
  const trimmedUndos = normalizeHistoryStack(slicedUndos);
  const trimmedRedos = normalizeHistoryStack(slicedRedos);
  if (!trimmedUndos || !trimmedRedos) return false;
  st.undoStack.length = 0;
  st.redoStack.length = 0;
  st.pendingEffects.length = 0;
  st.undoStack.push(...trimmedUndos);
  st.redoStack.push(...trimmedRedos);
  return true;
}

export const History = Object.freeze({
  fromJSON(
    _editor: unknown,
    json: unknown,
    _options?: Readonly<Record<string, unknown>>
  ): HistorySnapshot {
    if (!isPlainRecord(json) || !Object.keys(json).every(isSafeObjectKey)) {
      throw new TypeError('History.fromJSON requires a history JSON object');
    }
    if (json.version !== 9) {
      throw new TypeError('History.fromJSON requires version 9');
    }
    if (
      json.schema !== undefined &&
      (!isPlainRecord(json.schema) || !isSafeStructuredValue(json.schema))
    ) {
      throw new TypeError('History.fromJSON requires a plain schema object');
    }
    if (!Array.isArray(json.undos) || !Array.isArray(json.redos)) {
      throw new TypeError(
        'History.fromJSON requires "undos" and "redos" arrays'
      );
    }
    if (json.revision !== undefined && !isNonNegativeSafeInt(json.revision)) {
      throw new TypeError(
        'History.fromJSON requires a non-negative integer revision'
      );
    }
    const undos = normalizeHistoryStack(json.undos);
    const redos = normalizeHistoryStack(json.redos);
    if (!undos || !redos) {
      throw new TypeError(
        'History.fromJSON encountered malformed history entry'
      );
    }
    return {
      redos,
      revision: typeof json.revision === 'number' ? json.revision : 0,
      schema: json.schema !== undefined ? cloneValue(json.schema) : {},
      undos,
    };
  },
  isHistory(value: unknown): value is HistorySnapshot {
    if (!isPlainRecord(value)) return false;
    return Array.isArray(value.undos) && Array.isArray(value.redos);
  },
  restore(editor: unknown, snapshot: HistorySnapshot): boolean {
    const port = getEditorHistoryPort(editor);
    if (port?.restore) {
      return port.restore(snapshot);
    }
    const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
    return st ? restoreHistoryIntoState(st, snapshot) : false;
  },
  toJSON(editor: unknown): HistoryJSON {
    const port = getEditorHistoryPort(editor);
    if (port?.toJSON) {
      return port.toJSON() as HistoryJSON;
    }
    const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
    return {
      redos: serializeHistoryStack(st?.redoStack ?? []),
      schema: {},
      undos: serializeHistoryStack(st?.undoStack ?? []),
      version: 9,
    };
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
