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
import type { HistoryEntryView, Step } from '../core/types';
import {
  HISTORY_CAPABILITY_ID,
  type HistoryOptions,
  HistoryRuntimePort,
  type LinearEffect,
  type LinearEntry,
  linearRecorders,
  liveHistoryConfig,
} from './runtime';

const STRUCTURAL = new Set(
  'moveNode spliceChildren splitNode joinNodes rootOp'.split(' ')
);
const structural = (step: Step) => !step.kind || STRUCTURAL.has(step.kind);

type TextStep = Extract<Step, { kind: 'spliceText' }>;
type PropsStep = Extract<Step, { kind: 'setProps' }>;
type TargetStep = Extract<
  Step,
  { kind: 'setLeafMarks' | 'setProps' | 'spliceChildren' }
>;

function sameTarget(
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
) {
  return a.root === b.root && a.path.join(',') === b.path.join(',');
}

function samePath(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function isStrictDescendant(
  path: readonly number[],
  ancestor: readonly number[]
) {
  if (path.length <= ancestor.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (path[i] !== ancestor[i]) return false;
  }
  return true;
}

function stepConflictsWithSplice(
  step: Step,
  skipPath: readonly number[],
  skipRoot: string | undefined
) {
  switch (step.kind) {
    case 'spliceChildren':
    case 'splitNode': {
      return (
        step.root === skipRoot &&
        (samePath(step.path, skipPath) ||
          isStrictDescendant(step.path, skipPath))
      );
    }
    case 'joinNodes': {
      if (step.root !== skipRoot) return false;
      if (
        samePath(step.path, skipPath) ||
        isStrictDescendant(step.path, skipPath)
      ) {
        return true;
      }
      if (!step.path.length) return false;
      const prevSibling = [
        ...step.path.slice(0, -1),
        (step.path.at(-1) ?? 0) - 1,
      ];
      return (
        samePath(prevSibling, skipPath) ||
        isStrictDescendant(prevSibling, skipPath)
      );
    }
    case 'spliceText':
    case 'setProps':
    case 'setLeafMarks': {
      return step.root === skipRoot && isStrictDescendant(step.path, skipPath);
    }
    case 'moveNode': {
      return (
        (step.fromRoot === skipRoot &&
          isStrictDescendant(step.from, skipPath)) ||
        (step.toRoot === skipRoot && isStrictDescendant(step.to, skipPath))
      );
    }
    case 'rootOp': {
      return step.root === skipRoot;
    }
    case 'recordOp':
    case 'setMeta':
    case 'setSelection': {
      return false;
    }
    default: {
      return true;
    }
  }
}

function applySkippedTarget(
  stack: LinearEntry[],
  undo: boolean,
  change: TargetStep,
  { applyStep, invertSteps, mapPath, mapSelection }: SessionHost['steps']
) {
  let curPath = change.path;
  let curRoot = change.root;
  const isSplice = change.kind === 'spliceChildren';
  const stepAt = (path: readonly number[], root: string | undefined) =>
    path === change.path && root === change.root
      ? change
      : ({ ...change, path, root } as TargetStep);
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i];
    const startPath = curPath;
    const startRoot = curRoot;
    let absorbed = false;
    let conflicted = false;
    const count = entry.steps.length;
    for (let stepIdx = 0; stepIdx < count; stepIdx += 1) {
      const idx = undo ? count - 1 - stepIdx : stepIdx;
      const origStep = entry.steps[idx];
      if (
        origStep.kind === 'spliceChildren' &&
        origStep.root === curRoot &&
        isStrictDescendant(curPath, origStep.path)
      ) {
        const nodes = undo ? origStep.insert : origStep.removed;
        const depth = origStep.path.length;
        const offset = curPath[depth] - origStep.index;
        if (offset >= 0 && offset < nodes.length) {
          const { root: _root, ...rel } = stepAt(curPath, curRoot);
          try {
            const updated = applyStep(
              { children: [nodes[offset]] },
              {
                ...rel,
                path: [0, ...curPath.slice(depth + 1)],
              }
            ).children[0];
            if (!updated) {
              conflicted = true;
              break;
            }
            const nextNodes = nodes.map((n, k) => (k === offset ? updated : n));
            entry.steps[idx] = undo
              ? { ...origStep, insert: nextNodes }
              : { ...origStep, removed: nextNodes };
            absorbed = true;
            break;
          } catch {
            conflicted = true;
            break;
          }
        }
      }
      const replayStep = undo ? invertSteps([origStep])[0] : origStep;
      if (isSplice && stepConflictsWithSplice(replayStep, curPath, curRoot)) {
        conflicted = true;
        break;
      }
      const nextPath = mapPath(curPath, replayStep, curRoot);
      if (!nextPath) {
        conflicted = isSplice || !undo;
        absorbed = !conflicted;
        break;
      }
      const nextRoot =
        replayStep.kind === 'moveNode' &&
        replayStep.fromRoot === curRoot &&
        (samePath(curPath, replayStep.from) ||
          isStrictDescendant(curPath, replayStep.from))
          ? replayStep.toRoot
          : curRoot;
      curPath = nextPath;
      curRoot = nextRoot;
    }
    if (conflicted) {
      stack.splice(0, i + 1);
      return;
    }
    if (isSplice) {
      if (undo) {
        entry.selectionAfter = mapSelection(
          entry.selectionAfter,
          stepAt(startPath, startRoot)
        );
        if (absorbed) return;
        entry.selectionBefore = mapSelection(
          entry.selectionBefore,
          stepAt(curPath, curRoot)
        );
      } else {
        entry.selectionBefore = mapSelection(
          entry.selectionBefore,
          stepAt(startPath, startRoot)
        );
        if (absorbed) return;
        entry.selectionAfter = mapSelection(
          entry.selectionAfter,
          stepAt(curPath, curRoot)
        );
      }
    } else if (absorbed) {
      return;
    }
  }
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

