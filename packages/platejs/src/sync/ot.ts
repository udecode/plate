import {
  invertStep,
  invertSteps,
  pathEquals,
  pathIsAncestor,
  sameValue,
  type Step,
  transformTextSplice,
} from '../core';
import {
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  invertMarkModifications,
  type MarkModification,
  markModificationsToPatch,
  setValuedMarkElementKey,
  transformMarkModifications,
} from './ot-marks';
import {
  lastIdx,
  moveTargetInS,
  parentOf,
  transformChildrenSplice,
  transformMoveAgainstJoin,
  transformMoveAgainstSplit,
  transformMoveOverMove,
  transformSingleStepOverRemote,
  transformSpliceChildrenAgainstJoin,
  transformSpliceChildrenAgainstMove,
  transformSpliceChildrenAgainstSplit,
  transformSplitOverSplit,
} from './ot-structural';
import type { WireEnvelopeV4 } from './wire';

/** Deterministic symmetric correction callback shared by server and client OT. */
export type SymmetricCorrectionFn = (
  steps: readonly Step[],
  envelope: WireEnvelopeV4
) => readonly Step[];

export {
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  invertMarkModifications,
  type MarkModification,
  markModificationsToPatch,
  transformChildrenSplice,
  transformMarkModifications,
};

const isPrimitivePropValue = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  typeof v === 'number' ||
  typeof v === 'string' ||
  typeof v === 'boolean';

const isPrimitiveArray = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every(isPrimitivePropValue);

const primitiveArraysEqual = (
  a: readonly unknown[],
  b: readonly unknown[]
): boolean =>
  a.length === b.length && a.every((item, i) => Object.is(item, b[i]));

/** Peritext mark boundary behavior: expanding styles inherit on trailing inserts, bounded marks stay outside. */
export type PeritextMarkBoundary = 'bounded' | 'expanding';

const BOUNDED_MARK_KEYS = new Set([
  'a',
  'authored',
  'citation',
  'comment',
  'footnote',
  'kbd',
  'link',
  'suggestion',
]);

/** Classifies a mark key under Peritext semantics (expanding -> before(end+1), bounded -> after(end)). */
export function classifyPeritextMarkBoundary(
  key: string,
  affinityMode?: string
): PeritextMarkBoundary {
  if (affinityMode === 'hard' || affinityMode === 'outward') return 'bounded';
  if (affinityMode === 'directional') return 'expanding';
  if (
    BOUNDED_MARK_KEYS.has(key) ||
    key.startsWith('comment_') ||
    key.startsWith('suggestion_')
  ) {
    return 'bounded';
  }
  return 'expanding';
}

/** Returns Peritext end-edge attachment side: 'before' for expanding styles, 'after' for bounded marks. */
export function peritextEndAttachment(
  key: string,
  affinityMode?: string
): 'after' | 'before' {
  return classifyPeritextMarkBoundary(key, affinityMode) === 'bounded'
    ? 'after'
    : 'before';
}

function isAuthoredMarkEntry(
  value: unknown
): value is Readonly<Record<string, unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).kind === 'string'
  );
}

function getAuthoredMarkId(
  entry: Readonly<Record<string, unknown>>
): string | null {
  if (typeof entry.change === 'string' && entry.change.length > 0) {
    return entry.change;
  }
  if (typeof entry.id === 'string' && entry.id.length > 0) {
    return entry.id;
  }
  return null;
}

interface AuthoredMarkWithId {
  readonly id: string;
  readonly mark: Readonly<Record<string, unknown>>;
}

function toAuthoredMarkEntries(
  value: unknown
): readonly AuthoredMarkWithId[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const out: AuthoredMarkWithId[] = [];
  for (const item of value) {
    if (!isAuthoredMarkEntry(item)) return null;
    const id = getAuthoredMarkId(item);
    if (id === null) return null;
    out.push({ id, mark: item });
  }
  return out;
}

