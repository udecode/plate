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
import { advanceTarget } from '../core/step-mapping';
import { runWithTrustedInternalOrigin } from '../core/trusted-remote';
import type { HistoryEntryView, Path, Step } from '../core/types';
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

type TextStep = Extract<Step, { kind: 'spliceText' }>;
type PropsStep = Extract<Step, { kind: 'setProps' }>;
type TargetStep = Extract<
  Step,
  { kind: 'setLeafMarks' | 'setProps' | 'spliceChildren' }
>;

const EMPTY_FX: ReadonlyArray<{ readonly label: string }> = [];
const isStruct = (s: Step) =>
  !s.kind ||
  s.kind === 'moveNode' ||
  s.kind === 'spliceChildren' ||
  s.kind === 'splitNode' ||
  s.kind === 'joinNodes' ||
  s.kind === 'rootOp';
const sameTarget = (
  a: { readonly path: Path; readonly root?: string },
  b: { readonly path: Path; readonly root?: string }
) => a.root === b.root && pathEquals(a.path, b.path);
const isChild = (p: Path, anc: Path) =>
  p.length > anc.length && pathStartsWith(p, anc);
const shiftText = (a: TextStep, b: TextStep): TextStep => ({
  ...a,
  offset: a.offset + b.insert.length - b.removed.length,
});

const hitsSplice = (s: Step, p: Path, r?: string) =>
  s.kind === 'moveNode'
    ? (s.fromRoot === r && isChild(s.from, p)) ||
      (s.toRoot === r && isChild(s.to, p))
    : 'path' in s &&
      s.root === r &&
      (isStruct(s)
        ? pathStartsWith(s.path, p) ||
          (s.kind === 'joinNodes' &&
            s.path.length > 0 &&
            pathStartsWith(
              s.path.with(s.path.length - 1, (s.path.at(-1) ?? 0) - 1),
              p
            ))
        : isChild(s.path, p));

function mapSkipped(
  stack: LinearEntry[],
  undo: boolean,
  change: TargetStep | TextStep,
  { applyStep, invertSteps, mapSelection }: SessionHost['steps']
) {
  const isText = change.kind === 'spliceText';
  const isSplice = change.kind === 'spliceChildren';
  let curText = change as TextStep;
  const target: [Path, string | undefined] = [change.path, change.root];
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const e = stack[i];
    if (isText) {
      const steps = undo ? invertSteps(e.steps) : e.steps;
      const start = curText;
      const out: Step[] = [];
      for (let s of steps) {
        if (isStruct(s)) break;
        if (s.kind === 'spliceText' && sameTarget(s, curText)) {
          if (curText.offset + curText.removed.length <= s.offset) {
            s = shiftText(s, curText);
          } else if (s.offset + s.removed.length <= curText.offset) {
            curText = shiftText(curText, s);
          } else break;
        }
        out.push(s);
      }
      if (out.length !== steps.length) {
        stack.splice(0, i + 1);
        return;
      }
      e.selectionBefore = mapSelection(
        e.selectionBefore,
        undo ? curText : start
      );
      e.selectionAfter = mapSelection(e.selectionAfter, undo ? start : curText);
      e.steps = undo ? invertSteps(out) : out;
      continue;
    }

    const start = isSplice
      ? { ...change, path: target[0], root: target[1] }
      : null;
    // 1 = absorbed, 2 = conflict
    let state = 0;
    const { steps } = e;
    for (let k = 0; k < steps.length; k += 1) {
      const idx = undo ? steps.length - 1 - k : k;
      const orig = steps[idx];
      if (
        orig.kind === 'spliceChildren' &&
        orig.root === target[1] &&
        isChild(target[0], orig.path)
      ) {
        const nodes = undo ? orig.insert : orig.removed;
        const d = orig.path.length;
        const off = target[0][d] - orig.index;
        if (off >= 0 && off < nodes.length) {
          try {
            const upd = applyStep(
              { children: [nodes[off]] },
              {
                ...change,
                path: [0, ...target[0].slice(d + 1)],
                root: undefined,
              }
            ).children[0];
            if (upd) {
              const next = nodes.with(off, upd);
              steps[idx] = undo
                ? { ...orig, insert: next }
                : { ...orig, removed: next };
              state = 1;
              break;
            }
          } catch {
            // Fall through to conflict when applying the skipped step fails.
          }
          state = 2;
          break;
        }
      }
      const st = undo ? invertSteps([orig])[0] : orig;
      if (isSplice && hitsSplice(st, target[0], target[1])) {
        state = 2;
        break;
      }
      if (!advanceTarget(target, st)) {
        state = isSplice || !undo ? 2 : 1;
        break;
      }
    }
    if (state === 2) {
      stack.splice(0, i + 1);
      return;
    }
    if (start) {
      const a = undo ? 'selectionAfter' : 'selectionBefore';
      e[a] = mapSelection(e[a], start);
      if (state === 1) return;
      const b = undo ? 'selectionBefore' : 'selectionAfter';
      e[b] = mapSelection(e[b], {
        ...change,
        path: target[0],
        root: target[1],
      });
    } else if (state === 1) {
      return;
    }
  }
}

