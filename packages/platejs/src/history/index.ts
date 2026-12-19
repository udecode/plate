import {
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  type CompiledSchema,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type HistoryEffectRegistration,
  type HistoryEntryView,
  type HistoryReadSnapshot,
  type HistoryRecordResult,
  type HistoryReplayExtensions,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  type HistoryResult,
  type HistorySettlement,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  invertSteps,
  isSafeObjectKey,
  isTextNode,
  mapPath,
  mapSelection,
  pathEquals,
  pathIsAncestor,
  type Selection,
  SelectionApi,
  type Step,
  transformSpliceInterval,
  transformTextSplice,
} from '../core';
import {
  isDenseArrayOf,
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
  isSafeStructuredValue,
  isValidSelectionValue,
  isValidStep,
} from '../core/step-validate';
import { isTrustedRemoteActive } from '../core/trusted-remote';
import type { HistoryJSON, HistorySnapshot } from './snapshot-types';

/** Configuration options for the editor undo/redo history capability and plugin. */
export interface HistoryOptions {
  readonly enabled?: boolean;
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
}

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

interface RecordedEffect {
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

interface ReplayOutcome {
  readonly cascade?: boolean;
  readonly reason?: string;
  readonly status: 'applied' | 'blocked' | 'failed' | 'skipped';
  readonly value?: unknown;
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function normalizeReplayOutcome(raw: unknown): ReplayOutcome {
  if (raw === null || raw === undefined || raw === true) {
    return { status: 'applied' };
  }
  if (raw === false) {
    return { status: 'blocked' };
  }
  if (raw === 'applied' || raw === 'blocked' || raw === 'skipped') {
    return { status: raw };
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (
      rec.status === 'applied' ||
      rec.status === 'blocked' ||
      rec.status === 'failed' ||
      rec.status === 'skipped'
    ) {
      return {
        ...(typeof rec.cascade === 'boolean' ? { cascade: rec.cascade } : {}),
        ...(typeof rec.reason === 'string' ? { reason: rec.reason } : {}),
        status: rec.status,
        ...('value' in rec ? { value: rec.value } : {}),
      };
    }
  }
  return { status: 'applied' };
}

let nextHistoryEntryId = 1;

interface HistoryEntry {
  readonly effects: RecordedEffect[];
  firstWriteBlockedReason?: string;
  firstWriteSettled?: boolean;
  readonly id: number;
  readonly origin?: string;
  provisional?: boolean;
  rebased?: boolean;
  selectionAfter: Selection | null;
  selectionBefore: Selection | null;
  /** Steps to apply directly when this entry is replayed (already inverted on undoStack). */
  steps: Step[];
  timestamp: number;
  readonly userId?: string;
}

interface FlushRegistration {
  readonly effect: unknown;
  readonly flush: () => void;
}

/** Internal session state tracking undo/redo stacks and registered effect handlers. */
export interface HistoryState {
  readonly effectHandlers: Map<unknown, HistoryEffectRegistration>;
  readonly flushHandlers: Set<FlushRegistration>;
  frozenRedos: HistoryEntry[] | null;
  readonly maxDepth: number;
  readonly mergeWindowMs: number;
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

/** Unique symbol identifying the undo/redo history capability slot. */
export const HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.history');

const HISTORY_STATE_BY_PORT = new WeakMap<HistoryReplayPortApi, HistoryState>();
const SUBSCRIBE_BY_PORT = new WeakMap<
  HistoryReplayPortApi,
  (listener: (commit: Commit) => void) => () => void
>();
const NOOP_EFFECT = () => {};

export type { HistoryJSON, HistorySnapshot } from './snapshot-types';

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

const hasSafeKeys = (rec: Record<string, unknown>): boolean =>
  Object.keys(rec).every(isSafeObjectKey);

const hasEntryContent = (entry: HistoryEntry): boolean =>
  entry.steps.length > 0 || entry.effects.length > 0;

function extractAuthorFilter(
  options?: Readonly<Record<string, unknown>>
): ReadonlySet<string> | null {
  const filter =
    options?.filter && typeof options.filter === 'object'
      ? (options.filter as { readonly authors?: unknown })
      : null;
  const rawAuthors = filter?.authors;
  if (!Array.isArray(rawAuthors) || rawAuthors.length === 0) return null;
  const set = new Set<string>();
  for (const author of rawAuthors) {
    if (typeof author === 'string' && author.length > 0) set.add(author);
  }
  return set.size > 0 ? set : null;
}

function findNextEntryIndex(
  stack: readonly HistoryEntry[],
  floor: number,
  authorFilter: ReadonlySet<string> | null
): number {
  if (floor <= 0) return -1;
  if (authorFilter === null) return floor - 1;
  for (let i = Math.min(floor, stack.length) - 1; i >= 0; i -= 1) {
    const uid = stack[i]?.userId;
    if (uid !== undefined && authorFilter.has(uid)) return i;
  }
  return -1;
}

const sameTarget = (
  a: { readonly path: readonly number[]; readonly root?: string },
  b: { readonly path: readonly number[]; readonly root?: string }
): boolean => a.root === b.root && pathEquals(a.path, b.path);

const nextSibPath = (p: readonly number[]): number[] => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

function getEffectKey(effect: unknown): string | undefined {
  if (typeof effect === 'string') return effect;
  if (
    effect &&
    typeof effect === 'object' &&
    typeof (effect as { key?: unknown }).key === 'string'
  ) {
    return (effect as { key: string }).key;
  }
  return undefined;
}

function pushBoundedEntry(
  stack: HistoryEntry[],
  entry: HistoryEntry,
  maxDepth: number
): void {
  if (maxDepth <= 0) return;
  stack.push(entry);
  while (stack.length > maxDepth) stack.shift();
}

const isPrimitivePropValue = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  typeof v === 'number' ||
  typeof v === 'string' ||
  typeof v === 'boolean';

const isPrimitiveArray = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every(isPrimitivePropValue);

function filterPropStep<
  T extends Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>,
>(local: T, remote: T): Step[] {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of new Set([
    ...Object.keys(local.prev),
    ...Object.keys(local.next),
  ])) {
    if (Object.hasOwn(remote.next, k) || Object.hasOwn(remote.prev, k)) {
      const lPrev = local.prev[k];
      const lNext = Object.hasOwn(local.next, k) ? local.next[k] : undefined;
      const rPrev = remote.prev[k];
      const rNext = Object.hasOwn(remote.next, k) ? remote.next[k] : undefined;
      if (
        isPrimitiveArray(lPrev) &&
        isPrimitiveArray(lNext) &&
        isPrimitiveArray(rPrev) &&
        isPrimitiveArray(rNext) &&
        lPrev.length === lNext.length &&
        lPrev.length === rPrev.length &&
        lPrev.length === rNext.length
      ) {
        const nextPrevArr: unknown[] = new Array(lPrev.length);
        const nextNextArr: unknown[] = new Array(lPrev.length);
        let anyDiff = false;
        for (let i = 0; i < lPrev.length; i += 1) {
          if (!Object.is(rPrev[i], rNext[i])) {
            nextPrevArr[i] = rNext[i];
            nextNextArr[i] = rNext[i];
          } else {
            nextPrevArr[i] = lPrev[i];
            nextNextArr[i] = lNext[i];
            if (!Object.is(lPrev[i], lNext[i])) anyDiff = true;
          }
        }
        if (anyDiff) {
          prev[k] = nextPrevArr;
          next[k] = nextNextArr;
          hasChanges = true;
        }
      }
      continue;
    }
    prev[k] = local.prev[k];
    next[k] = Object.hasOwn(local.next, k) ? local.next[k] : undefined;
    hasChanges = true;
  }
  return hasChanges ? [{ ...local, next, prev }] : [];
}

function updateRemovedChildForRemote(
  local: Extract<Step, { kind: 'spliceChildren' }>,
  remote: Step
): {
  readonly absorbed: boolean;
  readonly step: Extract<Step, { kind: 'spliceChildren' }>;
} {
  if (
    local.removed.length === 0 ||
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    ('root' in remote ? remote.root : undefined) !== local.root ||
    remote.path.length <= local.path.length ||
    (local.path.length > 0 && !pathIsAncestor(local.path, remote.path))
  ) {
    return { absorbed: false, step: local };
  }
  const childIdx = remote.path[local.path.length];
  if (
    childIdx < local.index ||
    childIdx >= local.index + local.removed.length
  ) {
    return { absorbed: false, step: local };
  }
  const localIdx = childIdx - local.index;
  const relCopy: Record<string, unknown> = {
    ...(remote as Record<string, unknown>),
    path: [0, ...remote.path.slice(local.path.length + 1)],
  };
  delete relCopy.root;
  try {
    const updated = applyStepsToValue(
      { children: [cloneValue(local.removed[localIdx])] },
      [relCopy as Step]
    );
    if (updated.children[0]) {
      return {
        absorbed: true,
        step: {
          ...local,
          removed: local.removed.map((n, idx) =>
            idx === localIdx ? updated.children[0] : n
          ),
        },
      };
    }
  } catch {
    // Keep original removed node if relative replay does not apply cleanly
  }
  return { absorbed: false, step: local };
}

function stripNodeIdsForComparison(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNodeIdsForComparison);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      if (k === 'id') continue;
      out[k] = stripNodeIdsForComparison((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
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
    if (step.kind !== 'rootOp' || step.op !== 'delete') continue;
    const expected = step.prev;
    if (expected === undefined) continue;
    liveValue ??= getLiveValue();
    const liveRoot =
      liveValue.roots && Object.hasOwn(liveValue.roots, step.root)
        ? liveValue.roots[step.root]
        : undefined;
    if (liveRoot === undefined) continue;
    if (
      JSON.stringify(stripNodeIdsForComparison(liveRoot)) !==
      JSON.stringify(stripNodeIdsForComparison(expected))
    ) {
      return true;
    }
  }
  return false;
}

function mapHistoryStepOverRemote(local: Step, remote: Step): Step[] {
  const rk = remote.kind;
  const lk = local.kind;
  if (rk === 'setSelection') return [local];
  if (rk === 'recordOp') {
    return lk === 'recordOp' &&
      local.collection === remote.collection &&
      local.id === remote.id
      ? []
      : [local];
  }
  if (rk === 'setMeta') {
    return lk === 'setMeta' ? filterPropStep(local, remote) : [local];
  }
  if (rk === 'rootOp') {
    if (lk === 'moveNode') {
      return local.fromRoot === remote.root || local.toRoot === remote.root
        ? []
        : [local];
    }
    return ('root' in local ? local.root : undefined) === remote.root
      ? []
      : [local];
  }

  if (lk === 'spliceText' && rk === 'spliceText' && sameTarget(local, remote)) {
    return transformTextSplice(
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
    ).map((t) => {
      const start = t.removedOffset ?? 0;
      return {
        ...local,
        insert: t.insert,
        offset: t.offset,
        removed: local.removed.slice(start, start + t.remove),
      };
    });
  }

  if (
    lk === 'spliceChildren' &&
    rk === 'spliceChildren' &&
    sameTarget(local, remote)
  ) {
    return transformSpliceInterval(
      local.index,
      local.removed.length,
      local.insert.length,
      remote.index,
      remote.removed.length,
      remote.insert.length,
      false
    ).map((op) => ({
      ...local,
      index: op.offset,
      insert: op.insertCount > 0 ? local.insert : [],
      removed: local.removed.slice(
        op.removedOffset,
        op.removedOffset + op.removeCount
      ),
    }));
  }

  if (
    (lk === 'setProps' || lk === 'setLeafMarks') &&
    rk === lk &&
    sameTarget(local, remote)
  ) {
    return filterPropStep(local, remote);
  }

  switch (lk) {
    case 'spliceText': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      if (rk === 'splitNode' && sameTarget(local, remote)) {
        const sPos = remote.position;
        const start = local.offset;
        const end = start + local.removed.length;
        const rightPath = nextSibPath(local.path);
        if (end <= sPos) return [local];
        if (start >= sPos) {
          return [{ ...local, offset: start - sPos, path: rightPath }];
        }
        const leftRemLen = sPos - start;
        return [
          { ...local, removed: local.removed.slice(0, leftRemLen) },
          {
            ...local,
            insert: '',
            offset: 0,
            path: rightPath,
            removed: local.removed.slice(leftRemLen),
          },
        ];
      }
      if (rk === 'joinNodes' && sameTarget(local, remote)) {
        return [
          { ...local, offset: local.offset + remote.position, path: mapped },
        ];
      }
      return [{ ...local, path: mapped }];
    }
    case 'setLeafMarks':
    case 'setProps':
    case 'splitNode':
    case 'joinNodes': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      if (
        lk === 'splitNode' &&
        rk === 'splitNode' &&
        sameTarget(local, remote)
      ) {
        if (local.position === remote.position) return [];
        if (local.position > remote.position) {
          return [
            {
              ...local,
              path: nextSibPath(local.path),
              position: local.position - remote.position,
            },
          ];
        }
        return [local];
      }
      if (
        lk === 'joinNodes' &&
        rk === 'joinNodes' &&
        sameTarget(local, remote)
      ) {
        return [];
      }
      if (
        lk === 'joinNodes' &&
        (rk === 'spliceChildren' || rk === 'spliceText') &&
        remote.root === local.root
      ) {
        const lastIdx = local.path.at(-1) ?? 0;
        if (lastIdx > 0) {
          const parentPath = local.path.slice(0, -1);
          if (
            rk === 'spliceChildren' &&
            pathEquals(remote.path, parentPath) &&
            ((remote.index <= lastIdx - 1 &&
              remote.index + remote.removed.length > lastIdx - 1) ||
              (remote.index === lastIdx && remote.insert.length > 0))
          ) {
            return [];
          }
          if (pathEquals(remote.path, [...parentPath, lastIdx - 1])) {
            return [
              {
                ...local,
                path: mapped,
                position: Math.max(
                  0,
                  local.position - remote.removed.length + remote.insert.length
                ),
              },
            ];
          }
        }
      }
      return [{ ...local, path: mapped }];
    }
    case 'spliceChildren': {
      const mapped = mapPath(local.path, remote, local.root);
      if (!mapped) return [];
      const updated = updateRemovedChildForRemote(local, remote);
      return [{ ...updated.step, path: mapped }];
    }
    case 'moveNode': {
      const nextFrom = mapPath(local.from, remote, local.fromRoot);
      const nextTo = mapPath(local.to, remote, local.toRoot);
      if (
        !nextFrom ||
        !nextTo ||
        (local.fromRoot === local.toRoot && pathEquals(nextFrom, nextTo))
      ) {
        return [];
      }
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
    if (remote.kind === 'setSelection') continue;
    const next: Step[] = [];
    let activeRemote: Step | null = remote;
    for (const local of out) {
      if (activeRemote === null) {
        next.push(local);
        continue;
      }
      if (
        local.kind === 'spliceChildren' &&
        !(
          activeRemote.kind === 'spliceChildren' &&
          activeRemote.root === local.root &&
          pathEquals(local.path, activeRemote.path)
        )
      ) {
        const mapped = mapPath(local.path, activeRemote, local.root);
        if (!mapped) continue;
        if (
          activeRemote.kind === 'joinNodes' &&
          activeRemote.root === local.root &&
          activeRemote.position === 0 &&
          activeRemote.path.length === local.path.length + 1 &&
          pathEquals(activeRemote.path.slice(0, -1), local.path)
        ) {
          const joinIdx = activeRemote.path[local.path.length];
          const prevIdx = joinIdx - 1;
          if (
            prevIdx >= local.index &&
            prevIdx < local.index + local.removed.length
          ) {
            const localIdx = prevIdx - local.index;
            const remNode = local.removed[localIdx];
            if (
              remNode &&
              isTextNode(remNode) &&
              remNode.text === '' &&
              Object.keys(remNode).length === 1
            ) {
              const nextRemoved = local.removed.filter(
                (_, idx) => idx !== localIdx
              );
              activeRemote = null;
              if (local.insert.length > 0 || nextRemoved.length > 0) {
                next.push({ ...local, path: mapped, removed: nextRemoved });
              }
              continue;
            }
          }
        }
        const res = updateRemovedChildForRemote(local, activeRemote);
        next.push({ ...res.step, path: mapped });
        if (res.absorbed) {
          activeRemote = null;
        }
        continue;
      }
      next.push(...mapHistoryStepOverRemote(local, activeRemote));
    }
    out = next;
    if (out.length === 0) break;
  }
  return out;
}

function mapSelectionsOverSteps(
  pair: {
    selectionAfter: Selection | null;
    selectionBefore: Selection | null;
  },
  steps: readonly Step[]
): void {
  for (const r of steps) {
    pair.selectionBefore = mapSelection(pair.selectionBefore, r);
    pair.selectionAfter = mapSelection(pair.selectionAfter, r);
  }
}

function rebaseStack(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[]
): void {
  let write = 0;
  for (const entry of stack) {
    entry.steps = rebaseHistoryStepsOverRemote(entry.steps, remoteSteps);
    entry.rebased = true;
    mapSelectionsOverSteps(entry, remoteSteps);
    if (hasEntryContent(entry)) {
      stack[write] = entry;
      write += 1;
    }
  }
  stack.length = write;
}

function mergeUndoSpliceText(
  prev: Extract<Step, { kind: 'spliceText' }>,
  cur: Extract<Step, { kind: 'spliceText' }>
): Extract<Step, { kind: 'spliceText' }> | null {
  if (!sameTarget(prev, cur)) return null;
  // Forward inserts have undo = pure delete (insert === '', removed.length > 0)
  if (!prev.insert && prev.removed && cur.insert && !cur.removed) {
    return prev.offset + prev.removed.length === cur.offset
      ? { ...prev, removed: prev.removed + cur.insert }
      : null;
  }
  // Forward deletes have undo = pure insert (insert.length > 0, removed === '')
  if (prev.insert && !prev.removed && cur.removed && !cur.insert) {
    if (cur.offset + cur.removed.length === prev.offset) {
      return {
        ...prev,
        insert: cur.removed + prev.insert,
        offset: cur.offset,
      };
    }
    if (cur.offset === prev.offset) {
      return { ...prev, insert: prev.insert + cur.removed };
    }
  }
  return null;
}

function mergeUndoSpliceChildrenWithSpliceText(
  prev: Extract<Step, { kind: 'spliceChildren' }>,
  cur: Extract<Step, { kind: 'spliceText' }>
): Extract<Step, { kind: 'spliceChildren' }> | null {
  if (
    !cur.insert ||
    cur.removed ||
    prev.insert.length !== 0 ||
    prev.removed.length !== 1
  ) {
    return null;
  }
  const leaf = prev.removed[0];
  if (
    !leaf ||
    typeof leaf !== 'object' ||
    !('text' in leaf) ||
    typeof leaf.text !== 'string'
  ) {
    return null;
  }
  if (
    prev.root !== cur.root ||
    !pathEquals([...prev.path, prev.index], cur.path) ||
    cur.offset !== leaf.text.length
  ) {
    return null;
  }
  return {
    ...prev,
    removed: [{ ...leaf, text: leaf.text + cur.insert }],
  };
}

function sortedSetPropsKeys(
  step: Extract<Step, { kind: 'setProps' }>
): string[] {
  const keys = new Set<string>([
    ...Object.keys(step.prev),
    ...Object.keys(step.next),
  ]);
  return [...keys].sort();
}

function mergeUndoSetProps(
  prev: Extract<Step, { kind: 'setProps' }>,
  cur: Extract<Step, { kind: 'setProps' }>
): Extract<Step, { kind: 'setProps' }> | null {
  if (!sameTarget(prev, cur)) return null;
  const prevKeys = sortedSetPropsKeys(prev);
  const curKeys = sortedSetPropsKeys(cur);
  if (prevKeys.length === 0 || prevKeys.length !== curKeys.length) return null;
  for (let i = 0; i < prevKeys.length; i += 1) {
    if (prevKeys[i] !== curKeys[i]) return null;
  }
  return { ...prev, prev: { ...cur.next } };
}

/** Creates the undo/redo history capability slot for an editor session. */
export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const maxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 100;
  const mergeWindowMs = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;