function authoredListsEqual(
  a: ReadonlyArray<Readonly<Record<string, unknown>>>,
  b: ReadonlyArray<Readonly<Record<string, unknown>>>
): boolean {
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeAuthoredMarkLists(
  aBaseRaw: unknown,
  aValRaw: unknown,
  bBaseRaw: unknown,
  bValRaw: unknown,
  aWinsTie: boolean
): {
  readonly addedByA: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly addedByB: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly merged: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined;
  readonly removedByA: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly removedByB: ReadonlyArray<Readonly<Record<string, unknown>>>;
} | null {
  const aBase = toAuthoredMarkEntries(aBaseRaw);
  const aVal = toAuthoredMarkEntries(aValRaw);
  const bBase = toAuthoredMarkEntries(bBaseRaw);
  const bVal = toAuthoredMarkEntries(bValRaw);
  if (!aBase || !aVal || !bBase || !bVal) return null;

  const aBaseIds = new Set(aBase.map((e) => e.id));
  const bBaseIds = new Set(bBase.map((e) => e.id));
  const aValById = new Map(aVal.map((e) => [e.id, e.mark]));
  const bValById = new Map(bVal.map((e) => [e.id, e.mark]));

  const removedByAEntries = aBase.filter((e) => !aValById.has(e.id));
  const removedByBEntries = bBase.filter((e) => !bValById.has(e.id));
  const removedIds = new Set<string>([
    ...removedByAEntries.map((e) => e.id),
    ...removedByBEntries.map((e) => e.id),
  ]);

  const addedByAEntries = aVal.filter((e) => !aBaseIds.has(e.id));
  const addedByBEntries = bVal.filter((e) => !bBaseIds.has(e.id));

  const mergedList: Array<Readonly<Record<string, unknown>>> = [];
  const seen = new Set<string>();
  const pushEntry = (id: string, mark: Readonly<Record<string, unknown>>) => {
    if (seen.has(id)) return;
    seen.add(id);
    mergedList.push(mark);
  };

  const firstBase = aWinsTie ? aBase : bBase;
  const secondBase = aWinsTie ? bBase : aBase;
  for (const baseEntries of [firstBase, secondBase]) {
    for (const e of baseEntries) {
      if (removedIds.has(e.id)) continue;
      const inA = aValById.get(e.id);
      const inB = bValById.get(e.id);
      pushEntry(
        e.id,
        aWinsTie ? (inA ?? inB ?? e.mark) : (inB ?? inA ?? e.mark)
      );
    }
  }
  const firstAdded = aWinsTie ? addedByAEntries : addedByBEntries;
  const secondAdded = aWinsTie ? addedByBEntries : addedByAEntries;
  for (const e of firstAdded) {
    if (!removedIds.has(e.id)) pushEntry(e.id, e.mark);
  }
  for (const e of secondAdded) {
    if (!removedIds.has(e.id)) pushEntry(e.id, e.mark);
  }

  return {
    addedByA: addedByAEntries.map((e) => e.mark),
    addedByB: addedByBEntries.map((e) => e.mark),
    merged: mergedList.length > 0 ? mergedList : undefined,
    removedByA: removedByAEntries.map((e) => e.mark),
    removedByB: removedByBEntries.map((e) => e.mark),
  };
}

function mergePropMaps(
  aPrev: Readonly<Record<string, unknown>>,
  aNext: Readonly<Record<string, unknown>>,
  bPrev: Readonly<Record<string, unknown>>,
  bNext: Readonly<Record<string, unknown>>,
  aWinsTie: boolean,
  pendingProperties: boolean
): {
  readonly aHasChanges: boolean;
  readonly aNextOut: Record<string, unknown>;
  readonly aPrevOut: Record<string, unknown>;
  readonly bHasChanges: boolean;
  readonly bNextOut: Record<string, unknown>;
  readonly bPrevOut: Record<string, unknown>;
} {
  const aNextOut: Record<string, unknown> = {};
  const aPrevOut: Record<string, unknown> = {};
  const bNextOut: Record<string, unknown> = {};
  const bPrevOut: Record<string, unknown> = {};
  let aHasChanges = false;
  let bHasChanges = false;
  const keys = new Set([
    ...Object.keys(aPrev),
    ...Object.keys(aNext),
    ...Object.keys(bPrev),
    ...Object.keys(bNext),
  ]);

  const authoredMerge =
    keys.has('authored') &&
    (Object.hasOwn(aNext, 'authored') || Object.hasOwn(aPrev, 'authored')) &&
    (Object.hasOwn(bNext, 'authored') || Object.hasOwn(bPrev, 'authored'))
      ? mergeAuthoredMarkLists(
          aPrev.authored,
          aNext.authored,
          bPrev.authored,
          bNext.authored,
          aWinsTie
        )
      : null;

  for (const k of keys) {
    const inA = Object.hasOwn(aNext, k) || Object.hasOwn(aPrev, k);
    const inB = Object.hasOwn(bNext, k) || Object.hasOwn(bPrev, k);
    const aVal = Object.hasOwn(aNext, k) ? aNext[k] : undefined;
    const bVal = Object.hasOwn(bNext, k) ? bNext[k] : undefined;
    if (inA && inB) {
      if (k === 'authored' && authoredMerge !== null) {
        const mergedVal = authoredMerge.merged;
        const aList = toAuthoredMarkEntries(aVal)?.map((e) => e.mark) ?? [];
        const bList = toAuthoredMarkEntries(bVal)?.map((e) => e.mark) ?? [];
        const mergedList = mergedVal ?? [];
        const bMatchesMerged =
          mergedVal === undefined
            ? bVal === undefined
            : authoredListsEqual(mergedList, bList);
        const aMatchesMerged =
          mergedVal === undefined
            ? aVal === undefined
            : authoredListsEqual(mergedList, aList);
        if (!bMatchesMerged) {
          aPrevOut[k] = bVal;
          aNextOut[k] = mergedVal;
          aHasChanges = true;
        }
        if (!aMatchesMerged) {
          bPrevOut[k] = aVal;
          bNextOut[k] = mergedVal;
          bHasChanges = true;
        }
        continue;
      }
      if (Object.is(aVal, bVal)) continue;
      if (authoredMerge !== null && k !== 'authored') {
        const isFormatForK = (m: Readonly<Record<string, unknown>>) =>
          (m.kind === 'format' || m.kind === 'update') && m.key === k;
        const aAddedForK = authoredMerge.addedByA.filter(isFormatForK);
        const bAddedForK = authoredMerge.addedByB.filter(isFormatForK);
        const aRemovedForK = authoredMerge.removedByA.filter(isFormatForK);
        const bRemovedForK = authoredMerge.removedByB.filter(isFormatForK);
        const winningMark =
          aAddedForK.length > 0 &&
          bAddedForK.length === 0 &&
          bRemovedForK.length > 0
            ? aAddedForK.at(-1)
            : bAddedForK.length > 0 &&
                aAddedForK.length === 0 &&
                aRemovedForK.length > 0
              ? bAddedForK.at(-1)
              : undefined;
        if (
          winningMark &&
          typeof winningMark.write === 'object' &&
          winningMark.write !== null
        ) {
          const writeRec = winningMark.write as Readonly<
            Record<string, unknown>
          >;
          const mergedVal =
            writeRec.kind === 'unset' ? undefined : writeRec.value;
          if (!Object.is(mergedVal, bVal)) {
            aPrevOut[k] = bVal;
            aNextOut[k] = mergedVal;
            aHasChanges = true;
          }
          if (!Object.is(mergedVal, aVal)) {
            bPrevOut[k] = aVal;
            bNextOut[k] = mergedVal;
            bHasChanges = true;
          }
          continue;
        }
      }
      const laterWrite =
        pendingProperties && k === 'value' && !keys.has('authored');
      if (
        !laterWrite &&
        isPrimitiveArray(aVal) &&
        isPrimitiveArray(bVal) &&
        aVal.length === bVal.length
      ) {
        if (primitiveArraysEqual(aVal, bVal)) continue;
        const aBase = Object.hasOwn(aPrev, k) ? aPrev[k] : undefined;
        const bBase = Object.hasOwn(bPrev, k) ? bPrev[k] : undefined;
        if (
          isPrimitiveArray(aBase) &&
          isPrimitiveArray(bBase) &&
          aBase.length === aVal.length &&
          primitiveArraysEqual(aBase, bBase)
        ) {
          const merged: unknown[] = new Array(aVal.length);
          for (let i = 0; i < aVal.length; i += 1) {
            const aChg = !Object.is(aVal[i], aBase[i]);
            const bChg = !Object.is(bVal[i], aBase[i]);
            if (aChg && !bChg) {
              merged[i] = aVal[i];
            } else if (!aChg && bChg) {
              merged[i] = bVal[i];
            } else if (aChg && bChg) {
              merged[i] = Object.is(aVal[i], bVal[i])
                ? aVal[i]
                : aWinsTie
                  ? aVal[i]
                  : bVal[i];
            } else {
              merged[i] = aBase[i];
            }
          }
          if (!primitiveArraysEqual(merged, bVal)) {
            aPrevOut[k] = bVal.slice();
            aNextOut[k] = merged.slice();
            aHasChanges = true;
          }
          if (!primitiveArraysEqual(merged, aVal)) {
            bPrevOut[k] = aVal.slice();
            bNextOut[k] = merged.slice();
            bHasChanges = true;
          }
          continue;
        }
      }
      if (aWinsTie || laterWrite) {
        aPrevOut[k] = bVal;
        aNextOut[k] = aVal;
        aHasChanges = true;
      } else {
        bPrevOut[k] = aVal;
        bNextOut[k] = bVal;
        bHasChanges = true;
      }
    } else if (inA) {
      aPrevOut[k] = aPrev[k];
      aNextOut[k] = aVal;
      aHasChanges = true;
    } else if (inB) {
      bPrevOut[k] = bPrev[k];
      bNextOut[k] = bVal;
      bHasChanges = true;
    }
  }
  return { aHasChanges, aNextOut, aPrevOut, bHasChanges, bNextOut, bPrevOut };
}

function applyPropPatchToPrevProps(
  base: Readonly<Record<string, unknown>> | undefined,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const k of Object.keys(prev)) {
    if (!Object.hasOwn(next, k) || next[k] === undefined) {
      delete out[k];
    }
  }
  for (const k of Object.keys(next)) {
    if (next[k] === undefined) delete out[k];
    else out[k] = next[k];
  }
  return out;
}

