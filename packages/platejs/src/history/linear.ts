import { definePlugin } from '../core/define-plugin';
import type { Editor } from '../core/editor-types';
import {
  type CapabilitySlot,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  type SessionHost,
} from '../core/ports';
import { runWithTrustedInternalOrigin } from '../core/trusted-remote';
import type { Step } from '../core/types';
import {
  HISTORY_CAPABILITY_ID,
  HistoryRuntimePort,
  type LinearEffect,
  type LinearEntry,
  linearRecorders,
} from './runtime';

function structural(step: Step) {
  return (
    step.kind === 'moveNode' ||
    step.kind === 'spliceChildren' ||
    step.kind === 'splitNode' ||
    step.kind === 'joinNodes' ||
    step.kind === 'rootOp' ||
    !step.kind
  );
}

type TextStep = Extract<Step, { kind: 'spliceText' }>;
type PropsStep = Extract<Step, { kind: 'setProps' }>;

function sameTarget(
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
) {
  return a.root === b.root && a.path.join(',') === b.path.join(',');
}

function shift(step: TextStep, by: TextStep) {
  return {
    ...step,
    offset: step.offset + by.insert.length - by.removed.length,
  };
}

function mapSkippedText(
  stack: LinearEntry[],
  undo: boolean,
  change: TextStep,
  { mapSelection, invertSteps }: SessionHost['steps']
) {
  // Each older entry uses coordinates from before the newer replay steps.
  let skipped = change;
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    const replaySteps = undo ? invertSteps(entry.steps) : entry.steps;
    const start = skipped;
    const mapped: Step[] = [];
    for (let step of replaySteps) {
      if (structural(step)) break;
      if (step.kind === 'spliceText' && sameTarget(step, skipped)) {
        if (skipped.offset + skipped.removed.length <= step.offset) {
          step = shift(step, skipped);
        } else if (step.offset + step.removed.length <= skipped.offset) {
          skipped = shift(skipped, step);
        } else break;
      }
      mapped.push(step);
    }
    if (mapped.length !== replaySteps.length) {
      stack.splice(0, i + 1);
      return;
    }
    entry.selectionBefore = mapSelection(
      entry.selectionBefore,
      undo ? skipped : start
    );
    entry.selectionAfter = mapSelection(
      entry.selectionAfter,
      undo ? start : skipped
    );
    entry.steps = undo ? invertSteps(mapped) : mapped;
  }
}

function mergeText(steps: Step[], current: TextStep) {
  const previous = steps.at(-1);
  if (previous?.kind !== 'spliceText' || !sameTarget(previous, current)) {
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

function mergeProps(previous: Step[], current: Step[]) {
  if (previous.length !== current.length) return false;
  const keys = (s: PropsStep) =>
    Object.keys({ ...s.prev, ...s.next })
      .sort()
      .join('\0');
  const merged = previous.map((prev, i) => {
    const cur = current[i];
    if (
      prev.kind !== 'setProps' ||
      cur.kind !== 'setProps' ||
      !sameTarget(prev, cur)
    ) {
      return null;
    }
    const k = keys(prev);
    return k && k === keys(cur) ? { ...prev, next: { ...cur.next } } : null;
  });
  if (merged.includes(null)) return false;
  previous.splice(0, previous.length, ...(merged as PropsStep[]));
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
          const origin = `history:${pending}`;
          if (
            !runWithTrustedInternalOrigin(host, origin, () =>
              host.applySteps(steps, {
                origin,
                save: false,
                tags: ['historic'],
              })
            )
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
            // Linear history has no structural rebaser. Replaying a parent path
            // alone would leave sibling indexes and move endpoints stale.
            if (steps.some(structural)) {
              clear();
              return;
            }
            for (const change of steps) {
              if (change.kind !== 'spliceText') continue;
              mapSkippedText(undoStack, true, change, host.steps);
              mapSkippedText(redoStack, false, change, host.steps);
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
              ? mergeText(previous.steps, steps[0]) ||
                Boolean(
                  merge &&
                  !previous.steps.some(structural) &&
                  previous.steps.push(...steps)
                )
              : (!recorded.length &&
                  !previous.effects.length &&
                  mergeProps(previous.steps, steps)) ||
                Boolean(merge && previous.steps.push(...steps)));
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