  return {
    createSessionState: (host) => {
      const undoStack: HistoryEntry[] = [];
      const redoStack: HistoryEntry[] = [];
      const pendingEffects: RecordedEffect[] = [];
      const effectHandlers = new Map<unknown, HistoryEffectRegistration>();
      const state: HistoryState = {
        effectHandlers,
        flushHandlers: new Set(),
        frozenRedos: null,
        maxDepth,
        mergeWindowMs,
        pendingDirection: null,
        pendingEffects,
        provisionalEntries: new Set(),
        redoStack,
        replayHandlers: new Map(),
        undoStack,
        writeGeneration: 0,
      };

      const registeredEffectDefs = new Map<
        string,
        { readonly invert?: (v: unknown) => unknown }
      >();
      let pendingReactiveSteps: Step[] | null = null;
      let replayEpoch = 0;
      let destroyed = false;
      let inReplay = false;
      let replayCommitInFlight = false;
      let replayCommitted = false;
      const deferredReplayCommits = new WeakMap<
        Commit,
        { readonly direction: 'redo' | 'undo'; readonly epoch: number }
      >();
      const deferredReactiveStepArrays = new WeakMap<
        readonly Step[],
        'redo' | 'undo'
      >();
      let deferredReactiveDirection: 'redo' | 'undo' | null = null;
      let deferredReactiveEpoch = -1;
      let deferredTailUnsub: (() => void) | null = null;
      const historyListeners = new Set<() => void>();
      const replayOutcomeListeners = new Set<
        (event: HistoryReplayOutcomeEvent) => void
      >();
      let mergeBreak = false;

      const notifyHistoryChange = (): void => {
        if (destroyed || historyListeners.size === 0) return;
        for (const listener of [...historyListeners]) {
          try {
            listener();
          } catch (error) {
            host.reportError?.(error);
          }
        }
      };

      const notifyReplayOutcome = (event: HistoryReplayOutcomeEvent): void => {
        if (destroyed || replayOutcomeListeners.size === 0) return;
        for (const listener of [...replayOutcomeListeners]) {
          try {
            listener(event);
          } catch (error) {
            host.reportError?.(error);
          }
        }
      };

      const setPendingDirection = (next: 'redo' | 'undo' | null): void => {
        if (state.pendingDirection === next) return;
        state.pendingDirection = next;
        notifyHistoryChange();
      };

      const canMutate = (): boolean =>
        !destroyed && (host.canMutate ? host.canMutate() : true);
      const clearPending = () => {
        pendingEffects.length = 0;
      };
      const resetStacks = () => {
        undoStack.length = 0;
        redoStack.length = 0;
        state.frozenRedos = null;
        state.provisionalEntries.clear();
        mergeBreak = false;
        clearPending();
      };
      const clearDeferredState = (): void => {
        deferredReactiveDirection = null;
        deferredReactiveEpoch = -1;
        const unsub = deferredTailUnsub;
        deferredTailUnsub = null;
        unsub?.();
      };

      const armDeferred = (
        direction: 'redo' | 'undo',
        epoch: number,
        port: HistoryReplayPortApi
      ): void => {
        deferredReactiveDirection = direction;
        deferredReactiveEpoch = epoch;
        setPendingDirection(direction);
        const sub = SUBSCRIBE_BY_PORT.get(port);
        if (!sub) return;
        const prevUnsub = deferredTailUnsub;
        deferredTailUnsub = null;
        prevUnsub?.();
        let active = true;
        const unsub = sub(() => {
          if (!active) return;
          active = false;
          deferredReactiveDirection = null;
          deferredReactiveEpoch = -1;
          if (!inReplay) setPendingDirection(null);
          if (deferredTailUnsub === unsub) deferredTailUnsub = null;
          unsub();
        });
        deferredTailUnsub = unsub;
      };

      const rebaseBothStacks = (steps: readonly Step[]): void => {
        if (steps.length === 0) return;
        const hadEntries = undoStack.length > 0 || redoStack.length > 0;
        rebaseStack(undoStack, steps);
        rebaseStack(redoStack, steps);
        if (hadEntries) notifyHistoryChange();
      };

      const flushRegisteredEffects = (): void => {
        for (const reg of [...state.flushHandlers]) {
          try {
            reg.flush();
          } catch (error) {
            host.reportError?.(error);
          }
        }
      };

      const resolveReplayHandler = (
        effect: unknown
      ): HistoryEffectRegistration['replay'] | undefined => {
        const direct = state.replayHandlers.get(effect);
        if (direct) return direct;
        const key = getEffectKey(effect);
        if (key !== undefined) {
          const byKey = state.replayHandlers.get(key);
          if (byKey) return byKey;
        }
        const directReg = effectHandlers.get(effect);
        if (directReg && typeof directReg.replay === 'function') {
          return directReg.replay;
        }
        const keyReg = key !== undefined ? effectHandlers.get(key) : undefined;
        return keyReg && typeof keyReg.replay === 'function'
          ? keyReg.replay
          : undefined;
      };

      const resolveTrustedInvert = (
        eff: RecordedEffect
      ): ((v: unknown) => unknown) | undefined => {
        const regInvert = registeredEffectDefs.get(
          getEffectKey(eff.type) ?? eff.label
        )?.invert;
        if (typeof regInvert === 'function') return regInvert;
        if (eff.trusted !== true) return undefined;
        if (typeof eff.invert === 'function') return eff.invert;
        const effectDesc =
          eff.type && typeof eff.type === 'object'
            ? (eff.type as { readonly invert?: (v: unknown) => unknown })
            : null;
        return typeof effectDesc?.invert === 'function'
          ? effectDesc.invert
          : undefined;
      };

      const applyEffectValueUpdate = (
        eff: RecordedEffect,
        isUndo: boolean,
        value: unknown
      ): void => {
        if (value === undefined) return;
        const invertFn = resolveTrustedInvert(eff);
        eff.value =
          isUndo && typeof invertFn === 'function' ? invertFn(value) : value;
      };

      const invokeSingleEffect = (
        eff: RecordedEffect,
        isUndo: boolean,
        appliedEffectsOut: Array<{
          readonly type: unknown;
          readonly value: unknown;
        }>
      ): ReplayOutcome | Promise<ReplayOutcome> => {
        const plainFn = isUndo ? eff.undo : eff.redo;
        if (
          !eff.registered &&
          typeof plainFn === 'function' &&
          plainFn !== NOOP_EFFECT
        ) {
          try {
            const res = plainFn();
            if (isThenable(res)) {
              return res.then(
                () => ({ status: 'applied' as const }),
                () => ({ status: 'applied' as const })
              );
            }
          } catch {
            // Isolate plain side-effect errors so published history replay cannot brick the stack
          }
          return { status: 'applied' };
        }
        const replayFn =
          (eff.type !== undefined
            ? resolveReplayHandler(eff.type)
            : undefined) ?? resolveReplayHandler(eff.label);
        if (!replayFn) {
          return eff.registered ? { status: 'skipped' } : { status: 'applied' };
        }
        const invertFn = resolveTrustedInvert(eff);
        const payload =
          isUndo && typeof invertFn === 'function'
            ? invertFn(eff.value)
            : eff.value;
        try {
          const raw = replayFn(payload, {
            direction: isUndo ? 'undo' : 'redo',
            editor: host.getEditor?.() ?? host,
            firstWrite: eff.firstWrite ?? null,
          });
          if (isThenable(raw)) {
            return raw.then(
              (resolved) => {
                const outcome = normalizeReplayOutcome(resolved);
                if (outcome.status === 'applied') {
                  applyEffectValueUpdate(eff, isUndo, outcome.value);
                  appliedEffectsOut.push({
                    type: eff.type,
                    value:
                      outcome.value !== undefined ? outcome.value : payload,
                  });
                }
                return outcome;
              },
              (error: unknown) => {
                host.reportError?.(error);
                return { status: 'failed' as const };
              }
            );
          }
          const outcome = normalizeReplayOutcome(raw);
          if (outcome.status === 'applied') {
            applyEffectValueUpdate(eff, isUndo, outcome.value);
            appliedEffectsOut.push({
              type: eff.type,
              value: outcome.value !== undefined ? outcome.value : payload,
            });
          }
          return outcome;
        } catch (error) {
          host.reportError?.(error);
          return { status: 'failed' };
        }
      };

      const emitHistoricEffects = (
        isUndo: boolean,
        appliedEffects: ReadonlyArray<{
          readonly type: unknown;
          readonly value: unknown;
        }>
      ): void => {
        if (appliedEffects.length === 0) return;
        host.emitEffectCommit?.({
          effects: appliedEffects.map((item) => ({
            type: item.type,
            value: item.value,
          })),
          meta: {
            origin: isUndo ? 'history:undo' : 'history:redo',
            save: false,
          },
          tags: ['historic'],
        });
      };

      const runEntryEffects = (
        entry: HistoryEntry,
        isUndo: boolean,
        expectedEpoch: number
      ): ReplayOutcome | Promise<ReplayOutcome> => {
        if (!Array.isArray(entry.effects) || entry.effects.length === 0) {
          return { status: 'applied' };
        }
        const effects = isUndo
          ? entry.effects.slice().reverse()
          : entry.effects;
        const appliedEffects: Array<{
          readonly type: unknown;
          readonly value: unknown;
        }> = [];
        const emitIfNeeded = (outcome: ReplayOutcome): ReplayOutcome => {
          if (
            !destroyed &&
            replayEpoch === expectedEpoch &&
            outcome.status === 'applied' &&
            appliedEffects.length > 0
          ) {
            emitHistoricEffects(isUndo, appliedEffects);
          }
          return outcome;
        };
        for (let i = 0; i < effects.length; i += 1) {
          if (destroyed || replayEpoch !== expectedEpoch) {
            return { status: 'applied' };
          }
          const eff = effects[i];
          const res = invokeSingleEffect(eff, isUndo, appliedEffects);
          if (isThenable(res)) {
            const remaining = effects.slice(i + 1);
            return (async (): Promise<ReplayOutcome> => {
              let current = await res;
              if (current.status !== 'applied') return current;
              for (const nextEff of remaining) {
                if (destroyed || replayEpoch !== expectedEpoch) {
                  return { status: 'applied' };
                }
                const nextRes = invokeSingleEffect(
                  nextEff,
                  isUndo,
                  appliedEffects
                );
                current = isThenable(nextRes) ? await nextRes : nextRes;
                if (current.status !== 'applied') return current;
              }
              return emitIfNeeded({ status: 'applied' });
            })();
          }
          if (res.status !== 'applied') return res;
        }
        return emitIfNeeded({ status: 'applied' });
      };

      const getSelectionRoot = (sel: Selection | null | undefined): string => {
        if (!sel) return 'main';
        if (
          'root' in sel &&
          typeof sel.root === 'string' &&
          sel.root.length > 0
        ) {
          return sel.root;
        }
        try {
          const resolved = SelectionApi.root(sel);
          if (typeof resolved === 'string' && resolved.length > 0) {
            return resolved;
          }
        } catch {
          // Cross-root selections fall back to the main root key.
        }
        return 'main';
      };

      const collectStepRoots = (steps: readonly Step[]): Set<string> => {
        const roots = new Set<string>();
        for (const s of steps) {
          if (s.kind === 'moveNode') {
            roots.add(s.fromRoot ?? 'main');
            roots.add(s.toRoot ?? 'main');
          } else if (
            'root' in s &&
            typeof s.root === 'string' &&
            s.root.length > 0
          ) {
            roots.add(s.root);
          } else if (
            s.kind !== 'setSelection' &&
            s.kind !== 'recordOp' &&
            s.kind !== 'setMeta'
          ) {
            roots.add('main');
          }
        }
        return roots;
      };

      const isSetChildRootSlot = (
        elType: string | undefined,
        slot: string,
        schema: CompiledSchema | undefined
      ): boolean => {
        if (!elType || !schema) return false;
        const declared = schema.getElementContentRoots?.(elType);
        const slotSpec =
          declared && Object.hasOwn(declared, slot)
            ? declared[slot]
            : undefined;
        const structure =
          slotSpec && typeof slotSpec === 'object'
            ? (slotSpec as { readonly structure?: unknown }).structure
            : undefined;
        return (
          structure === 'set' ||
          (Boolean(structure) &&
            typeof structure === 'object' &&
            (structure as { readonly kind?: unknown }).kind === 'set')
        );
      };

      const collectReferencedTextChildRoots = (
        doc: DocumentValue,
        schema?: CompiledSchema
      ): Set<string> => {
        const out = new Set<string>();
        const walk = (nodes: readonly Descendant[] | undefined): void => {
          if (!Array.isArray(nodes)) return;
          for (const node of nodes) {
            if (!node || typeof node !== 'object' || !('children' in node)) {
              continue;
            }
            const elType =
              typeof (node as { readonly type?: unknown }).type === 'string'
                ? (node as { readonly type: string }).type
                : undefined;
            const cr = (node as { readonly childRoots?: unknown }).childRoots;
            if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
              for (const [slot, val] of Object.entries(
                cr as Record<string, unknown>
              )) {
                if (
                  typeof val === 'string' &&
                  val.length > 0 &&
                  !isSetChildRootSlot(elType, slot, schema)
                ) {
                  out.add(val);
                }
              }
            }
            if (Array.isArray(node.children)) {
              walk(node.children);
            }
          }
        };
        walk(doc.children);
        if (doc.roots) {
          for (const rootNodes of Object.values(doc.roots)) {
            walk(rootNodes);
          }
        }
        return out;
      };

      const replayEntrySteps = (
        entry: HistoryEntry,
        isUndo: boolean,
        reactiveBuf: Step[]
      ): {
        readonly committedCommit: Commit | null;
        readonly published: boolean;
      } => {
        const direction: 'redo' | 'undo' = isUndo ? 'undo' : 'redo';
        const targetSel = isUndo ? entry.selectionBefore : entry.selectionAfter;
        const liveSel =
          (
            host as { readonly getSelection?: () => Selection | null }
          ).getSelection?.() ??
          (host.getEditor?.() as Editor | undefined)?.read?.selection?.() ??
          null;
        const liveRoot = getSelectionRoot(liveSel);
        const targetRoot = getSelectionRoot(targetSel);
        let hasRootOp = false;
        let allStepsMatchLiveRoot = true;
        for (const s of entry.steps) {
          if (s.kind === 'rootOp') {
            hasRootOp = true;
            allStepsMatchLiveRoot = false;
            break;
          }
          const sRoot = (s as { readonly root?: string }).root ?? 'main';
          if (sRoot !== liveRoot) {
            allStepsMatchLiveRoot = false;
          }
        }
        let needsCrossRootCheck = false;
        if (
          liveSel !== null &&
          !hasRootOp &&
          (!allStepsMatchLiveRoot ||
            (targetSel !== null && liveRoot !== targetRoot))
        ) {
          const stepRoots = collectStepRoots(entry.steps);
          needsCrossRootCheck =
            (targetSel !== null &&
              liveRoot !== targetRoot &&
              !stepRoots.has(liveRoot)) ||
            (stepRoots.size > 0 && !stepRoots.has(liveRoot));
        }
        let suppressCrossRootRestore = false;
        if (needsCrossRootCheck && liveSel !== null) {
          if (liveSel.kind === 'text' && targetSel?.kind === 'text') {
            const hostSchema =
              (
                host as {
                  readonly getSchema?: () => CompiledSchema | undefined;
                }
              ).getSchema?.() ??
              (host.getEditor?.() as Editor | undefined)?.kit?.schema;
            const textChildRoots = collectReferencedTextChildRoots(
              host.getValue(),
              hostSchema
            );
            const involvesTextChildRoot =
              textChildRoots.has(liveRoot) || textChildRoots.has(targetRoot);
            suppressCrossRootRestore = !involvesTextChildRoot;
          } else {
            suppressCrossRootRestore = true;
          }
        }
        const shouldRestoreSelection =
          targetSel !== undefined &&
          !(targetSel === null && liveSel !== null) &&
          !suppressCrossRootRestore;
        const allSteps: Step[] = shouldRestoreSelection
          ? [
              ...entry.steps,
              {
                kind: 'setSelection',
                next: targetSel,
                prev: isUndo ? entry.selectionAfter : entry.selectionBefore,
              },
            ]
          : entry.steps;
        let committedCommit: Commit | null = null;
        let published = false;
        inReplay = true;
        state.pendingDirection = direction;
        pendingReactiveSteps = reactiveBuf;
        replayCommitted = false;
        replayCommitInFlight = true;
        try {
          committedCommit = host.applySteps(allSteps, {
            origin: isUndo ? 'history:undo' : 'history:redo',
            save: false,
            tags: ['historic'],
          });
          published = committedCommit !== null || replayCommitted;
        } catch {
          published = replayCommitted;
        } finally {
          replayCommitInFlight = false;
          pendingReactiveSteps = null;
          inReplay = false;
        }
        return { committedCommit, published };
      };

      const commitEntryToOppositeStack = (
        entry: HistoryEntry,
        isUndo: boolean,
        targetInsertIdx: number,
        startWriteGen: number,
        reactiveBuf?: readonly Step[]
      ): void => {
        const inverted: HistoryEntry = {
          ...entry,
          rebased: true,
          steps: invertSteps(entry.steps),
        };
        if (reactiveBuf && reactiveBuf.length > 0) {
          inverted.steps = rebaseHistoryStepsOverRemote(
            inverted.steps,
            reactiveBuf
          );
          mapSelectionsOverSteps(inverted, reactiveBuf);
        }
        if (!hasEntryContent(inverted)) return;
        if (isUndo) {
          if (state.writeGeneration === startWriteGen) {
            pushBoundedEntry(state.redoStack, inverted, maxDepth);
            if (maxDepth > 0) notifyHistoryChange();
          }
        } else {
          const idx = Math.min(targetInsertIdx, state.undoStack.length);
          state.undoStack.splice(idx, 0, inverted);
          while (state.undoStack.length > state.maxDepth) {
            state.undoStack.shift();
          }
          if (state.maxDepth > 0) notifyHistoryChange();
        }
      };

      const executeDirection = (
        isUndo: boolean,
        replayOptions?: Readonly<Record<string, unknown>>
      ): HistoryResult => {
        if (destroyed || (host.canMutate && !host.canMutate())) {
          return { status: 'empty' };
        }
        const authorFilter =
          replayOptions === undefined
            ? null
            : extractAuthorFilter(replayOptions);
        const direction: 'redo' | 'undo' = isUndo ? 'undo' : 'redo';
        if (
          state.pendingDirection !== null ||
          inReplay ||
          deferredReactiveDirection !== null ||
          (!isUndo && state.provisionalEntries.size > 0)
        ) {
          if (replayOutcomeListeners.size > 0) {
            notifyReplayOutcome({ direction, status: 'busy' });
          }
          return { status: 'busy' };
        }
        if (state.flushHandlers.size > 0) flushRegisteredEffects();
        const sourceStack = isUndo ? state.undoStack : state.redoStack;
        const targetStack = isUndo ? state.redoStack : state.undoStack;
        const targetInsertIdx = targetStack.length;
        const startWriteGen = state.writeGeneration;
        const startEpoch = replayEpoch;

        // Fast path for the common single-entry synchronous doc undo/redo without effects.
        if (authorFilter === null && sourceStack.length > 0) {
          const top = sourceStack.at(-1);
          if (
            top &&
            !top.provisional &&
            top.effects.length === 0 &&
            top.steps.length > 0 &&
            top.firstWriteBlockedReason === undefined &&
            !(isUndo && hasDivergedRootDelete(top, () => host.getValue()))
          ) {
            sourceStack.pop();
            mergeBreak = true;
            state.pendingDirection = direction;
            const reactiveBuf: Step[] = [];
            const { committedCommit, published } = replayEntrySteps(
              top,
              isUndo,
              reactiveBuf
            );
            if (!published) {
              if (!destroyed && replayEpoch === startEpoch) {
                if (reactiveBuf.length > 0) {
                  top.steps = rebaseHistoryStepsOverRemote(
                    top.steps,
                    reactiveBuf
                  );
                }
                if (hasEntryContent(top)) {
                  sourceStack.push(top);
                }
              }
              if (deferredReactiveDirection === null) {
                state.pendingDirection = null;
              }
              if (historyListeners.size > 0) notifyHistoryChange();
              if (replayOutcomeListeners.size > 0) {
                notifyReplayOutcome({ direction, status: 'failed' });
              }
              return { status: 'failed' };
            }
            if (committedCommit !== null && !replayCommitted) {
              deferredReplayCommits.set(committedCommit, {
                direction,
                epoch: startEpoch,
              });
            }
            if (!destroyed && replayEpoch === startEpoch) {
              commitEntryToOppositeStack(
                top,
                isUndo,
                targetInsertIdx,
                startWriteGen,
                reactiveBuf
              );
              if (replayOutcomeListeners.size > 0) {
                notifyReplayOutcome({ direction, status: 'applied' });
              }
            }
            if (deferredReactiveDirection === null) {
              state.pendingDirection = null;
              if (historyListeners.size > 0) notifyHistoryChange();
            }
            return { status: 'applied' };
          }
        }

        return executeDirectionSlow(
          isUndo,
          direction,
          sourceStack,
          targetInsertIdx,
          startWriteGen,
          startEpoch,
          authorFilter
        );
      };

      const executeDirectionSlow = (
        isUndo: boolean,
        direction: 'redo' | 'undo',
        sourceStack: HistoryEntry[],
        targetInsertIdx: number,
        startWriteGen: number,
        startEpoch: number,
        authorFilter: ReadonlySet<string> | null
      ): HistoryResult => {
        let cascadeFloor = sourceStack.length;

        const rebaseInterveningBeforeReplay = (
          entry: HistoryEntry,
          idx: number
        ): void => {
          for (let j = idx; j < sourceStack.length; j += 1) {
            const forwardAbove = invertSteps(sourceStack[j].steps);
            if (forwardAbove.length === 0) continue;
            entry.steps = rebaseHistoryStepsOverRemote(
              entry.steps,
              forwardAbove
            );
            mapSelectionsOverSteps(entry, forwardAbove);
          }
        };

        const rebaseInterveningAfterReplay = (
          idx: number,
          appliedSteps: readonly Step[],
          reactiveBuf: readonly Step[]
        ): void => {
          if (idx >= sourceStack.length) return;
          const allApplied =
            reactiveBuf.length > 0
              ? [...appliedSteps, ...reactiveBuf]
              : appliedSteps;
          if (allApplied.length === 0) return;
          const aboveSlice = sourceStack.splice(idx);
          rebaseStack(aboveSlice, allApplied);
          sourceStack.push(...aboveSlice);
        };

        const finishEntry = (
          entry: HistoryEntry,
          outcome: ReplayOutcome,
          reactiveBuf?: readonly Step[]
        ): HistorySettlement | 'cascade' => {
          if (destroyed || replayEpoch !== startEpoch) {
            return { status: 'applied' };
          }
          if (entry.firstWriteBlockedReason !== undefined) {
            notifyReplayOutcome({
              direction,
              reason: entry.firstWriteBlockedReason,
              status: 'blocked',
            });
            return {
              reason: entry.firstWriteBlockedReason,
              status: 'blocked',
            };
          }
          if (outcome.status === 'applied') {
            commitEntryToOppositeStack(
              entry,
              isUndo,
              targetInsertIdx,
              startWriteGen,
              reactiveBuf
            );
            notifyReplayOutcome({ direction, status: 'applied' });
            return { status: 'applied' };
          }
          if (outcome.status === 'blocked') {
            if (!entry.provisional || !entry.firstWriteBlockedReason) {
              const restoreIdx = Math.min(cascadeFloor, sourceStack.length);
              sourceStack.splice(restoreIdx, 0, entry);
            }
            notifyHistoryChange();
            const reason = outcome.reason ?? 'blocked';
            notifyReplayOutcome({ direction, reason, status: 'blocked' });
            return {
              reason,
              status: 'blocked',
            };
          }
          if (outcome.status === 'failed') {
            const restoreIdx = Math.min(cascadeFloor, sourceStack.length);
            sourceStack.splice(restoreIdx, 0, entry);
            notifyHistoryChange();
            notifyReplayOutcome({ direction, status: 'failed' });
            return { status: 'failed' };
          }
          // status === 'skipped': entry stays dropped
          if (outcome.cascade === false) {
            notifyHistoryChange();
            notifyReplayOutcome({
              direction,
              ...(outcome.reason !== undefined
                ? { reason: outcome.reason }
                : {}),
              status: 'skipped',
            });
            return { status: 'empty' };
          }
          return 'cascade';
        };

        const runAsyncCascade = async (
          firstEntry: HistoryEntry,
          firstPromise: Promise<ReplayOutcome>,
          firstReactiveBuf: readonly Step[]
        ): Promise<HistorySettlement> => {
          try {
            let outcome = await firstPromise;
            let settled = finishEntry(firstEntry, outcome, firstReactiveBuf);
            if (settled !== 'cascade') return settled;

            while (cascadeFloor > 0) {
              if (destroyed || replayEpoch !== startEpoch) {
                return { status: 'applied' };
              }
              const nextIdx = findNextEntryIndex(
                sourceStack,
                cascadeFloor,
                authorFilter
              );
              if (nextIdx < 0) break;
              cascadeFloor = nextIdx;
              const entry = sourceStack.splice(cascadeFloor, 1)[0];
              if (!entry) break;
              mergeBreak = true;
              const hasIntervening =
                authorFilter !== null && cascadeFloor < sourceStack.length;
              const savedSteps = hasIntervening ? entry.steps : null;
              const savedSelBefore = hasIntervening
                ? entry.selectionBefore
                : null;
              const savedSelAfter = hasIntervening
                ? entry.selectionAfter
                : null;
              if (hasIntervening) {
                rebaseInterveningBeforeReplay(entry, cascadeFloor);
              }
              if (!hasEntryContent(entry)) continue;
              const reactiveBuf: Step[] = [];
              if (entry.steps.length > 0) {
                const { committedCommit, published } = replayEntrySteps(
                  entry,
                  isUndo,
                  reactiveBuf
                );
                if (!published) {
                  if (!destroyed && replayEpoch === startEpoch) {
                    if (savedSteps !== null) {
                      entry.steps = savedSteps;
                      entry.selectionBefore = savedSelBefore;
                      entry.selectionAfter = savedSelAfter;
                    }
                    if (reactiveBuf.length > 0) {
                      entry.steps = rebaseHistoryStepsOverRemote(
                        entry.steps,
                        reactiveBuf
                      );
                    }
                    if (hasEntryContent(entry)) {
                      const restoreIdx = Math.min(
                        cascadeFloor,
                        sourceStack.length
                      );
                      sourceStack.splice(restoreIdx, 0, entry);
                    }
                    notifyHistoryChange();
                  }
                  notifyReplayOutcome({ direction, status: 'failed' });
                  return { status: 'failed' };
                }
                if (hasIntervening) {
                  rebaseInterveningAfterReplay(
                    cascadeFloor,
                    entry.steps,
                    reactiveBuf
                  );
                }
                if (committedCommit !== null && !replayCommitted) {
                  deferredReplayCommits.set(committedCommit, {
                    direction,
                    epoch: startEpoch,
                  });
                }
              }
              const effRes = runEntryEffects(entry, isUndo, startEpoch);
              outcome = isThenable(effRes) ? await effRes : effRes;
              settled = finishEntry(entry, outcome, reactiveBuf);
              if (settled !== 'cascade') return settled;
            }
            return { status: 'empty' };
          } finally {
            if (deferredReactiveDirection === null) {
              setPendingDirection(null);
            }
          }
        };

        while (cascadeFloor > 0) {
          const nextIdx = findNextEntryIndex(
            sourceStack,
            cascadeFloor,
            authorFilter
          );
          if (nextIdx < 0) break;
          cascadeFloor = nextIdx;
          const entry = sourceStack.splice(cascadeFloor, 1)[0];
          if (!entry) break;
          mergeBreak = true;
          const hasIntervening =
            authorFilter !== null && cascadeFloor < sourceStack.length;
          const savedSteps = hasIntervening ? entry.steps : null;
          const savedSelBefore = hasIntervening ? entry.selectionBefore : null;
          const savedSelAfter = hasIntervening ? entry.selectionAfter : null;
          if (hasIntervening) {
            rebaseInterveningBeforeReplay(entry, cascadeFloor);
          }
          if (!hasEntryContent(entry)) continue;
          state.pendingDirection = direction;
          const reactiveBuf: Step[] = [];
          if (entry.steps.length > 0) {
            if (isUndo && hasDivergedRootDelete(entry, () => host.getValue())) {
              if (savedSteps !== null) {
                entry.steps = savedSteps;
                entry.selectionBefore = savedSelBefore;
                entry.selectionAfter = savedSelAfter;
              }
              const restoreIdx = Math.min(cascadeFloor, sourceStack.length);
              sourceStack.splice(restoreIdx, 0, entry);
              state.pendingDirection = null;
              notifyHistoryChange();
              notifyReplayOutcome({
                direction,
                reason: 'root-content-diverged',
                status: 'blocked',
              });
              return {
                reason: 'root-content-diverged',
                status: 'blocked',
              };
            }
            const { committedCommit, published } = replayEntrySteps(
              entry,
              isUndo,
              reactiveBuf
            );
            if (!published) {
              if (!destroyed && replayEpoch === startEpoch) {
                if (savedSteps !== null) {
                  entry.steps = savedSteps;
                  entry.selectionBefore = savedSelBefore;
                  entry.selectionAfter = savedSelAfter;
                }
                if (reactiveBuf.length > 0) {
                  entry.steps = rebaseHistoryStepsOverRemote(
                    entry.steps,
                    reactiveBuf
                  );
                }
                if (hasEntryContent(entry)) {
                  const restoreIdx = Math.min(cascadeFloor, sourceStack.length);
                  sourceStack.splice(restoreIdx, 0, entry);
                }
              }
              if (deferredReactiveDirection === null) {
                state.pendingDirection = null;
              }
              notifyHistoryChange();
              notifyReplayOutcome({ direction, status: 'failed' });
              return { status: 'failed' };
            }
            if (hasIntervening) {
              rebaseInterveningAfterReplay(
                cascadeFloor,
                entry.steps,
                reactiveBuf
              );
            }
            if (committedCommit !== null && !replayCommitted) {
              deferredReplayCommits.set(committedCommit, {
                direction,
                epoch: startEpoch,
              });
            }
          }
          const effRes = runEntryEffects(entry, isUndo, startEpoch);
          if (isThenable(effRes)) {
            notifyHistoryChange();
            return {
              settled: runAsyncCascade(entry, effRes, reactiveBuf),
              status: 'pending',
            };
          }
          const settled = finishEntry(entry, effRes, reactiveBuf);
          if (settled !== 'cascade') {
            if (deferredReactiveDirection === null) {
              setPendingDirection(null);
            }
            return settled;
          }
        }
        if (deferredReactiveDirection === null) {
          setPendingDirection(null);
        }
        return { status: 'empty' };
      };

      const getPending = () => state.pendingDirection;

      const api: HistoryReplayPortApi &
        HistoryReplayExtensions & {
          readonly subscribeReplayOutcome: (
            listener: (event: HistoryReplayOutcomeEvent) => void
          ) => () => void;
        } = {
        canRedo: (replayOptions?: Readonly<Record<string, unknown>>) => {
          if (!canMutate() || state.provisionalEntries.size > 0) return false;
          const authorFilter = extractAuthorFilter(replayOptions);
          return (
            findNextEntryIndex(
              state.redoStack,
              state.redoStack.length,
              authorFilter
            ) >= 0
          );
        },
        canUndo: (replayOptions?: Readonly<Record<string, unknown>>) => {
          if (!canMutate()) return false;
          const authorFilter = extractAuthorFilter(replayOptions);
          return (
            findNextEntryIndex(
              state.undoStack,
              state.undoStack.length,
              authorFilter
            ) >= 0
          );
        },
        clear: () => {
          if (!canMutate()) return;
          replayEpoch += 1;
          clearDeferredState();
          resetStacks();
          state.writeGeneration += 1;
          notifyHistoryChange();
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: getPending,
          redos: toEntryViews(state.redoStack),
          undos: toEntryViews(state.undoStack),
        }),
        pending: getPending,
        record: (effect, value, recordOpts): HistoryRecordResult => {
          if (host.isInTransaction?.()) {
            throw new Error(
              'Cannot call history.record() inside an active transaction'
            );
          }
          if (inReplay || !canMutate()) {
            return { status: 'skipped' };
          }
          const effectDesc =
            effect && typeof effect === 'object'
              ? (effect as {
                  readonly invert?: (v: unknown) => unknown;
                  readonly key?: string;
                })
              : null;
          const label = getEffectKey(effect) ?? 'effect';
          const firstWrite =
            recordOpts && isThenable(recordOpts.firstWrite)
              ? (recordOpts.firstWrite as Promise<any>)
              : undefined;
          const recorded: RecordedEffect = {
            ...(firstWrite ? { firstWrite } : {}),
            ...(typeof effectDesc?.invert === 'function'
              ? { invert: effectDesc.invert }
              : {}),
            label,
            redo: NOOP_EFFECT,
            registered: true,
            trusted: true,
            type: effect,
            undo: NOOP_EFFECT,
            value,
          };
          if (state.maxDepth === 0) {
            state.redoStack.length = 0;
            state.frozenRedos = null;
            state.writeGeneration += 1;
            notifyHistoryChange();
            return { status: 'skipped' };
          }
          const entryId = nextHistoryEntryId;
          nextHistoryEntryId += 1;
          const entry: HistoryEntry = {
            effects: [recorded],
            id: entryId,
            origin: 'history:effect',
            ...(firstWrite ? { provisional: true } : {}),
            selectionAfter: null,
            selectionBefore: null,
            steps: [],
            timestamp: Date.now(),
            userId: host.userId,
          };
          state.undoStack.push(entry);
          mergeBreak = true;
          if (state.undoStack.length > state.maxDepth) {
            const evicted = state.undoStack.shift();
            if (evicted) {
              state.provisionalEntries.delete(evicted);
            }
          }
          if (firstWrite) {
            if (state.frozenRedos === null) {
              state.frozenRedos = state.redoStack.slice();
            }
            state.provisionalEntries.add(entry);
            const settleProvisional = (
              blocked: boolean,
              reason?: string
            ): void => {
              entry.firstWriteSettled = true;
              state.provisionalEntries.delete(entry);
              if (blocked) {
                entry.firstWriteBlockedReason = reason ?? 'blocked';
                const idx = state.undoStack.indexOf(entry);
                if (idx !== -1) state.undoStack.splice(idx, 1);
                if (
                  state.provisionalEntries.size === 0 &&
                  state.frozenRedos !== null
                ) {
                  state.redoStack.length = 0;
                  state.redoStack.push(...state.frozenRedos);
                  state.frozenRedos = null;
                }
              } else if (state.provisionalEntries.size === 0) {
                state.redoStack.length = 0;
                state.frozenRedos = null;
              }
              notifyHistoryChange();
            };
            void firstWrite.then(
              (resolved) => {
                const outcome = normalizeReplayOutcome(resolved);
                if (outcome.status === 'blocked') {
                  settleProvisional(true, outcome.reason);
                } else {
                  settleProvisional(false);
                }
              },
              (error: unknown) => {
                settleProvisional(
                  true,
                  error instanceof Error ? error.message : String(error)
                );
              }
            );
          } else {
            state.redoStack.length = 0;
            state.frozenRedos = null;
            state.writeGeneration += 1;
          }
          notifyHistoryChange();
          return { status: 'recorded' };
        },
        recordEffect: (label, undo, redo) => {
          if (state.pendingDirection !== null || !canMutate()) return;
          pendingEffects.push({ label, redo, trusted: true, undo });
        },
        redo: (replayOptions?: Readonly<Record<string, unknown>>) => {
          const res = executeDirection(false, replayOptions);
          return res.status === 'applied' || res.status === 'pending';
        },
        redoResult: (
          replayOptions?: Readonly<Record<string, unknown>>
        ): HistoryResult => executeDirection(false, replayOptions),
        register: <T = any>(
          effect: unknown,
          regOptions: HistoryEffectRegistration<T>
        ): (() => void) => {
          const registration = regOptions as HistoryEffectRegistration;
          const effectKey =
            typeof effect === 'object' && effect !== null
              ? getEffectKey(effect)
              : undefined;
          let flushEntry: FlushRegistration | null = null;
          if (typeof registration.flush === 'function') {
            flushEntry = { effect, flush: registration.flush };
            state.flushHandlers.add(flushEntry);
          }
          if (typeof registration.replay === 'function') {
            state.replayHandlers.set(effect, registration.replay);
            state.effectHandlers.set(effect, registration);
            if (effectKey !== undefined) {
              state.replayHandlers.set(effectKey, registration.replay);
              state.effectHandlers.set(effectKey, registration);
              registeredEffectDefs.set(
                effectKey,
                effect as { readonly invert?: (v: unknown) => unknown }
              );
            }
          }
          return () => {
            if (flushEntry) {
              state.flushHandlers.delete(flushEntry);
            }
            if (typeof registration.replay === 'function') {
              if (state.replayHandlers.get(effect) === registration.replay) {
                state.replayHandlers.delete(effect);
              }
              if (state.effectHandlers.get(effect) === registration) {
                state.effectHandlers.delete(effect);
              }
              if (effectKey !== undefined) {
                if (
                  state.replayHandlers.get(effectKey) === registration.replay
                ) {
                  state.replayHandlers.delete(effectKey);
                }
                if (state.effectHandlers.get(effectKey) === registration) {
                  state.effectHandlers.delete(effectKey);
                  registeredEffectDefs.delete(effectKey);
                }
              }
            }
          };
        },
        restore: (snapshot: unknown): boolean => {
          if (!canMutate()) return false;
          const ok = restoreHistoryIntoState(state, snapshot);
          if (ok) {
            replayEpoch += 1;
            clearDeferredState();
            state.frozenRedos = null;
            state.provisionalEntries.clear();
            state.writeGeneration += 1;
            notifyHistoryChange();
          }
          return ok;
        },
        subscribe: (listener: () => void): (() => void) => {
          if (destroyed) return NOOP_EFFECT;
          historyListeners.add(listener);
          return () => {
            historyListeners.delete(listener);
          };
        },
        subscribeReplayOutcome: (
          listener: (event: HistoryReplayOutcomeEvent) => void
        ): (() => void) => {
          if (destroyed) return NOOP_EFFECT;
          replayOutcomeListeners.add(listener);
          return () => {
            replayOutcomeListeners.delete(listener);
          };
        },
        toJSON: (): HistoryJSON => makeHistoryJSON(state),
        undo: (replayOptions?: Readonly<Record<string, unknown>>) => {
          const res = executeDirection(true, replayOptions);
          return res.status === 'applied' || res.status === 'pending';
        },
        undoResult: (
          replayOptions?: Readonly<Record<string, unknown>>
        ): HistoryResult => executeDirection(true, replayOptions),
      };

