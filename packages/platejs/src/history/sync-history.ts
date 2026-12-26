import {
  applyStep,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  type HistoryEffectRegistration,
  type HistoryEntryView,
  type HistoryReadSnapshot,
  type HistoryReplayExtensions,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  type HistoryResult,
  type HistorySettlement,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  invertStep,
  invertSteps,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  mapSelection,
  pathEquals,
  sameValue,
  type Selection,
  selectionGet,
  type SessionHost,
  type Step,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  asObject,
  asString,
  isObj,
  isString,
  nonEmptyString,
} from '../core/plugin-utils';
import { explicitRootOf, trySelectionRoot } from '../core/selection-root';
import {
  isTrustedRemoteActive,
  runWithTrustedInternalOrigin,
} from '../core/trusted-remote';
import { pruneOrphanedInkEntries } from './linear-snapshot';
import {
  HISTORY_CAPABILITY_ID,
  type HistoryOptions,
  HistoryRuntimePort,
  type LinearEntry,
  type LinearRecorder,
  linearRecorders,
  liveHistoryConfig,
} from './runtime';
import type { HistoryJSON } from './snapshot-types';

/** Context provided when replaying a recorded editor effect during undo or redo. */
export interface EditorEffectHistoryReplayContext<T = unknown> {
  readonly direction?: 'redo' | 'undo';
  readonly editor: Editor;
  readonly firstWrite: Promise<EditorEffectHistoryReplayResult<T>> | null;
}

/** Outcome union returned by an editor effect replay handler. */
export type EditorEffectHistoryReplayResult<T = unknown> =
  | Readonly<{
      readonly cascade?: boolean;
      readonly ok?: boolean;
      readonly reason?: string;
      readonly status: 'blocked' | 'skipped';
    }>
  | Readonly<{
      readonly ok?: boolean;
      readonly status: 'applied';
      readonly value: T;
    }>;

export interface RecordedEffect {
  readonly firstWrite?: Promise<unknown>;
  readonly invert?: (v: unknown) => unknown;
  readonly label: string;
  readonly redo?: () => unknown;
  readonly registered?: boolean;
  readonly trusted?: boolean;
  readonly type?: unknown;
  readonly undo?: () => unknown;
  value?: unknown;
}

/** Event emitted after a history undo or redo replay attempt finishes. */
export interface HistoryReplayOutcomeEvent {
  readonly direction: 'redo' | 'undo';
  readonly reason?: string;
  readonly status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'skipped';
}

export interface ReplayOutcome {
  readonly cascade?: boolean;
  readonly reason?: string;
  readonly status: 'applied' | 'blocked' | 'failed' | 'skipped';
  readonly value?: unknown;
}

export interface HistoryEntry {
  readonly effects: RecordedEffect[];
  firstWriteBlockedReason?: string;
  firstWriteSettled?: boolean;
  readonly id: number;
  readonly origin?: string;
  provisional?: boolean;
  rebased?: boolean;
  replayGuard?: ReturnType<
    NonNullable<AuthoredPolicyPortApi['captureReplayGuard']>
  >;
  selectionAfter: Selection | null;
  selectionBefore: Selection | null;
  steps: Step[];
  timestamp: number;
  readonly userId?: string;
  viewCache?: {
    readonly effectsCount: number;
    readonly timestamp: number;
    readonly view: HistoryEntryView;
  };
  readonly visible?: (editor: Editor) => boolean | 'unavailable';
}

interface FlushRegistration {
  readonly effect: unknown;
  readonly flush: () => void;
}

/** Internal session state tracking undo/redo stacks and registered effect handlers. */
export interface HistoryState {
  readonly effectHandlers: Map<unknown, HistoryEffectRegistration>;
  readonly flushHandlers: Set<FlushRegistration>;
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
  onRestore?: (host: SessionHost) => void;
  pendingDirection: 'redo' | 'undo' | null;
  pendingEffects: RecordedEffect[];
  readonly provisionalEntries: Set<HistoryEntry>;
  readonly redoStack: HistoryEntry[];
  readonly replayHandlers: Map<
    unknown,
    NonNullable<HistoryEffectRegistration['replay']>
  >;
  readonly undoStack: HistoryEntry[];
  writeGeneration: number;
}

export type ExtendedHistoryPort = HistoryReplayPortApi &
  HistoryReplayExtensions & {
    readonly subscribeReplayOutcome?: (
      listener: (event: HistoryReplayOutcomeEvent) => void
    ) => () => void;
  };

