import { cloneValue, pathEquals, sameValue } from '../core/clone';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import type { Editor } from '../core/editor-types';
import { provide } from '../core/facet';
import {
  capabilityFacet,
  keymapFacet,
  pluginStoreFacet,
  type StateStore,
} from '../core/facets';
import { appendComposedSteps, transformStepLists } from '../core/ot';
import { IGNORED_HISTORY_STEPS } from '../core/persistence';
import { definePlugin } from '../core/plugin';
import {
  asObject,
  isObj,
  isString,
  nonEmptyString,
} from '../core/plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  EDITOR_PLUGIN_STORES,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  LockPolicyPort,
  type SessionHost,
} from '../core/ports';
import { selectionGet } from '../core/queries/selection-basic';
import type { CompiledSchema } from '../core/schema';
import { explicitRootOf, trySelectionRoot } from '../core/selection-root';
import { invertStep, invertSteps } from '../core/step-invert';
import { mapSelection } from '../core/step-mapping';
import { applyStep, getNodeAtDoc } from '../core/steps';
import {
  isTrustedRemoteActive,
  runWithTrustedInternalOrigin,
} from '../core/trusted-remote';
import {
  type Commit,
  type Descendant,
  type DocumentValue,
  type HistoryEntryView,
  type HistoryReadSnapshot,
  type HistoryResult,
  type HistorySettlement,
  isElementNode,
  isTextNode,
  type Selection,
  type Step,
} from '../core/types';
import {
  createEffectsRuntime,
  extractAuthorFilter,
  findNextEntryIndex,
} from './effects';
import {
  allocEntryId,
  dirName,
  dirOrigin,
  entryMeta,
  type ExtendedHistoryPort,
  hasEntryContent,
  HISTORY_CAPABILITY_ID,
  HISTORY_STATE_BY_PORT,
  type HistoryConfig,
  type HistoryEntry,
  type HistoryOptions,
  type HistoryReplayOutcomeEvent,
  type HistoryState,
  isNonNegFinite,
  isPlainObj,
  isThenable,
  NOOP_EFFECT,
  ownProp,
  propKeys,
  type RecordedEffect,
  type ReplayOutcome,
} from './types';

const sameTarget = (
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
): boolean => a.root === b.root && pathEquals(a.path, b.path);

const stripNoOpMoves = (steps: readonly Step[]): Step[] =>
  steps.filter(
    (s) =>
      !(
        s.kind === 'moveNode' &&
        s.fromRoot === s.toRoot &&
        pathEquals(s.from, s.to)
      )
  );

const getLiveHistoryConfig = (
  editor: object | undefined,
  options?: HistoryOptions
): Partial<HistoryConfig> | undefined =>
  (editor
    ? (
        EDITOR_PLUGIN_STORES.get(editor)?.get('history') as
          | StateStore<HistoryConfig>
          | undefined
      )?.get()
    : undefined) ?? options?.initialState;

const toEntryViews = (
  stack: readonly HistoryEntry[]
): readonly HistoryEntryView[] =>
  stack.map((e) => {
    const c = e.viewCache;
    if (
      c &&
      c.timestamp === e.timestamp &&
      c.effectsCount === e.effects.length
    ) {
      return c.view;
    }
    const view: HistoryEntryView = {
      effects: e.effects.map((eff) => ({
        label: eff.label,
        ...(eff.type !== undefined ? { type: eff.type } : {}),
        ...(eff.value !== undefined ? { value: eff.value } : {}),
      })),
      id: e.id,
      ...entryMeta(e),
    };
    e.viewCache = {
      effectsCount: e.effects.length,
      timestamp: e.timestamp,
      view,
    };
    return view;
  });

function mapSelOverSteps(
  sel: Selection | null,
  steps: readonly Step[]
): Selection | null {
  let cur = sel;
  for (const s of steps) {
    if (!cur) return null;
    if (s.kind !== 'setSelection') cur = mapSelection(cur, s);
  }
  return cur;
}

/**
 * Rebases a history stack top-down over `remoteSteps`, threading `bPrime` across
 * each layer so every entry `E[i]` and its `selectionBefore`/`selectionAfter`
 * transform in their exact document domain (`D_{i+1}` vs `D_i`).
 */
function rebaseStackTopDown(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[],
  isUndoStack: boolean,
  startIndex = stack.length - 1
): boolean {
  if (!remoteSteps.length || startIndex < 0) return false;
  let cur: readonly Step[] = remoteSteps;
  let changed = false;
  for (let i = startIndex; i >= 0 && cur.length > 0; i -= 1) {
    const entry = stack[i];
    const prevSteps = entry.steps;
    const { aPrime, bPrime } = transformStepLists(prevSteps, cur, false);
    const cleaned = stripNoOpMoves(aPrime);
    const adjusted = entry.replayGuard
      ? entry.replayGuard.rebase(cur, cleaned)
      : cleaned;
    if (adjusted && !sameValue(adjusted, prevSteps)) {
      entry.steps = adjusted;
      changed = true;
    }
    if (!entry.rebased) entry.rebased = true;
    const nextAfter = mapSelOverSteps(
      entry.selectionAfter,
      isUndoStack ? cur : bPrime
    );
    const nextBefore = mapSelOverSteps(
      entry.selectionBefore,
      isUndoStack ? bPrime : cur
    );
    if (nextAfter !== entry.selectionAfter) {
      entry.selectionAfter = nextAfter;
      changed = true;
    }
    if (nextBefore !== entry.selectionBefore) {
      entry.selectionBefore = nextBefore;
      changed = true;
    }
    cur = bPrime;
  }
  let write = 0;
  for (const entry of stack) {
    if (hasEntryContent(entry)) {
      stack[write] = entry;
      write += 1;
    } else {
      changed = true;
    }
  }
  if (stack.length !== write) {
    stack.length = write;
    changed = true;
  }
  return changed;
}

