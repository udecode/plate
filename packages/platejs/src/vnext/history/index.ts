import {
  type CapabilitySlot,
  type Commit,
  definePlugin,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  invertSteps,
  pathEquals,
  type Selection,
  type Step,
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
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly steps: Step[];
  readonly timestamp: number;
}

export interface HistoryState {
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
  pendingEffects: RecordedEffect[];
  readonly redoStack: HistoryEntry[];
  readonly undoStack: HistoryEntry[];
}

export const HISTORY_CAPABILITY_ID = Symbol.for('platejs.vnext.history');

export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const maxDepth = options.maxDepth ?? 200;
  const mergeWindowMs = options.mergeWindowMs ?? 500;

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
        if (!committed) return false;
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        for (const eff of effects) {
          if (isUndo) eff.undo();
          else eff.redo();
        }
        return true;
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
          try {
            const ok = replay(entry, false);
            if (ok) state.undoStack.push(entry);
            else state.redoStack.push(entry);
            return ok;
          } catch {
            state.redoStack.push(entry);
            return false;
          }
        },
        undo: () => {
          const entry = state.undoStack.pop();
          if (!entry) return false;
          try {
            const ok = replay(entry, true);
            if (ok) state.redoStack.push(entry);
            else state.undoStack.push(entry);
            return ok;
          } catch {
            state.undoStack.push(entry);
            return false;
          }
        },
      };

      host.registerPort(HistoryReplayPort, api);

      return {
        api,
        onAbort: () => {
          state.pendingEffects.length = 0;
        },
        onCommit: (commit: Commit) => {
          if (
            commit.meta.save === false ||
            commit.meta.origin === 'history:undo' ||
            commit.meta.origin === 'history:redo' ||
            commit.meta.origin === 'sync:remote' ||
            commit.meta.origin === 'session:swap'
          ) {
            state.pendingEffects.length = 0;
            return;
          }
          const docSteps = commit.steps.filter(
            (s) => s.kind !== 'setSelection'
          );
          if (docSteps.length === 0) {
            state.pendingEffects.length = 0;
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
            docSteps.length === 1 &&
            curStep.kind === 'spliceText' &&
            prev.steps.length > 0 &&
            prev.steps.every((s) => s.kind === 'spliceText') &&
            prevLast?.kind === 'spliceText' &&
            prevLast.root === curStep.root &&
            pathEquals(prevLast.path, curStep.path);

          if (canMerge && prev) {
            prev.steps.push(curStep);
            prev.effects.push(...effects);
            (prev as { selectionAfter: Selection | null }).selectionAfter =
              commit.selectionAfter;
            (prev as { timestamp: number }).timestamp = now;
          } else {
            state.undoStack.push({
              effects,
              selectionAfter: commit.selectionAfter,
              selectionBefore: commit.selectionBefore,
              steps: docSteps.slice(),
              timestamp: now,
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