      HISTORY_STATE_BY_PORT.set(api, state);
      host.registerPort(HistoryReplayPort, api);

      return {
        api,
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
          const deferredRec = deferredReplayCommits.get(commit);
          if (deferredRec) {
            deferredReplayCommits.delete(commit);
            clearPending();
            if (deferredRec.epoch === replayEpoch && !destroyed) {
              armDeferred(deferredRec.direction, deferredRec.epoch, api);
            }
            return;
          }
          const docSteps = commit.steps.filter(
            (s) => s.kind !== 'setSelection'
          );
          const deferredDir = deferredReactiveStepArrays.get(commit.steps);
          if (deferredDir !== undefined) {
            deferredReactiveStepArrays.delete(commit.steps);
            clearPending();
            rebaseBothStacks(docSteps);
            if (!destroyed) armDeferred(deferredDir, replayEpoch, api);
            return;
          }
          if (inReplay) {
            clearPending();
            rebaseBothStacks(docSteps);
            if (docSteps.length > 0 && pendingReactiveSteps !== null) {
              pendingReactiveSteps.push(...docSteps);
            }
            return;
          }
          const isTrustedRemote =
            commit.meta.origin === 'sync:remote' && isTrustedRemoteActive(host);
          const rawMeta = commit.meta as Record<string, unknown>;
          const skipHistory =
            commit.meta.save === false ||
            rawMeta.skipHistory === true ||
            rawMeta.history === 'skip' ||
            rawMeta.history === false ||
            isTrustedRemote;
          if (skipHistory) {
            clearPending();
            rebaseBothStacks(docSteps);
            return;
          }
          if (docSteps.length === 0) {
            clearPending();
            return;
          }
          if (maxDepth === 0) {
            clearPending();
            redoStack.length = 0;
            state.frozenRedos = null;
            state.writeGeneration += 1;
            notifyHistoryChange();
            return;
          }

          const now = Date.now();
          const effects = pendingEffects.splice(0);
          const prev = undoStack.at(-1);
          const curStep = docSteps[0];
          const prevFirst = prev?.steps[0];
          const prevRoots = prev ? collectStepRoots(prev.steps) : null;
          const curRoots = collectStepRoots(docSteps);
          const sameRootScope =
            prevRoots === null ||
            prevRoots.size === 0 ||
            curRoots.size === 0 ||
            [...curRoots].every((r) => prevRoots.has(r));
          const isNormalizeMerge =
            commit.meta.merge === true &&
            typeof commit.meta.origin === 'string' &&
            commit.meta.origin.startsWith('normalize:');
          const canMergeMeta =
            !mergeBreak &&
            state.pendingDirection === null &&
            rawMeta.history !== 'new-batch' &&
            commit.meta.merge !== false &&
            prev !== undefined &&
            !prev.rebased &&
            sameRootScope &&
            (commit.meta.merge === true ||
              now - prev.timestamp <= mergeWindowMs) &&
            (isNormalizeMerge ||
              (prev.userId === commit.meta.userId &&
                prev.origin === commit.meta.origin)) &&
            prev.steps.length > 0;
          const canMergeBase = canMergeMeta && docSteps.length === 1;
          const canMergeEntry = canMergeBase && curStep.kind === 'spliceText';
          // Undo steps are stored in reverse forward order, so prev.steps[0] is the undo of the latest forward step.
          const mergedText =
            canMergeEntry && prevFirst?.kind === 'spliceText'
              ? mergeUndoSpliceText(prevFirst, curStep)
              : null;
          const mergedLeaf =
            !mergedText && canMergeEntry && prevFirst?.kind === 'spliceChildren'
              ? mergeUndoSpliceChildrenWithSpliceText(prevFirst, curStep)
              : null;
          let mergedPropsSteps: Step[] | null = null;
          if (
            canMergeMeta &&
            effects.length === 0 &&
            prev.effects.length === 0 &&
            prev.steps.length === docSteps.length &&
            docSteps.every((s) => s.kind === 'setProps') &&
            prev.steps.every((s) => s.kind === 'setProps')
          ) {
            const nextSteps: Step[] = new Array(prev.steps.length);
            let allMerged = true;
            for (let i = 0; i < prev.steps.length; i += 1) {
              const prevStep = prev.steps[i];
              const curForwardStep = docSteps[docSteps.length - 1 - i];
              const merged = mergeUndoSetProps(prevStep, curForwardStep);
              if (!merged) {
                allMerged = false;
                break;
              }
              nextSteps[i] = merged;
            }
            if (allMerged) {
              mergedPropsSteps = nextSteps;
            }
          }

          if (mergedText && prev) {
            prev.steps[0] = mergedText;
            prev.effects.push(...effects);
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else if (mergedLeaf && prev) {
            prev.steps[0] = mergedLeaf;
            prev.effects.push(...effects);
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else if (mergedPropsSteps && prev) {
            for (let i = 0; i < mergedPropsSteps.length; i += 1) {
              prev.steps[i] = mergedPropsSteps[i];
            }
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else if (
            commit.meta.merge === true &&
            canMergeMeta &&
            !canMergeEntry &&
            prev
          ) {
            prev.steps = [...invertSteps(docSteps), ...prev.steps];
            prev.effects.push(...effects);
            prev.selectionAfter = commit.selectionAfter;
            prev.timestamp = now;
          } else {
            const entryId = nextHistoryEntryId;
            nextHistoryEntryId += 1;
            pushBoundedEntry(
              undoStack,
              {
                effects,
                id: entryId,
                origin: commit.meta.origin,
                selectionAfter: commit.selectionAfter,
                selectionBefore: commit.selectionBefore,
                steps: invertSteps(docSteps),
                timestamp: now,
                userId: commit.meta.userId,
              },
              maxDepth
            );
            if (state.pendingDirection === null) {
              mergeBreak = false;
            }
          }
          redoStack.length = 0;
          state.frozenRedos = null;
          state.writeGeneration += 1;
          notifyHistoryChange();
        },
        onDestroy: () => {
          destroyed = true;
          replayEpoch += 1;
          clearDeferredState();
          historyListeners.clear();
          replayOutcomeListeners.clear();
          HISTORY_STATE_BY_PORT.delete(api);
          SUBSCRIBE_BY_PORT.delete(api);
          effectHandlers.clear();
          state.replayHandlers.clear();
          state.flushHandlers.clear();
          registeredEffectDefs.clear();
          resetStacks();
          state.pendingDirection = null;
        },
        prepareCommit: (draft) => {
          if (
            !replayCommitInFlight &&
            deferredReactiveDirection !== null &&
            deferredReactiveEpoch === replayEpoch &&
            !destroyed
          ) {
            deferredReactiveStepArrays.set(
              draft.steps,
              deferredReactiveDirection
            );
          }
        },
        state,
      };
    },
    hookMask: HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: HISTORY_CAPABILITY_ID,
    priority: 100,
  };
}