function stripNodeIds(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripNodeIds);
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) {
    if (k !== 'id') out[k] = stripNodeIds(v[k]);
  }
  return out;
}

function hasDivergedRootDelete(
  entry: HistoryEntry,
  getLiveValue: () => {
    readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  }
): boolean {
  let liveValue: {
    readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  } | null = null;
  for (const step of entry.steps) {
    if (step.kind !== 'rootOp' || step.op !== 'delete' || !step.prev) continue;
    liveValue ??= getLiveValue();
    const liveRoot = ownProp(liveValue.roots, step.root);
    if (
      liveRoot !== undefined &&
      JSON.stringify(stripNodeIds(liveRoot)) !==
        JSON.stringify(stripNodeIds(step.prev))
    ) {
      return true;
    }
  }
  return false;
}

function captureLiveInverseSteps(
  liveDocBeforeReplay: DocumentValue,
  steps: readonly Step[]
): Step[] {
  if (!steps.length) return [];
  let curDoc = liveDocBeforeReplay;
  const inverses: Step[] = [];
  const diffRecInv = (
    liveRec: Readonly<Record<string, unknown>>,
    step: Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>
  ): Step | null => {
    const invPrev: Record<string, unknown> = {};
    const invNext: Record<string, unknown> = {};
    let changed = false;
    for (const k of propKeys(step)) {
      const lv = ownProp(liveRec, k);
      const av = ownProp(step.next, k);
      if (!sameValue(lv, av)) {
        invPrev[k] = cloneValue(av);
        invNext[k] = cloneValue(lv);
        changed = true;
      }
    }
    return changed ? { ...step, next: invNext, prev: invPrev } : null;
  };
  for (const step of steps) {
    let inv: Step | null = null;
    if (
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setMeta'
    ) {
      const rec =
        step.kind === 'setMeta'
          ? (curDoc.meta ?? {})
          : getNodeAtDoc(curDoc, step.path, step.root);
      inv = rec ? diffRecInv(rec, step) : invertStep(step);
    } else if (step.kind === 'recordOp') {
      const lv = ownProp(curDoc.records?.[step.collection], step.id);
      if (!sameValue(lv, step.next)) {
        inv = {
          collection: step.collection,
          id: step.id,
          kind: 'recordOp',
          next: lv !== undefined ? cloneValue(lv) : undefined,
          prev: step.next !== undefined ? cloneValue(step.next) : undefined,
        };
      }
    } else if (step.kind === 'spliceChildren') {
      const parent = step.path.length
        ? getNodeAtDoc(curDoc, step.path, step.root)
        : undefined;
      const list = step.path.length
        ? parent && isElementNode(parent)
          ? parent.children
          : undefined
        : step.root !== undefined
          ? (ownProp(curDoc.roots, step.root) as
              | readonly Descendant[]
              | undefined)
          : curDoc.children;
      const liveRem =
        list && step.removed.length
          ? list.slice(step.index, step.index + step.removed.length)
          : step.removed;
      inv = {
        ...step,
        insert: sameValue(liveRem, step.removed)
          ? step.removed
          : cloneValue(liveRem),
        removed: step.insert,
      };
    } else if (step.kind === 'spliceText') {
      const live = getNodeAtDoc(curDoc, step.path, step.root);
      const liveRem =
        live && isTextNode(live) && step.removed.length
          ? live.text.slice(step.offset, step.offset + step.removed.length)
          : step.removed;
      inv = { ...step, insert: liveRem, removed: step.insert };
    } else if (step.kind === 'joinNodes') {
      const liveRight = getNodeAtDoc(curDoc, step.path, step.root);
      const baseInv = invertStep(step);
      if (liveRight && baseInv.kind === 'splitNode') {
        const {
          children: _c,
          text: _t,
          ...rest
        } = liveRight as Readonly<Record<string, unknown>>;
        inv = { ...baseInv, props: cloneValue(rest) };
      } else inv = baseInv;
    } else if (step.kind === 'rootOp' && step.op === 'delete') {
      inv = {
        kind: 'rootOp',
        next: cloneValue(
          (ownProp(curDoc.roots, step.root) as
            | readonly Descendant[]
            | undefined) ??
            step.prev ??
            []
        ),
        op: 'create',
        root: step.root,
      };
    } else if (step.kind !== 'setSelection') {
      inv = invertStep(step);
    }
    if (inv !== null) inverses.push(inv);
    try {
      curDoc = applyStep(curDoc, step);
    } catch {
      return invertSteps(steps);
    }
  }
  return inverses.reverse();
}

function mergeUndoText(
  previous: Step,
  current: Extract<Step, { kind: 'spliceText' }>
): Step | null {
  const { insert, removed, offset } = current;
  if (previous.kind === 'spliceChildren') {
    const [leaf] = previous.removed;
    if (
      !insert ||
      removed ||
      previous.insert.length ||
      previous.removed.length !== 1 ||
      !isTextNode(leaf) ||
      previous.root !== current.root ||
      offset !== leaf.text.length ||
      !pathEquals([...previous.path, previous.index], current.path)
    ) {
      return null;
    }
    return { ...previous, removed: [{ ...leaf, text: leaf.text + insert }] };
  }
  if (previous.kind !== 'spliceText' || !sameTarget(previous, current)) {
    return null;
  }
  if (
    !previous.insert &&
    previous.removed &&
    insert &&
    !removed &&
    previous.offset + previous.removed.length === offset
  ) {
    return { ...previous, removed: previous.removed + insert };
  }
  if (previous.insert && !previous.removed && removed && !insert) {
    if (offset + removed.length === previous.offset) {
      return { ...previous, insert: removed + previous.insert, offset };
    }
    if (offset === previous.offset) {
      return { ...previous, insert: previous.insert + removed };
    }
  }
  return null;
}