function transformJoinOverJoin(
  a: Extract<Step, { kind: 'joinNodes' }>,
  b: Extract<Step, { kind: 'joinNodes' }>,
  aWinsTie: boolean
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  if (a.root !== b.root) return { aPrime: [a], bPrime: [b] };
  if (pathEquals(a.path, b.path)) return { aPrime: [], bPrime: [] };

  const aParent = parentOf(a.path);
  const aIdx = lastIdx(a.path);
  const aPrev = [...aParent, aIdx - 1];
  const bParent = parentOf(b.path);
  const bIdx = lastIdx(b.path);
  const bPrev = [...bParent, bIdx - 1];

  // Adjacent sibling joins: [k] into [k-1] and [k+1] into [k]
  if (pathEquals(aParent, bParent)) {
    if (bIdx === aIdx + 1) {
      return {
        aPrime: [a],
        bPrime: [{ ...b, path: a.path, position: b.position + a.position }],
      };
    }
    if (aIdx === bIdx + 1) {
      return {
        aPrime: [{ ...a, path: b.path, position: a.position + b.position }],
        bPrime: [b],
      };
    }
  }

  // Child join inside another join's prevPath or right path
  if (pathIsAncestor(bPrev, a.path)) {
    const isDirect = a.path.length === bPrev.length + 1;
    return {
      aPrime: [a],
      bPrime: [isDirect ? { ...b, position: Math.max(0, b.position - 1) } : b],
    };
  }
  if (pathIsAncestor(aPrev, b.path)) {
    const isDirect = b.path.length === aPrev.length + 1;
    return {
      aPrime: [isDirect ? { ...a, position: Math.max(0, a.position - 1) } : a],
      bPrime: [b],
    };
  }
  if (pathIsAncestor(b.path, a.path) || pathIsAncestor(a.path, b.path)) {
    return {
      aPrime: transformSingleStepOverRemote(a, b),
      bPrime: transformSingleStepOverRemote(b, a),
    };
  }

  // Fallback for any overlapping structural edge
  if (pathEquals(a.path, bPrev) || pathEquals(b.path, aPrev)) {
    return aWinsTie
      ? { aPrime: [invertStep(b), a], bPrime: [] }
      : { aPrime: [], bPrime: [invertStep(a), b] };
  }

  return {
    aPrime: transformSingleStepOverRemote(a, b),
    bPrime: transformSingleStepOverRemote(b, a),
  };
}