function getEditorHistoryPort(editor: unknown):
  | (HistoryReplayPortApi &
      HistoryReplayExtensions & {
        readonly subscribeReplayOutcome?: (
          listener: (event: HistoryReplayOutcomeEvent) => void
        ) => () => void;
      })
  | undefined {
  if (!editor || typeof editor !== 'object') return undefined;
  return (
    editor as {
      readonly getPort?: (token: typeof HistoryReplayPort) =>
        | (HistoryReplayPortApi &
            HistoryReplayExtensions & {
              readonly subscribeReplayOutcome?: (
                listener: (event: HistoryReplayOutcomeEvent) => void
              ) => () => void;
            })
        | undefined;
    }
  ).getPort?.(HistoryReplayPort);
}

const runShortcutRedo = ({ editor }: { readonly editor: Editor }) =>
  getEditorHistoryPort(editor)?.redo() ?? false;

/** Core editor plugin providing undo, redo, batching, and history snapshots. */
export const HistoryPlugin =
  /*#__PURE__*/
  definePlugin({
    activate: (ctx) => {
      const editor = ctx.editor as Editor;
      const port = getEditorHistoryPort(editor);
      if (!port) return;
      const sub = (listener: (commit: Commit) => void) =>
        editor.subscribe(listener);
      SUBSCRIBE_BY_PORT.set(port, sub);
      (ctx.onCleanup as (fn: () => void) => void)(() => {
        if (SUBSCRIBE_BY_PORT.get(port) === sub) SUBSCRIBE_BY_PORT.delete(port);
      });
    },
    api: ({ editor }) => {
      const getPort = () => getEditorHistoryPort(editor);
      return {
        canRedo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canRedo(options) ?? false,
        canUndo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canUndo(options) ?? false,
        clear: () => {
          getPort()?.clear();
        },
        hasRedo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canRedo(options) ?? false,
        hasUndo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canUndo(options) ?? false,
        pending: () => getPort()?.pending?.() ?? null,
        record: (
          effect: unknown,
          value: unknown,
          options?: Readonly<Record<string, unknown>>
        ): HistoryRecordResult =>
          getPort()?.record?.(effect, value, options) ?? { status: 'skipped' },
        recordEffect: (label: string, undo: () => void, redo: () => void) => {
          getPort()?.recordEffect?.(label, undo, redo);
        },
        redo: (options?: Readonly<Record<string, unknown>>): HistoryResult => {
          const port = getPort();
          if (!port) return { status: 'empty' };
          if (port.redoResult) return port.redoResult(options);
          return port.redo() ? { status: 'applied' } : { status: 'empty' };
        },
        register: <T = any>(
          effect: unknown,
          options: HistoryEffectRegistration<T>
        ) => getPort()?.register?.(effect, options) ?? NOOP_EFFECT,
        restore: (snapshot: HistorySnapshot): boolean =>
          getPort()?.restore?.(snapshot) ?? false,
        revert: (
          target: unknown,
          options?: Readonly<Record<string, unknown>>
        ): HistoryResult =>
          getPort()?.revert?.(target, options) ?? { status: 'empty' },
        subscribeReplayOutcome: (
          listener: (event: HistoryReplayOutcomeEvent) => void
        ): (() => void) =>
          getPort()?.subscribeReplayOutcome?.(listener) ?? NOOP_EFFECT,
        undo: (options?: Readonly<Record<string, unknown>>): HistoryResult => {
          const port = getPort();
          if (!port) return { status: 'empty' };
          if (port.undoResult) return port.undoResult(options);
          return port.undo() ? { status: 'applied' } : { status: 'empty' };
        },
      };
    },
    capabilities: (options) => [createHistoryCapability(options)],
    commands: ({ editor }) => {
      const getBoundPort = () => {
        const port = getEditorHistoryPort(editor);
        if (port && !SUBSCRIBE_BY_PORT.has(port)) {
          SUBSCRIBE_BY_PORT.set(port, (l) => editor.subscribe(l));
        }
        return port;
      };
      return {
        redo: () => getBoundPort()?.redo() ?? false,
        undo: () => getBoundPort()?.undo() ?? false,
      };
    },
    key: 'history',
    options: {
      maxDepth: 100,
      mergeWindowMs: 500,
    },
    read: ({ editor }) => {
      const getPort = ():
        | (HistoryReplayPortApi & HistoryReplayExtensions)
        | undefined => editor.getPort(HistoryReplayPort);
      return {
        canRedo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canRedo(options) ?? false,
        canUndo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canUndo(options) ?? false,
        hasRedo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canRedo(options) ?? false,
        hasUndo: (options?: Readonly<Record<string, unknown>>) =>
          getPort()?.canUndo(options) ?? false,
        pending: () => getPort()?.pending?.() ?? null,
      };
    },
    shortcuts: {
      'Mod+Shift+z': runShortcutRedo,
      'Mod+y': runShortcutRedo,
      'Mod+z': ({ editor }) => getEditorHistoryPort(editor)?.undo() ?? false,
    },
  });