const isStructStep = (s: Step): boolean =>
  s.kind !== 'spliceText' && s.kind !== 'setProps' && s.kind !== 'setLeafMarks';

function mergeEntrySteps(
  entry: HistoryEntry,
  steps: Step[],
  hasEffects: boolean,
  force: boolean,
  isNormalizeMerge = false
): boolean {
  const current = steps[0];
  if (steps.length === 1 && current.kind === 'spliceText') {
    const merged = mergeUndoText(entry.steps[0], current);
    if (merged) {
      entry.steps[0] = merged;
      return true;
    }
    if (!force || (!isNormalizeMerge && entry.steps.some(isStructStep))) {
      return false;
    }
  }
  if (
    !hasEffects &&
    !entry.effects.length &&
    steps.length === entry.steps.length &&
    steps.every((s) => s.kind === 'setProps') &&
    entry.steps.every((s) => s.kind === 'setProps')
  ) {
    const merged = entry.steps.map((prev, index) => {
      const cur = steps[steps.length - 1 - index];
      if (!sameTarget(prev, cur)) return null;
      const pk = propKeys(prev);
      const ck = propKeys(cur);
      if (!pk.size || pk.size !== ck.size) return null;
      for (const k of pk) if (!ck.has(k)) return null;
      return { ...prev, prev: { ...cur.next } };
    });
    if (merged.every((step) => step !== null)) {
      Object.assign(entry.steps, merged);
      return true;
    }
  }
  if (!force) return false;
  entry.steps = [...invertSteps(steps), ...entry.steps];
  return true;
}

const getSelectionRoot = (sel: Selection | null | undefined) =>
  explicitRootOf(sel) || trySelectionRoot(sel) || 'main';

function collectStepRoots(steps: readonly Step[]): Set<string> {
  const roots = new Set<string>();
  for (const s of steps) {
    if (s.kind === 'moveNode') {
      roots.add(s.fromRoot ?? 'main');
      roots.add(s.toRoot ?? 'main');
    } else {
      const r = explicitRootOf(s);
      if (r) roots.add(r);
      else if (
        s.kind !== 'setSelection' &&
        s.kind !== 'recordOp' &&
        s.kind !== 'setMeta'
      ) {
        roots.add('main');
      }
    }
  }
  return roots;
}

function sameRootScope(prev: readonly Step[], steps: readonly Step[]): boolean {
  const roots = collectStepRoots(prev);
  if (!roots.size) return true;
  for (const r of collectStepRoots(steps)) {
    if (!roots.has(r)) return false;
  }
  return true;
}

function referencesTextRoot(
  doc: DocumentValue,
  schema: CompiledSchema | undefined,
  liveRoot: string,
  targetRoot: string
): boolean {
  const walk = (nodes: readonly Descendant[]): boolean =>
    nodes.some((node) => {
      if (!isObj(node) || !('children' in node)) return false;
      const roots = node.childRoots;
      if (isObj(roots) && !Array.isArray(roots)) {
        for (const [slot, val] of Object.entries(roots)) {
          if (val !== liveRoot && val !== targetRoot) continue;
          const type = nonEmptyString(node.type);
          const slots = type && schema?.getElementContentRoots?.(type);
          const structure = asObject(
            slots ? ownProp(slots, slot) : undefined
          )?.structure;
          if (structure !== 'set' && asObject(structure)?.kind !== 'set') {
            return true;
          }
        }
      }
      return Array.isArray(node.children) && walk(node.children);
    });
  return (
    (Array.isArray(doc.children) && walk(doc.children)) ||
    Object.values(doc.roots ?? {}).some((n) => Array.isArray(n) && walk(n))
  );
}

function buildReplaySteps(
  host: SessionHost,
  entry: HistoryEntry,
  isUndo: boolean
): Step[] {
  const targetSel = isUndo ? entry.selectionBefore : entry.selectionAfter;
  const hostEd = host.getEditor?.() as Editor | undefined;
  const hostAccess = host as {
    readonly getSchema?: () => CompiledSchema | undefined;
    readonly getSelection?: () => Selection | null;
  };
  const liveSel =
    hostAccess.getSelection?.() ?? (hostEd ? selectionGet(hostEd) : null);
  const liveRoot = getSelectionRoot(liveSel);
  const targetRoot = getSelectionRoot(targetSel);
  const changesRoot = targetSel !== null && liveRoot !== targetRoot;
  let suppressCrossRoot = false;
  if (
    liveSel !== null &&
    !entry.steps.some((s) => s.kind === 'rootOp') &&
    (changesRoot ||
      entry.steps.some((s) => (explicitRootOf(s) ?? 'main') !== liveRoot))
  ) {
    const roots = collectStepRoots(entry.steps);
    if ((changesRoot || roots.size > 0) && !roots.has(liveRoot)) {
      suppressCrossRoot =
        liveSel.kind === 'text' && targetSel?.kind === 'text'
          ? !referencesTextRoot(
              host.getValue(),
              hostAccess.getSchema?.() ?? hostEd?.state.schema,
              liveRoot,
              targetRoot
            )
          : !(
              liveSel.kind === 'node' &&
              liveSel.mode === 'object' &&
              targetSel?.kind === 'text'
            );
    }
  }
  return targetSel !== undefined &&
    !(targetSel === null && liveSel !== null) &&
    !suppressCrossRoot
    ? [
        ...entry.steps,
        {
          kind: 'setSelection',
          next: targetSel,
          prev: isUndo ? entry.selectionAfter : entry.selectionBefore,
        },
      ]
    : entry.steps;
}