function transformJoinOverSplit(
  join: Extract<Step, { kind: 'joinNodes' }>,
  split: Extract<Step, { kind: 'splitNode' }>,
  joinWinsTie: boolean
): { readonly joinPrime: Step[]; readonly splitPrime: Step[] } {
  if (join.root !== split.root) {
    return { joinPrime: [join], splitPrime: [split] };
  }
  const joinParent = parentOf(join.path);
  const joinIdx = lastIdx(join.path);
  const prevPath = [...joinParent, joinIdx - 1];

  // Same node or splitting the surviving left sibling -> invert/tiebreak cleanly
  if (pathEquals(split.path, join.path) || pathEquals(split.path, prevPath)) {
    return joinWinsTie
      ? { joinPrime: [invertStep(split), join], splitPrime: [] }
      : { joinPrime: [], splitPrime: [invertStep(join), split] };
  }

  // Split inside join's left sibling (prevPath)
  if (pathIsAncestor(prevPath, split.path)) {
    const isDirect = split.path.length === prevPath.length + 1;
    return {
      joinPrime: [isDirect ? { ...join, position: join.position + 1 } : join],
      splitPrime: [split],
    };
  }
  // Split inside join's right sibling (join.path)
  if (pathIsAncestor(join.path, split.path)) {
    return {
      joinPrime: [join],
      splitPrime: transformSingleStepOverRemote(split, join),
    };
  }
  // Join inside split.path
  if (pathIsAncestor(split.path, join.path)) {
    const isDirect = join.path.length === split.path.length + 1;
    const childIdx = join.path[split.path.length];
    if (isDirect) {
      // Join straddles split boundary (prev = split.position - 1, right = split.position)
      if (childIdx === split.position) {
        return joinWinsTie
          ? { joinPrime: [invertStep(split), join], splitPrime: [] }
          : { joinPrime: [], splitPrime: [invertStep(join), split] };
      }
      if (childIdx < split.position) {
        return {
          joinPrime: [join],
          splitPrime: [{ ...split, position: Math.max(0, split.position - 1) }],
        };
      }
      const splitRight = [...parentOf(split.path), lastIdx(split.path) + 1];
      return {
        joinPrime: [
          { ...join, path: [...splitRight, childIdx - split.position] },
        ],
        splitPrime: [split],
      };
    }
    return {
      joinPrime: transformSingleStepOverRemote(join, split),
      splitPrime: [split],
    };
  }

  return {
    joinPrime: transformSingleStepOverRemote(join, split),
    splitPrime: transformSingleStepOverRemote(split, join),
  };
}

