import {
  type CapabilitySlot,
  type Commit,
  definePlugin,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  invertSteps,
  mapPath,
  mapSelection,
  pathEquals,
  type Selection,
  type Step,
  SyncPolicyPort,
  transformTextSplice,
} from '../core';

export interface HistoryOptions {
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
}

interface RecordedEffect {
  readonly label: string;
  readonly redo: () => void;
  readonly undo: () => void;
}

interface HistoryEntry {
  readonly effects: RecordedEffect[];
  readonly origin?: string;
  selectionAfter: Selection | null;
  selectionBefore: Selection | null;
  steps: Step[];
  timestamp: number;
  readonly userId?: string;
}

export interface HistoryState {
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
  pendingEffects: RecordedEffect[];
  readonly redoStack: HistoryEntry[];
  readonly undoStack: HistoryEntry[];
}

export const HISTORY_CAPABILITY_ID = Symbol.for('platejs.vnext.history');

function mapHistoryStepOverRemote(local: Step, remote: Step): Step[] {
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

  switch (local.kind) {
    case 'spliceText':
    case 'setLeafMarks':
    case 'setProps':
    case 'splitNode':
    case 'joinNodes': {
      const mapped = mapPath(local.path, remote, local.root);
      return mapped ? [{ ...local, path: mapped }] : [];
    }
    case 'spliceChildren': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      let nextIndex = local.index;
      if (
        remote.kind === 'spliceChildren' &&
        remote.root === local.root &&
        pathEquals(remote.path, local.path) &&
        remote.index <= local.index
      ) {
        nextIndex = Math.max(
          remote.index,
          local.index - remote.removed.length + remote.insert.length
        );
      }
      return [{ ...local, index: nextIndex, path: mapped }];
    }
    case 'moveNode': {
      const nextFrom = mapPath(local.from, remote, local.fromRoot);
      const nextTo = mapPath(local.to, remote, local.toRoot);
      if (!nextFrom || !nextTo) return [];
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
    if (
      remote.kind === 'setSelection' ||
      remote.kind === 'setMeta' ||
      remote.kind === 'recordOp'
    ) {
      continue;
    }
    const next: Step[] = [];
    for (const local of out) {
      next.push(...mapHistoryStepOverRemote(local, remote));
    }
    out = next;
  }
  return out;
}

function rebaseStack(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[]
): void {
  for (const entry of stack) {
    entry.steps = rebaseHistoryStepsOverRemote(entry.steps, remoteSteps);
    for (const r of remoteSteps) {
      entry.selectionBefore = mapSelection(entry.selectionBefore, r);
      entry.selectionAfter = mapSelection(entry.selectionAfter, r);
    }
  }
}

function canMergeSpliceText(
  prev: Extract<Step, { kind: 'spliceText' }>,
  cur: Extract<Step, { kind: 'spliceText' }>
): boolean {
  if (prev.root !== cur.root || !pathEquals(prev.path, cur.path)) return false;
  const prevIsInsert = prev.insert.length > 0 && prev.removed.length === 0;
  const curIsInsert = cur.insert.length > 0 && cur.removed.length === 0;
  if (prevIsInsert && curIsInsert) {
    return prev.offset + prev.insert.length === cur.offset;
  }
  const prevIsDelete = prev.removed.length > 0 && prev.insert.length === 0;
  const curIsDelete = cur.removed.length > 0 && cur.insert.length === 0;
  if (prevIsDelete && curIsDelete) {
    // Contiguous backward delete (cur ends at prev.offset) or forward delete (same offset)
    return (
      cur.offset + cur.removed.length === prev.offset ||
      cur.offset === prev.offset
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
        maxDepth,
        mergeWindowMs,
        pendingEffects: [],
        redoStack: [],
        undoStack: [],
      };

      const replay = (entry: HistoryEntry, isUndo: boolean): boolean => {
        const stepsToApply = isUndo ? invertSteps(entry.steps) : entry.steps;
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

      const runEffectsSafely = (entry: HistoryEntry, isUndo: boolean): void => {
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        for (const eff of effects) {
          try {
            if (isUndo) eff.undo();
            else eff.redo();
          } catch {
            // Isolate side-effect errors so already-published history replay cannot brick the stack
          }
        }
      };

      const api: HistoryReplayPortApi = {
        canRedo: () => state.redoStack.length > 0,
        canUndo: () => state.undoStack.length > 0,
        clear: () => {
          state.undoStack.length = 0;
          state.redoStack.length = 0;
          state.pendingEffects.length = 0;
        },
        recordEffect: (label, undo, redo) => {
          state.pendingEffects.push({ label, redo, undo });
        },
        redo: () => {
          const entry = state.redoStack.pop();
          if (!entry) return false;
          let ok = false;
          try {
            ok = replay(entry, false);
          } catch {
            state.redoStack.push(entry);
            return false;
          }
          if (!ok) {
            state.redoStack.push(entry);
            return false;
          }
          state.undoStack.push(entry);
          runEffectsSafely(entry, false);
          return true;
        },
        undo: () => {
          const entry = state.undoStack.pop();
          if (!entry) return false;
          let ok = false;
          try {
            ok = replay(entry, true);
          } catch {
            state.undoStack.push(entry);
            return false;
          }
          if (!ok) {
            state.undoStack.push(entry);
            return false;
          }
          state.redoStack.push(entry);
          runEffectsSafely(entry, true);
          return true;
        },
      };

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
          const isTrustedRemote =
            commit.meta.origin === 'sync:remote' &&
            host.getPort(SyncPolicyPort)?.isApplyingTrustedRemote?.() === true;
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
            now - prev.timestamp <= state.mergeWindowMs &&
            prev.userId === commit.meta.userId &&
            prev.origin === commit.meta.origin &&
            docSteps.length === 1 &&
            curStep.kind === 'spliceText' &&
            prev.steps.length > 0 &&
            prev.steps.every((s) => s.kind === 'spliceText') &&
            prevLast?.kind === 'spliceText' &&
            canMergeSpliceText(prevLast, curStep);

          if (canMerge && prev && prevLast?.kind === 'spliceText') {
            // Coalesce contiguous spliceText into a single canonical step so undo/redo replays O(1)
            const prevIsInsert =
              prevLast.insert.length > 0 && prevLast.removed.length === 0;
            const curIsInsert =
              curStep.insert.length > 0 && curStep.removed.length === 0;
            if (
              prevIsInsert &&
              curIsInsert &&
              prevLast.offset + prevLast.insert.length === curStep.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                insert: prevLast.insert + curStep.insert,
              };
            } else if (
              !prevIsInsert &&
              !curIsInsert &&
              curStep.offset + curStep.removed.length === prevLast.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                offset: curStep.offset,
                removed: curStep.removed + prevLast.removed,
              };
            } else if (
              !prevIsInsert &&
              !curIsInsert &&
              curStep.offset === prevLast.offset
            ) {
              prev.steps[prev.steps.length - 1] = {
                ...prevLast,
                removed: prevLast.removed + curStep.removed,
              };
            } else {
              prev.steps.push(curStep);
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
              steps: docSteps.slice(),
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
          state.undoStack.length = 0;
          state.redoStack.length = 0;
          state.pendingEffects.length = 0;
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
    const getPort = () => editor.getPort(HistoryReplayPort);
    return {
      canRedo: () => getPort()?.canRedo() ?? false,
      canUndo: () => getPort()?.canUndo() ?? false,
      clear: () => {
        getPort()?.clear();
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        getPort()?.recordEffect?.(label, undo, redo);
      },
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
