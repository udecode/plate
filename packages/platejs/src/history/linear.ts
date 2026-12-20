import {
  type CapabilitySlot,
  definePlugin,
  type Editor,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  type Step,
} from '../core';
import {
  HISTORY_CAPABILITY_ID,
  HistoryRuntimePort,
  type LinearEffect,
  type LinearEntry,
  linearRecorders,
} from './runtime';

function mergeText(
  steps: Step[],
  current: Extract<Step, { kind: 'spliceText' }>
) {
  const previous = steps.at(-1);
  if (
    previous?.kind !== 'spliceText' ||
    previous.root !== current.root ||
    previous.path.join(',') !== current.path.join(',')
  ) {
    return false;
  }
  const { offset, insert, removed } = current;
  if (
    !previous.removed &&
    !removed &&
    previous.offset + previous.insert.length === offset
  ) {
    steps[steps.length - 1] = { ...previous, insert: previous.insert + insert };
  } else if (
    !previous.insert &&
    !insert &&
    (offset + removed.length === previous.offset || offset === previous.offset)
  ) {
    steps[steps.length - 1] = {
      ...current,
      removed:
        offset === previous.offset
          ? previous.removed + removed
          : removed + previous.removed,
    };
  } else return false;
  return true;
}

const defaults = { maxDepth: 100, mergeWindowMs: 500 };