// A pending write lands after the committed remote write. Structural ties
// still use remote-first ordering, as do concurrent authored decisions.
type TieBreak = boolean | 'pending';

function transformStepPair(
  a: Step,
  b: Step,
  tie: TieBreak
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  const aWinsTie = tie === true;
  // 1. spliceText vs spliceText
  if (
    a.kind === 'spliceText' &&
    b.kind === 'spliceText' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const aOp = {
      insert: a.insert,
      offset: a.offset,
      remove: a.removed.length,
    };
    const bOp = {
      insert: b.insert,
      offset: b.offset,
      remove: b.removed.length,
    };
    const aRes = transformTextSplice(aOp, bOp, aWinsTie);
    const bRes = transformTextSplice(bOp, aOp, !aWinsTie);
    return {
      aPrime: aRes.map((t) => {
        const start = t.removedOffset ?? 0;
        return {
          insert: t.insert,
          kind: 'spliceText' as const,
          offset: t.offset,
          path: a.path,
          removed: a.removed.slice(start, start + t.remove),
          ...(a.root !== undefined ? { root: a.root } : {}),
        };
      }),
      bPrime: bRes.map((t) => {
        const start = t.removedOffset ?? 0;
        return {
          insert: t.insert,
          kind: 'spliceText' as const,
          offset: t.offset,
          path: b.path,
          removed: b.removed.slice(start, start + t.remove),
          ...(b.root !== undefined ? { root: b.root } : {}),
        };
      }),
    };
  }

  // 2. spliceChildren vs spliceChildren
  if (
    a.kind === 'spliceChildren' &&
    b.kind === 'spliceChildren' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    // Concurrent undo can restore the same owner of an exclusive root twice.
    if (
      !a.removed.length &&
      !b.removed.length &&
      a.index === b.index &&
      a.insert.length &&
      a.insert.every((node) => node.id && node.childRoots) &&
      sameValue(a.insert, b.insert)
    ) {
      return { aPrime: [], bPrime: [] };
    }
    return {
      aPrime: transformChildrenSplice(a, b, aWinsTie),
      bPrime: transformChildrenSplice(b, a, !aWinsTie),
    };
  }

  // 3. spliceChildren vs moveNode
  if (a.kind === 'spliceChildren' && b.kind === 'moveNode') {
    const { movePrime, splicePrime } = transformSpliceChildrenAgainstMove(
      a,
      b,
      aWinsTie
    );
    return { aPrime: splicePrime, bPrime: movePrime };
  }
  if (a.kind === 'moveNode' && b.kind === 'spliceChildren') {
    const { movePrime, splicePrime } = transformSpliceChildrenAgainstMove(
      b,
      a,
      !aWinsTie
    );
    return { aPrime: movePrime, bPrime: splicePrime };
  }

  // 4. spliceChildren vs splitNode
  if (a.kind === 'spliceChildren' && b.kind === 'splitNode') {
    const { splicePrime, splitPrime } = transformSpliceChildrenAgainstSplit(
      a,
      b,
      aWinsTie
    );
    return { aPrime: splicePrime, bPrime: splitPrime };
  }
  if (a.kind === 'splitNode' && b.kind === 'spliceChildren') {
    const { splicePrime, splitPrime } = transformSpliceChildrenAgainstSplit(
      b,
      a,
      !aWinsTie
    );
    return { aPrime: splitPrime, bPrime: splicePrime };
  }

  // 5. spliceChildren vs joinNodes
  if (a.kind === 'spliceChildren' && b.kind === 'joinNodes') {
    const { joinPrime, splicePrime } = transformSpliceChildrenAgainstJoin(
      a,
      b,
      aWinsTie
    );
    return { aPrime: splicePrime, bPrime: joinPrime };
  }
  if (a.kind === 'joinNodes' && b.kind === 'spliceChildren') {
    const { joinPrime, splicePrime } = transformSpliceChildrenAgainstJoin(
      b,
      a,
      !aWinsTie
    );
    return { aPrime: joinPrime, bPrime: splicePrime };
  }

  // 6. moveNode vs splitNode
  if (a.kind === 'moveNode' && b.kind === 'splitNode') {
    const { movePrime, splitPrime } = transformMoveAgainstSplit(a, b, aWinsTie);
    return { aPrime: movePrime, bPrime: splitPrime };
  }
  if (a.kind === 'splitNode' && b.kind === 'moveNode') {
    const { movePrime, splitPrime } = transformMoveAgainstSplit(
      b,
      a,
      !aWinsTie
    );
    return { aPrime: splitPrime, bPrime: movePrime };
  }

  // 7. moveNode vs joinNodes
  if (a.kind === 'moveNode' && b.kind === 'joinNodes') {
    const { joinPrime, movePrime } = transformMoveAgainstJoin(a, b, aWinsTie);
    return { aPrime: movePrime, bPrime: joinPrime };
  }
  if (a.kind === 'joinNodes' && b.kind === 'moveNode') {
    const { joinPrime, movePrime } = transformMoveAgainstJoin(b, a, !aWinsTie);
    return { aPrime: joinPrime, bPrime: movePrime };
  }

  // 8. splitNode vs splitNode
  if (a.kind === 'splitNode' && b.kind === 'splitNode') {
    return transformSplitOverSplit(a, b, aWinsTie);
  }

  // 9. joinNodes vs joinNodes
  if (a.kind === 'joinNodes' && b.kind === 'joinNodes') {
    return transformJoinOverJoin(a, b, aWinsTie);
  }

  // 10. joinNodes vs splitNode
  if (a.kind === 'joinNodes' && b.kind === 'splitNode') {
    const { joinPrime, splitPrime } = transformJoinOverSplit(a, b, aWinsTie);
    return { aPrime: joinPrime, bPrime: splitPrime };
  }
  if (a.kind === 'splitNode' && b.kind === 'joinNodes') {
    const { joinPrime, splitPrime } = transformJoinOverSplit(b, a, !aWinsTie);
    return { aPrime: splitPrime, bPrime: joinPrime };
  }

  // 11. moveNode vs moveNode
  if (a.kind === 'moveNode' && b.kind === 'moveNode') {
    if (a.fromRoot === b.fromRoot && pathEquals(a.from, b.from)) {
      if (a.toRoot === b.toRoot && pathEquals(a.to, b.to)) {
        return { aPrime: [], bPrime: [] };
      }
      return aWinsTie
        ? {
            aPrime: [
              {
                from: b.to,
                ...(b.toRoot !== undefined ? { fromRoot: b.toRoot } : {}),
                kind: 'moveNode',
                to: a.to,
                ...(a.toRoot !== undefined ? { toRoot: a.toRoot } : {}),
              },
            ],
            bPrime: [],
          }
        : {
            aPrime: [],
            bPrime: [
              {
                from: a.to,
                ...(a.toRoot !== undefined ? { fromRoot: a.toRoot } : {}),
                kind: 'moveNode',
                to: b.to,
                ...(b.toRoot !== undefined ? { toRoot: b.toRoot } : {}),
              },
            ],
          };
    }
    const aInS = moveTargetInS(a);
    const bInS = moveTargetInS(b);
    const aIntoB =
      a.toRoot === b.fromRoot &&
      (pathEquals(aInS.parent, b.from) || pathIsAncestor(b.from, aInS.parent));
    const bIntoA =
      b.toRoot === a.fromRoot &&
      (pathEquals(bInS.parent, a.from) || pathIsAncestor(a.from, bInS.parent));
    if (aIntoB && bIntoA) {
      return aWinsTie
        ? { aPrime: [invertStep(b), a], bPrime: [] }
        : { aPrime: [], bPrime: [invertStep(a), b] };
    }
    return {
      aPrime: transformMoveOverMove(a, b, aWinsTie),
      bPrime: transformMoveOverMove(b, a, !aWinsTie),
    };
  }

  // 12. rootOp vs cross-root moveNode
  if (a.kind === 'rootOp' && b.kind === 'moveNode') {
    if (b.fromRoot === a.root && b.toRoot !== a.root) {
      return { aPrime: [invertStep(b), a], bPrime: [] };
    }
    if (b.toRoot === a.root && b.fromRoot !== a.root) {
      return { aPrime: [invertStep(b), a], bPrime: [] };
    }
  }
  if (
    a.kind === 'moveNode' &&
    b.kind === 'rootOp' &&
    ((a.fromRoot === b.root && a.toRoot !== b.root) ||
      (a.toRoot === b.root && a.fromRoot !== b.root))
  ) {
    return { aPrime: [], bPrime: [invertStep(a), b] };
  }

  // 13. setLeafMarks / setProps vs joinNodes on absorbed right sibling
  if (
    (a.kind === 'setLeafMarks' || a.kind === 'setProps') &&
    b.kind === 'joinNodes' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    return {
      aPrime: [],
      bPrime: [
        {
          ...b,
          prevProps: applyPropPatchToPrevProps(b.prevProps, a.prev, a.next),
        },
      ],
    };
  }
  if (
    a.kind === 'joinNodes' &&
    (b.kind === 'setLeafMarks' || b.kind === 'setProps') &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    return {
      aPrime: [
        {
          ...a,
          prevProps: applyPropPatchToPrevProps(a.prevProps, b.prev, b.next),
        },
      ],
      bPrime: [],
    };
  }

  // 14. setProps / setLeafMarks / setMeta same-target merges
  if (
    a.kind === b.kind &&
    (a.kind === 'setMeta' ||
      ((a.kind === 'setProps' || a.kind === 'setLeafMarks') &&
        b.kind === a.kind &&
        a.root === b.root &&
        pathEquals(a.path, b.path)))
  ) {
    const bProp = b as Extract<
      Step,
      { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }
    >;
    // Disjoint { rem, add } mark Modification algebra for scalar and set-valued leaf marks (WG-10).
    if (a.kind === 'setLeafMarks') {
      const aMods = diffMarkRecords(a.prev, a.next);
      const bMods = diffMarkRecords(bProp.prev, bProp.next);
      const aTransformed = transformMarkModifications(aMods, bMods, !aWinsTie);
      const bTransformed = transformMarkModifications(bMods, aMods, aWinsTie);
      const aBase: Record<string, unknown> = { ...a.prev };
      for (const k of Object.keys(bProp.next)) aBase[k] = bProp.next[k];
      for (const k of Object.keys(bProp.prev)) {
        if (!Object.hasOwn(bProp.next, k)) aBase[k] = undefined;
      }
      const bBase: Record<string, unknown> = { ...bProp.prev };
      for (const k of Object.keys(a.next)) bBase[k] = a.next[k];
      for (const k of Object.keys(a.prev)) {
        if (!Object.hasOwn(a.next, k)) bBase[k] = undefined;
      }
      const baseOrderByKey = new Map<string, Map<string, number>>();
      const authoredBaseA = Array.isArray(a.prev.authored)
        ? a.prev.authored
        : [];
      const authoredBaseB = Array.isArray(bProp.prev.authored)
        ? bProp.prev.authored
        : [];
      if (authoredBaseA.length > 0 || authoredBaseB.length > 0) {
        const order = new Map<string, number>();
        const firstBase = aWinsTie ? authoredBaseA : authoredBaseB;
        const secondBase = aWinsTie ? authoredBaseB : authoredBaseA;
        let rank = 0;
        for (const list of [firstBase, secondBase]) {
          for (const item of list) {
            const k = setValuedMarkElementKey(item);
            if (!order.has(k)) {
              order.set(k, rank);
              rank += 1;
            }
          }
        }
        baseOrderByKey.set('authored', order);
      }
      const patchOpts =
        baseOrderByKey.size > 0 ? { baseOrderByKey } : undefined;
      const aPatch = markModificationsToPatch(aBase, aTransformed, patchOpts);
      const bPatch = markModificationsToPatch(bBase, bTransformed, patchOpts);
      return {
        aPrime: aPatch.hasChanges
          ? [{ ...a, next: aPatch.next, prev: aPatch.prev }]
          : [],
        bPrime: bPatch.hasChanges
          ? [{ ...bProp, next: bPatch.next, prev: bPatch.prev }]
          : [],
      };
    }
    const m = mergePropMaps(
      a.prev,
      a.next,
      bProp.prev,
      bProp.next,
      aWinsTie,
      tie === 'pending' && a.kind === 'setProps'
    );
    return {
      aPrime: m.aHasChanges
        ? [{ ...a, next: m.aNextOut, prev: m.aPrevOut }]
        : [],
      bPrime: m.bHasChanges
        ? [{ ...bProp, next: m.bNextOut, prev: m.bPrevOut }]
        : [],
    };
  }

  // 15. recordOp & rootOp same-target tie-break
  if (
    a.kind === 'recordOp' &&
    b.kind === 'recordOp' &&
    a.collection === b.collection &&
    a.id === b.id
  ) {
    const pendingReanchor =
      tie === 'pending' &&
      a.collection === 'ink-marks' &&
      a.prev !== undefined &&
      a.next !== undefined &&
      b.next !== undefined;
    return aWinsTie || pendingReanchor
      ? { aPrime: [{ ...a, prev: b.next }], bPrime: [] }
      : { aPrime: [], bPrime: [{ ...b, prev: a.next }] };
  }
  if (a.kind === 'rootOp' && b.kind === 'rootOp' && a.root === b.root) {
    if (a.op === b.op && sameValue(a.next, b.next)) {
      return { aPrime: [], bPrime: [] };
    }
    return aWinsTie ? { aPrime: [a], bPrime: [] } : { aPrime: [], bPrime: [b] };
  }

  return {
    aPrime: transformSingleStepOverRemote(a, b),
    bPrime: transformSingleStepOverRemote(b, a),
  };
}