function mergeSteps(prev: Step[], cur: Step[], allowProps: boolean): boolean {
  if (cur.length === 1 && cur[0].kind === 'spliceText') {
    const a = prev.at(-1);
    const b = cur[0];
    if (a?.kind !== 'spliceText' || !sameTarget(a, b)) return false;
    if (!a.removed && !b.removed && a.offset + a.insert.length === b.offset) {
      prev[prev.length - 1] = { ...a, insert: a.insert + b.insert };
      return true;
    }
    if (
      !a.insert &&
      !b.insert &&
      (b.offset + b.removed.length === a.offset || b.offset === a.offset)
    ) {
      prev[prev.length - 1] = {
        ...b,
        removed:
          b.offset === a.offset ? a.removed + b.removed : b.removed + a.removed,
      };
      return true;
    }
    return false;
  }
  if (
    !allowProps ||
    prev.length !== cur.length ||
    !prev.every((a, i) => {
      const b = cur[i];
      if (a.kind !== 'setProps' || b.kind !== 'setProps' || !sameTarget(a, b)) {
        return false;
      }
      const ka = Object.keys({ ...a.prev, ...a.next });
      const kb = { ...b.prev, ...b.next };
      return (
        ka.length > 0 &&
        ka.length === Object.keys(kb).length &&
        ka.every((k) => k in kb)
      );
    })
  ) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    prev[i] = {
      ...(prev[i] as PropsStep),
      next: { ...(cur[i] as PropsStep).next },
    };
  }
  return true;
}

const mapLabels = (efs: LinearEffect[]) =>
  efs.length ? efs.map(({ label }) => ({ label })) : EMPTY_FX;