export type HistoryRebaser = (
  entrySteps: Step[],
  remoteSteps: readonly Step[]
) => Step[];

export interface SyncHistoryRecorder {
  readonly host: SessionHost;
  readonly instance: {
    api: HistoryReplayPortApi;
    onAbort?: () => void;
    onCommit?: (commit: Commit) => void;
    onDestroy?: () => void;
    prepareCommit?: (draft: { readonly steps: readonly Step[] }) => void;
    state: HistoryState;
  };
  readonly listeners: Set<() => void>;
  readonly options: HistoryOptions;
  readonly outcomeListeners: Set<(event: HistoryReplayOutcomeEvent) => void>;
}

export interface CollabExtContext {
  readonly canMutate: () => boolean;
  readonly clearHistory: () => void;
  readonly discardRedos: () => void;
  readonly executeDirection: (
    isUndo: boolean,
    opts?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
  readonly getEditor: () => Editor | undefined;
  readonly getInternals: () =>
    | ReturnType<typeof EDITOR_INTERNALS.get>
    | undefined;
  readonly getReplayEpoch: () => number;
  readonly host: SessionHost;
  readonly isDestroyed: () => boolean;
  readonly isInReplay: () => boolean;
  readonly isReplayCommitInFlight: () => boolean;
  readonly notifyHistory: () => void;
  readonly pushCapped: (stack: HistoryEntry[], entry: HistoryEntry) => void;
  readonly refusalReason: () => string | undefined;
  readonly setMergeBreak: (v: boolean) => void;
  readonly setPendingDirection: (next: 'redo' | 'undo' | null) => void;
  readonly state: HistoryState;
}

export interface CollabExtInstance {
  readonly beforeExecute?: () => void;
  readonly canApplySteps?: (entry: HistoryEntry, allSteps: Step[]) => boolean;
  readonly checkDeferredOnCommit?: (commit: Commit) => boolean;
  readonly checkEffectRefusal?: (
    entry: HistoryEntry,
    isUndo: boolean
  ) => string | undefined;
  readonly clearDeferred?: () => void;
  readonly emptyJSON?: () => unknown;
  readonly extendApi?: () => Partial<ExtendedHistoryPort>;
  readonly extractAuthorFilter?: (
    opts?: Readonly<Record<string, unknown>>
  ) => ReadonlySet<string> | null;
  readonly findNextIndex?: (
    stack: readonly HistoryEntry[],
    floor: number,
    authorFilter: ReadonlySet<string> | null
  ) => number;
  readonly hasDeferredReactive?: () => boolean;
  readonly isBusy?: (isUndo: boolean) => boolean;
  readonly onDeferredCommit?: (
    commit: Commit,
    direction: 'redo' | 'undo',
    epoch: number
  ) => void;
  readonly onDestroy?: () => void;
  readonly prepareCommit?: (draft: { readonly steps: readonly Step[] }) => void;
  readonly runEffects?: (
    entry: HistoryEntry,
    isUndo: boolean,
    epoch: number
  ) => ReplayOutcome | Promise<ReplayOutcome>;
  readonly takeDeferredReactiveDir?: (
    steps: readonly Step[]
  ) => 'redo' | 'undo' | undefined;
  readonly onDeferredReactive?: (dir: 'redo' | 'undo') => void;
}

export const HISTORY_STATE_BY_PORT = new WeakMap<
  HistoryReplayPortApi,
  HistoryState
>();
export const syncHistoryRecorders = new WeakMap<
  HistoryReplayPortApi,
  SyncHistoryRecorder
>();
export const NOOP_EFFECT = () => {};

let nextHistoryEntryId = 0;
export const allocEntryId = () => (nextHistoryEntryId += 1);

export const dirName = (isUndo: boolean): 'redo' | 'undo' =>
  isUndo ? 'undo' : 'redo';
export const dirOrigin = (isUndo: boolean): 'history:redo' | 'history:undo' =>
  isUndo ? 'history:undo' : 'history:redo';

export const ownProp = (
  obj: Readonly<Record<string, unknown>> | undefined,
  key: string
): unknown => (obj && Object.hasOwn(obj, key) ? obj[key] : undefined);

export const isThenable = (v: unknown): v is Promise<unknown> =>
  v !== null &&
  (typeof v === 'object' || typeof v === 'function') &&
  typeof (v as { then?: unknown }).then === 'function';

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && !Array.isArray(v);

export const isHistoryRecord = (v: unknown): v is Record<string, unknown> =>
  isPlainObj(v) && Object.keys(v).every(isSafeObjectKey);

const hasEntryContent = (e: HistoryEntry): boolean =>
  e.steps.length > 0 || e.effects.length > 0;

export const sameTarget = (
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
): boolean => a.root === b.root && pathEquals(a.path, b.path);

export const getEffectKey = (effect: unknown): string | undefined =>
  asString(effect) ?? asString(asObject(effect)?.key);

export const propKeys = (step: { prev: object; next: object }) =>
  new Set([...Object.keys(step.prev), ...Object.keys(step.next)]);

export const entryMeta = ({
  origin,
  timestamp,
  userId,
}: Pick<HistoryEntry, 'origin' | 'timestamp' | 'userId'>) => ({
  ...(origin !== undefined ? { origin } : {}),
  timestamp,
  ...(userId !== undefined ? { userId } : {}),
});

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

function upgradeLinearEntry(entry: LinearEntry, isUndo: boolean): HistoryEntry {
  const { effects, selectionAfter, selectionBefore, steps, view } = entry;
  return {
    ...view,
    effects: effects.map((e) => ({ ...e, trusted: true })),
    id: allocEntryId(),
    selectionAfter,
    selectionBefore,
    steps: isUndo ? invertSteps(steps) : steps,
  };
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

const isPathInvariantRemote = (s: Step): boolean =>
  s.kind === 'spliceText' ||
  s.kind === 'setProps' ||
  s.kind === 'setLeafMarks' ||
  s.kind === 'setMeta' ||
  s.kind === 'recordOp' ||
  s.kind === 'setSelection';

function selectionMayBeAffected(sel: Selection | null, remote: Step): boolean {
  if (!sel || remote.kind === 'setSelection') return false;
  if (isPathInvariantRemote(remote)) {
    return (
      remote.kind === 'spliceText' &&
      sel.kind === 'text' &&
      explicitRootOf(sel) === remote.root &&
      (pathEquals(sel.anchor.path, remote.path) ||
        pathEquals(sel.focus.path, remote.path))
    );
  }
  if (remote.kind === 'spliceChildren' && sel.kind === 'text') {
    if (explicitRootOf(sel) !== remote.root) return false;
    const rDepth = remote.path.length;
    const hit = (p: readonly number[]) => {
      if (p.length <= rDepth) return false;
      for (let i = 0; i < rDepth; i += 1) {
        if (p[i] !== remote.path[i]) return false;
      }
      return p[rDepth] >= remote.index;
    };
    return hit(sel.anchor.path) || hit(sel.focus.path);
  }
  return true;
}

function mapSelectionsOverSteps(
  pair: {
    selectionAfter: Selection | null;
    selectionBefore: Selection | null;
  },
  steps: readonly Step[]
): boolean {
  if (!pair.selectionBefore && !pair.selectionAfter) return false;
  let changed = false;
  for (const r of steps) {
    if (selectionMayBeAffected(pair.selectionBefore, r)) {
      const next = mapSelection(pair.selectionBefore, r);
      if (next !== pair.selectionBefore) {
        pair.selectionBefore = next;
        changed = true;
      }
    }
    if (selectionMayBeAffected(pair.selectionAfter, r)) {
      const next = mapSelection(pair.selectionAfter, r);
      if (next !== pair.selectionAfter) {
        pair.selectionAfter = next;
        changed = true;
      }
    }
  }
  return changed;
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

function mergeEntrySteps(
  entry: HistoryEntry,
  steps: Step[],
  hasEffects: boolean,
  force: boolean
): boolean {
  const current = steps[0];
  if (steps.length === 1 && current.kind === 'spliceText') {
    const merged = mergeUndoText(entry.steps[0], current);
    if (!merged) return false;
    entry.steps[0] = merged;
    return true;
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

function attachWrapForView(
  port: ExtendedHistoryPort,
  emptyJSON?: () => unknown
): void {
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
      return wrapPlainPort(raw, {
        canRedo: dirFn('redo', false),
        canUndo: dirFn('undo', false),
        clear: admin(raw.clear, undefined),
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
        ...(toJSON && {
          toJSON: () =>
            hasActiveProjection()
              ? emptyJSON
                ? emptyJSON()
                : { redos: [], schema: {}, undos: [], version: 9 }
              : toJSON(),
        }),
        undo: dirFn('undo', true),
        undoResult: resultFn('undo'),
      });
    },
  });
}

/** Shared rebasing history capability used by both SyncPlugin (slim) and CollabHistoryPlugin (full). */
export function createBaseHistoryCapability(
  options: HistoryOptions,
  deps: Readonly<{
    readonly createCollabExt?: (ctx: CollabExtContext) => CollabExtInstance;
    readonly linear?: LinearRecorder;
    readonly rebaseSteps: HistoryRebaser;
    readonly sync?: SyncHistoryRecorder;
    readonly trackSyncRecorder?: boolean;
  }>
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const defaultMaxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 100;
  const defaultMergeWindow = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;
  const { createCollabExt, linear, rebaseSteps, sync: syncRec } = deps;

  return {
    createSessionState: (host) => {
      const undoStack =
        syncRec?.instance.state.undoStack ??
        linear?.instance.state.undoStack.map((e) =>
          upgradeLinearEntry(e, true)
        ) ??
        [];
      const redoStack =
        syncRec?.instance.state.redoStack ??
        linear?.instance.state.redoStack.map((e) =>
          upgradeLinearEntry(e, false)
        ) ??
        [];
      const pendingEffects: RecordedEffect[] =
        syncRec?.instance.state.pendingEffects ??
        linear?.effects.map((e) => ({ ...e, trusted: true })) ??
        [];
      const getEditor = () => host.getEditor?.() as Editor | undefined;
      const getInternals = () => {
        const ed = getEditor();
        return ed ? EDITOR_INTERNALS.get(ed) : undefined;
      };
      const liveOption = (key: string) => {
        const ed = getEditor();
        return ed ? liveHistoryConfig.get(ed)?.get(key) : undefined;
      };
      let destroyed = false;
      let inReplay = false;
      let replayCommitInFlight = false;
      let replayCommitted = false;
      let pendingReactiveSteps: Step[] | null = null;
      let replayEpoch = 0;
      let mergeBreak = false;

      const makeBus = <Args extends unknown[]>(
        callbacks = new Set<(...args: Args) => void>()
      ) => ({
        callbacks,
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
      });
      const historyBus = makeBus<[]>(syncRec?.listeners ?? linear?.listeners);
      const outcomeBus = makeBus<[HistoryReplayOutcomeEvent]>(
        syncRec?.outcomeListeners
      );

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
        writeGeneration: syncRec?.instance.state.writeGeneration ?? 0,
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

      const rebaseStackList = (
        stack: HistoryEntry[],
        remoteSteps: readonly Step[]
      ): boolean => {
        let write = 0;
        let changed = false;
        for (const entry of stack) {
          const prevSteps = entry.steps;
          const rebased = rebaseSteps(prevSteps, remoteSteps);
          const adjusted = entry.replayGuard
            ? entry.replayGuard.rebase(remoteSteps, rebased)
            : rebased;
          if (adjusted && adjusted !== prevSteps) {
            entry.steps = adjusted;
            changed = true;
          }
          if (!entry.rebased) entry.rebased = true;
          if (mapSelectionsOverSteps(entry, remoteSteps)) changed = true;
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
      };

      const rebaseBothStacks = (steps: readonly Step[]): void => {
        if (!steps.length || (!undoStack.length && !redoStack.length)) return;
        mergeBreak = true;
        const uChanged = rebaseStackList(undoStack, steps);
        const rChanged = rebaseStackList(redoStack, steps);
        if (uChanged || rChanged) historyBus.notify();
      };

      const rebaseOneEntry = (entry: HistoryEntry, steps: readonly Step[]) => {
        entry.steps = rebaseSteps(entry.steps, steps);
        mapSelectionsOverSteps(entry, steps);
      };

      let collabExt: CollabExtInstance | undefined;

      const clearHistory = () => {
        replayEpoch += 1;
        collabExt?.clearDeferred?.();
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
        if (
          collabExt?.canApplySteps &&
          !collabExt.canApplySteps(entry, allSteps)
        ) {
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
        if (reactiveBuf.length) rebaseOneEntry(inverted, reactiveBuf);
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

      const runPlainEffects = (
        entry: HistoryEntry,
        isUndo: boolean
      ): ReplayOutcome => {
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        for (const eff of effects) {
          const fn = isUndo ? eff.undo : eff.redo;
          if (typeof fn === 'function' && fn !== NOOP_EFFECT) {
            try {
              fn();
            } catch {
              // Plain effect errors do not block remaining replay steps.
            }
          }
        }
        return { status: 'applied' };
      };

      const executeDirection = (
        isUndo: boolean,
        replayOptions?: Readonly<Record<string, unknown>>
      ): HistoryResult => {
        if (!canMutate()) return { status: 'empty' };
        const authorFilter =
          collabExt?.extractAuthorFilter?.(replayOptions) ?? null;
        const direction = dirName(isUndo);
        if (
          state.pendingDirection !== null ||
          inReplay ||
          collabExt?.isBusy?.(isUndo)
        ) {
          outcomeBus.notify({ direction, status: 'busy' });
          return { status: 'busy' };
        }
        collabExt?.beforeExecute?.();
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
          if (!collabExt?.hasDeferredReactive?.()) setPendingDirection(null);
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
            const nextIdx = collabExt?.findNextIndex
              ? collabExt.findNextIndex(sourceStack, cascadeFloor, authorFilter)
              : cascadeFloor - 1;
            if (nextIdx < 0) break;
            const effRefusal = collabExt?.checkEffectRefusal?.(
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
                if (inv.length) rebaseOneEntry(entry, inv);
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
                  if (saved) Object.assign(entry, saved);
                  if (reactiveBuf.length) {
                    entry.steps = rebaseSteps(entry.steps, reactiveBuf);
                  }
                  if (hasEntryContent(entry)) restoreEntry(entry);
                }
                if (!resuming) clearDirection();
                if (!resuming || active) historyBus.notify();
                return reason
                  ? isBlocked(reason)
                  : report({ status: 'failed' });
              }
              if (saved && nextIdx < sourceStack.length) {
                const above = sourceStack.splice(nextIdx);
                rebaseStackList(
                  above,
                  reactiveBuf.length
                    ? [...entry.steps, ...reactiveBuf]
                    : entry.steps
                );
                sourceStack.push(...above);
              }
              if (committedCommit !== null && !replayCommitted) {
                collabExt?.onDeferredCommit?.(
                  committedCommit,
                  direction,
                  startEpoch
                );
              }
            }
            const effects = collabExt?.runEffects
              ? collabExt.runEffects(entry, isUndo, startEpoch)
              : runPlainEffects(entry, isUndo);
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

      collabExt = createCollabExt?.({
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

      const dirApi =
        (isUndo: boolean) => (o?: Readonly<Record<string, unknown>>) => {
          const r = executeDirection(isUndo, o);
          return r.status === 'applied' || r.status === 'pending';
        };
      const hasNext = (
        stack: HistoryEntry[],
        opts?: Readonly<Record<string, unknown>>
      ) =>
        collabExt?.findNextIndex
          ? collabExt.findNextIndex(
              stack,
              stack.length,
              collabExt.extractAuthorFilter?.(opts) ?? null
            ) >= 0
          : stack.length > 0;

      const serializeSyncStack = (stack: readonly HistoryEntry[]): unknown[] =>
        stack.map((e) => ({
          effects: e.effects.map((eff) => ({ label: eff.label })),
          ...entryMeta(e),
          ...(e.rebased !== undefined ? { rebased: e.rebased } : {}),
          selectionAfter: cloneValue(e.selectionAfter ?? null),
          selectionBefore: cloneValue(e.selectionBefore ?? null),
          steps: cloneValue(e.steps),
        }));

      const getPending = () => state.pendingDirection;
      const api: ExtendedHistoryPort = {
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
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: dirApi(false),
        redoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(false, o),
        restore: (snapshot: unknown): boolean => {
          if (
            !canMutate() ||
            !isObj(snapshot) ||
            !Array.isArray(snapshot.undos) ||
            !Array.isArray(snapshot.redos) ||
            (snapshot.version !== undefined && snapshot.version !== 9)
          ) {
            return false;
          }
          const limit = Math.max(0, state.maxDepth);
          const load = (items: readonly unknown[]): HistoryEntry[] =>
            limit <= 0
              ? []
              : items.slice(-limit).map((raw) => {
                  const r = isObj(raw) ? raw : {};
                  return {
                    effects: [],
                    id: allocEntryId(),
                    ...entryMeta({
                      origin: asString(r.origin),
                      timestamp:
                        typeof r.timestamp === 'number' ? r.timestamp : 0,
                      userId: asString(r.userId),
                    }),
                    ...(typeof r.rebased === 'boolean'
                      ? { rebased: r.rebased }
                      : {}),
                    selectionAfter: cloneValue(
                      (r.selectionAfter as Selection | null) ?? null
                    ),
                    selectionBefore: cloneValue(
                      (r.selectionBefore as Selection | null) ?? null
                    ),
                    steps: Array.isArray(r.steps)
                      ? cloneValue(r.steps as Step[])
                      : [],
                  };
                });
          undoStack.length = 0;
          redoStack.length = 0;
          pendingEffects.length = 0;
          undoStack.push(...load(snapshot.undos));
          redoStack.push(...load(snapshot.redos));
          const baseCopies = Object.keys(
            host.getValue().records?.['ink-copies'] ?? {}
          );
          for (const stack of [undoStack, redoStack]) {
            pruneOrphanedInkEntries(stack, baseCopies, (e) => e.steps);
          }
          state.onRestore?.(host);
          return true;
        },
        subscribe: historyBus.subscribe,
        subscribeReplayOutcome: outcomeBus.subscribe,
        toJSON: (): HistoryJSON => ({
          redos: serializeSyncStack(redoStack),
          schema: {},
          undos: serializeSyncStack(undoStack),
          version: 9,
        }),
        undo: dirApi(true),
        undoResult: (o?: Readonly<Record<string, unknown>>): HistoryResult =>
          executeDirection(true, o),
        ...collabExt?.extendApi?.(),
      };

      const existingApi = syncRec?.instance.api ?? linear?.instance.api;
      const port = existingApi ? Object.assign(existingApi, api) : api;
      attachWrapForView(port, collabExt?.emptyJSON);
      HISTORY_STATE_BY_PORT.set(port, state);
      if (!existingApi) host.registerPort(HistoryReplayPort, port);

      const prepareCommitFn = collabExt?.prepareCommit;
      const instance = {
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
          if (collabExt?.checkDeferredOnCommit?.(commit)) {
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
            if (step.kind === 'setSelection') return false;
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
          const deferredDir = collabExt?.takeDeferredReactiveDir?.(steps);
          if (deferredDir !== undefined || inReplay) {
            clearPending();
            rebaseBothStacks(docSteps);
            if (deferredDir !== undefined) {
              collabExt?.onDeferredReactive?.(deferredDir);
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
            if (skipHistory) rebaseBothStacks(docSteps);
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
          const canMergeMeta =
            !mergeBreak &&
            !isolate &&
            !tags.includes('history-push') &&
            state.pendingDirection === null &&
            rawMeta.history !== 'new-batch' &&
            merge !== false &&
            prev !== undefined &&
            !prev.rebased &&
            (merge === true ||
              (state.mergeWindowMs > 0 &&
                now - prev.timestamp <= state.mergeWindowMs)) &&
            (isNormalizeMerge ||
              (prev.userId === userId && prev.origin === origin)) &&
            prev.steps.length > 0 &&
            sameRootScope(prev.steps, docSteps);
          if (
            canMergeMeta &&
            mergeEntrySteps(prev, docSteps, effects.length > 0, merge === true)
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
          collabExt?.onDestroy?.();
          historyBus.clear();
          outcomeBus.clear();
          HISTORY_STATE_BY_PORT.delete(port);
          syncHistoryRecorders.delete(port);
          undoStack.length = 0;
          redoStack.length = 0;
          state.provisionalEntries.clear();
          clearPending();
          state.pendingDirection = null;
        },
        ...(prepareCommitFn ? { prepareCommit: prepareCommitFn } : {}),
        state,
      };
      if (deps.trackSyncRecorder) {
        syncHistoryRecorders.set(port, {
          host,
          instance: linear
            ? Object.assign(linear.instance, instance)
            : instance,
          listeners: historyBus.callbacks,
          options,
          outcomeListeners: outcomeBus.callbacks,
        });
      }
      return instance;
    },
    hookMask: createCollabExt
      ? HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT
      : HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

/** Registers the slim sync-tier rebasing history runtime (upgradable to full collab history). */
export function registerSyncHistory(
  host: SessionHost,
  rebaseSteps: HistoryRebaser
): void {
  if (host.getPort(HistoryRuntimePort)) return;
  host.registerPort(HistoryRuntimePort, {
    create: (opts) =>
      createBaseHistoryCapability(opts ?? {}, {
        rebaseSteps,
        trackSyncRecorder: true,
      }),
  });
  const api = host.getPort(HistoryReplayPort);
  const old = api && linearRecorders.get(api);
  if (!old) return;
  createBaseHistoryCapability(old.options, {
    linear: old,
    rebaseSteps,
    trackSyncRecorder: true,
  }).createSessionState(old.host);
  linearRecorders.delete(old.instance.api);
}