function transformSingleOverList(
  aStep: Step,
  bList: readonly Step[],
  tie: TieBreak
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  let curA: Step[] = [aStep];
  const finalB: Step[] = [];
  for (const bStep of bList) {
    let curB: Step[] = [bStep];
    const nextA: Step[] = [];
    for (const aPiece of curA) {
      if (curB.length === 0) {
        nextA.push(aPiece);
        continue;
      }
      const res =
        curB.length === 1
          ? transformStepPair(aPiece, curB[0], tie)
          : transformSingleOverList(aPiece, curB, tie);
      nextA.push(...res.aPrime);
      curB = res.bPrime;
    }
    curA = nextA;
    finalB.push(...curB);
  }
  return { aPrime: curA, bPrime: finalB };
}

/** Transforms two concurrent step lists symmetrically so apply(A, B') === apply(B, A'). */
export function transformStepLists(
  aSteps: readonly Step[],
  bSteps: readonly Step[],
  tie: TieBreak
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  if (aSteps.length === 0 || bSteps.length === 0) {
    return { aPrime: aSteps.slice(), bPrime: bSteps.slice() };
  }
  // Concurrent reviews of the same change build the same replacement line.
  // Keep the first decision once, then transform any edits made to that line.
  const verdict = aSteps.findIndex(
    (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
  );
  if (verdict > 0 && verdict < bSteps.length) {
    const local = aSteps[verdict];
    const remote = bSteps[verdict];
    const prefix = aSteps.slice(0, verdict);
    if (
      local.kind === 'recordOp' &&
      remote.kind === 'recordOp' &&
      local.collection === remote.collection &&
      local.id === remote.id &&
      sameValue(local.next, remote.next) &&
      prefix.every((s) => s.kind === 'spliceChildren') &&
      sameValue(prefix, bSteps.slice(0, verdict))
    ) {
      const aTail = aSteps.slice(verdict + 1);
      const bTail = bSteps.slice(verdict + 1);
      const losing = tie === true ? bTail : aTail;
      // Only a fallback inserted after an authored deletion sends the losing
      // reviewer's typing to sync.kept(). Other insertions are shared edits.
      const rebuilt = prefix.filter((insert, i) => {
        const removal = prefix[i - 1];
        return (
          removal &&
          removal.insert.length === 0 &&
          insert.removed.length === 0 &&
          insert.insert.length === 1 &&
          removal.root === insert.root &&
          removal.index === insert.index &&
          pathEquals(removal.path, insert.path) &&
          removal.removed.some((node) =>
            toAuthoredMarkEntries(node.authored)?.some(
              ({ id, mark }) =>
                mark.kind === 'delete' && local.id === `${id}:accepted`
            )
          )
        );
      });
      if (
        losing.length &&
        losing.every(
          (s) =>
            s.kind === 'spliceText' &&
            rebuilt.some(
              (insert) =>
                insert.root === s.root &&
                pathIsAncestor([...insert.path, insert.index], s.path)
            )
        )
      ) {
        const restore = invertSteps(losing);
        return tie === true
          ? { aPrime: [...restore, ...aTail], bPrime: [] }
          : { aPrime: [], bPrime: [...restore, ...bTail] };
      }
      return transformStepLists(aTail, bTail, tie);
    }
  }
  let curB: Step[] = bSteps.slice();
  const finalA: Step[] = [];
  for (const aStep of aSteps) {
    const { aPrime, bPrime } = transformSingleOverList(aStep, curB, tie);
    finalA.push(...aPrime);
    curB = bPrime;
  }
  return { aPrime: finalA, bPrime: curB };
}

/** Rebases pending local OT steps on top of incoming remote steps. */
export function rebaseStepsOverRemote(
  localSteps: readonly Step[],
  remoteSteps: readonly Step[],
  localWinsTie: boolean
): Step[] {
  return transformStepLists(localSteps, remoteSteps, localWinsTie).aPrime;
}
