import {
  applyStep,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  type CompiledSchema,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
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
  invertStep,
  invertSteps,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  mapPath,
  mapSelection,
  pathEquals,
  pathIsAncestor,
  provide,
  sameValue,
  type Selection,
  selectionGet,
  type SessionHost,
  type Step,
  transformSpliceInterval,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import {
  isString,
  asObject,
  asString,
  isObj,
  nonEmptyString,
} from '../core/plugin-utils';
import { explicitRootOf, trySelectionRoot } from '../core/selection-root';
import {
  isDenseArrayOf,
  isNonNegativeSafeInt,
  isPlainRecord,
  isSafeNonEmptyKey,
  isSafeStructuredValue,
  isValidSelectionValue,
  isValidStep,
} from '../core/step-validate';
import {
  isTrustedRemoteActive,
  runWithTrustedInternalOrigin,
} from '../core/trusted-remote';
import { PlateHistoryPlugin } from './plate-linear';
import {
  HISTORY_CAPABILITY_ID,
  HistoryRuntimePort,
  type HistoryOptions,
  type LinearEntry,
  type LinearRecorder,
  linearRecorders,
  liveHistoryConfig,
} from './runtime';
import type { HistoryJSON, HistorySnapshot } from './snapshot-types';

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
  if (raw === false) {
    return { status: 'blocked' };
  }
  if (raw === 'applied' || raw === 'blocked' || raw === 'skipped') {
    return { status: raw };
  }
  if (isObj(raw)) {
    const { status } = raw;
    if (
      status === 'applied' ||
      status === 'blocked' ||
      status === 'failed' ||
      status === 'skipped'
    ) {
      return {
        cascade: typeof raw.cascade === 'boolean' ? raw.cascade : undefined,
        reason: asString(raw.reason),
        status,
        value: raw.value,
      };
    }
  }
  return { status: 'applied' };
}

let nextHistoryEntryId = 1;