/** Runtime history interface extending the replay port with stack inspection and listeners. */
export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly subscribeReplayOutcome?: (
    listener: (event: HistoryReplayOutcomeEvent) => void
  ) => () => void;
  readonly undos?: readonly HistoryEntry[];
};

const entryMeta = (entry: HistoryEntry) => ({
  ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
  timestamp: entry.timestamp,
  ...(entry.userId !== undefined ? { userId: entry.userId } : {}),
});

const ENTRY_VIEW_CACHE = new WeakMap<
  HistoryEntry,
  {
    readonly effectsCount: number;
    readonly timestamp: number;
    readonly view: HistoryEntryView;
  }
>();

const toEntryViews = (
  stack: readonly HistoryEntry[]
): readonly HistoryEntryView[] =>
  stack.map((entry) => {
    const cached = ENTRY_VIEW_CACHE.get(entry);
    if (
      cached &&
      cached.timestamp === entry.timestamp &&
      cached.effectsCount === entry.effects.length
    ) {
      return cached.view;
    }
    const view: HistoryEntryView = {
      effects: entry.effects.map((eff) => ({
        label: eff.label,
        ...(eff.type !== undefined ? { type: eff.type } : {}),
        ...(eff.value !== undefined ? { value: eff.value } : {}),
      })),
      id: entry.id,
      ...entryMeta(entry),
    };
    ENTRY_VIEW_CACHE.set(entry, {
      effectsCount: entry.effects.length,
      timestamp: entry.timestamp,
      view,
    });
    return view;
  });