function attachWrapForView(port: ExtendedHistoryPort): void {
  Object.defineProperty(port, 'wrapForView', {
    configurable: true,
    value: (
      wrapPlainPort: (
        raw: object,
        overrides: Record<PropertyKey, unknown>
      ) => unknown,
      view: unknown,
      isBlocked: () => boolean,
      hasActiveProjection: () => boolean,
      getActiveProjectionMode: () => unknown,
      isDead: () => boolean,
      trackCleanup: (fn: () => void) => () => void,
      runInWriteGate: <R>(fn: () => R) => R
    ) => {
      const raw = port as ExtendedHistoryPort & Record<string, unknown>;
      const admin =
        <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
        (...args: A): R =>
          isBlocked() || hasActiveProjection() || !fn
            ? fb
            : runInWriteGate(() => fn.apply(raw, args));
      const allowed = (
        dir: 'redo' | 'undo',
        opts?: Readonly<Record<string, unknown>>
      ) =>
        !isBlocked() && (raw.allowsReplay?.(view as Editor, dir, opts) ?? true);
      const blk = <R extends string>(reason: R) =>
        ({ reason, status: 'blocked' }) as const;
      const blocked = blk('read-only');
      const resultFn = (dir: 'redo' | 'undo') => {
        const fn = dir === 'undo' ? raw.undoResult : raw.redoResult;
        return (
          fn &&
          ((opts?: Readonly<Record<string, unknown>>) => {
            const access = allowed(dir, opts);
            if (access === 'unavailable') {
              return {
                settled: Promise.resolve(blocked),
                status: 'pending',
              } as const;
            }
            return access ? runInWriteGate(() => fn(opts)) : blocked;
          })
        );
      };
      const dirFn =
        (dir: 'redo' | 'undo', run: boolean) =>
        (opts?: Readonly<Record<string, unknown>>) =>
          allowed(dir, opts) === true &&
          (run
            ? runInWriteGate(() => raw[dir](opts))
            : raw[dir === 'undo' ? 'canUndo' : 'canRedo'](opts));
      const { record, register, restore, subscribe, toJSON } = raw;
      const wrapped = wrapPlainPort(raw, {
        canRedo: dirFn('redo', false),
        canUndo: dirFn('undo', false),
        clear: admin(raw.clear, undefined),
        hasActiveProjection,
        ...(record && {
          record: (
            effect: unknown,
            value: unknown,
            opts?: Readonly<Record<string, unknown>>
          ) =>
            isBlocked() || Boolean(getActiveProjectionMode())
              ? blk('readOnly')
              : (runInWriteGate(() => record.call(raw, effect, value, opts)) ??
                blk('unavailable')),
        }),
        recordEffect: admin(raw.recordEffect, undefined),
        redo: dirFn('redo', true),
        redoResult: resultFn('redo'),
        ...(register && { register: admin(register, NOOP_EFFECT) }),
        ...(restore && { restore: admin(restore, false) }),
        ...(subscribe && {
          subscribe: (l: () => void) =>
            isDead()
              ? NOOP_EFFECT
              : trackCleanup(subscribe(() => !isDead() && l())),
        }),
        ...(toJSON && { toJSON }),
        undo: dirFn('undo', true),
        undoResult: resultFn('undo'),
      });
      const st = HISTORY_STATE_BY_PORT.get(raw);
      if (st) HISTORY_STATE_BY_PORT.set(wrapped as HistoryReplayPortApi, st);
      return wrapped;
    },
  });
}