interface HistoryEntry {
  readonly visible?: (editor: Editor) => boolean | 'unavailable';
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

const HISTORY_STATE_BY_PORT = new WeakMap<HistoryReplayPortApi, HistoryState>();
const NOOP_EFFECT = () => {};

export type { HistoryJSON, HistorySnapshot } from './snapshot-types';

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

const isHistoryRecord = (value: unknown): value is Record<string, unknown> =>
  isPlainRecord(value) && Object.keys(value).every(isSafeObjectKey);

const hasEntryContent = (entry: HistoryEntry): boolean =>
  entry.steps.length > 0 || entry.effects.length > 0;

function extractAuthorFilter(
  options?: Readonly<Record<string, unknown>>
): ReadonlySet<string> | null {
  const authors = asObject(options?.filter)?.authors;
  if (!Array.isArray(authors) || !authors.length) return null;
  const set = new Set<string>(authors.filter(nonEmptyString));
  return set.size ? set : null;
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

function effectInvert(effect: unknown): RecordedEffect['invert'] {
  const invert = asObject(effect)?.invert;
  return typeof invert === 'function'
    ? (invert as NonNullable<RecordedEffect['invert']>)
    : undefined;
}

function getEffectKey(effect: unknown): string | undefined {
  return asString(effect) ?? asString(asObject(effect)?.key);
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
  isString(v) ||
  typeof v === 'boolean';

const isPrimitiveArray = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every(isPrimitivePropValue);

function propKeys(step: { prev: object; next: object }) {
  return new Set([...Object.keys(step.prev), ...Object.keys(step.next)]);
}

function filterPropStep<
  T extends Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>,
>(local: T, remote: T): Step[] {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of propKeys(local)) {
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
        const nextPrevArr = [...lPrev];
        const nextNextArr = [...lNext];
        let anyDiff = false;
        for (let i = 0; i < lPrev.length; i++) {
          if (!Object.is(rPrev[i], rNext[i])) {
            nextPrevArr[i] = rNext[i];
            nextNextArr[i] = rNext[i];
          } else if (!Object.is(lPrev[i], lNext[i])) anyDiff = true;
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

function rebaseRemovedChildren(
  local: Extract<Step, { kind: 'spliceChildren' }>,
  remote: Step
): typeof local | undefined {
  if (
    !local.removed.length ||
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    remote.root !== local.root ||
    !pathIsAncestor(local.path, remote.path)
  ) {
    return undefined;
  }
  const depth = local.path.length;
  const index = remote.path[depth] - local.index;
  if (
    remote.kind === 'joinNodes' &&
    remote.position === 0 &&
    remote.path.length === depth + 1 &&
    index > 0
  ) {
    const left = local.removed[index - 1];
    if (
      left &&
      isTextNode(left) &&
      left.text === '' &&
      Object.keys(left).length === 1
    ) {
      return {
        ...local,
        removed: local.removed.filter((_, i) => i !== index - 1),
      };
    }
  }
  if (index < 0 || index >= local.removed.length) return undefined;
  const { root: _root, ...relative } = remote;
  try {
    const updated = applyStep(
      { children: [cloneValue(local.removed[index])] },
      { ...relative, path: [0, ...remote.path.slice(depth + 1)] }
    ).children[0];
    if (updated) {
      return {
        ...local,
        removed: local.removed.map((node, i) => (i === index ? updated : node)),
      };
    }
  } catch {
    // Relative replay can fail when a removed subtree has changed.
  }
  return undefined;
}

function stripNodeIdsForComparison(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNodeIdsForComparison);
  }
  if (isObj(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      if (k === 'id') continue;
      out[k] = stripNodeIdsForComparison(value[k]);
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

  if (
    (lk === 'spliceText' || lk === 'spliceChildren') &&
    rk === lk &&
    sameTarget(local, remote)
  ) {
    return transformSpliceInterval(
      lk === 'spliceText' ? local.offset : local.index,
      local.removed.length,
      local.insert.length,
      remote.kind === 'spliceText' ? remote.offset : remote.index,
      remote.removed.length,
      remote.insert.length,
      false
    ).map(({ offset, insertCount, removedOffset, removeCount }) => {
      const end = removedOffset + removeCount;
      return lk === 'spliceText'
        ? {
            ...local,
            offset,
            insert: insertCount ? local.insert : '',
            removed: local.removed.slice(removedOffset, end),
          }
        : {
            ...local,
            index: offset,
            insert: insertCount ? local.insert : [],
            removed: local.removed.slice(removedOffset, end),
          };
    });
  }
  if (
    (lk === 'setProps' || lk === 'setLeafMarks') &&
    rk === lk &&
    sameTarget(local, remote)
  ) {
    return filterPropStep(local, remote);
  }
  if (lk === 'moveNode') {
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

  if (!('path' in local)) return [local];
  const mapped = mapPath(local.path, remote, local.root);
  if (!mapped) return [];
  if (lk === 'spliceText') {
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
  }
  if (lk === 'splitNode' && rk === 'splitNode' && sameTarget(local, remote)) {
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
  if (lk === 'joinNodes' && rk === 'joinNodes' && sameTarget(local, remote)) {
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

function rebaseHistoryStepsOverRemote(
  entrySteps: readonly Step[],
  remoteSteps: readonly Step[]
): Step[] {
  let out = entrySteps.slice();
  for (const remote of remoteSteps) {
    if (remote.kind === 'setSelection') continue;
    const next: Step[] = [];
    let absorbed = false;
    for (const local of out) {
      if (absorbed) next.push(local);
      else if (
        local.kind === 'spliceChildren' &&
        !(remote.kind === 'spliceChildren' && sameTarget(local, remote))
      ) {
        const path = mapPath(local.path, remote, local.root);
        if (!path) continue;
        const updated = rebaseRemovedChildren(local, remote);
        absorbed = updated !== undefined;
        if (!updated || updated.insert.length || updated.removed.length) {
          next.push({ ...(updated ?? local), path });
        }
      } else next.push(...mapHistoryStepOverRemote(local, remote));
    }
    out = next;
    if (!out.length) break;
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

function rebaseEntry(entry: HistoryEntry, steps: readonly Step[]) {
  entry.steps = rebaseHistoryStepsOverRemote(entry.steps, steps);
  mapSelectionsOverSteps(entry, steps);
}

/**
 * Computes the inverse of `steps` against the live pre-replay document
 * (Figma multiplayer undo law).
 *
 * When Undo runs, every touched property, mark, meta key, record, removed
 * child subtree, or text slice captures the actual live pre-undo state so
 * Undo -> copy -> Redo returns the document to its pre-undo state without
 * clobbering concurrent peer edits.
 */
function captureLiveInverseSteps(
  liveDocBeforeReplay: DocumentValue,
  steps: readonly Step[]
): Step[] {
  if (steps.length === 0) return [];
  let curDoc = liveDocBeforeReplay;
  const inverses: Step[] = [];

  for (const step of steps) {
    let inv: Step | null = null;
    if (step.kind === 'setProps' || step.kind === 'setLeafMarks') {
      const liveNode = getNodeAtDoc(curDoc, step.path, step.root);
      if (liveNode) {
        const liveRec = liveNode as Readonly<Record<string, unknown>>;
        const invPrev: Record<string, unknown> = {};
        const invNext: Record<string, unknown> = {};
        let hasChanges = false;
        for (const k of propKeys(step)) {
          const liveVal = Object.hasOwn(liveRec, k) ? liveRec[k] : undefined;
          const afterVal = Object.hasOwn(step.next, k)
            ? step.next[k]
            : undefined;
          if (!sameValue(liveVal, afterVal)) {
            invPrev[k] = cloneValue(afterVal);
            invNext[k] = cloneValue(liveVal);
            hasChanges = true;
          }
        }
        inv = hasChanges ? { ...step, next: invNext, prev: invPrev } : null;
      } else {
        inv = invertStep(step);
      }
    } else if (step.kind === 'setMeta') {
      const liveMeta = curDoc.meta ?? {};
      const invPrev: Record<string, unknown> = {};
      const invNext: Record<string, unknown> = {};
      let hasChanges = false;
      for (const k of propKeys(step)) {
        const liveVal = Object.hasOwn(liveMeta, k) ? liveMeta[k] : undefined;
        const afterVal = Object.hasOwn(step.next, k) ? step.next[k] : undefined;
        if (!sameValue(liveVal, afterVal)) {
          invPrev[k] = cloneValue(afterVal);
          invNext[k] = cloneValue(liveVal);
          hasChanges = true;
        }
      }
      inv = hasChanges ? { ...step, next: invNext, prev: invPrev } : null;
    } else if (step.kind === 'recordOp') {
      const col = curDoc.records?.[step.collection];
      const liveVal =
        col && Object.hasOwn(col, step.id) ? col[step.id] : undefined;
      if (!sameValue(liveVal, step.next)) {
        inv = {
          collection: step.collection,
          id: step.id,
          kind: 'recordOp',
          next: liveVal !== undefined ? cloneValue(liveVal) : undefined,
          prev: step.next !== undefined ? cloneValue(step.next) : undefined,
        };
      }
    } else if (step.kind === 'spliceChildren') {
      const list =
        step.path.length === 0
          ? step.root !== undefined
            ? curDoc.roots && Object.hasOwn(curDoc.roots, step.root)
              ? curDoc.roots[step.root]
              : undefined
            : curDoc.children
          : (() => {
              const parent = getNodeAtDoc(curDoc, step.path, step.root);
              return parent && isElementNode(parent)
                ? parent.children
                : undefined;
            })();
      const liveRemoved =
        list && step.removed.length > 0
          ? list.slice(step.index, step.index + step.removed.length)
          : step.removed;
      const effectiveInsert = sameValue(liveRemoved, step.removed)
        ? step.removed
        : cloneValue(liveRemoved);
      inv = {
        ...step,
        insert: effectiveInsert,
        removed: step.insert,
      };
    } else if (step.kind === 'spliceText') {
      const liveNode = getNodeAtDoc(curDoc, step.path, step.root);
      const liveRemoved =
        liveNode && isTextNode(liveNode) && step.removed.length > 0
          ? liveNode.text.slice(step.offset, step.offset + step.removed.length)
          : step.removed;
      inv = {
        ...step,
        insert: liveRemoved,
        removed: step.insert,
      };
    } else if (step.kind === 'joinNodes') {
      const liveRight = getNodeAtDoc(curDoc, step.path, step.root);
      const baseInv = invertStep(step);
      if (liveRight && baseInv.kind === 'splitNode') {
        const liveProps: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(
          liveRight as Readonly<Record<string, unknown>>
        )) {
          if (k === 'children' || k === 'text') continue;
          liveProps[k] = cloneValue(v);
        }
        inv = {
          ...baseInv,
          props: liveProps,
        };
      } else {
        inv = baseInv;
      }
    } else if (step.kind === 'rootOp') {
      if (step.op === 'delete') {
        const liveRoot =
          curDoc.roots && Object.hasOwn(curDoc.roots, step.root)
            ? curDoc.roots[step.root]
            : undefined;
        inv = {
          kind: 'rootOp',
          next: cloneValue(liveRoot ?? step.prev ?? []),
          op: 'create',
          root: step.root,
        };
      } else {
        inv = invertStep(step);
      }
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

  inverses.reverse();
  return inverses;
}

function rebaseStack(
  stack: HistoryEntry[],
  remoteSteps: readonly Step[]
): void {
  let write = 0;
  for (const entry of stack) {
    const rebased = rebaseHistoryStepsOverRemote(entry.steps, remoteSteps);
    // Keep a displaced review entry on the stack so replay can explain the
    // conflict instead of silently undoing the preceding edit.
    const adjusted = entry.replayGuard
      ? entry.replayGuard.rebase(remoteSteps, rebased)
      : rebased;
    if (adjusted) entry.steps = adjusted;
    entry.rebased = true;
    mapSelectionsOverSteps(entry, remoteSteps);
    if (hasEntryContent(entry)) {
      stack[write] = entry;
      write += 1;
    }
  }
  stack.length = write;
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

function mergeUndoSetProps(
  prev: Extract<Step, { kind: 'setProps' }>,
  cur: Extract<Step, { kind: 'setProps' }>
): Extract<Step, { kind: 'setProps' }> | null {
  if (!sameTarget(prev, cur)) return null;
  const prevKeys = propKeys(prev);
  const curKeys = propKeys(cur);
  if (!prevKeys.size || prevKeys.size !== curKeys.size) return null;
  for (const key of prevKeys) if (!curKeys.has(key)) return null;
  return { ...prev, prev: { ...cur.next } };
}

function mergeEntrySteps(
  entry: HistoryEntry,
  steps: Step[],
  hasEffects: boolean,
  force: boolean
) {
  // Undo steps run in reverse, so the first undo matches the latest edit.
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
    const merged = entry.steps.map((step, index) =>
      mergeUndoSetProps(step, steps[steps.length - 1 - index])
    );
    if (merged.every((step) => step !== null)) {
      Object.assign(entry.steps, merged);
      return true;
    }
  }
  if (!force) return false;
  entry.steps = [...invertSteps(steps), ...entry.steps];
  return true;
}

/** Creates the undo/redo history capability slot for an editor session. */
export function createHistoryCapability(
  options: HistoryOptions = {}
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  return historyCapability(options);
}

function historyCapability(
  options: HistoryOptions,
  linear?: LinearRecorder
): CapabilitySlot<HistoryState, HistoryReplayPortApi> {
  const defaultMaxDepth = isNonNegFinite(options.maxDepth)
    ? Math.floor(options.maxDepth)
    : 100;
  const defaultMergeWindow = isNonNegFinite(options.mergeWindowMs)
    ? options.mergeWindowMs
    : 500;

  return {
    createSessionState: (host) => {
      const linearState = linear?.instance.state;
      const undoStack =
        linearState?.undoStack.map((entry) => upgradeEntry(entry, true)) ?? [];
      const redoStack =
        linearState?.redoStack.map((entry) => upgradeEntry(entry, false)) ?? [];
      const pendingEffects: RecordedEffect[] =
        linear?.effects.map((effect) => ({ ...effect, trusted: true })) ?? [];
      const effectHandlers = new Map<unknown, HistoryEffectRegistration>();
      const state: HistoryState = {
        effectHandlers,
        flushHandlers: new Set(),
        get maxDepth() {
          const value = liveHistoryConfig
            .get(host.getEditor?.() as Editor)
            ?.get('maxDepth');
          return isNonNegFinite(value) ? Math.floor(value) : defaultMaxDepth;
        },
        get mergeWindowMs() {
          const value = liveHistoryConfig
            .get(host.getEditor?.() as Editor)
            ?.get('newBatchDelay');
          return isNonNegFinite(value) ? value : defaultMergeWindow;
        },
        pendingDirection: null,
        pendingEffects,
        provisionalEntries: new Set(),
        redoStack,
        replayHandlers: new Map(),
        undoStack,
        writeGeneration: 0,
      };

      const { flushHandlers, provisionalEntries, replayHandlers } = state;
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
      let mergeBreak = false;
      const listeners = <Args extends unknown[]>(
        callbacks = new Set<(...args: Args) => void>()
      ) => ({
        clear: () => callbacks.clear(),
        subscribe: (listener: (...args: Args) => void) => {
          if (destroyed) return NOOP_EFFECT;
          callbacks.add(listener);
          return () => {
            callbacks.delete(listener);
          };
        },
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
      });
      const historyListeners = listeners<[]>(linear?.listeners);
      const replayOutcomeListeners = listeners<[HistoryReplayOutcomeEvent]>();
      const notifyHistoryChange = historyListeners.notify;
      const notifyReplayOutcome = replayOutcomeListeners.notify;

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
        provisionalEntries.clear();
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

      const armDeferred = (direction: 'redo' | 'undo', epoch: number): void => {
        const editor = host.getEditor?.() as Editor | undefined;
        if (!editor) return;
        deferredReactiveDirection = direction;
        deferredReactiveEpoch = epoch;
        setPendingDirection(direction);
        const prevUnsub = deferredTailUnsub;
        deferredTailUnsub = null;
        prevUnsub?.();
        let active = true;
        const unsub = editor.subscribe(() => {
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
        for (const reg of [...flushHandlers]) {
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
        const direct = replayHandlers.get(effect);
        if (direct) return direct;
        const key = getEffectKey(effect);
        if (key !== undefined) {
          const byKey = replayHandlers.get(key);
          if (byKey) return byKey;
        }
        const registered = (id: unknown) => {
          const replay = effectHandlers.get(id)?.replay;
          return typeof replay === 'function' ? replay : undefined;
        };
        return (
          registered(effect) ??
          (key === undefined ? undefined : registered(key))
        );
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
        return effectInvert(eff.type);
      };

      const replayValue = (
        eff: RecordedEffect,
        isUndo: boolean,
        value: unknown
      ) => {
        const invert = resolveTrustedInvert(eff);
        return isUndo && invert ? invert(value) : value;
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
        const payload = replayValue(eff, isUndo, eff.value);
        const finish = (raw: unknown) => {
          const outcome = normalizeReplayOutcome(raw);
          if (outcome.status === 'applied') {
            if (outcome.value !== undefined) {
              eff.value = replayValue(eff, isUndo, outcome.value);
            }
            appliedEffectsOut.push({
              type: eff.type,
              value: outcome.value !== undefined ? outcome.value : payload,
            });
          }
          return outcome;
        };
        const failed = (error: unknown): ReplayOutcome => {
          host.reportError?.(error);
          return { status: 'failed' };
        };
        try {
          const raw = replayFn(payload, {
            direction: isUndo ? 'undo' : 'redo',
            editor: host.getEditor?.() ?? host,
            firstWrite: eff.firstWrite ?? null,
          });
          return isThenable(raw) ? raw.then(finish, failed) : finish(raw);
        } catch (error) {
          return failed(error);
        }
      };

      const runEntryEffects = (
        entry: HistoryEntry,
        isUndo: boolean,
        expectedEpoch: number
      ): ReplayOutcome | Promise<ReplayOutcome> => {
        if (!Array.isArray(entry.effects) || !entry.effects.length) {
          return { status: 'applied' };
        }
        let effects = isUndo ? entry.effects.slice().reverse() : entry.effects;
        const applied: Array<{ type: unknown; value: unknown }> = [];
        let index = 0;
        const advance = (): ReplayOutcome | Promise<ReplayOutcome> => {
          while (true) {
            if (destroyed || replayEpoch !== expectedEpoch) break;
            if (index >= effects.length) {
              if (applied.length) {
                host.emitEffectCommit?.({
                  effects: applied,
                  meta: {
                    origin: isUndo ? 'history:undo' : 'history:redo',
                    save: false,
                  },
                  tags: ['historic'],
                });
              }
              break;
            }
            const result = invokeSingleEffect(effects[index], isUndo, applied);
            index += 1;
            if (isThenable(result) || result.status !== 'applied') {
              return result;
            }
          }
          return { status: 'applied' };
        };
        const first = advance();
        if (!isThenable(first)) return first;
        effects = effects.slice(index);
        index = 0;
        return (async () => {
          let result = await first;
          while (result.status === 'applied') {
            const next = advance();
            if (!isThenable(next)) return next;
            result = await next;
          }
          return result;
        })();
      };

      const getSelectionRoot = (sel: Selection | null | undefined) =>
        explicitRootOf(sel) || trySelectionRoot(sel) || 'main';

      const collectStepRoots = (steps: readonly Step[]): Set<string> => {
        const roots = new Set<string>();
        for (const s of steps) {
          if (s.kind === 'moveNode') {
            roots.add(s.fromRoot ?? 'main');
            roots.add(s.toRoot ?? 'main');
          } else {
            const root = explicitRootOf(s);
            if (root) roots.add(root);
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
      };

      const sameRootScope = (
        previous: readonly Step[],
        steps: readonly Step[]
      ) => {
        const roots = collectStepRoots(previous);
        if (!roots.size) return true;
        for (const root of collectStepRoots(steps)) {
          if (!roots.has(root)) return false;
        }
        return true;
      };
      const referencesTextRoot = (
        doc: DocumentValue,
        schema: CompiledSchema | undefined,
        liveRoot: string,
        targetRoot: string
      ) => {
        const walk = (nodes: readonly Descendant[]): boolean =>
          nodes.some((node) => {
            if (!isObj(node) || !('children' in node)) return false;
            const roots = node.childRoots;
            if (isObj(roots) && !Array.isArray(roots)) {
              for (const [slot, value] of Object.entries(roots)) {
                if (value !== liveRoot && value !== targetRoot) continue;
                const type = nonEmptyString(node.type);
                const slots = type && schema?.getElementContentRoots?.(type);
                const structure =
                  slots && Object.hasOwn(slots, slot)
                    ? asObject(slots[slot])?.structure
                    : undefined;
                if (
                  structure !== 'set' &&
                  asObject(structure)?.kind !== 'set'
                ) {
                  return true;
                }
              }
            }
            return Array.isArray(node.children) && walk(node.children);
          });
        return (
          (Array.isArray(doc.children) && walk(doc.children)) ||
          Object.values(doc.roots ?? {}).some(
            (nodes) => Array.isArray(nodes) && walk(nodes)
          )
        );
      };

      const refusalReason = () => {
        const editor = host.getEditor?.() as Editor | undefined;
        const refusal =
          editor && EDITOR_INTERNALS.get(editor)?.getLastRefusal?.();
        return isPlainRecord(refusal) && isString(refusal.reason)
          ? refusal.reason
          : undefined;
      };
      const replayEntrySteps = (
        entry: HistoryEntry,
        isUndo: boolean,
        reactiveBuf: Step[]
      ): {
        readonly blocked?: string;
        readonly committedCommit: Commit | null;
        readonly liveInverseSteps?: Step[];
        readonly published: boolean;
      } => {
        const direction: 'redo' | 'undo' = isUndo ? 'undo' : 'redo';
        const guard =
          entry.replayGuard ??
          host.getPort(AuthoredPolicyPort)?.captureReplayGuard?.();
        if (guard && !guard.allow(host.getValue(), entry.steps, isUndo)) {
          return { committedCommit: null, published: false };
        }
        const liveDocBeforeReplay = host.getValue();
        const liveInverseSteps = captureLiveInverseSteps(
          liveDocBeforeReplay,
          entry.steps
        );
        const targetSel = isUndo ? entry.selectionBefore : entry.selectionAfter;
        const hostEd = host.getEditor?.() as Editor | undefined;
        const liveSel =
          (
            host as { readonly getSelection?: () => Selection | null }
          ).getSelection?.() ?? (hostEd ? selectionGet(hostEd) : null);
        const liveRoot = getSelectionRoot(liveSel);
        const targetRoot = getSelectionRoot(targetSel);
        const changesRoot = targetSel !== null && liveRoot !== targetRoot;
        let needsCrossRootCheck = false;
        if (
          liveSel !== null &&
          !entry.steps.some((s) => s.kind === 'rootOp') &&
          (changesRoot ||
            entry.steps.some((s) => (explicitRootOf(s) ?? 'main') !== liveRoot))
        ) {
          const roots = collectStepRoots(entry.steps);
          needsCrossRootCheck =
            (changesRoot || roots.size > 0) && !roots.has(liveRoot);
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
              (host.getEditor?.() as Editor | undefined)?.state.schema;
            suppressCrossRootRestore = !referencesTextRoot(
              host.getValue(),
              hostSchema,
              liveRoot,
              targetRoot
            );
          } else {
            // An object selection has no live caret to preserve across roots.
            suppressCrossRootRestore = !(
              liveSel.kind === 'node' &&
              liveSel.mode === 'object' &&
              targetSel?.kind === 'text'
            );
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
        const editor = host.getEditor?.() as Editor | undefined;
        if (
          entry.effects.some((effect) => effect.registered) &&
          editor &&
          !editor.can((tx) => {
            for (const step of allSteps) tx.pushStep(step);
          })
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
        state.pendingDirection = direction;
        pendingReactiveSteps = reactiveBuf;
        replayCommitted = false;
        replayCommitInFlight = true;
        try {
          const replayOrigin = isUndo ? 'history:undo' : 'history:redo';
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

      const commitEntryToOppositeStack = (
        entry: HistoryEntry,
        isUndo: boolean,
        targetInsertIdx: number,
        startWriteGen: number,
        reactiveBuf?: readonly Step[],
        liveInverseSteps?: readonly Step[]
      ): void => {
        const inverted: HistoryEntry = {
          ...entry,
          rebased: true,
          steps: liveInverseSteps
            ? liveInverseSteps.slice()
            : invertSteps(entry.steps),
        };
        if (reactiveBuf?.length) rebaseEntry(inverted, reactiveBuf);
        if (!hasEntryContent(inverted)) return;
        if (
          isUndo &&
          (state.writeGeneration !== startWriteGen || state.maxDepth <= 0)
        ) {
          return;
        }
        const stack = isUndo ? redoStack : undoStack;
        if (isUndo) stack.push(inverted);
        else stack.splice(targetInsertIdx, 0, inverted);
        while (stack.length > state.maxDepth) stack.shift();
        if (state.maxDepth > 0) notifyHistoryChange();
      };

      const executeDirection = (
        isUndo: boolean,
        replayOptions?: Readonly<Record<string, unknown>>
      ): HistoryResult => {
        if (!canMutate()) return { status: 'empty' };
        const authorFilter = extractAuthorFilter(replayOptions);
        const direction: 'redo' | 'undo' = isUndo ? 'undo' : 'redo';
        if (
          state.pendingDirection !== null ||
          inReplay ||
          deferredReactiveDirection !== null ||
          (!isUndo && provisionalEntries.size > 0)
        ) {
          notifyReplayOutcome({ direction, status: 'busy' });
          return { status: 'busy' };
        }
        if (flushHandlers.size > 0) flushRegisteredEffects();
        const sourceStack = isUndo ? undoStack : redoStack;
        const targetStack = isUndo ? redoStack : undoStack;
        const targetInsertIdx = targetStack.length;
        const startWriteGen = state.writeGeneration;
        const startEpoch = replayEpoch;

        const current = () => !destroyed && replayEpoch === startEpoch;
        const report = (result: HistorySettlement) => {
          notifyReplayOutcome({ direction, ...result });
          return result;
        };
        const blocked = (reason: string) =>
          report({ reason, status: 'blocked' });
        let cascadeFloor = sourceStack.length;
        const top = authorFilter ? undefined : sourceStack.at(-1);

        const restore = (entry: HistoryEntry) => {
          sourceStack.splice(cascadeFloor, 0, entry);
        };

        const finishEntry = (
          entry: HistoryEntry,
          outcome: ReplayOutcome,
          reactiveBuf: readonly Step[],
          liveInverseSteps?: readonly Step[]
        ): HistorySettlement | undefined => {
          if (!current()) return { status: 'applied' };
          if (entry.firstWriteBlockedReason !== undefined) {
            return blocked(entry.firstWriteBlockedReason);
          }
          if (outcome.status === 'applied') {
            commitEntryToOppositeStack(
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
            notifyHistoryChange();
            report(
              outcome.reason === undefined
                ? { status: 'skipped' }
                : { reason: outcome.reason, status: 'skipped' }
            );
            return { status: 'empty' };
          }
          restore(entry);
          notifyHistoryChange();
          if (outcome.status === 'blocked') {
            return blocked(outcome.reason ?? 'blocked');
          }
          const reason = refusalReason();
          return reason ? blocked(reason) : report({ status: 'failed' });
        };

        const effectRefusal = (entry: HistoryEntry) => {
          if (
            entry.steps.length ||
            !entry.effects.some((effect) => effect.registered)
          ) {
            return undefined;
          }
          const editor = host.getEditor?.() as Editor | undefined;
          if (!editor) return undefined;
          const admitted = EDITOR_INTERNALS.get(
            editor
          )?.admitStandaloneChange?.({
            effects: entry.effects.map(({ type, value }) => ({ type, value })),
            origin: isUndo ? 'history:undo' : 'history:redo',
            save: false,
            tags: ['historic'],
          });
          return admitted === false
            ? blocked(refusalReason() ?? 'blocked')
            : undefined;
        };

        type Pending = {
          entry: HistoryEntry;
          effects: Promise<ReplayOutcome>;
          liveInverseSteps?: Step[];
          reactiveBuf: Step[];
        };

        // Pause only at an asynchronous effect. Resuming must use the same
        // stack position even if another write arrived while waiting.
        const advance = (resuming: boolean): HistorySettlement | Pending => {
          while (cascadeFloor > 0) {
            if (resuming && !current()) return { status: 'applied' };
            const nextIdx = findNextEntryIndex(
              sourceStack,
              cascadeFloor,
              authorFilter
            );
            if (nextIdx < 0) break;
            const refusal = effectRefusal(sourceStack[nextIdx]);
            if (refusal) return refusal;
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
                    steps: entry.steps,
                    selectionBefore: entry.selectionBefore,
                    selectionAfter: entry.selectionAfter,
                  }
                : null;
            if (saved) {
              for (let i = nextIdx; i < sourceStack.length; i++) {
                const steps = invertSteps(sourceStack[i].steps);
                if (steps.length) rebaseEntry(entry, steps);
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
                restore(entry);
                state.pendingDirection = null;
                notifyHistoryChange();
                return blocked('root-content-diverged');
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
                    entry.steps = rebaseHistoryStepsOverRemote(
                      entry.steps,
                      reactiveBuf
                    );
                  }
                  if (hasEntryContent(entry)) {
                    if (
                      entry === top &&
                      !entry.provisional &&
                      !entry.effects.length &&
                      entry.firstWriteBlockedReason === undefined
                    ) {
                      sourceStack.push(entry);
                    } else restore(entry);
                  }
                }
                if (!resuming && deferredReactiveDirection === null) {
                  state.pendingDirection = null;
                }
                if (!resuming || active) notifyHistoryChange();
                return reason ? blocked(reason) : report({ status: 'failed' });
              }
              if (saved && nextIdx < sourceStack.length) {
                const above = sourceStack.splice(nextIdx);
                rebaseStack(
                  above,
                  reactiveBuf.length
                    ? [...entry.steps, ...reactiveBuf]
                    : entry.steps
                );
                sourceStack.push(...above);
              }
              if (committedCommit !== null && !replayCommitted) {
                deferredReplayCommits.set(committedCommit, {
                  direction,
                  epoch: startEpoch,
                });
              }
            }
            const effects = runEntryEffects(entry, isUndo, startEpoch);
            if (isThenable(effects)) {
              return { entry, effects, liveInverseSteps, reactiveBuf };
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

        const clearDirection = () => {
          if (deferredReactiveDirection === null) setPendingDirection(null);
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
          notifyHistoryChange();
          return { settled: resume(result), status: 'pending' };
        }
        return result;
      };

      const getPending = () => state.pendingDirection;
      const nextIndex = (
        stack: HistoryEntry[],
        replayOptions?: Readonly<Record<string, unknown>>
      ) =>
        findNextEntryIndex(
          stack,
          stack.length,
          extractAuthorFilter(replayOptions)
        );
      const clearHistory = () => {
        replayEpoch += 1;
        clearDeferredState();
        resetStacks();
        state.writeGeneration += 1;
        notifyHistoryChange();
      };
      const discardRedos = () => {
        redoStack.length = 0;
        state.writeGeneration += 1;
      };

      const api: HistoryReplayPortApi &
        HistoryReplayExtensions & {
          readonly subscribeReplayOutcome: (
            listener: (event: HistoryReplayOutcomeEvent) => void
          ) => () => void;
        } = {
        allowsReplay: (editor, direction, replayOptions) => {
          const stack = direction === 'undo' ? undoStack : redoStack;
          return (
            stack[nextIndex(stack, replayOptions)]?.visible?.(editor) ?? true
          );
        },
        canRedo: (replayOptions) =>
          canMutate() &&
          !provisionalEntries.size &&
          nextIndex(redoStack, replayOptions) >= 0,
        canUndo: (replayOptions) =>
          canMutate() && nextIndex(undoStack, replayOptions) >= 0,
        clear: () => {
          if (canMutate()) clearHistory();
        },
        getSnapshot: (): HistoryReadSnapshot => ({
          pending: getPending,
          redos: toEntryViews(redoStack),
          undos: toEntryViews(undoStack),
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
          const invert = effectInvert(effect);
          const label = getEffectKey(effect) ?? 'effect';
          const firstWrite =
            recordOpts && isThenable(recordOpts.firstWrite)
              ? (recordOpts.firstWrite as Promise<any>)
              : undefined;
          const recorded: RecordedEffect = {
            ...(firstWrite ? { firstWrite } : {}),
            ...(invert ? { invert } : {}),
            label,
            redo: NOOP_EFFECT,
            registered: true,
            trusted: true,
            type: effect,
            undo: NOOP_EFFECT,
            value,
          };
          const update = recordOpts?.update;
          if (typeof update === 'function') {
            const editor = host.getEditor?.() as Editor | undefined;
            if (!editor) return { status: 'skipped' };
            pendingEffects.push(recorded);
            try {
              const commit = editor.tx((tx) => update(tx), { merge: false });
              if (!commit) {
                const reason = refusalReason();
                return reason
                  ? { status: 'blocked', reason }
                  : { status: 'skipped' };
              }
              return {
                status:
                  state.maxDepth > 0 &&
                  undoStack.at(-1)?.effects.includes(recorded)
                    ? 'recorded'
                    : 'skipped',
              };
            } finally {
              const index = pendingEffects.indexOf(recorded);
              if (index !== -1) pendingEffects.splice(index, 1);
            }
          }
          if (state.maxDepth === 0) {
            discardRedos();
            notifyHistoryChange();
            return { status: 'skipped' };
          }
          const entryId = nextHistoryEntryId;
          nextHistoryEntryId += 1;
          const entry: HistoryEntry = {
            effects: [recorded],
            ...(typeof recordOpts?.visible === 'function'
              ? { visible: recordOpts.visible as (editor: Editor) => boolean }
              : {}),
            id: entryId,
            origin: 'history:effect',
            ...(firstWrite ? { provisional: true } : {}),
            selectionAfter: null,
            selectionBefore: null,
            steps: [],
            timestamp: Date.now(),
            userId: host.userId,
          };
          undoStack.push(entry);
          mergeBreak = true;
          if (undoStack.length > state.maxDepth) {
            const evicted = undoStack.shift();
            if (evicted) {
              provisionalEntries.delete(evicted);
            }
          }
          if (firstWrite) {
            // Undo can finish while the save is pending. Only redos that
            // predate this write belong to the branch it replaces.
            const previousRedo = redoStack.at(-1);
            provisionalEntries.add(entry);
            const settleProvisional = (
              blocked: boolean,
              reason?: string
            ): void => {
              entry.firstWriteSettled = true;
              provisionalEntries.delete(entry);
              if (blocked) {
                entry.firstWriteBlockedReason = reason ?? 'blocked';
                // Undo can already have moved an inverted copy to redo.
                for (const stack of [undoStack, redoStack]) {
                  const idx = stack.findIndex((item) => item.id === entry.id);
                  if (idx !== -1) stack.splice(idx, 1);
                }
              } else if (previousRedo) {
                redoStack.splice(0, redoStack.indexOf(previousRedo) + 1);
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
            discardRedos();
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
            flushHandlers.add(flushEntry);
          }
          const keys = effectKey === undefined ? [effect] : [effect, effectKey];
          if (typeof registration.replay === 'function') {
            for (const key of keys) {
              replayHandlers.set(key, registration.replay);
              effectHandlers.set(key, registration);
            }
            if (effectKey !== undefined) {
              registeredEffectDefs.set(
                effectKey,
                effect as { readonly invert?: (v: unknown) => unknown }
              );
            }
          }
          return () => {
            if (flushEntry) flushHandlers.delete(flushEntry);
            if (typeof registration.replay !== 'function') return;
            for (const key of keys) {
              if (replayHandlers.get(key) === registration.replay) {
                replayHandlers.delete(key);
              }
              if (effectHandlers.get(key) === registration) {
                effectHandlers.delete(key);
                if (effectKey !== undefined && key === effectKey) {
                  registeredEffectDefs.delete(effectKey);
                }
              }
            }
          };
        },
        revert: (target) => {
          if (
            !isPlainRecord(target) ||
            target.kind !== 'author' ||
            !isString(target.author) ||
            !target.author
          ) {
            return { status: 'empty' };
          }
          return executeDirection(true, {
            filter: { authors: [target.author] },
          });
        },
        restore: (snapshot: unknown): boolean => {
          if (!canMutate()) return false;
          const ok = restoreHistoryIntoState(state, snapshot);
          if (ok) {
            for (const stack of [undoStack, redoStack]) {
              const copies = new Set(
                Object.keys(host.getValue().records?.['ink-copies'] ?? {})
              );
              for (let i = stack.length - 1; i >= 0; i--) {
                const { steps } = stack[i];
                for (const step of steps) {
                  if (
                    step.kind !== 'recordOp' ||
                    step.collection !== 'ink-copies'
                  ) {
                    continue;
                  }
                  if (step.next === undefined) copies.delete(step.id);
                  else copies.add(step.id);
                }
                if (
                  steps.some(
                    (step) =>
                      step.kind === 'recordOp' &&
                      step.collection === 'ink-marks' &&
                      isPlainRecord(step.next) &&
                      isString(step.next.copies) &&
                      step.next.copies.split(' ').some((id) => !copies.has(id))
                  )
                ) {
                  stack.splice(0, i + 1);
                  break;
                }
              }
            }
            replayEpoch += 1;
            clearDeferredState();
            provisionalEntries.clear();
            state.writeGeneration += 1;
            notifyHistoryChange();
          }
          return ok;
        },
        subscribe: historyListeners.subscribe,
        subscribeReplayOutcome: replayOutcomeListeners.subscribe,
        toJSON: (): HistoryJSON => makeHistoryJSON(state),
        undo: (replayOptions?: Readonly<Record<string, unknown>>) => {
          const res = executeDirection(true, replayOptions);
          return res.status === 'applied' || res.status === 'pending';
        },
        undoResult: (
          replayOptions?: Readonly<Record<string, unknown>>
        ): HistoryResult => executeDirection(true, replayOptions),
      };

      const port = linear ? Object.assign(linear.instance.api, api) : api;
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
          const raw = port as any;
          const noop = () => {};
          const admin =
            <A extends unknown[], R>(fn: ((...a: A) => R) | undefined, fb: R) =>
            (...args: A): R =>
              isBlocked() || hasActiveProjection() || !fn
                ? fb
                : runInWriteGate(() => fn.apply(raw, args));
          const allowed = (
            dir: 'redo' | 'undo',
            opts?: Readonly<Record<string, unknown>>
          ) => !isBlocked() && (raw.allowsReplay?.(view, dir, opts) ?? true);
          const blk = <R extends string>(reason: R) =>
            ({ reason, status: 'blocked' }) as const;
          const blocked = blk('read-only');
          const replay = (
            dir: 'redo' | 'undo',
            opts?: Readonly<Record<string, unknown>>
          ) => {
            const access = allowed(dir, opts);
            if (access === 'unavailable') {
              return {
                settled: Promise.resolve(blocked),
                status: 'pending',
              } as const;
            }
            const fn = raw[`${dir}Result`];
            return access && fn ? runInWriteGate(() => fn(opts)) : blocked;
          };
          const dirFn =
            (dir: 'redo' | 'undo', run: boolean) =>
            (opts?: Readonly<Record<string, unknown>>) =>
              allowed(dir, opts) === true &&
              (run
                ? runInWriteGate(() => raw[dir](opts))
                : raw[dir === 'undo' ? 'canUndo' : 'canRedo'](opts));
          const { restore, subscribe, toJSON } = raw;
          return wrapPlainPort(raw, {
            canRedo: dirFn('redo', false),
            canUndo: dirFn('undo', false),
            clear: admin(raw.clear, undefined),
            record: (
              effect: unknown,
              value: unknown,
              opts?: Readonly<Record<string, unknown>>
            ) =>
              isBlocked() || Boolean(getActiveProjectionMode())
                ? blk('readOnly')
                : (runInWriteGate(() => raw.record?.(effect, value, opts)) ??
                  blk('unavailable')),
            recordEffect: admin(raw.recordEffect, undefined),
            redo: dirFn('redo', true),
            redoResult:
              raw.redoResult &&
              ((o?: Readonly<Record<string, unknown>>) => replay('redo', o)),
            register: admin(raw.register, noop),
            ...(restore && { restore: admin(restore, false) }),
            ...(subscribe && {
              subscribe: (l: () => void) =>
                isDead()
                  ? noop
                  : trackCleanup(subscribe(() => !isDead() && l())),
            }),
            ...(toJSON && {
              toJSON: () =>
                hasActiveProjection()
                  ? { redos: [], schema: {}, undos: [], version: 9 }
                  : toJSON(),
            }),
            undo: dirFn('undo', true),
            undoResult:
              raw.undoResult &&
              ((o?: Readonly<Record<string, unknown>>) => replay('undo', o)),
          });
        },
      });
      HISTORY_STATE_BY_PORT.set(port, state);
      if (!linear) host.registerPort(HistoryReplayPort, port);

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
          const deferredRec = deferredReplayCommits.get(commit);
          if (deferredRec) {
            deferredReplayCommits.delete(commit);
            clearPending();
            if (deferredRec.epoch === replayEpoch && !destroyed) {
              armDeferred(deferredRec.direction, deferredRec.epoch);
            }
            return;
          }
          if ('replaced' in commit && commit.replaced === true) {
            clearHistory();
            return;
          }
          const { meta, steps, tags, selectionAfter } = commit;
          const { origin, merge } = meta;
          const docSteps = steps.filter((step) => {
            if (step.kind === 'setSelection') return false;
            if (step.kind !== 'recordOp') return true;
            if (
              step.collection === 'ink-rounds' ||
              (step.collection === 'ink-copies' && step.prev === undefined)
            ) {
              return false;
            }
            const hostEditor = host.getEditor?.() as Editor | undefined;
            const records = (
              hostEditor
                ? EDITOR_INTERNALS.get(hostEditor)?.getSchemaConfig?.()
                : undefined
            )?.records;
            if (!isPlainRecord(records)) return true;
            const collection = records[step.collection];
            return (
              !isPlainRecord(collection) || collection.history !== 'retain'
            );
          });
          const userId = meta.userId ?? host.userId;
          const deferredDir = deferredReactiveStepArrays.get(steps);
          if (deferredDir !== undefined || inReplay) {
            if (deferredDir !== undefined) {
              deferredReactiveStepArrays.delete(steps);
            }
            clearPending();
            rebaseBothStacks(docSteps);
            if (deferredDir !== undefined) {
              if (!destroyed) armDeferred(deferredDir, replayEpoch);
            } else if (docSteps.length) pendingReactiveSteps?.push(...docSteps);
            return;
          }
          const isTrustedRemote =
            origin === 'sync:remote' && isTrustedRemoteActive(host);
          const rawMeta = meta as Record<string, unknown>;
          // A lock command inside an existing update inherits its history
          // metadata. Keep standalone lock changes out of the undo stack.
          const lockOnly =
            pendingEffects.length === 0 &&
            docSteps.length > 0 &&
            docSteps.every(
              (step) =>
                step.kind === 'setProps' &&
                Object.hasOwn(step.next, 'locked') &&
                Object.keys(step.next).length === 1 &&
                Object.keys(step.prev).every((key) => key === 'locked')
            ) &&
            host.getPort(LockPolicyPort) !== undefined;
          const skipHistory =
            lockOnly ||
            meta.save === false ||
            rawMeta.skipHistory === true ||
            tags.includes('history-skip') ||
            rawMeta.history === 'skip' ||
            rawMeta.history === false ||
            isTrustedRemote;
          if (skipHistory || !docSteps.length) {
            clearPending();
            if (skipHistory) rebaseBothStacks(docSteps);
            return;
          }
          if (state.maxDepth === 0) {
            undoStack.length = 0;
            clearPending();
            discardRedos();
            notifyHistoryChange();
            return;
          }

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
            const entryId = nextHistoryEntryId;
            nextHistoryEntryId += 1;
            pushBoundedEntry(
              undoStack,
              {
                effects,
                id: entryId,
                origin,
                replayGuard: host
                  .getPort(AuthoredPolicyPort)
                  ?.captureReplayGuard?.(commit),
                selectionAfter,
                selectionBefore: commit.selectionBefore,
                steps: invertSteps(docSteps),
                timestamp: now,
                userId,
              },
              state.maxDepth
            );
            if (state.pendingDirection === null) {
              mergeBreak = isolate;
            }
          }
          discardRedos();
          notifyHistoryChange();
        },
        onDestroy: () => {
          destroyed = true;
          replayEpoch += 1;
          clearDeferredState();
          historyListeners.clear();
          replayOutcomeListeners.clear();
          HISTORY_STATE_BY_PORT.delete(port);
          effectHandlers.clear();
          replayHandlers.clear();
          flushHandlers.clear();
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
  if (!isObj(editor)) return undefined;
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

function upgradeEntry(entry: LinearEntry, undo: boolean): HistoryEntry {
  const { view, effects, steps, selectionAfter, selectionBefore } = entry;
  const id = nextHistoryEntryId;
  nextHistoryEntryId += 1;
  return {
    ...view,
    id,
    selectionBefore,
    selectionAfter,
    steps: undo ? invertSteps(steps) : steps,
    effects: effects.map((e) => ({ ...e, trusted: true })),
  };
}

export function registerCollabHistory(host: SessionHost) {
  if (host.getPort(HistoryRuntimePort)) return;
  host.registerPort(HistoryRuntimePort, { create: createHistoryCapability });
  const api = host.getPort(HistoryReplayPort);
  const old = api && linearRecorders.get(api);
  if (!old) return;
  const next = historyCapability(old.options, old).createSessionState(old.host);
  Object.assign(old.instance, next);
  linearRecorders.delete(old.instance.api);
}

/** Rebase local history across concurrent edits and replay persisted effects. */
export const CollabHistoryPlugin =
  /*#__PURE__*/
  definePlugin<HistoryOptions>({
    build: ({ options }) => {
      const historyPatch: HistoryOptions = {
        ...(options.initialState !== undefined
          ? { initialState: options.initialState }
          : {}),
        ...(options.maxDepth !== undefined
          ? { maxDepth: options.maxDepth }
          : {}),
        ...(options.mergeWindowMs !== undefined
          ? { mergeWindowMs: options.mergeWindowMs }
          : {}),
      };
      return [
        ...(Object.keys(historyPatch).length
          ? [PlateHistoryPlugin.configure(historyPatch)]
          : []),
        provide(capabilityFacet, {
          createSessionState: (host: SessionHost) => {
            registerCollabHistory(host);
            return { state: null };
          },
          hookMask: 0,
          id: HistoryRuntimePort.id,
        }),
      ];
    },
    key: 'collabHistory',
    options: { maxDepth: undefined, mergeWindowMs: undefined },
    requires: [PlateHistoryPlugin],
  });

/** Runtime history interface extending the replay port with stack inspection and listeners. */
export type History = HistoryReplayPortApi & {
  readonly redos?: readonly HistoryEntry[];
  readonly subscribeReplayOutcome?: (
    listener: (event: HistoryReplayOutcomeEvent) => void
  ) => () => void;
  readonly undos?: readonly HistoryEntry[];
};

const entryMeta = ({
  origin,
  timestamp,
  userId,
}: Pick<HistoryEntry, 'origin' | 'timestamp' | 'userId'>) => ({
  ...(origin !== undefined ? { origin } : {}),
  timestamp,
  ...(userId !== undefined ? { userId } : {}),
});

function snapshotSteps(entry: {
  readonly rebased?: boolean;
  readonly selectionAfter?: Selection | null;
  readonly selectionBefore?: Selection | null;
  readonly steps: Step[];
}) {
  return {
    ...(entry.rebased !== undefined ? { rebased: entry.rebased } : {}),
    selectionAfter: cloneValue(entry.selectionAfter ?? null),
    selectionBefore: cloneValue(entry.selectionBefore ?? null),
    steps: cloneValue(entry.steps),
  };
}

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
      const serializedType = isString(eff.type)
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
    ...snapshotSteps(entry),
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
    !isHistoryRecord(raw) ||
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
    !isHistoryRecord(raw) ||
    !isDenseArrayOf(raw.steps, isValidStep) ||
    (raw.timestamp !== undefined &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))) ||
    !isValidSelectionValue(raw.selectionBefore) ||
    !isValidSelectionValue(raw.selectionAfter) ||
    (raw.origin !== undefined && !isString(raw.origin)) ||
    (raw.userId !== undefined && !isString(raw.userId)) ||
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
    ...snapshotSteps({
      rebased: raw.rebased,
      selectionAfter: raw.selectionAfter,
      selectionBefore: raw.selectionBefore,
      steps: raw.steps as Step[],
    }),
    timestamp: raw.timestamp ?? 0,
    ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
  };
}

const historyErrors = {
  payload: 'requires a history JSON object',
  version: 'requires version 9',
  schema: 'requires a plain schema object',
  stacks: 'requires "undos" and "redos" arrays',
  revision: 'requires a non-negative integer revision',
  entry: 'encountered malformed history entry',
};

// Live restores also accept unversioned snapshots and retain only the bounded tail.
function parseHistoryPayload(
  raw: unknown,
  limit?: number
):
  | keyof typeof historyErrors
  | {
      redos: HistoryEntry[];
      revision: number;
      schema: Record<string, unknown>;
      undos: HistoryEntry[];
    } {
  if (!isHistoryRecord(raw)) return 'payload';
  if (raw.version !== 9 && (limit === undefined || raw.version !== undefined)) {
    return 'version';
  }
  if (
    raw.schema !== undefined &&
    (!isPlainRecord(raw.schema) || !isSafeStructuredValue(raw.schema))
  ) {
    return 'schema';
  }
  if (!Array.isArray(raw.undos) || !Array.isArray(raw.redos)) return 'stacks';
  if (raw.revision !== undefined && !isNonNegativeSafeInt(raw.revision)) {
    return 'revision';
  }
  const stack = (items: readonly unknown[]) =>
    normalizeDense(
      limit === undefined ? items : limit <= 0 ? [] : items.slice(-limit),
      normalizeHistoryEntry
    );
  const undos = stack(raw.undos);
  const redos = stack(raw.redos);
  if (!undos || !redos) return 'entry';
  return {
    redos,
    revision: raw.revision ?? 0,
    schema: cloneValue(raw.schema ?? {}),
    undos,
  };
}

function restoreHistoryIntoState(st: HistoryState, snapshot: unknown): boolean {
  const parsed = parseHistoryPayload(snapshot, Math.max(0, st.maxDepth));
  if (isString(parsed)) return false;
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
      const parsed = parseHistoryPayload(json);
      if (isString(parsed)) {
        throw new TypeError(`History.fromJSON ${historyErrors[parsed]}`);
      }
      return parsed;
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

/** Install history with effect handlers, snapshot restore and rebasing. */
export function history(options?: HistoryOptions) {
  return options ? CollabHistoryPlugin.configure(options) : CollabHistoryPlugin;
}