function serializeHistoryStack(stack: readonly HistoryEntry[]): unknown[] {
  return stack.map((entry) => ({
    effects: entry.effects.map((eff) => {
      const key = getEffectKey(eff.type);
      const serializedType =
        typeof eff.type === 'string'
          ? eff.type
          : key !== undefined
            ? { key }
            : undefined;
      return {
        label: eff.label,
        ...(serializedType !== undefined ? { type: serializedType } : {}),
        ...(eff.value !== undefined ? { value: cloneValue(eff.value) } : {}),
      };
    }),
    ...entryMeta(entry),
    ...(entry.rebased !== undefined ? { rebased: entry.rebased } : {}),
    selectionAfter: cloneValue(entry.selectionAfter),
    selectionBefore: cloneValue(entry.selectionBefore),
    steps: cloneValue(entry.steps),
  }));
}

const makeHistoryJSON = (st?: HistoryState): HistoryJSON => ({
  redos: serializeHistoryStack(st?.redoStack ?? []),
  schema: {},
  undos: serializeHistoryStack(st?.undoStack ?? []),
  version: 9,
});

function normalizeDense<T>(
  raw: unknown,
  fn: (item: unknown) => T | null
): T[] | null {
  const out: T[] = [];
  return isDenseArrayOf(raw, (item) => {
    const normalized = fn(item);
    if (!normalized) return false;
    out.push(normalized);
    return true;
  })
    ? out
    : null;
}