/** Creates the always-rebasing history capability slot attached by `HistoryPlugin`. */
export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const defaultMaxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 100;
  const defaultMergeWindow = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;

  return {
    createSessionState: (host) => {
      const undoStack: HistoryEntry[] = [];
      const redoStack: HistoryEntry[] = [];
      const pendingEffects: RecordedEffect[] = [];
      const getEditor = () => host.getEditor?.() as Editor | undefined;
      const getInternals = () => {
        const ed = getEditor();
        return ed ? EDITOR_INTERNALS.get(ed) : undefined;
      };
      const liveOption = (key: keyof HistoryConfig) =>
        getLiveHistoryConfig(getEditor(), options)?.[key];

      let destroyed = false;
      let inReplay = false;
      let replayCommitInFlight = false;
      let replayCommitted = false;
      let pendingReactiveSteps: Step[] | null = null;
      let replayEpoch = 0;
      let mergeBreak = false;

      const makeBus = <Args extends unknown[]>() => {
        const callbacks = new Set<(...args: Args) => void>();
        return {
          clear: () => callbacks.clear(),
          notify: (...args: Args) => {
            if (destroyed || !callbacks.size) return;
            for (const listener of [...callbacks]) {
              try {
                listener(...args);
              } catch (error) {
                host.reportError?.(error);
              }
            }
          },
          subscribe: (listener: (...args: Args) => void) => {
            if (destroyed) return NOOP_EFFECT;
            callbacks.add(listener);
            return () => {
              callbacks.delete(listener);
            };
          },
        };
      };
      const historyBus = makeBus<[]>();
      const outcomeBus = makeBus<[HistoryReplayOutcomeEvent]>();

      const state: HistoryState = {
        effectHandlers: new Map(),
        flushHandlers: new Set(),
        get maxDepth() {
          const v = liveOption('maxDepth');
          return isNonNegFinite(v) ? Math.floor(v) : defaultMaxDepth;
        },
        get mergeWindowMs() {
          const v = liveOption('newBatchDelay');
          return isNonNegFinite(v) ? v : defaultMergeWindow;
        },
        onRestore: () => {
          replayEpoch += 1;
          state.writeGeneration += 1;
          historyBus.notify();
        },
        pendingDirection: null,
        pendingEffects,
        provisionalEntries: new Set(),
        redoStack,
        replayHandlers: new Map(),
        undoStack,
        writeGeneration: 0,
      };

      const setPendingDirection = (next: 'redo' | 'undo' | null): void => {
        if (state.pendingDirection === next) return;
        state.pendingDirection = next;
        historyBus.notify();
      };
      const canMutate = (): boolean =>
        !destroyed && (host.canMutate ? host.canMutate() : true);
      const clearPending = () => {
        pendingEffects.length = 0;
      };
      const discardRedos = () => {
        redoStack.length = 0;
        state.writeGeneration += 1;
      };
      const pushCapped = (stack: HistoryEntry[], entry: HistoryEntry) => {
        stack.push(entry);
        while (stack.length > state.maxDepth) {
          const evicted = stack.shift();
          if (evicted) state.provisionalEntries.delete(evicted);
        }
      };
      const refusalReason = (): string | undefined => {
        const ref = getInternals()?.getLastRefusal?.();
        return isPlainObj(ref) && isString(ref.reason) ? ref.reason : undefined;
      };

      const rebaseBothStacks = (steps: readonly Step[]): void => {
        if (!steps.length || (!undoStack.length && !redoStack.length)) return;
        mergeBreak = true;
        const uChanged = rebaseStackTopDown(undoStack, steps, true);
        const rChanged = rebaseStackTopDown(redoStack, steps, false);
        if (uChanged || rChanged) historyBus.notify();
      };

      const rebasePendingRemote: NonNullable<
        HistoryReplayPortApi['rebasePendingRemote']
      > = (rawRemoteSteps, effectiveRemoteSteps, rebasedPending) => {
        if (!undoStack.length && !redoStack.length) return;
        mergeBreak = true;
        let uChanged = false;
        const allPrevSteps: Step[] = [];
        for (const p of rebasedPending) allPrevSteps.push(...p.prevSteps);
        const composedPrevSteps =
          allPrevSteps.length > 0
            ? appendComposedSteps([], allPrevSteps, false)
            : allPrevSteps;
        let matchedCount = 0;
        if (allPrevSteps.length > 0 && undoStack.length > 0) {
          const revFwd: Step[][] = [];
          for (let i = undoStack.length - 1; i >= 0; i -= 1) {
            const entry = undoStack[i];
            if (!entry.steps.length) break;
            revFwd.push(invertSteps(entry.steps));
            const fwdConcat: Step[] = [];
            for (let j = revFwd.length - 1; j >= 0; j -= 1) {
              fwdConcat.push(...revFwd[j]);
            }
            const composedFwd = appendComposedSteps([], fwdConcat, false);
            if (
              sameValue(fwdConcat, allPrevSteps) ||
              sameValue(composedFwd, allPrevSteps) ||
              sameValue(composedFwd, composedPrevSteps)
            ) {
              matchedCount = revFwd.length;
              break;
            }
            if (fwdConcat.length > allPrevSteps.length + 16) break;
          }
        }
        if (matchedCount > 0) {
          const startIdx = undoStack.length - matchedCount;
          let curRemote: readonly Step[] = rawRemoteSteps;
          for (let i = startIdx; i < undoStack.length; i += 1) {
            const entry = undoStack[i];
            const fwd = invertSteps(entry.steps);
            const { aPrime, bPrime } = transformStepLists(
              fwd,
              curRemote,
              'pending'
            );
            const nextInv = stripNoOpMoves(invertSteps(aPrime));
            entry.steps = entry.replayGuard
              ? (entry.replayGuard.rebase(curRemote, nextInv) ?? nextInv)
              : nextInv;
            entry.rebased = true;
            entry.selectionBefore = mapSelOverSteps(
              entry.selectionBefore,
              curRemote
            );
            entry.selectionAfter = mapSelOverSteps(
              entry.selectionAfter,
              bPrime
            );
            curRemote = bPrime;
            uChanged = true;
          }
          if (
            rebaseStackTopDown(undoStack, rawRemoteSteps, true, startIdx - 1)
          ) {
            uChanged = true;
          }
          let write = 0;
          for (const entry of undoStack) {
            if (hasEntryContent(entry)) {
              undoStack[write] = entry;
              write += 1;
            } else {
              uChanged = true;
            }
          }
          undoStack.length = write;
        } else {
          uChanged = rebaseStackTopDown(undoStack, effectiveRemoteSteps, true);
        }
        const rChanged = rebaseStackTopDown(
          redoStack,
          effectiveRemoteSteps,
          false
        );
        if (uChanged || rChanged) historyBus.notify();
      };

      let effectsRt: ReturnType<typeof createEffectsRuntime>;

      const clearHistory = () => {
        replayEpoch += 1;
        effectsRt.clearDeferred();
        undoStack.length = 0;
        redoStack.length = 0;
        state.provisionalEntries.clear();
        mergeBreak = false;
        clearPending();
        state.writeGeneration += 1;
        historyBus.notify();
      };

      const replayEntrySteps = (
        entry: HistoryEntry,
        isUndo: boolean,
        reactiveBuf: Step[]
      ) => {
        const guard =
          entry.replayGuard ??
          host.getPort(AuthoredPolicyPort)?.captureReplayGuard?.();
        if (guard && !guard.allow(host.getValue(), entry.steps, isUndo)) {
          return { committedCommit: null, published: false };
        }
        const liveInverseSteps = captureLiveInverseSteps(
          host.getValue(),
          entry.steps
        );
        const allSteps = buildReplaySteps(host, entry, isUndo);
        if (!effectsRt.canApplySteps(entry, allSteps)) {
          return {
            blocked: refusalReason() ?? 'blocked',
            committedCommit: null,
            published: false,
          };
        }
        let committedCommit: Commit | null = null;
        let published = false;
        inReplay = true;
        state.pendingDirection = dirName(isUndo);
        pendingReactiveSteps = reactiveBuf;
        replayCommitted = false;
        replayCommitInFlight = true;
        try {
          const replayOrigin = dirOrigin(isUndo);
          committedCommit = runWithTrustedInternalOrigin(
            host,
            replayOrigin,
            () =>
              host.applySteps(allSteps, {
                origin: replayOrigin,
                save: false,
                tags: ['historic'],
              })
          );
          published = committedCommit !== null || replayCommitted;
        } catch {
          published = replayCommitted;
        } finally {
          replayCommitInFlight = false;
          pendingReactiveSteps = null;
          inReplay = false;
        }
        return {
          blocked: published ? undefined : refusalReason(),
          committedCommit,
          liveInverseSteps,
          published,
        };
      };

      const commitOpposite = (
        entry: HistoryEntry,
        isUndo: boolean,
        targetInsertIdx: number,
        startWriteGen: number,
        reactiveBuf: readonly Step[],
        liveInverseSteps?: readonly Step[]
      ) => {
        const inverted: HistoryEntry = {
          ...entry,
          rebased: true,
          steps: liveInverseSteps
            ? liveInverseSteps.slice()
            : invertSteps(entry.steps),
        };
        if (reactiveBuf.length) {
          rebaseStackTopDown([inverted], reactiveBuf, !isUndo);
        }
        if (
          !hasEntryContent(inverted) ||
          (isUndo &&
            (state.writeGeneration !== startWriteGen || state.maxDepth <= 0))
        ) {
          return;
        }
        const stack = isUndo ? redoStack : undoStack;
        if (isUndo) pushCapped(stack, inverted);
        else {
          stack.splice(targetInsertIdx, 0, inverted);
          while (stack.length > state.maxDepth) stack.shift();
        }
        if (state.maxDepth > 0) historyBus.notify();
      };

      const executeDirection = (
        isUndo: boolean,
        replayOptions?: Readonly<Record<string, unknown>>
      ): HistoryResult => {
        if (!canMutate()) return { status: 'empty' };
        const authorFilter = extractAuthorFilter(replayOptions);
        const direction = dirName(isUndo);
        if (
          state.pendingDirection !== null ||
          inReplay ||
          effectsRt.isBusy(isUndo)
        ) {
          outcomeBus.notify({ direction, status: 'busy' });
          return { status: 'busy' };
        }
        effectsRt.beforeExecute();
        const sourceStack = isUndo ? undoStack : redoStack;
        const targetInsertIdx = (isUndo ? redoStack : undoStack).length;
        const startWriteGen = state.writeGeneration;
        const startEpoch = replayEpoch;
        const current = () => !destroyed && replayEpoch === startEpoch;
        const report = (result: HistorySettlement) => {
          outcomeBus.notify({ direction, ...result });
          return result;
        };
        const isBlocked = (reason: string) =>
          report({ reason, status: 'blocked' });
        let cascadeFloor = sourceStack.length;
        const restoreEntry = (entry: HistoryEntry) =>
          sourceStack.splice(cascadeFloor, 0, entry);
        const clearDirection = () => {
          if (!effectsRt.hasDeferredReactive()) setPendingDirection(null);
        };

        const finishEntry = (
          entry: HistoryEntry,
          outcome: ReplayOutcome,
          reactiveBuf: readonly Step[],
          liveInverseSteps?: readonly Step[]
        ): HistorySettlement | undefined => {
          if (!current()) return { status: 'applied' };
          if (entry.firstWriteBlockedReason !== undefined) {
            return isBlocked(entry.firstWriteBlockedReason);
          }
          if (outcome.status === 'applied') {
            commitOpposite(
              entry,
              isUndo,
              targetInsertIdx,
              startWriteGen,
              reactiveBuf,
              liveInverseSteps
            );
            return report({ status: 'applied' });
          }
          if (outcome.status === 'skipped') {
            if (outcome.cascade !== false) return undefined;
            historyBus.notify();
            report(
              outcome.reason === undefined
                ? { status: 'skipped' }
                : { reason: outcome.reason, status: 'skipped' }
            );
            return { status: 'empty' };
          }
          restoreEntry(entry);
          historyBus.notify();
          if (outcome.status === 'blocked') {
            return isBlocked(outcome.reason ?? 'blocked');
          }
          const reason = refusalReason();
          return reason ? isBlocked(reason) : report({ status: 'failed' });
        };

        type Pending = {
          effects: Promise<ReplayOutcome>;
          entry: HistoryEntry;
          liveInverseSteps?: Step[];
          reactiveBuf: Step[];
        };

        const advance = (resuming: boolean): HistorySettlement | Pending => {
          while (cascadeFloor > 0) {
            if (resuming && !current()) return { status: 'applied' };
            const nextIdx = findNextEntryIndex(
              sourceStack,
              cascadeFloor,
              authorFilter
            );
            if (nextIdx < 0) break;
            const effRefusal = effectsRt.checkEffectRefusal(
              sourceStack[nextIdx],
              isUndo
            );
            if (effRefusal !== undefined) return isBlocked(effRefusal);
            cascadeFloor = nextIdx;
            const entry =
              nextIdx === sourceStack.length - 1
                ? sourceStack.pop()
                : sourceStack.splice(nextIdx, 1)[0];
            if (!entry) break;
            mergeBreak = true;
            const saved =
              authorFilter && nextIdx < sourceStack.length
                ? {
                    selectionAfter: entry.selectionAfter,
                    selectionBefore: entry.selectionBefore,
                    steps: entry.steps,
                  }
                : null;
            if (saved) {
              for (let i = nextIdx; i < sourceStack.length; i += 1) {
                const inv = invertSteps(sourceStack[i].steps);
                if (inv.length) rebaseStackTopDown([entry], inv, isUndo);
              }
            }
            if (!hasEntryContent(entry)) continue;
            if (!resuming) state.pendingDirection = direction;
            const reactiveBuf: Step[] = [];
            let liveInverseSteps: Step[] | undefined;
            if (entry.steps.length) {
              if (
                !resuming &&
                isUndo &&
                hasDivergedRootDelete(entry, () => host.getValue())
              ) {
                if (saved) Object.assign(entry, saved);
                restoreEntry(entry);
                state.pendingDirection = null;
                historyBus.notify();
                return isBlocked('root-content-diverged');
              }
              const above =
                saved && nextIdx < sourceStack.length
                  ? sourceStack.splice(nextIdx)
                  : null;
              const {
                blocked: reason,
                committedCommit,
                liveInverseSteps: capturedInverse,
                published,
              } = replayEntrySteps(entry, isUndo, reactiveBuf);
              liveInverseSteps = capturedInverse;
              if (!published) {
                const active = current();
                if (active) {
                  if (above) {
                    if (reactiveBuf.length) {
                      rebaseStackTopDown(above, reactiveBuf, isUndo);
                    }
                    sourceStack.push(...above);
                  }
                  if (saved) Object.assign(entry, saved);
                  if (reactiveBuf.length) {
                    rebaseStackTopDown([entry], reactiveBuf, isUndo);
                  }
                  if (hasEntryContent(entry)) restoreEntry(entry);
                }
                if (!resuming) clearDirection();
                if (!resuming || active) historyBus.notify();
                return reason
                  ? isBlocked(reason)
                  : report({ status: 'failed' });
              }
              if (above) {
                rebaseStackTopDown(
                  above,
                  reactiveBuf.length
                    ? [...entry.steps, ...reactiveBuf]
                    : entry.steps,
                  isUndo
                );
                sourceStack.push(...above);
              }
              if (committedCommit !== null && !replayCommitted) {
                effectsRt.onDeferredCommit(
                  committedCommit,
                  direction,
                  startEpoch
                );
              }
            }
            const effects = effectsRt.runEffects(entry, isUndo, startEpoch);
            if (isThenable(effects)) {
              return { effects, entry, liveInverseSteps, reactiveBuf };
            }
            const settled = finishEntry(
              entry,
              effects,
              reactiveBuf,
              liveInverseSteps
            );
            if (settled) {
              if (!resuming) clearDirection();
              return settled;
            }
          }
          if (!resuming) clearDirection();
          return { status: 'empty' };
        };

        const resume = async (pending: Pending): Promise<HistorySettlement> => {
          try {
            let next: Pending | HistorySettlement = pending;
            while ('effects' in next) {
              next =
                finishEntry(
                  next.entry,
                  await next.effects,
                  next.reactiveBuf,
                  next.liveInverseSteps
                ) ?? advance(true);
            }
            return next;
          } finally {
            clearDirection();
          }
        };
        const result = advance(false);
        if ('effects' in result) {
          historyBus.notify();
          return { settled: resume(result), status: 'pending' };
        }
        return result;
      };

      effectsRt = createEffectsRuntime({
        canMutate,
        clearHistory,
        discardRedos,
        executeDirection,
        getEditor,
        getInternals,
        getReplayEpoch: () => replayEpoch,
        host,
        isDestroyed: () => destroyed,
        isInReplay: () => inReplay,
        isReplayCommitInFlight: () => replayCommitInFlight,
        notifyHistory: () => historyBus.notify(),
        pushCapped,
        refusalReason,
        setMergeBreak: (v) => {
          mergeBreak = v;
        },
        setPendingDirection,
        state,
      });
      state.canMutate = canMutate;
      state.clearDeferred = effectsRt.clearDeferred;
      state.host = host;

      const dirApi =
        (isUndo: boolean) => (o?: Readonly<Record<string, unknown>>) => {
          const r = executeDirection(isUndo, o);
          return r.status === 'applied' || r.status === 'pending';
        };
      const hasNext = (
        stack: HistoryEntry[],
        opts?: Readonly<Record<string, unknown>>
      ) =>
        findNextEntryIndex(stack, stack.length, extractAuthorFilter(opts)) >= 0;

      const getPending = () => state.pendingDirection;
      const port: ExtendedHistoryPort = {
        canRedo: (o) =>
          canMutate() &&
          !state.provisionalEntries.size &&
          hasNext(redoStack, o),
        canUndo: (o) => canMutate() && hasNext(undoStack, o),
        clear: () => {
          if (canMutate()) clearHistory();
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: getPending,
          redos: toEntryViews(redoStack),
          undos: toEntryViews(undoStack),
        }),
        pending: getPending,
        rebasePendingRemote,
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: dirApi(false),
        redoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(false, o),
        subscribe: historyBus.subscribe,
        subscribeReplayOutcome: outcomeBus.subscribe,
        topEntry: (d: 'redo' | 'undo') =>
          (d === 'undo' ? undoStack : redoStack).at(-1),
        undo: dirApi(true),
        undoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(true, o),
        ...effectsRt.extendApi(),
      };

      attachWrapForView(port);
      HISTORY_STATE_BY_PORT.set(port, state);
      host.registerPort(HistoryReplayPort, port);

      return {
        api: port,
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
          if (effectsRt.checkDeferredOnCommit(commit)) {
            clearPending();
            return;
          }
          if ('replaced' in commit && commit.replaced === true) {
            clearHistory();
            return;
          }
          const { meta, steps, tags, selectionAfter } = commit;
          const { origin, merge } = meta;
          let schemaRecords: Record<string, unknown> | null | undefined;
          const docSteps = steps.filter((step) => {
            if (
              step.kind === 'setSelection' ||
              (meta.save !== true && IGNORED_HISTORY_STEPS.has(step))
            ) {
              return false;
            }
            if (step.kind !== 'recordOp') return true;
            if (
              step.collection === 'ink-rounds' ||
              (step.collection === 'ink-copies' && step.prev === undefined)
            ) {
              return false;
            }
            if (schemaRecords === undefined) {
              const recs = getInternals()?.getSchemaConfig?.()?.records;
              schemaRecords = isPlainObj(recs) ? recs : null;
            }
            if (!schemaRecords) return true;
            const col = schemaRecords[step.collection];
            return !isPlainObj(col) || col.history !== 'retain';
          });
          const deferredDir = effectsRt.takeDeferredReactiveDir(steps);
          if (deferredDir !== undefined || inReplay) {
            clearPending();
            rebaseBothStacks(docSteps);
            if (deferredDir !== undefined) {
              effectsRt.onDeferredReactive(deferredDir);
            } else if (docSteps.length) pendingReactiveSteps?.push(...docSteps);
            return;
          }
          const rawMeta = meta as Record<string, unknown>;
          const lockOnly =
            !pendingEffects.length &&
            docSteps.length > 0 &&
            docSteps.every(
              (s) =>
                s.kind === 'setProps' &&
                Object.hasOwn(s.next, 'locked') &&
                Object.keys(s.next).length === 1 &&
                Object.keys(s.prev).every((k) => k === 'locked')
            ) &&
            host.getPort(LockPolicyPort) !== undefined;
          const skipHistory =
            lockOnly ||
            meta.save === false ||
            rawMeta.skipHistory === true ||
            tags.includes('history-skip') ||
            rawMeta.history === 'skip' ||
            rawMeta.history === false ||
            (origin === 'sync:remote' && isTrustedRemoteActive(host));
          if (skipHistory || !docSteps.length) {
            clearPending();
            if (skipHistory && !tags.includes('history:rebased')) {
              rebaseBothStacks(docSteps);
            }
            return;
          }
          const cfg = getLiveHistoryConfig(getEditor(), options);
          if (
            (origin !== undefined && cfg?.ignoredOrigins?.includes(origin)) ||
            (cfg?.trackedOrigins &&
              (origin === undefined || !cfg.trackedOrigins.includes(origin)))
          ) {
            clearPending();
            rebaseBothStacks(docSteps);
            return;
          }
          if (state.maxDepth === 0) {
            undoStack.length = 0;
            clearPending();
            discardRedos();
            historyBus.notify();
            return;
          }
          const userId = meta.userId ?? host.userId;
          const now = Date.now();
          const effects = pendingEffects.splice(0);
          const prev = undoStack.at(-1);
          const isNormalizeMerge =
            merge === true &&
            isString(origin) &&
            origin.startsWith('normalize:');
          const isolate = tags.includes('history-isolate');
          const effMerge =
            merge ?? (tags.includes('history-merge') ? true : undefined);
          const canMergeMeta =
            !mergeBreak &&
            !isolate &&
            !tags.includes('history-push') &&
            state.pendingDirection === null &&
            rawMeta.history !== 'new-batch' &&
            effMerge !== false &&
            prev !== undefined &&
            !prev.rebased &&
            (effMerge === true ||
              (state.mergeWindowMs > 0 &&
                now - prev.timestamp <= state.mergeWindowMs)) &&
            (isNormalizeMerge ||
              (prev.userId === userId && prev.origin === origin)) &&
            prev.steps.length > 0 &&
            sameRootScope(prev.steps, docSteps);
          if (
            canMergeMeta &&
            mergeEntrySteps(
              prev,
              docSteps,
              effects.length > 0,
              effMerge === true,
              isNormalizeMerge
            )
          ) {
            prev.effects.push(...effects);
            prev.selectionAfter = selectionAfter;
            prev.timestamp = now;
          } else {
            pushCapped(undoStack, {
              effects,
              id: allocEntryId(),
              origin,
              replayGuard: host
                .getPort(AuthoredPolicyPort)
                ?.captureReplayGuard?.(commit),
              selectionAfter,
              selectionBefore: commit.selectionBefore,
              steps: invertSteps(docSteps),
              timestamp: now,
              userId,
            });
            if (state.pendingDirection === null) mergeBreak = isolate;
          }
          discardRedos();
          historyBus.notify();
        },
        onDestroy: () => {
          destroyed = true;
          replayEpoch += 1;
          effectsRt.onDestroy();
          historyBus.clear();
          outcomeBus.clear();
          HISTORY_STATE_BY_PORT.delete(port);
          undoStack.length = 0;
          redoStack.length = 0;
          state.provisionalEntries.clear();
          clearPending();
          state.pendingDirection = null;
        },
        prepareCommit: effectsRt.prepareCommit,
        state,
      };
    },
    hookMask: HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

const replayKey =
  (m: 'redo' | 'undo') =>
  ({ editor }: { editor: Editor }) =>
    editor.getPort(HistoryReplayPort)?.[m]() ?? false;

/** Always-rebasing undo/redo history plugin with effect replay and snapshot restore. */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin<HistoryOptions>({
    build: ({ options }) => {
      if (options.enabled === false) return [];
      const redo = replayKey('redo');
      const cfgInit = {
        ignoredOrigins: null as readonly string[] | null,
        maxDepth: options.maxDepth ?? 100,
        newBatchDelay: options.mergeWindowMs ?? 500,
        trackedOrigins: null as readonly string[] | null,
        ...options.initialState,
      };
      return [
        provide(capabilityFacet, createHistoryCapability(options)),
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

/** Install `HistoryPlugin` with optional configuration. */
export function history(options?: HistoryOptions) {
  return options ? HistoryPlugin.configure(options) : HistoryPlugin;
}