function linearHistory(
  options: typeof defaults
): CapabilitySlot<unknown, HistoryReplayPortApi> {
  return {
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
    hookMask: HOOK_ON_COMMIT | HOOK_PREPARE_COMMIT,
    createSessionState(host) {
      // Sync and explicit collaboration register before the recorder mounts.
      const runtime = host.getPort(HistoryRuntimePort);
      if (runtime) return runtime.create(options).createSessionState(host);

      const undoStack: LinearEntry[] = [];
      const redoStack: LinearEntry[] = [];
      const effects: LinearEffect[] = [];
      const listeners = new Set<() => void>();
      let pending: 'undo' | 'redo' | null = null;
      let separate = false;
      let id = 0;
      const invoke = (fn: () => void) => {
        try {
          fn();
        } catch (error) {
          host.reportError?.(error);
        }
      };
      const notify = () => listeners.forEach(invoke);
      const discardEffects = () => {
        effects.length = 0;
      };
      const clear = () => {
        discardEffects();
        undoStack.length = 0;
        redoStack.length = 0;
        notify();
      };
      const can = (stack: LinearEntry[]) =>
        stack.length > 0 && host.canMutate?.() !== false;
      const replay = (undo: boolean) => {
        const from = undo ? undoStack : redoStack;
        const to = undo ? redoStack : undoStack;
        const entry = from.at(-1);
        if (pending || !entry || !can(from)) return false;
        pending = undo ? 'undo' : 'redo';
        try {
          const next = undo ? entry.selectionBefore : entry.selectionAfter;
          const steps = undo
            ? host.steps.invertSteps(entry.steps)
            : entry.steps.slice();
          steps.push({ kind: 'setSelection', next, prev: host.getSelection() });
          if (
            !host.applySteps(steps, {
              origin: `history:${pending}`,
              save: false,
              tags: ['historic'],
            })
          ) {
            return false;
          }
          from.pop();
          to.push(entry);
          separate = true;
          for (const effect of undo
            ? entry.effects.toReversed()
            : entry.effects) {
            invoke(effect[pending]);
          }
          return true;
        } catch (error) {
          host.reportError?.(error);
          return false;
        } finally {
          pending = null;
          notify();
        }
      };
      const view = (entry: LinearEntry) => ({
        ...entry.view,
        effects: entry.effects.map(({ label }) => ({ label })),
      });
      const api: HistoryReplayPortApi = {
        canRedo: () => can(redoStack),
        canUndo: () => can(undoStack),
        clear,
        getSnapshot: () => ({
          pending: () => pending,
          redos: redoStack.map(view),
          undos: undoStack.map(view),
        }),
        recordEffect(label, undo, redo) {
          effects.push({ label, undo, redo });
        },
        redo: () => replay(false),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        undo: () => replay(true),
      };
      host.registerPort(HistoryReplayPort, api);
      const instance = {
        api,
        state: { undoStack, redoStack },
        onAbort: discardEffects,
        onDestroy() {
          listeners.clear();
          clear();
        },
        onCommit(commit: import('../core').Commit) {
          const recorded = effects.splice(0);
          if (pending || commit.sessionSwapped) return;
          if (commit.replaced) {
            clear();
            return;
          }
          const { meta, tags, selectionBefore, selectionAfter } = commit;
          const steps = commit.steps.filter(
            (step) => step.kind !== 'setSelection'
          );
          if (!steps.length) return;
          if (
            meta.save === false ||
            meta.skipHistory ||
            meta.history === false ||
            tags.includes('history-skip')
          ) {
            separate = true;
            const { mapSelection, mapPoint, mapPath } = host.steps;
            for (const change of steps) {
              for (const stack of [undoStack, redoStack]) {
                let kept = 0;
                for (const entry of stack) {
                  entry.selectionBefore = mapSelection(
                    entry.selectionBefore,
                    change
                  );
                  entry.selectionAfter = mapSelection(
                    entry.selectionAfter,
                    change
                  );
                  const mapped = entry.steps.flatMap((step): Step[] => {
                    if (!('path' in step)) return [step];
                    const target =
                      step.kind === 'spliceText'
                        ? mapPoint(step, change, step.root)
                        : { path: mapPath(step.path, change, step.root) };
                    if (!target?.path) return [];
                    // A skipped edit inside the replay span invalidates its
                    // preimage, even if the remaining text happens to match.
                    if (step.kind === 'spliceText' && 'offset' in target) {
                      const { length } =
                        stack === undoStack ? step.insert : step.removed;
                      if (
                        length &&
                        mapPoint(
                          { ...step, offset: step.offset + length },
                          change,
                          step.root,
                          -1
                        )?.offset !==
                          target.offset + length
                      ) {
                        return [];
                      }
                    }
                    return [{ ...step, ...target } as Step];
                  });
                  if (mapped.length === entry.steps.length) {
                    entry.steps = mapped;
                    stack[kept] = entry;
                    kept += 1;
                  }
                }
                stack.length = kept;
              }
            }
            notify();
            return;
          }
          const { maxDepth, mergeWindowMs: delay } = options;
          const previous = undoStack.at(-1);
          const { origin, merge } = meta;
          const timestamp = Date.now();
          const userId = meta.userId ?? host.userId;
          const isolate = tags.includes('history-isolate');
          const group =
            previous &&
            !separate &&
            !isolate &&
            !tags.includes('history-push') &&
            merge !== false &&
            previous.view.userId === userId &&
            previous.view.origin === origin &&
            (merge ||
              (delay > 0 && timestamp - previous.view.timestamp <= delay)) &&
            (steps.length === 1 && steps[0].kind === 'spliceText'
              ? mergeText(previous.steps, steps[0])
              : merge && previous.steps.push(...steps));
          if (group) {
            previous.effects.push(...recorded);
            previous.view = { ...previous.view, timestamp };
            previous.selectionAfter = selectionAfter;
          } else {
            id += 1;
            undoStack.push({
              effects: recorded,
              view: { id, origin, timestamp, userId },
              selectionAfter,
              selectionBefore,
              steps,
            });
          }
          separate = isolate;
          undoStack.splice(0, undoStack.length - Math.floor(maxDepth));
          redoStack.length = 0;
          notify();
        },
      };
      linearRecorders.set(api, { instance, host, options, listeners, effects });
      return instance;
    },
  };
}

const undo = ({ editor }: { editor: Editor }) =>
  editor.getPort(HistoryReplayPort)?.undo() ?? false;
const redo = ({ editor }: { editor: Editor }) =>
  editor.getPort(HistoryReplayPort)?.redo() ?? false;

/** Group adjacent edits into a bounded, session-owned undo and redo history. */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'history',
    options: defaults,
    capabilities: (options) => [linearHistory(options)],
    commands: (ctx) => ({ undo: () => undo(ctx), redo: () => redo(ctx) }),
    api: ({ editor }) => {
      const current = () => editor.getPort(HistoryReplayPort);
      return {
        canRedo: () => current()?.canRedo() ?? false,
        canUndo: () => current()?.canUndo() ?? false,
        clear: () => current()?.clear(),
        getSnapshot: () => current()?.getSnapshot?.(),
        recordEffect: (label: string, onUndo: () => void, onRedo: () => void) =>
          current()?.recordEffect?.(label, onUndo, onRedo),
        redo: () => redo({ editor }),
        undo: () => undo({ editor }),
        subscribe: (fn: () => void) => current()?.subscribe?.(fn),
      };
    },
    shortcuts: { 'Mod+z': undo, 'Mod+Shift+z': redo, 'Mod+y': redo },
  });
