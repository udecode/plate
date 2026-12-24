import {
  capabilityFacet,
  definePlugin,
  keymap,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
} from '../core';
import { pathEquals, pathStartsWith } from '../core/clone';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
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
  type HistoryConfig,
  type HistoryOptions,
  HistoryRuntimePort,
  type LinearEffect,
  type LinearEntry,
  linearRecorders,
  liveHistoryConfig,
} from './runtime';

const STRUCTURAL =
  /*#__PURE__*/
  new Set('moveNode spliceChildren splitNode joinNodes rootOp'.split(' '));
const structural = (step: Step) => !step.kind || STRUCTURAL.has(step.kind);
const isRec = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object');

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
  return a.root === b.root && pathEquals(a.path, b.path);
}

const isStrictDescendant = (
  path: readonly number[],
  ancestor: readonly number[]
) => path.length > ancestor.length && pathStartsWith(path, ancestor);

function stepConflictsWithSplice(
  step: Step,
  skipPath: readonly number[],
  skipRoot: string | undefined
) {
  const k = step.kind;
  if (k === 'recordOp' || k === 'setMeta' || k === 'setSelection') return false;
  if (k === 'moveNode') {
    return (
      (step.fromRoot === skipRoot && isStrictDescendant(step.from, skipPath)) ||
      (step.toRoot === skipRoot && isStrictDescendant(step.to, skipPath))
    );
  }
  if (!k) return true;
  if (k === 'rootOp') return step.root === skipRoot;
  if (step.root !== skipRoot) return false;
  if (k === 'spliceChildren' || k === 'splitNode') {
    return pathStartsWith(step.path, skipPath);
  }
  if (k === 'joinNodes') {
    return (
      pathStartsWith(step.path, skipPath) ||
      (step.path.length > 0 &&
        pathStartsWith(
          [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) - 1],
          skipPath
        ))
    );
  }
  return k === 'spliceText' || k === 'setProps' || k === 'setLeafMarks'
    ? isStrictDescendant(step.path, skipPath)
    : true;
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
        pathStartsWith(curPath, replayStep.from)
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
      const first = undo ? 'selectionAfter' : 'selectionBefore';
      const second = undo ? 'selectionBefore' : 'selectionAfter';
      entry[first] = mapSelection(entry[first], stepAt(startPath, startRoot));
      if (absorbed) return;
      entry[second] = mapSelection(entry[second], stepAt(curPath, curRoot));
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
      const inv = host.steps.invertSteps;
      const maxLimit = (v?: number) =>
        Math.max(0, Math.floor(v ?? options.maxDepth ?? 100));
      const invoke = (fn: () => void) => {
        try {
          fn();
        } catch (error) {
          host.reportError?.(error);
        }
      };
      const notify = () => listeners.forEach(invoke);
      const resetStacks = () => {
        effects.length = 0;
        undoStack.length = 0;
        redoStack.length = 0;
      };
      const clear = () => {
        resetStacks();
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
          const steps = undo ? inv(entry.steps) : entry.steps.slice();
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
      const mapEffects = (efs: LinearEffect[]) =>
        efs.map(({ label }) => ({ label }));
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
          effects: mapEffects(entry.effects),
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
        effects: mapEffects(efs),
        ...(v.origin !== undefined && { origin: v.origin }),
        selectionAfter,
        selectionBefore,
        steps: invert ? inv(steps) : steps,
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
          if (
            !isRec(snapshot) ||
            !Array.isArray(snapshot.undos) ||
            !Array.isArray(snapshot.redos)
          ) {
            return false;
          }
          const limit = maxLimit(getCfg()?.maxDepth);
          const toEntry = (raw: unknown, invert: boolean): LinearEntry => {
            const r = isRec(raw) ? raw : {};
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
              steps: invert ? inv(rawSteps) : rawSteps,
              view: {
                id,
                origin: typeof r.origin === 'string' ? r.origin : undefined,
                timestamp: typeof r.timestamp === 'number' ? r.timestamp : 0,
                userId: typeof r.userId === 'string' ? r.userId : undefined,
              },
            };
          };
          resetStacks();
          if (limit > 0) {
            undoStack.push(
              ...snapshot.undos.slice(-limit).map((e) => toEntry(e, true))
            );
            redoStack.push(
              ...snapshot.redos.slice(-limit).map((e) => toEntry(e, false))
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
              const steps = isUndo ? inv(stack[i].steps) : stack[i].steps;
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
        onAbort: () => {
          effects.length = 0;
        },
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
          const hostEditor = host.getEditor?.() as Editor | undefined;
          const records = (
            hostEditor
              ? EDITOR_INTERNALS.get(hostEditor)?.getSchemaConfig?.()
              : undefined
          )?.records as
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
            const runBoth = <T>(
              fn: (
                s: LinearEntry[],
                u: boolean,
                c: T,
                steps: SessionHost['steps']
              ) => void,
              c: T
            ) => {
              fn(undoStack, true, c, host.steps);
              fn(redoStack, false, c, host.steps);
            };
            for (const change of steps) {
              if (
                change.kind === 'spliceChildren' ||
                change.kind === 'setProps' ||
                change.kind === 'setLeafMarks'
              ) {
                runBoth(applySkippedTarget, change);
              } else if (structural(change)) {
                clear();
                return;
              } else if (change.kind === 'spliceText') {
                runBoth(mapSkippedText, change);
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
          const limit = maxLimit(maxDepth);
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

const replayKey =
  (m: 'redo' | 'undo') =>
  ({ editor }: { editor: Editor }) =>
    editor.getPort(HistoryReplayPort)?.[m]() ?? false;

/** Group adjacent edits into a bounded, session-owned undo and redo history. */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin<HistoryOptions>({
    build: ({ options }) => {
      const redo = replayKey('redo');
      const cfgInit = {
        maxDepth: options.maxDepth ?? 100,
        newBatchDelay: options.mergeWindowMs ?? 500,
        ...options.initialState,
      };
      return [
        provide(capabilityFacet, linearHistory(options)),
        provide(pluginStoreFacet, {
          initialState: {
            ignoredOrigins: null as readonly string[] | null,
            trackedOrigins: null as readonly string[] | null,
            ...cfgInit,
          },
          key: 'history',
        }),
        provide(lifecycleFacet, {
          key: 'history',
          mount: ({ editor, getStore }) => {
            const store = getStore?.<HistoryConfig>('history');
            if (!store) return;
            liveHistoryConfig.set(editor, store);
            store.set(cfgInit);
          },
        }),
        keymap('history', {
          'Mod+Shift+z': redo,
          'Mod+y': redo,
          'Mod+z': replayKey('undo'),
        }),
      ];
    },
    key: 'history',
    options: defaults,
  });