function normalizeSerializedEffect(raw: unknown): RecordedEffect | null {
  if (
    !isPlainRecord(raw) ||
    !hasSafeKeys(raw) ||
    !isSafeNonEmptyKey(raw.label) ||
    (raw.undo !== undefined && raw.undo !== NOOP_EFFECT) ||
    (raw.redo !== undefined && raw.redo !== NOOP_EFFECT)
  ) {
    return null;
  }

  let normalizedType: string | { readonly key: string } | undefined;
  if (raw.type !== undefined) {
    if (isSafeNonEmptyKey(raw.type)) {
      normalizedType = raw.type;
    } else if (
      isPlainRecord(raw.type) &&
      isSafeStructuredValue(raw.type) &&
      isSafeNonEmptyKey(raw.type.key)
    ) {
      normalizedType = { key: raw.type.key };
    } else {
      return null;
    }
  }
  if (raw.value !== undefined && !isSafeStructuredValue(raw.value)) return null;

  return {
    label: raw.label,
    redo: NOOP_EFFECT,
    ...(normalizedType !== undefined ? { type: normalizedType } : {}),
    undo: NOOP_EFFECT,
    ...(raw.value !== undefined ? { value: cloneValue(raw.value) } : {}),
  };
}

function normalizeHistoryEntry(raw: unknown): HistoryEntry | null {
  if (
    !isPlainRecord(raw) ||
    !hasSafeKeys(raw) ||
    !isDenseArrayOf(raw.steps, isValidStep) ||
    (raw.timestamp !== undefined &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))) ||
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter) ||
    (raw.origin !== undefined && typeof raw.origin !== 'string') ||
    (raw.userId !== undefined && typeof raw.userId !== 'string') ||
    (raw.rebased !== undefined && typeof raw.rebased !== 'boolean')
  ) {
    return null;
  }

  const effects =
    raw.effects === undefined
      ? []
      : normalizeDense(raw.effects, normalizeSerializedEffect);
  if (!effects) return null;

  const entryId = nextHistoryEntryId;
  nextHistoryEntryId += 1;
  return {
    effects,
    id: entryId,
    ...(raw.origin !== undefined ? { origin: raw.origin } : {}),
    ...(raw.rebased !== undefined ? { rebased: raw.rebased } : {}),
    selectionAfter: raw.selectionAfter ? cloneValue(raw.selectionAfter) : null,
    selectionBefore: raw.selectionBefore
      ? cloneValue(raw.selectionBefore)
      : null,
    steps: cloneValue(raw.steps as Step[]),
    timestamp: raw.timestamp ?? 0,
    ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
  };
}