const defaults: HistoryOptions = { maxDepth: 100, mergeWindowMs: 500 };

function linearHistory(
  options: HistoryOptions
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
      const viewCache = new WeakMap<
        LinearEntry,
        {
          readonly effectsCount: number;
          readonly src: LinearEntry['view'];
          readonly view: HistoryEntryView;
        }
      >();
      const view = (entry: LinearEntry): HistoryEntryView => {
        const cached = viewCache.get(entry);
        if (
          cached &&
          cached.src === entry.view &&
          cached.effectsCount === entry.effects.length
        ) {
          return cached.view;
        }
        const next: HistoryEntryView = {
          ...entry.view,
          effects: entry.effects.map(({ label }) => ({ label })),
        };
        viewCache.set(entry, {
          effectsCount: entry.effects.length,
          src: entry.view,
          view: next,
        });
        return next;
      };
      const serializeEntry = (
        {
          effects: efs,
          selectionAfter,
          selectionBefore,
          steps,
          view: v,
        }: LinearEntry,
        invert: boolean
      ) => ({
        effects: efs.map(({ label }) => ({ label })),
        ...(v.origin !== undefined && { origin: v.origin }),
        selectionAfter,
        selectionBefore,
        steps: invert ? host.steps.invertSteps(steps) : steps,
        timestamp: v.timestamp,
        ...(v.userId !== undefined && { userId: v.userId }),
      });
      const getPending = () => pending;
      const getCfg = () =>
        liveHistoryConfig.get(host.getEditor?.() as object)?.get();
      const api: HistoryReplayPortApi = {
        canRedo: () => can(redoStack),
        canUndo: () => can(undoStack),
        clear,
        getSnapshot: () => ({
          pending: getPending,
          redos: redoStack.map(view),
          undos: undoStack.map(view),
        }),
        recordEffect(label, undo, redo) {
          effects.push({ label, undo, redo });
        },
        redo: () => replay(false),
        restore(snapshot: unknown) {
          const snap = snapshot as { redos?: unknown; undos?: unknown } | null;
          if (
            !snap ||
            typeof snap !== 'object' ||
            !Array.isArray(snap.undos) ||
            !Array.isArray(snap.redos)
          ) {
            return false;
          }
          const limit = Math.max(
            0,
            Math.floor(getCfg()?.maxDepth ?? options.maxDepth ?? 100)
          );
          const toEntry = (raw: unknown, invert: boolean): LinearEntry => {
            const r = (raw && typeof raw === 'object' ? raw : {}) as Record<
              string,
              unknown
            >;
            const rawSteps = Array.isArray(r.steps)
              ? (r.steps as Step[]).slice()
              : [];
            id += 1;
            return {
              effects: [],
              selectionAfter:
                (r.selectionAfter as LinearEntry['selectionAfter']) ?? null,
              selectionBefore:
                (r.selectionBefore as LinearEntry['selectionBefore']) ?? null,
              steps: invert ? host.steps.invertSteps(rawSteps) : rawSteps,
              view: {
                id,
                origin: typeof r.origin === 'string' ? r.origin : undefined,
                timestamp: typeof r.timestamp === 'number' ? r.timestamp : 0,
                userId: typeof r.userId === 'string' ? r.userId : undefined,
              },
            };
          };
          discardEffects();
          undoStack.length = 0;
          redoStack.length = 0;
          if (limit > 0) {
            undoStack.push(
              ...snap.undos.slice(-limit).map((e) => toEntry(e, true))
            );
            redoStack.push(
              ...snap.redos.slice(-limit).map((e) => toEntry(e, false))
            );
          }
          const baseCopies = Object.keys(
            host.getValue().records?.['ink-copies'] ?? {}
          );
          for (const [stack, isUndo] of [
            [undoStack, true],
            [redoStack, false],
          ] as const) {
            const copies = new Set(baseCopies);
            for (let i = stack.length - 1; i >= 0; i -= 1) {
              const steps = isUndo
                ? host.steps.invertSteps(stack[i].steps)
                : stack[i].steps;
              let invalid = false;
              for (const step of steps) {
                if (step.kind !== 'recordOp') continue;
                if (step.collection === 'ink-copies') {
                  if (step.next === undefined) copies.delete(step.id);
                  else copies.add(step.id);
                } else if (
                  step.collection === 'ink-marks' &&
                  typeof (step.next as { copies?: unknown } | null)?.copies ===
                    'string' &&
                  (step.next as { copies: string }).copies
                    .split(' ')
                    .some((cid) => !copies.has(cid))
                ) {
                  invalid = true;
                }
              }
              if (invalid) {
                stack.splice(0, i + 1);
                break;
              }
            }
          }
          separate = true;
          notify();
          return true;
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        toJSON: () => ({
          redos: redoStack.map((e) => serializeEntry(e, false)),
          schema: {},
          undos: undoStack.map((e) => serializeEntry(e, true)),
          version: 9,
        }),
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
          const records = (host.getEditor?.() as Editor | undefined)?.kit
            .schemaConfig?.records as
            | Record<string, { readonly history?: string }>
            | undefined;
          const steps = commit.steps.filter((step) => {
            if (step.kind === 'setSelection') return false;
            if (step.kind !== 'recordOp') return true;
            if (
              step.collection === 'ink-rounds' ||
              (step.collection === 'ink-copies' && step.prev === undefined)
            ) {
              return false;
            }
            return records?.[step.collection]?.history !== 'retain';
          });
          if (!steps.length) return;
          if (
            meta.save === false ||
            meta.skipHistory ||
            meta.history === false ||
            tags.includes('history-skip')
          ) {
            separate = true;
            for (const change of steps) {
              if (
                change.kind === 'spliceChildren' ||
                change.kind === 'setProps' ||
                change.kind === 'setLeafMarks'
              ) {
                applySkippedTarget(undoStack, true, change, host.steps);
                applySkippedTarget(redoStack, false, change, host.steps);
              } else if (structural(change)) {
                clear();
                return;
              } else if (change.kind === 'spliceText') {
                mapSkippedText(undoStack, true, change, host.steps);
                mapSkippedText(redoStack, false, change, host.steps);
              }
            }
            notify();
            return;
          }
          const cfg = getCfg();
          const maxDepth = cfg?.maxDepth ?? options.maxDepth ?? 100;
          const delay = cfg?.newBatchDelay ?? options.mergeWindowMs ?? 500;
          const { origin } = meta;
          const merge =
            meta.merge ?? (tags.includes('history-merge') ? true : undefined);
          if (
            (origin !== undefined && cfg?.ignoredOrigins?.includes(origin)) ||
            (cfg?.trackedOrigins &&
              (origin === undefined || !cfg.trackedOrigins.includes(origin)))
          ) {
            return;
          }
          const previous = undoStack.at(-1);
          const timestamp = Date.now();
          const userId = meta.userId ?? host.userId;
          const isNormalizeMerge =
            merge === true &&
            typeof origin === 'string' &&
            origin.startsWith('normalize:');
          const isolate = tags.includes('history-isolate');
          const newBatch =
            meta.history === 'new-batch' || tags.includes('history-push');
          const group =
            previous &&
            !separate &&
            !isolate &&
            !newBatch &&
            merge !== false &&
            (isNormalizeMerge ||
              (previous.view.userId === userId &&
                previous.view.origin === origin)) &&
            (merge ||
              (delay > 0 && timestamp - previous.view.timestamp <= delay)) &&
            (steps.length === 1 && steps[0].kind === 'spliceText'
              ? mergeText(previous.steps, steps[0]) ||
                Boolean(
                  merge &&
                  (isNormalizeMerge || !previous.steps.some(structural)) &&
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
          const limit = Math.max(0, Math.floor(maxDepth));
          if (undoStack.length > limit) {
            undoStack.splice(0, undoStack.length - limit);
          }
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