function linearHistory(
  options: HistoryOptions
): CapabilitySlot<unknown, HistoryReplayPortApi> {
  return {
    hookMask: HOOK_ON_COMMIT | HOOK_PREPARE_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
    createSessionState(host) {
      const runtime = host.getPort(HistoryRuntimePort);
      if (runtime) return runtime.create(options).createSessionState(host);

      const undoStack: LinearEntry[] = [];
      const redoStack: LinearEntry[] = [];
      const effects: LinearEffect[] = [];
      const listeners = new Set<() => void>();
      let pending: 'redo' | 'undo' | null = null;
      let separate = false;
      let id = 0;
      const runSafe = (fn: () => void) => {
        try {
          fn();
        } catch (error) {
          host.reportError?.(error);
        }
      };
      const notify = () => {
        for (const fn of listeners) runSafe(fn);
      };
      const clear = () => {
        effects.length = 0;
        undoStack.length = 0;
        redoStack.length = 0;
        notify();
      };
      const can = (st: LinearEntry[]) =>
        st.length > 0 && host.canMutate?.() !== false;
      const replay = (undo: boolean) => {
        const from = undo ? undoStack : redoStack;
        const entry = from.at(-1);
        if (pending || !entry || !can(from)) return false;
        pending = undo ? 'undo' : 'redo';
        try {
          const origin = `history:${pending}`;
          const stepList = undo
            ? host.steps.invertSteps(entry.steps)
            : entry.steps;
          if (
            !runWithTrustedInternalOrigin(host, origin, () =>
              host.applySteps(
                [
                  ...stepList,
                  {
                    kind: 'setSelection',
                    next: undo ? entry.selectionBefore : entry.selectionAfter,
                    prev: host.getSelection(),
                  },
                ],
                { origin, save: false, tags: ['historic'] }
              )
            )
          ) {
            return false;
          }
          from.pop();
          (undo ? redoStack : undoStack).push(entry);
          separate = true;
          if (entry.effects.length) {
            for (const ef of undo
              ? entry.effects.toReversed()
              : entry.effects) {
              runSafe(ef[pending]);
            }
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
      const stackOf = (d: 'redo' | 'undo') =>
        d === 'undo' ? undoStack : redoStack;
      const getPending = () => pending;
      const toViews = (st: LinearEntry[]) =>
        st.map((e) => e.view as HistoryEntryView);
      const api: HistoryReplayPortApi = Object.assign(
        {
          canRedo: () => can(redoStack),
          canUndo: () => can(undoStack),
          clear,
          getSnapshot: () => ({
            pending: getPending,
            redos: toViews(redoStack),
            undos: toViews(undoStack),
          }),
          recordEffect(label: string, undo: () => void, redo: () => void) {
            effects.push({ label, redo, undo });
          },
          redo: () => replay(false),
          subscribe(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          undo: () => replay(true),
        },
        {
          topEntry: (d: 'redo' | 'undo') => stackOf(d).at(-1),
        }
      );
      host.registerPort(HistoryReplayPort, api);
      const instance = {
        api,
        onAbort: () => {
          effects.length = 0;
        },
        onCommit(commit: import('../core').Commit) {
          const recorded = effects.splice(0);
          if (pending || commit.sessionSwapped) return;
          if (commit.replaced) {
            clear();
            return;
          }
          const { meta, selectionAfter, selectionBefore, tags } = commit;
          const hasTag = (t: string) => tags.includes(`history-${t}`);
          let records:
            | Record<string, { readonly history?: string }>
            | undefined;
          const steps = commit.steps.filter((s) => {
            if (s.kind === 'setSelection') return false;
            if (s.kind !== 'recordOp') return true;
            if (
              s.collection === 'ink-rounds' ||
              (s.collection === 'ink-copies' && s.prev === undefined)
            ) {
              return false;
            }
            if (!records) {
              const ed = host.getEditor?.() as Editor | undefined;
              records =
                ((ed &&
                  EDITOR_INTERNALS.get(ed)?.getSchemaConfig?.()
                    ?.records) as typeof records) ?? {};
            }
            return records[s.collection]?.history !== 'retain';
          });
          if (!steps.length) return;
          if (
            meta.save === false ||
            meta.skipHistory ||
            meta.history === false ||
            hasTag('skip')
          ) {
            separate = true;
            for (const c of steps) {
              if (
                c.kind === 'spliceChildren' ||
                c.kind === 'setProps' ||
                c.kind === 'setLeafMarks' ||
                c.kind === 'spliceText'
              ) {
                mapSkipped(undoStack, true, c, host.steps);
                mapSkipped(redoStack, false, c, host.steps);
              } else if (isStruct(c)) {
                clear();
                return;
              }
            }
            notify();
            return;
          }
          const cfg = liveHistoryConfig
            .get(host.getEditor?.() as object)
            ?.get();
          const { origin } = meta;
          if (
            (origin !== undefined && cfg?.ignoredOrigins?.includes(origin)) ||
            (cfg?.trackedOrigins &&
              (origin === undefined || !cfg.trackedOrigins.includes(origin)))
          ) {
            return;
          }
          const merge = meta.merge ?? (hasTag('merge') ? true : undefined);
          const delay = cfg?.newBatchDelay ?? options.mergeWindowMs ?? 500;
          const prev = undoStack.at(-1);
          const timestamp = Date.now();
          const userId = meta.userId ?? host.userId;
          const isNorm =
            merge === true &&
            typeof origin === 'string' &&
            origin.startsWith('normalize:');
          const isolate = hasTag('isolate');
          if (
            prev &&
            !separate &&
            !isolate &&
            meta.history !== 'new-batch' &&
            !hasTag('push') &&
            merge !== false &&
            (isNorm ||
              (prev.view.userId === userId && prev.view.origin === origin)) &&
            (merge ||
              (delay > 0 && timestamp - prev.view.timestamp <= delay)) &&
            (mergeSteps(
              prev.steps,
              steps,
              !recorded.length && !prev.effects.length
            ) ||
              Boolean(
                merge &&
                (steps.length !== 1 ||
                  steps[0].kind !== 'spliceText' ||
                  isNorm ||
                  !prev.steps.some(isStruct)) &&
                prev.steps.push(...steps)
              ))
          ) {
            prev.effects.push(...recorded);
            prev.view = {
              ...prev.view,
              effects: mapLabels(prev.effects),
              timestamp,
            } as HistoryEntryView;
            prev.selectionAfter = selectionAfter;
          } else {
            id += 1;
            undoStack.push({
              effects: recorded,
              selectionAfter,
              selectionBefore,
              steps,
              view: {
                effects: mapLabels(recorded),
                id,
                ...(origin !== undefined && { origin }),
                timestamp,
                ...(userId !== undefined && { userId }),
              } as HistoryEntryView,
            });
          }
          separate = isolate;
          const limit = Math.max(
            0,
            Math.floor(cfg?.maxDepth ?? options.maxDepth ?? 100)
          );
          if (undoStack.length > limit) {
            undoStack.splice(0, undoStack.length - limit);
          }
          redoStack.length = 0;
          notify();
        },
        onDestroy() {
          listeners.clear();
          clear();
        },
        state: { redoStack, undoStack },
      };
      linearRecorders.set(api, {
        effects,
        host,
        instance,
        listeners,
        markSeparate: () => {
          separate = true;
        },
        nextId: () => (id += 1),
        options,
      });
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
        ignoredOrigins: null as readonly string[] | null,
        maxDepth: options.maxDepth ?? 100,
        newBatchDelay: options.mergeWindowMs ?? 500,
        trackedOrigins: null as readonly string[] | null,
        ...options.initialState,
      };
      return [
        provide(capabilityFacet, linearHistory(options)),
        provide(pluginStoreFacet, { initialState: cfgInit, key: 'history' }),
        provide(lifecycleFacet, {
          key: 'history',
          mount: ({ editor, getStore }) => {
            const store = getStore?.<HistoryConfig>('history');
            if (store) {
              liveHistoryConfig.set(editor, store);
              store.set(cfgInit);
            }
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
    options: { maxDepth: 100, mergeWindowMs: 500 },
  });