function parseHistoryPayload(
  raw: unknown,
  opts: { readonly limit?: number; readonly requireVersion: boolean }
):
  | {
      readonly ok: true;
      readonly redos: HistoryEntry[];
      readonly revision: number;
      readonly schema: Record<string, unknown>;
      readonly undos: HistoryEntry[];
    }
  | { readonly error: string; readonly ok: false } {
  const fail = (msg: string) => ({
    error: `History.fromJSON ${msg}`,
    ok: false as const,
  });
  if (!isPlainRecord(raw) || !hasSafeKeys(raw)) {
    return fail('requires a history JSON object');
  }
  if (
    opts.requireVersion
      ? raw.version !== 9
      : raw.version !== undefined && raw.version !== 9
  ) {
    return fail('requires version 9');
  }
  if (
    raw.schema !== undefined &&
    (!isPlainRecord(raw.schema) || !isSafeStructuredValue(raw.schema))
  ) {
    return fail('requires a plain schema object');
  }
  if (!Array.isArray(raw.undos) || !Array.isArray(raw.redos)) {
    return fail('requires "undos" and "redos" arrays');
  }
  if (raw.revision !== undefined && !isNonNegativeSafeInt(raw.revision)) {
    return fail('requires a non-negative integer revision');
  }
  const { limit } = opts;
  const sliceToLimit = (arr: readonly unknown[]) =>
    limit === undefined ? arr : limit <= 0 ? [] : arr.slice(-limit);
  const undos = normalizeDense(sliceToLimit(raw.undos), normalizeHistoryEntry);
  const redos = normalizeDense(sliceToLimit(raw.redos), normalizeHistoryEntry);
  if (!undos || !redos) return fail('encountered malformed history entry');
  return {
    ok: true,
    redos,
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    schema: raw.schema !== undefined ? cloneValue(raw.schema) : {},
    undos,
  };
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  const parsed = parseHistoryPayload(snapshot, {
    limit: Math.max(0, st.maxDepth),
    requireVersion: false,
  });
  if (!parsed.ok) return false;
  st.undoStack.length = 0;
  st.redoStack.length = 0;
  st.pendingEffects.length = 0;
  st.undoStack.push(...parsed.undos);
  st.redoStack.push(...parsed.redos);
  return true;
}

/** Helper namespace for serializing and restoring editor history snapshots. */
export const History =
  /*#__PURE__*/
  Object.freeze({
    fromJSON(
      _editor: unknown,
      json: unknown,
      _options?: Readonly<Record<string, unknown>>
    ): HistorySnapshot {
      const parsed = parseHistoryPayload(json, { requireVersion: true });
      if (!parsed.ok) throw new TypeError(parsed.error);
      return {
        redos: parsed.redos,
        revision: parsed.revision,
        schema: parsed.schema,
        undos: parsed.undos,
      };
    },
    isHistory(value: unknown): value is HistorySnapshot {
      return (
        isPlainRecord(value) &&
        Array.isArray(value.undos) &&
        Array.isArray(value.redos)
      );
    },
    restore(editor: unknown, snapshot: HistorySnapshot): boolean {
      const port = getEditorHistoryPort(editor);
      if (port?.restore) return port.restore(snapshot);
      const st = port ? HISTORY_STATE_BY_PORT.get(port) : undefined;
      return st ? restoreHistoryIntoState(st, snapshot) : false;
    },
    toJSON(editor: unknown): HistoryJSON {
      const port = getEditorHistoryPort(editor);
      if (port?.toJSON) return port.toJSON() as HistoryJSON;
      return makeHistoryJSON(
        port ? HISTORY_STATE_BY_PORT.get(port) : undefined
      );
    },
  });

/** Returns `HistoryPlugin`, configured when options are provided. */
export function history(options?: HistoryOptions) {
  return options ? HistoryPlugin.configure(options) : HistoryPlugin;
}

export * from './coordinator';
