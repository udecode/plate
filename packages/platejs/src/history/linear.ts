import {
  capabilityFacet,
  definePlugin,
  keymapFacet,
  pluginStoreFacet,
  provide,
} from '../core';
import { pathEquals, pathStartsWith } from '../core/clone';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { Editor } from '../core/editor-types';
import { IGNORED_HISTORY_STEPS } from '../core/persistence';
import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  type SessionHost,
  SyncPolicyPort,
} from '../core/ports';
import { advanceTarget } from '../core/step-mapping';
import { runWithTrustedInternalOrigin } from '../core/trusted-remote';
import type {
  HistoryEntryView,
  HistoryResult,
  Path,
  Step,
} from '../core/types';
import {
  getLiveHistoryConfig,
  HISTORY_CAPABILITY_ID,
  type HistoryOptions,
  HistoryRuntimePort,
  type LinearEffect,
  type LinearEntry,
  linearRecorders,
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
  /^(?:moveNode|spliceChildren|splitNode|joinNodes|rootOp)$/.test(s.kind);
const sameTgt = (
  a: { readonly path: Path; readonly root?: string },
  b: { readonly path: Path; readonly root?: string }
) => a.root === b.root && pathEquals(a.path, b.path);
const isChild = (p: Path, anc: Path) =>
  p.length > anc.length && pathStartsWith(p, anc);
const shiftTxt = (a: TextStep, b: TextStep): TextStep => ({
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
  let curT = change as TextStep;
  const tgt: [Path, string | undefined] = [change.path, change.root];
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const e = stack[i];
    if (isText) {
      const steps = undo ? invertSteps(e.steps) : e.steps;
      const start = curT;
      const out: Step[] = [];
      for (let s of steps) {
        if (isStruct(s)) break;
        if (s.kind === 'spliceText' && sameTgt(s, curT)) {
          if (curT.offset + curT.removed.length <= s.offset) {
            s = shiftTxt(s, curT);
          } else if (s.offset + s.removed.length <= curT.offset) {
            curT = shiftTxt(curT, s);
          } else {
            break;
          }
        }
        out.push(s);
      }
      if (out.length !== steps.length) {
        stack.splice(0, i + 1);
        return;
      }
      e.selectionBefore = mapSelection(e.selectionBefore, undo ? curT : start);
      e.selectionAfter = mapSelection(e.selectionAfter, undo ? start : curT);
      e.steps = undo ? invertSteps(out) : out;
      continue;
    }
    const start = isSplice ? { ...change, path: tgt[0], root: tgt[1] } : null;
    let st = 0;
    const { steps } = e;
    for (let k = 0; k < steps.length; k += 1) {
      const idx = undo ? steps.length - 1 - k : k;
      const orig = steps[idx];
      if (
        orig.kind === 'spliceChildren' &&
        orig.root === tgt[1] &&
        isChild(tgt[0], orig.path)
      ) {
        const nodes = undo ? orig.insert : orig.removed;
        const d = orig.path.length;
        const off = tgt[0][d] - orig.index;
        if (off >= 0 && off < nodes.length) {
          let upd: import('../core/types').Descendant | undefined;
          try {
            upd = applyStep(
              { children: [nodes[off]] },
              { ...change, path: [0, ...tgt[0].slice(d + 1)], root: undefined }
            ).children[0];
          } catch {
            // Skip invalid nested replay target when step no longer applies.
          }
          if (upd) {
            const next = nodes.with(off, upd);
            steps[idx] = undo
              ? { ...orig, insert: next }
              : { ...orig, removed: next };
            st = 1;
          } else st = 2;
          break;
        }
      }
      const step = undo ? invertSteps([orig])[0] : orig;
      if (
        (isSplice && hitsSplice(step, tgt[0], tgt[1])) ||
        !advanceTarget(tgt, step)
      ) {
        st = isSplice || !undo ? 2 : 1;
        break;
      }
    }
    if (st === 2) {
      stack.splice(0, i + 1);
      return;
    }
    if (start) {
      const [a, b] = undo
        ? (['selectionAfter', 'selectionBefore'] as const)
        : (['selectionBefore', 'selectionAfter'] as const);
      e[a] = mapSelection(e[a], start);
      if (st === 1) return;
      e[b] = mapSelection(e[b], { ...change, path: tgt[0], root: tgt[1] });
    } else if (st === 1) return;
  }
}

function mergeSteps(prev: Step[], cur: Step[], allowProps: boolean): boolean {
  const b0 = cur[0];
  if (cur.length === 1 && b0.kind === 'spliceText') {
    const a = prev.at(-1);
    if (a?.kind !== 'spliceText' || !sameTgt(a, b0)) return false;
    if (!a.removed && !b0.removed && a.offset + a.insert.length === b0.offset) {
      prev[prev.length - 1] = { ...a, insert: a.insert + b0.insert };
      return true;
    }
    if (
      !a.insert &&
      !b0.insert &&
      (b0.offset + b0.removed.length === a.offset || b0.offset === a.offset)
    ) {
      prev[prev.length - 1] = {
        ...b0,
        removed:
          b0.offset === a.offset
            ? a.removed + b0.removed
            : b0.removed + a.removed,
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
      if (a.kind !== 'setProps' || b.kind !== 'setProps' || !sameTgt(a, b)) {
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
      const rt = host.getPort(HistoryRuntimePort);
      if (rt) return rt.create(options).createSessionState(host);

      const u: LinearEntry[] = [];
      const r: LinearEntry[] = [];
      const effects: LinearEffect[] = [];
      const listeners = new Set<() => void>();
      let pending: 'redo' | 'undo' | null = null;
      let separate = false;
      let id = 0;
      const safe = (fn: () => void) => {
        try {
          fn();
        } catch (error) {
          host.reportError?.(error);
        }
      };
      const notify = () => listeners.forEach(safe);
      const clear = () => {
        effects.length = 0;
        u.length = 0;
        r.length = 0;
        notify();
      };
      const getPending = () => pending;
      const capGuard = (c?: import('../core').Commit) =>
        host.getPort(AuthoredPolicyPort)?.captureReplayGuard?.(c);
      const can = (st: LinearEntry[]) =>
        st.length > 0 && host.canMutate?.() !== false;
      const replay = (undo: boolean): HistoryResult => {
        const from = undo ? u : r;
        const entry = from.at(-1);
        if (!entry) return { status: 'empty' };
        if (pending || !can(from)) {
          return {
            reason: pending ? 'pending' : 'read-only',
            status: 'blocked',
          };
        }
        pending = undo ? 'undo' : 'redo';
        try {
          const inv = host.steps.invertSteps(entry.steps);
          const g = entry.replayGuard ?? capGuard();
          if (g && !g.allow(host.getValue(), inv, undo)) {
            return { reason: 'root-content-diverged', status: 'blocked' };
          }
          const origin = `history:${pending}`;
          if (
            !runWithTrustedInternalOrigin(host, origin, () =>
              host.applySteps(
                [
                  ...(undo ? inv : entry.steps),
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
            const ed = host.getEditor?.();
            const ref =
              ed && EDITOR_INTERNALS.get(ed as Editor)?.getLastRefusal?.();
            const reason =
              ref &&
              typeof ref === 'object' &&
              typeof (ref as { reason?: unknown }).reason === 'string'
                ? (ref as { reason: string }).reason
                : undefined;
            return reason
              ? { reason, status: 'blocked' }
              : { status: 'failed' };
          }
          from.pop();
          (undo ? r : u).push(entry);
          separate = true;
          for (const ef of undo ? entry.effects.toReversed() : entry.effects) {
            safe(ef[pending]);
          }
          return { status: 'applied' };
        } catch (error) {
          host.reportError?.(error);
          return { status: 'failed' };
        } finally {
          pending = null;
          notify();
        }
      };
      const api: HistoryReplayPortApi = Object.assign(
        {
          canRedo: () => can(r),
          canUndo: () => can(u),
          clear,
          getSnapshot: () => ({
            pending: getPending,
            redos: r.map((e) => e.view as HistoryEntryView),
            undos: u.map((e) => e.view as HistoryEntryView),
          }),
          recordEffect: (label: string, undo: () => void, redo: () => void) => {
            effects.push({ label, redo, undo });
          },
          redo: () => replay(false).status === 'applied',
          redoResult: () => replay(false),
          subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
          },
          undo: () => replay(true).status === 'applied',
          undoResult: () => replay(true),
        },
        { topEntry: (d: 'redo' | 'undo') => (d === 'undo' ? u : r).at(-1) }
      );
      host.registerPort(HistoryReplayPort, api);
      const instance = {
        api,
        onAbort: () => {
          effects.length = 0;
        },
        onCommit(commit: import('../core').Commit) {
          const rec = effects.splice(0);
          if (pending || commit.sessionSwapped) return;
          if (commit.replaced) {
            clear();
            return;
          }
          const { meta, selectionAfter, selectionBefore, tags } = commit;
          const tag = (t: string) => tags.includes(`history-${t}`);
          let records:
            | Record<string, { readonly history?: string }>
            | undefined;
          const steps = commit.steps.filter((s) => {
            if (
              s.kind === 'setSelection' ||
              (meta.save !== true && IGNORED_HISTORY_STEPS.has(s))
            ) {
              return false;
            }
            if (s.kind !== 'recordOp') return true;
            if (
              s.collection === 'ink-rounds' ||
              (s.collection === 'ink-copies' && s.prev === undefined)
            ) {
              return false;
            }
            const ed = host.getEditor?.();
            records ??=
              ((ed &&
                EDITOR_INTERNALS.get(ed as Editor)?.getSchemaConfig?.()
                  ?.records) as typeof records) ?? {};
            return records[s.collection]?.history !== 'retain';
          });
          if (!steps.length) return;
          if (
            meta.save === false ||
            meta.skipHistory ||
            meta.history === false ||
            meta.origin === 'sync:remote' ||
            tag('skip')
          ) {
            separate = true;
            const rb = (
              host.getPort(SyncPolicyPort) as
                | {
                    readonly rebaseLinearStacks?: (
                      u: readonly unknown[],
                      r: readonly unknown[],
                      steps: readonly Step[],
                      stepOps: typeof host.steps
                    ) => void;
                  }
                | undefined
            )?.rebaseLinearStacks;
            if (rb) {
              rb(u, r, steps, host.steps);
              notify();
              return;
            }
            for (const c of steps) {
              if (
                c.kind === 'spliceChildren' ||
                c.kind === 'setProps' ||
                c.kind === 'setLeafMarks' ||
                c.kind === 'spliceText'
              ) {
                mapSkipped(u, true, c, host.steps);
                mapSkipped(r, false, c, host.steps);
              } else if (isStruct(c)) {
                clear();
                return;
              }
            }
            notify();
            return;
          }
          const live = getLiveHistoryConfig(
            host.getEditor?.() as object | undefined
          );
          const cfg = live ?? options.initialState;
          const { origin } = meta;
          if (
            (origin !== undefined && cfg?.ignoredOrigins?.includes(origin)) ||
            (cfg?.trackedOrigins &&
              (origin === undefined || !cfg.trackedOrigins.includes(origin)))
          ) {
            return;
          }
          const merge = meta.merge ?? (tag('merge') ? true : undefined);
          const delay = cfg?.newBatchDelay ?? options.mergeWindowMs ?? 500;
          const prev = u.at(-1);
          const timestamp = Date.now();
          const userId = meta.userId ?? host.userId;
          const isNorm =
            merge === true &&
            typeof origin === 'string' &&
            origin.startsWith('normalize:');
          const isolate = tag('isolate');
          if (
            prev &&
            !separate &&
            !isolate &&
            meta.history !== 'new-batch' &&
            !tag('push') &&
            merge !== false &&
            (isNorm ||
              (prev.view.userId === userId && prev.view.origin === origin)) &&
            (merge ||
              (delay > 0 && timestamp - prev.view.timestamp <= delay)) &&
            (mergeSteps(
              prev.steps,
              steps,
              !rec.length && !prev.effects.length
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
            prev.effects.push(...rec);
            prev.view = {
              ...prev.view,
              effects: mapLabels(prev.effects),
              timestamp,
            } as HistoryEntryView;
            prev.selectionAfter = selectionAfter;
          } else {
            u.push({
              effects: rec,
              replayGuard: capGuard(commit),
              selectionAfter,
              selectionBefore,
              steps,
              view: {
                effects: mapLabels(rec),
                id: (id += 1),
                ...(origin !== undefined && { origin }),
                timestamp,
                ...(userId !== undefined && { userId }),
              } as HistoryEntryView,
            });
          }
          separate = isolate;
          const lim = Math.max(
            0,
            Math.floor(cfg?.maxDepth ?? options.maxDepth ?? 100)
          );
          if (u.length > lim) u.splice(0, u.length - lim);
          r.length = 0;
          notify();
        },
        onDestroy() {
          listeners.clear();
          clear();
        },
        state: { redoStack: r, undoStack: u },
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
        provide(keymapFacet, {
          pluginKey: 'history',
          shortcuts: {
            'Mod+Shift+z': redo,
            'Mod+y': redo,
            'Mod+z': replayKey('undo'),
          },
        }),
      ];
    },
    key: 'history',
    options: {
      maxDepth: 100,
      mergeWindowMs: 500,
    },
  });
