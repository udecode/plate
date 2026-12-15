import {
  applyStep,
  cloneValue,
  type Descendant,
  invertStep,
  isSafeObjectKey,
  mapPath,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Step,
  transformTextSplice,
} from '../core';

export interface WireEnvelopeV4 {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly bridgeDelta?: readonly Step[];
  readonly clientBaseRevision?: number;
  readonly clientSeq: number;
  readonly encryptedPayload?: string;
  readonly revision?: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
  readonly version: 4;
}

export interface E2EECipher {
  readonly decrypt: (ciphertext: string) => string;
  readonly encrypt: (plaintext: string) => string;
}

const VALID_STEP_KINDS = new Set([
  'joinNodes',
  'moveNode',
  'recordOp',
  'rootOp',
  'setLeafMarks',
  'setMeta',
  'setProps',
  'setSelection',
  'spliceChildren',
  'spliceText',
  'splitNode',
]);

const FORBIDDEN_PROP_PATCH_KEYS = new Set(['children', 'text', 'type']);

function isValidPath(value: unknown): value is Path {
  return (
    Array.isArray(value) &&
    value.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeRecordKeys(
  rec: Record<string, unknown>,
  forbidStructural: boolean
): void {
  for (const k of Object.keys(rec)) {
    if (!isSafeObjectKey(k)) {
      throw new Error(`Unsafe wire key "${k}"`);
    }
    if (forbidStructural && FORBIDDEN_PROP_PATCH_KEYS.has(k)) {
      throw new Error(`Forbidden structural key "${k}" in wire patch`);
    }
  }
}

/** Validates untrusted wire steps before admission or application. */
export function validateWireSteps(steps: unknown): readonly Step[] {
  if (!Array.isArray(steps)) {
    throw new Error('Wire envelope steps must be an array');
  }
  for (const raw of steps) {
    if (!isPlainRecord(raw)) {
      throw new Error('Wire step must be a plain object');
    }
    const { kind } = raw;
    if (typeof kind !== 'string' || !VALID_STEP_KINDS.has(kind)) {
      throw new Error(`Invalid wire step kind "${String(kind)}"`);
    }
    if (
      'root' in raw &&
      raw.root !== undefined &&
      (typeof raw.root !== 'string' || !isSafeObjectKey(raw.root))
    ) {
      throw new Error('Invalid wire step root');
    }
    switch (kind) {
      case 'spliceText': {
        if (
          !isValidPath(raw.path) ||
          raw.path.length === 0 ||
          typeof raw.offset !== 'number' ||
          !Number.isSafeInteger(raw.offset) ||
          raw.offset < 0 ||
          typeof raw.removed !== 'string' ||
          typeof raw.insert !== 'string'
        ) {
          throw new Error('Invalid wire spliceText step');
        }
        break;
      }
      case 'setLeafMarks': {
        if (
          !isValidPath(raw.path) ||
          raw.path.length === 0 ||
          !isPlainRecord(raw.prev) ||
          !isPlainRecord(raw.next)
        ) {
          throw new Error('Invalid wire setLeafMarks step');
        }
        assertSafeRecordKeys(raw.prev, true);
        assertSafeRecordKeys(raw.next, true);
        break;
      }
      case 'setProps': {
        if (
          !isValidPath(raw.path) ||
          raw.path.length === 0 ||
          !isPlainRecord(raw.prev) ||
          !isPlainRecord(raw.next)
        ) {
          throw new Error('Invalid wire setProps step');
        }
        assertSafeRecordKeys(raw.prev, true);
        assertSafeRecordKeys(raw.next, true);
        break;
      }
      case 'spliceChildren': {
        if (
          !isValidPath(raw.path) ||
          typeof raw.index !== 'number' ||
          !Number.isSafeInteger(raw.index) ||
          raw.index < 0 ||
          !Array.isArray(raw.removed) ||
          !Array.isArray(raw.insert)
        ) {
          throw new Error('Invalid wire spliceChildren step');
        }
        break;
      }
      case 'moveNode': {
        if (
          !isValidPath(raw.from) ||
          raw.from.length === 0 ||
          !isValidPath(raw.to) ||
          raw.to.length === 0
        ) {
          throw new Error('Invalid wire moveNode step');
        }
        if (
          raw.fromRoot !== undefined &&
          (typeof raw.fromRoot !== 'string' || !isSafeObjectKey(raw.fromRoot))
        ) {
          throw new Error('Invalid wire moveNode fromRoot');
        }
        if (
          raw.toRoot !== undefined &&
          (typeof raw.toRoot !== 'string' || !isSafeObjectKey(raw.toRoot))
        ) {
          throw new Error('Invalid wire moveNode toRoot');
        }
        break;
      }
      case 'splitNode':
      case 'joinNodes': {
        if (
          !isValidPath(raw.path) ||
          raw.path.length === 0 ||
          typeof raw.position !== 'number' ||
          !Number.isSafeInteger(raw.position) ||
          raw.position < 0
        ) {
          throw new Error(`Invalid wire ${kind} step`);
        }
        break;
      }
      case 'rootOp': {
        if (
          typeof raw.root !== 'string' ||
          !isSafeObjectKey(raw.root) ||
          (raw.op !== 'create' && raw.op !== 'delete')
        ) {
          throw new Error('Invalid wire rootOp step');
        }
        break;
      }
      case 'recordOp': {
        if (
          typeof raw.collection !== 'string' ||
          !isSafeObjectKey(raw.collection) ||
          typeof raw.id !== 'string' ||
          !isSafeObjectKey(raw.id)
        ) {
          throw new Error('Invalid wire recordOp step');
        }
        break;
      }
      case 'setMeta': {
        if (!isPlainRecord(raw.prev) || !isPlainRecord(raw.next)) {
          throw new Error('Invalid wire setMeta step');
        }
        assertSafeRecordKeys(raw.prev, false);
        assertSafeRecordKeys(raw.next, false);
        break;
      }
      default: {
        break;
      }
    }
  }
  return steps as Step[];
}

export function projectToWireV4(
  steps: readonly Step[],
  actorId: string,
  baseRevision: number,
  clientSeq: number,
  cipher?: E2EECipher
): WireEnvelopeV4 {
  const docSteps = steps.filter((s) => s.kind !== 'setSelection');
  if (cipher) {
    return {
      actorId,
      baseRevision,
      clientSeq,
      encryptedPayload: cipher.encrypt(JSON.stringify(docSteps)),
      steps: [],
      timestamp: Date.now(),
      version: 4,
    };
  }
  return {
    actorId,
    baseRevision,
    clientSeq,
    steps: cloneValue(docSteps),
    timestamp: Date.now(),
    version: 4,
  };
}

export function unpackWireV4(
  envelope: WireEnvelopeV4,
  cipher?: E2EECipher
): readonly Step[] {
  if (envelope.encryptedPayload !== undefined) {
    if (!cipher) {
      throw new Error('Encrypted v4 envelope requires an E2EECipher');
    }
    const parsed: unknown = JSON.parse(
      cipher.decrypt(envelope.encryptedPayload)
    );
    return validateWireSteps(parsed);
  }
  if (cipher) {
    throw new Error(
      'E2EE cipher is configured; plaintext v4 envelope rejected'
    );
  }
  return validateWireSteps(envelope.steps);
}

type SpliceChildrenStep = Extract<Step, { kind: 'spliceChildren' }>;
type MoveNodeStep = Extract<Step, { kind: 'moveNode' }>;
type SplitNodeStep = Extract<Step, { kind: 'splitNode' }>;
type JoinNodesStep = Extract<Step, { kind: 'joinNodes' }>;
type SpliceTextStep = Extract<Step, { kind: 'spliceText' }>;

function rightSiblingPath(path: Path): Path {
  const next = path.slice();
  next[next.length - 1] += 1;
  return next;
}

function leftSiblingPath(path: Path): Path {
  const next = path.slice();
  next[next.length - 1] -= 1;
  return next;
}

function isImmediateLeftSibling(left: Path, right: Path): boolean {
  if (left.length === 0 || left.length !== right.length) return false;
  for (let i = 0; i < left.length - 1; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  const leftLast = left.at(-1);
  const rightLast = right.at(-1);
  return (
    leftLast !== undefined &&
    rightLast !== undefined &&
    leftLast + 1 === rightLast
  );
}

function hasPathPrefix(path: Path, prefix: Path): boolean {
  if (path.length <= prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

/** Converts a path in post-removal state (after removing `removedPath`) back to pre-removal S coordinates. */
function unmapSingleRemoval(
  path: Path,
  pathRoot: string | undefined,
  removedPath: Path,
  removedRoot: string | undefined
): Path {
  if (pathRoot !== removedRoot || removedPath.length === 0) return path;
  const remParent = removedPath.slice(0, -1);
  const remIdx = removedPath[remParent.length];
  if (hasPathPrefix(path, remParent) && path[remParent.length] >= remIdx) {
    const next = path.slice();
    next[remParent.length] += 1;
    return next;
  }
  return path;
}

/** Converts a path in pre-removal state S into post-removal state (after removing `removedPath`). */
function mapSingleRemoval(
  path: Path,
  pathRoot: string | undefined,
  removedPath: Path,
  removedRoot: string | undefined
): Path {
  if (pathRoot !== removedRoot || removedPath.length === 0) return path;
  const remParent = removedPath.slice(0, -1);
  const remIdx = removedPath[remParent.length];
  if (hasPathPrefix(path, remParent) && path[remParent.length] > remIdx) {
    const next = path.slice();
    next[remParent.length] -= 1;
    return next;
  }
  return path;
}

/** Expresses a moveNode's `(toParent, toIndex)` in pre-move S coordinates (before removing `move.from`). */
function moveTargetInS(move: MoveNodeStep): {
  readonly gapIndex: number;
  readonly parent: Path;
} {
  const fromParent = move.from.slice(0, -1);
  const fromIdx = move.from[fromParent.length];
  const toParentPost = move.to.slice(0, -1);
  const toIdxPost = move.to[toParentPost.length];
  const parentInS = unmapSingleRemoval(
    toParentPost,
    move.toRoot,
    move.from,
    move.fromRoot
  );
  const gapIndex =
    move.fromRoot === move.toRoot &&
    pathEquals(fromParent, parentInS) &&
    toIdxPost > fromIdx
      ? toIdxPost + 1
      : toIdxPost;
  return { gapIndex, parent: parentInS };
}

function transformChildrenSplice(
  a: SpliceChildrenStep,
  b: SpliceChildrenStep,
  aWinsTie: boolean
): SpliceChildrenStep[] {
  const aStart = a.index;
  const aEnd = a.index + a.removed.length;
  const bStart = b.index;
  const bEnd = b.index + b.removed.length;
  const rootField = a.root !== undefined ? { root: a.root } : {};

  if (
    bEnd < aStart ||
    (bEnd === aStart &&
      (b.removed.length > 0 ||
        a.removed.length > 0 ||
        (b.removed.length === 0 && !aWinsTie)))
  ) {
    return [
      {
        index: aStart - b.removed.length + b.insert.length,
        insert: a.insert,
        kind: 'spliceChildren',
        path: a.path,
        removed: a.removed,
        ...rootField,
      },
    ];
  }

  if (
    aEnd < bStart ||
    (aEnd === bStart &&
      (a.removed.length > 0 ||
        b.removed.length > 0 ||
        (a.removed.length === 0 && aWinsTie)))
  ) {
    return [a];
  }

  if (aStart >= bStart && aEnd <= bEnd) {
    if (a.insert.length === 0) return [];
    return [
      {
        index: aWinsTie ? bStart : bStart + b.insert.length,
        insert: a.insert,
        kind: 'spliceChildren',
        path: a.path,
        removed: [],
        ...rootField,
      },
    ];
  }

  if (aStart <= bStart && aEnd >= bEnd) {
    const leftLen = bStart - aStart;
    const rightLen = aEnd - bEnd;
    const rightOffset = bEnd - aStart;
    const ops: SpliceChildrenStep[] = [];
    if (aWinsTie) {
      if (leftLen > 0 || a.insert.length > 0) {
        ops.push({
          index: aStart,
          insert: a.insert,
          kind: 'spliceChildren',
          path: a.path,
          removed: a.removed.slice(0, leftLen),
          ...rootField,
        });
      }
      if (rightLen > 0) {
        ops.push({
          index: aStart + a.insert.length + b.insert.length,
          insert: [],
          kind: 'spliceChildren',
          path: a.path,
          removed: a.removed.slice(rightOffset, rightOffset + rightLen),
          ...rootField,
        });
      }
    } else {
      if (leftLen > 0) {
        ops.push({
          index: aStart,
          insert: [],
          kind: 'spliceChildren',
          path: a.path,
          removed: a.removed.slice(0, leftLen),
          ...rootField,
        });
      }
      if (rightLen > 0 || a.insert.length > 0) {
        ops.push({
          index: aStart + b.insert.length,
          insert: a.insert,
          kind: 'spliceChildren',
          path: a.path,
          removed: a.removed.slice(rightOffset, rightOffset + rightLen),
          ...rootField,
        });
      }
    }
    return ops;
  }

  if (aStart < bStart) {
    return [
      {
        index: aStart,
        insert: a.insert,
        kind: 'spliceChildren',
        path: a.path,
        removed: a.removed.slice(0, bStart - aStart),
        ...rootField,
      },
    ];
  }

  const rightOffset = bEnd - aStart;
  return [
    {
      index: bStart + b.insert.length,
      insert: a.insert,
      kind: 'spliceChildren',
      path: a.path,
      removed: a.removed.slice(rightOffset),
      ...rootField,
    },
  ];
}

function getStepTargetPath(
  step: Step
): { readonly path: Path; readonly root: string | undefined } | null {
  switch (step.kind) {
    case 'spliceText':
    case 'setLeafMarks':
    case 'setProps':
    case 'spliceChildren':
    case 'splitNode':
    case 'joinNodes': {
      return { path: step.path, root: step.root };
    }
    default: {
      return null;
    }
  }
}

function applyRelativeStepToRemovedNode(
  node: Descendant,
  step: Step,
  prefixLen: number
): Descendant {
  const target = getStepTargetPath(step);
  if (!target) return node;
  const relPath = [0, ...target.path.slice(prefixLen)];
  const relStep = { ...step, path: relPath, root: undefined } as Step;
  try {
    const next = applyStep({ children: [cloneValue(node)] }, relStep);
    return next.children[0] ?? node;
  } catch {
    return node;
  }
}

function isInsideRemovedRange(
  path: Path,
  root: string | undefined,
  splice: SpliceChildrenStep
): number {
  if (root !== splice.root || splice.removed.length === 0) return -1;
  const pLen = splice.path.length;
  if (path.length <= pLen) return -1;
  for (let i = 0; i < pLen; i += 1) {
    if (path[i] !== splice.path[i]) return -1;
  }
  const idx = path[pLen];
  if (idx >= splice.index && idx < splice.index + splice.removed.length) {
    return idx - splice.index;
  }
  return -1;
}

function transformPatchPair(
  aPrev: Readonly<Record<string, unknown>>,
  aNext: Readonly<Record<string, unknown>>,
  bPrev: Readonly<Record<string, unknown>>,
  bNext: Readonly<Record<string, unknown>>,
  aWinsTie: boolean
): {
  readonly aPatch: {
    readonly next: Record<string, unknown>;
    readonly prev: Record<string, unknown>;
  } | null;
  readonly bPatch: {
    readonly next: Record<string, unknown>;
    readonly prev: Record<string, unknown>;
  } | null;
} {
  const aKeys = new Set([...Object.keys(aPrev), ...Object.keys(aNext)]);
  const bKeys = new Set([...Object.keys(bPrev), ...Object.keys(bNext)]);
  const aNextOut: Record<string, unknown> = {};
  const aPrevOut: Record<string, unknown> = {};
  const bNextOut: Record<string, unknown> = {};
  const bPrevOut: Record<string, unknown> = {};

  for (const key of aKeys) {
    if (bKeys.has(key)) {
      if (!aWinsTie) {
        if (Object.hasOwn(aNext, key)) aNextOut[key] = aNext[key];
        aPrevOut[key] = Object.hasOwn(bNext, key) ? bNext[key] : undefined;
      }
    } else {
      if (Object.hasOwn(aNext, key)) aNextOut[key] = aNext[key];
      if (Object.hasOwn(aPrev, key)) aPrevOut[key] = aPrev[key];
    }
  }

  for (const key of bKeys) {
    if (aKeys.has(key)) {
      if (aWinsTie) {
        if (Object.hasOwn(bNext, key)) bNextOut[key] = bNext[key];
        bPrevOut[key] = Object.hasOwn(aNext, key) ? aNext[key] : undefined;
      }
    } else {
      if (Object.hasOwn(bNext, key)) bNextOut[key] = bNext[key];
      if (Object.hasOwn(bPrev, key)) bPrevOut[key] = bPrev[key];
    }
  }

  const hasA =
    Object.keys(aNextOut).length > 0 || Object.keys(aPrevOut).length > 0;
  const hasB =
    Object.keys(bNextOut).length > 0 || Object.keys(bPrevOut).length > 0;
  return {
    aPatch: hasA ? { next: aNextOut, prev: aPrevOut } : null,
    bPatch: hasB ? { next: bNextOut, prev: bPrevOut } : null,
  };
}

function mapMoveTargetAcrossMove(
  a: MoveNodeStep,
  b: MoveNodeStep,
  aPrimeFrom: Path,
  aPrimeFromRoot: string | undefined,
  aWinsTie: boolean
): { readonly to: Path; readonly toRoot: string | undefined } {
  const aInS = moveTargetInS(a);
  const bInS = moveTargetInS(b);

  // Map aInS.parent across b (in S coordinates).
  const mappedParent =
    aInS.parent.length === 0
      ? []
      : (mapPath(aInS.parent, b, a.toRoot) ?? aInS.parent);
  const mappedToRoot =
    aInS.parent.length > 0 &&
    a.toRoot === b.fromRoot &&
    (pathEquals(aInS.parent, b.from) || pathIsAncestor(b.from, aInS.parent))
      ? b.toRoot
      : a.toRoot;

  let gapIdx = aInS.gapIndex;
  const bFromParent = b.from.slice(0, -1);
  const bFromIdx = b.from[bFromParent.length];

  if (
    b.fromRoot === a.toRoot &&
    pathEquals(bFromParent, aInS.parent) &&
    bFromIdx < aInS.gapIndex
  ) {
    gapIdx -= 1;
  }
  if (
    b.toRoot === a.toRoot &&
    pathEquals(bInS.parent, aInS.parent) &&
    (bInS.gapIndex < aInS.gapIndex ||
      (bInS.gapIndex === aInS.gapIndex && !aWinsTie))
  ) {
    gapIdx += 1;
  }

  // Convert (mappedParent, gapIdx) in post-b state to post-removal of aPrimeFrom.
  const finalParent = mapSingleRemoval(
    mappedParent,
    mappedToRoot,
    aPrimeFrom,
    aPrimeFromRoot
  );
  const aPrimeFromParent = aPrimeFrom.slice(0, -1);
  const aPrimeFromIdx = aPrimeFrom[aPrimeFromParent.length];
  if (
    aPrimeFromRoot === mappedToRoot &&
    pathEquals(aPrimeFromParent, mappedParent) &&
    aPrimeFromIdx < gapIdx
  ) {
    gapIdx -= 1;
  }

  return {
    to: [...finalParent, Math.max(0, gapIdx)],
    toRoot: mappedToRoot,
  };
}

function transformSpliceTextAgainstSplit(
  textStep: SpliceTextStep,
  splitStep: SplitNodeStep,
  textWinsTie: boolean
): {
  readonly splitPrime: SplitNodeStep[];
  readonly textPrime: SpliceTextStep[];
} {
  const tStart = textStep.offset;
  const tEnd = textStep.offset + textStep.removed.length;
  const pos = splitStep.position;
  const delta = textStep.insert.length - textStep.removed.length;
  const rootField = textStep.root !== undefined ? { root: textStep.root } : {};

  if (
    tEnd < pos ||
    (tEnd === pos && (textStep.removed.length > 0 || textWinsTie))
  ) {
    return {
      splitPrime: [{ ...splitStep, position: pos + delta }],
      textPrime: [textStep],
    };
  }

  if (tStart > pos || (tStart === pos && textStep.removed.length === 0)) {
    return {
      splitPrime: [splitStep],
      textPrime: [
        {
          ...textStep,
          offset: tStart - pos,
          path: rightSiblingPath(textStep.path),
        },
      ],
    };
  }

  const leftRemovedLen = pos - tStart;
  const rightRemovedLen = tEnd - pos;
  const nextText: SpliceTextStep[] = [];
  if (leftRemovedLen > 0 || textStep.insert.length > 0) {
    nextText.push({
      insert: textStep.insert,
      kind: 'spliceText',
      offset: tStart,
      path: textStep.path,
      removed: textStep.removed.slice(0, leftRemovedLen),
      ...rootField,
    });
  }
  if (rightRemovedLen > 0) {
    nextText.push({
      insert: '',
      kind: 'spliceText',
      offset: 0,
      path: rightSiblingPath(textStep.path),
      removed: textStep.removed.slice(leftRemovedLen),
      ...rootField,
    });
  }
  return {
    splitPrime: [{ ...splitStep, position: tStart + textStep.insert.length }],
    textPrime: nextText,
  };
}

function transformSpliceChildrenAgainstMove(
  splice: SpliceChildrenStep,
  move: MoveNodeStep,
  spliceWinsTie: boolean
): { readonly movePrime: Step[]; readonly splicePrime: Step[] } {
  const moveNoop =
    move.fromRoot === move.toRoot && pathEquals(move.from, move.to);
  if (moveNoop) {
    return { movePrime: [], splicePrime: [splice] };
  }

  const rootField = splice.root !== undefined ? { root: splice.root } : {};
  const mInS = moveTargetInS(move);
  const moveFromParent = move.from.slice(0, -1);
  const moveFromIdx = move.from[moveFromParent.length];

  // Case 1: move.from is inside splice's removed range (deletion wins over move).
  const remIdx = isInsideRemovedRange(move.from, move.fromRoot, splice);
  if (remIdx !== -1) {
    const isExactMoved = move.from.length === splice.path.length + 1;
    if (isExactMoved) {
      // On post-move tree: move already extracted splice.removed[remIdx] and placed it at move.to.
      // Splice must remove the remaining items + remove the moved item from its new location!
      const movedNode = splice.removed[remIdx];
      const remainingRemoved = [
        ...splice.removed.slice(0, remIdx),
        ...splice.removed.slice(remIdx + 1),
      ];
      const spStart = splice.index;
      const moveToParent = move.to.slice(0, -1);
      const moveToIdx = move.to[moveToParent.length];

      const outSplice: Step[] = [];
      // First delete the moved node from its destination in post-move state.
      outSplice.push({
        index: moveToIdx,
        insert: [],
        kind: 'spliceChildren',
        path: moveToParent,
        removed: [movedNode],
        ...(move.toRoot !== undefined ? { root: move.toRoot } : {}),
      });
      // After removing movedNode from moveToParent, the tree matches post-removal of move.from!
      if (remainingRemoved.length > 0 || splice.insert.length > 0) {
        outSplice.push({
          index: spStart,
          insert: splice.insert,
          kind: 'spliceChildren',
          path: splice.path,
          removed: remainingRemoved,
          ...rootField,
        });
      }
      return { movePrime: [], splicePrime: outSplice };
    }

    // move.from is a strict descendant inside splice.removed[remIdx]: undo move then apply splice.
    return {
      movePrime: [],
      splicePrime: [invertStep(move), splice],
    };
  }

  // Case 2: move's target parent is inside splice's removed range (destination deleted -> drop move).
  if (
    mInS.parent.length > 0 &&
    isInsideRemovedRange(mInS.parent, move.toRoot, splice) !== -1
  ) {
    return {
      movePrime: [],
      splicePrime: [invertStep(move), splice],
    };
  }

  // Case 3: General non-overlapping spliceChildren vs moveNode.
  // 3a. Transform move across splice.
  const nextMoveFrom = mapPath(move.from, splice, move.fromRoot);
  if (!nextMoveFrom) {
    return { movePrime: [], splicePrime: [invertStep(move), splice] };
  }
  const nextMoveToParentInPostSplice =
    mInS.parent.length === 0
      ? []
      : (mapPath(mInS.parent, splice, move.toRoot) ?? mInS.parent);
  let nextGap = mInS.gapIndex;
  if (move.toRoot === splice.root && pathEquals(mInS.parent, splice.path)) {
    const spStart = splice.index;
    const spEnd = splice.index + splice.removed.length;
    if (mInS.gapIndex < spStart) {
      nextGap = mInS.gapIndex;
    } else if (mInS.gapIndex > spEnd) {
      nextGap = mInS.gapIndex - splice.removed.length + splice.insert.length;
    } else if (mInS.gapIndex === spStart && splice.removed.length === 0) {
      nextGap = spliceWinsTie ? spStart + splice.insert.length : spStart;
    } else {
      nextGap = spliceWinsTie ? spStart + splice.insert.length : spStart;
    }
  }
  const finalMoveToParent = mapSingleRemoval(
    nextMoveToParentInPostSplice,
    move.toRoot,
    nextMoveFrom,
    move.fromRoot
  );
  const nextMoveFromParent = nextMoveFrom.slice(0, -1);
  const nextMoveFromIdx = nextMoveFrom[nextMoveFromParent.length];
  if (
    move.fromRoot === move.toRoot &&
    pathEquals(nextMoveFromParent, nextMoveToParentInPostSplice) &&
    nextMoveFromIdx < nextGap
  ) {
    nextGap -= 1;
  }
  const movePrime: MoveNodeStep = {
    from: nextMoveFrom,
    ...(move.fromRoot !== undefined ? { fromRoot: move.fromRoot } : {}),
    kind: 'moveNode',
    to: [...finalMoveToParent, Math.max(0, nextGap)],
    ...(move.toRoot !== undefined ? { toRoot: move.toRoot } : {}),
  };

  // 3b. Transform splice across move.
  const mappedSplicePath =
    splice.path.length === 0
      ? []
      : (mapPath(splice.path, move, splice.root) ?? splice.path);
  const mappedSpliceRoot =
    splice.path.length > 0 &&
    splice.root === move.fromRoot &&
    (pathEquals(splice.path, move.from) ||
      pathIsAncestor(move.from, splice.path))
      ? move.toRoot
      : splice.root;
  const outRootField =
    mappedSpliceRoot !== undefined ? { root: mappedSpliceRoot } : {};

  let nextSpliceIdx = splice.index;
  const spEnd = splice.index + splice.removed.length;

  // Check if move inserted a node strictly inside splice's removed range (split splice into two).
  if (
    move.toRoot === splice.root &&
    pathEquals(mInS.parent, splice.path) &&
    mInS.gapIndex > splice.index &&
    mInS.gapIndex < spEnd
  ) {
    const leftLen = mInS.gapIndex - splice.index;
    const rightLen = spEnd - mInS.gapIndex;
    let baseIdx = splice.index;
    if (
      move.fromRoot === splice.root &&
      pathEquals(moveFromParent, splice.path) &&
      moveFromIdx < splice.index
    ) {
      baseIdx -= 1;
    }
    const splicePrime: Step[] = [];
    if (spliceWinsTie) {
      splicePrime.push({
        index: baseIdx,
        insert: splice.insert,
        kind: 'spliceChildren',
        path: mappedSplicePath,
        removed: splice.removed.slice(0, leftLen),
        ...outRootField,
      });
      splicePrime.push({
        index: baseIdx + splice.insert.length + 1,
        insert: [],
        kind: 'spliceChildren',
        path: mappedSplicePath,
        removed: splice.removed.slice(leftLen, leftLen + rightLen),
        ...outRootField,
      });
    } else {
      splicePrime.push({
        index: baseIdx,
        insert: [],
        kind: 'spliceChildren',
        path: mappedSplicePath,
        removed: splice.removed.slice(0, leftLen),
        ...outRootField,
      });
      splicePrime.push({
        index: baseIdx + 1,
        insert: splice.insert,
        kind: 'spliceChildren',
        path: mappedSplicePath,
        removed: splice.removed.slice(leftLen, leftLen + rightLen),
        ...outRootField,
      });
    }
    return { movePrime: [movePrime], splicePrime };
  }

  if (
    move.fromRoot === splice.root &&
    pathEquals(moveFromParent, splice.path) &&
    moveFromIdx < splice.index
  ) {
    nextSpliceIdx -= 1;
  }
  if (
    move.toRoot === splice.root &&
    pathEquals(mInS.parent, splice.path) &&
    (mInS.gapIndex < splice.index ||
      (mInS.gapIndex === splice.index &&
        (splice.removed.length > 0 || !spliceWinsTie)))
  ) {
    nextSpliceIdx += 1;
  }

  return {
    movePrime: [movePrime],
    splicePrime: [
      {
        index: Math.max(0, nextSpliceIdx),
        insert: splice.insert,
        kind: 'spliceChildren',
        path: mappedSplicePath,
        removed: splice.removed,
        ...outRootField,
      },
    ],
  };
}

function transformSpliceChildrenAgainstSplit(
  splice: SpliceChildrenStep,
  split: SplitNodeStep,
  spliceWinsTie: boolean
): { readonly splicePrime: Step[]; readonly splitPrime: Step[] } {
  const rootField = splice.root !== undefined ? { root: splice.root } : {};
  const splitParent = split.path.slice(0, -1);
  const splitIdx = split.path[splitParent.length];

  // Case 1: splice operates directly on split's children (container split!).
  if (pathEquals(splice.path, split.path)) {
    const spStart = splice.index;
    const spEnd = splice.index + splice.removed.length;
    const pos = split.position;
    const delta = splice.insert.length - splice.removed.length;

    if (
      spEnd < pos ||
      (spEnd === pos && (splice.removed.length > 0 || spliceWinsTie))
    ) {
      return {
        splicePrime: [splice],
        splitPrime: [{ ...split, position: pos + delta }],
      };
    }
    if (spStart > pos || (spStart === pos && splice.removed.length === 0)) {
      return {
        splicePrime: [
          {
            ...splice,
            index: spStart - pos,
            path: rightSiblingPath(splice.path),
          },
        ],
        splitPrime: [split],
      };
    }
    // Deletion spans across split position (spStart <= pos < spEnd)
    const leftLen = pos - spStart;
    const rightLen = spEnd - pos;
    const nextSplice: Step[] = [];
    if (leftLen > 0 || splice.insert.length > 0) {
      nextSplice.push({
        index: spStart,
        insert: splice.insert,
        kind: 'spliceChildren',
        path: splice.path,
        removed: splice.removed.slice(0, leftLen),
        ...rootField,
      });
    }
    if (rightLen > 0) {
      nextSplice.push({
        index: 0,
        insert: [],
        kind: 'spliceChildren',
        path: rightSiblingPath(splice.path),
        removed: splice.removed.slice(leftLen),
        ...rootField,
      });
    }
    return {
      splicePrime: nextSplice,
      splitPrime: [{ ...split, position: spStart + splice.insert.length }],
    };
  }

  // Case 2: splice operates on split's parent list.
  if (pathEquals(splice.path, splitParent)) {
    const spStart = splice.index;
    const spEnd = splice.index + splice.removed.length;
    if (spEnd <= splitIdx) {
      const nextSplitPath = split.path.slice();
      nextSplitPath[splitParent.length] =
        splitIdx - splice.removed.length + splice.insert.length;
      return {
        splicePrime: [splice],
        splitPrime: [{ ...split, path: nextSplitPath }],
      };
    }
    if (spStart > splitIdx) {
      return {
        splicePrime: [{ ...splice, index: spStart + 1 }],
        splitPrime: [split],
      };
    }
    // Splice removes the split node itself: undo split then apply splice.
    return {
      splicePrime: [invertStep(split), splice],
      splitPrime: [],
    };
  }

  // Case 3: unrelated paths -> standard path mapping.
  return {
    splicePrime: transformSingleStepOverRemote(splice, split),
    splitPrime: transformSingleStepOverRemote(split, splice),
  };
}

function transformSpliceChildrenAgainstJoin(
  splice: SpliceChildrenStep,
  join: JoinNodesStep
): { readonly joinPrime: Step[]; readonly splicePrime: Step[] } {
  const joinParent = join.path.slice(0, -1);
  const joinIdx = join.path[joinParent.length];
  const leftPath = leftSiblingPath(join.path);

  // Case 1: splice operates inside the left joined element -> shifts join.position!
  if (pathEquals(splice.path, leftPath)) {
    const delta = splice.insert.length - splice.removed.length;
    return {
      joinPrime: [{ ...join, position: join.position + delta }],
      splicePrime: [splice],
    };
  }

  // Case 2: splice operates inside the right joined element -> moves into leftPath + join.position!
  if (pathEquals(splice.path, join.path)) {
    return {
      joinPrime: [join],
      splicePrime: [
        {
          ...splice,
          index: splice.index + join.position,
          path: leftPath,
        },
      ],
    };
  }

  // Case 3: splice operates on join's parent list!
  if (pathEquals(splice.path, joinParent)) {
    const spStart = splice.index;
    const spEnd = splice.index + splice.removed.length;
    const rootField = join.root !== undefined ? { root: join.root } : {};

    // Strictly before left sibling (joinIdx - 1)
    if (spEnd <= joinIdx - 1) {
      const nextJoinPath = join.path.slice();
      nextJoinPath[joinParent.length] =
        joinIdx - splice.removed.length + splice.insert.length;
      return {
        joinPrime: [{ ...join, path: nextJoinPath }],
        splicePrime: [splice],
      };
    }
    // Strictly after right sibling (joinIdx)
    if (spStart >= joinIdx + 1) {
      return {
        joinPrime: [join],
        splicePrime: [{ ...splice, index: spStart - 1 }],
      };
    }
    // Pure insertion RIGHT BETWEEN left sibling (joinIdx - 1) and right sibling (joinIdx)!
    if (spStart === joinIdx && splice.removed.length === 0) {
      if (splice.insert.length === 0) {
        return { joinPrime: [join], splicePrime: [splice] };
      }
      // After splice inserts `k` nodes at joinIdx, right sibling is at joinIdx + k.
      // Move right sibling back next to left sibling, then join them!
      const movedRightFrom = [...joinParent, joinIdx + splice.insert.length];
      const movedRightTo = [...joinParent, joinIdx];
      return {
        joinPrime: [
          {
            from: movedRightFrom,
            ...(join.root !== undefined ? { fromRoot: join.root } : {}),
            kind: 'moveNode',
            to: movedRightTo,
            ...(join.root !== undefined ? { toRoot: join.root } : {}),
          },
          { ...join, path: movedRightTo, ...rootField },
        ],
        splicePrime: [{ ...splice, index: joinIdx }],
      };
    }
    // Splice deletes one or both of the joined siblings: undo join then apply splice.
    return {
      joinPrime: [],
      splicePrime: [invertStep(join), splice],
    };
  }

  // Case 4: unrelated paths -> standard path mapping.
  return {
    joinPrime: transformSingleStepOverRemote(join, splice),
    splicePrime: transformSingleStepOverRemote(splice, join),
  };
}

function transformSingleStepOverRemote(step: Step, remote: Step): Step[] {
  if (remote.kind === 'rootOp') {
    const target = getStepTargetPath(step);
    if (target && target.root === remote.root && remote.op === 'delete') {
      return [];
    }
    if (
      step.kind === 'moveNode' &&
      remote.op === 'delete' &&
      (step.fromRoot === remote.root || step.toRoot === remote.root)
    ) {
      return [];
    }
    return [step];
  }

  if (
    remote.kind !== 'spliceChildren' &&
    remote.kind !== 'moveNode' &&
    remote.kind !== 'splitNode' &&
    remote.kind !== 'joinNodes'
  ) {
    return [step];
  }

  switch (step.kind) {
    case 'spliceText':
    case 'setLeafMarks':
    case 'setProps':
    case 'spliceChildren':
    case 'splitNode':
    case 'joinNodes': {
      const remRoot =
        remote.kind === 'moveNode' ? remote.fromRoot : remote.root;
      if (
        step.root !== remRoot &&
        !(remote.kind === 'moveNode' && step.root === remote.toRoot)
      ) {
        return [step];
      }
      const mapped = mapPath(step.path, remote, step.root);
      if (mapped === null) return [];
      const nextRoot =
        remote.kind === 'moveNode' &&
        step.root === remote.fromRoot &&
        (pathEquals(step.path, remote.from) ||
          pathIsAncestor(remote.from, step.path))
          ? remote.toRoot
          : step.root;
      return [
        {
          ...step,
          path: mapped,
          ...(nextRoot !== undefined ? { root: nextRoot } : {}),
        },
      ];
    }
    case 'moveNode': {
      const nextFrom = mapPath(step.from, remote, step.fromRoot);
      if (nextFrom === null) return [];
      const mInS = moveTargetInS(step);
      const mappedToParent =
        mInS.parent.length === 0
          ? []
          : mapPath(mInS.parent, remote, step.toRoot);
      if (mappedToParent === null) return [];
      const finalParent = mapSingleRemoval(
        mappedToParent,
        step.toRoot,
        nextFrom,
        step.fromRoot
      );
      let nextIdx = mInS.gapIndex;
      const nextFromParent = nextFrom.slice(0, -1);
      const nextFromIdx = nextFrom[nextFromParent.length];
      if (
        step.fromRoot === step.toRoot &&
        pathEquals(nextFromParent, mappedToParent) &&
        nextFromIdx < nextIdx
      ) {
        nextIdx -= 1;
      }
      return [
        {
          ...step,
          from: nextFrom,
          to: [...finalParent, Math.max(0, nextIdx)],
        },
      ];
    }
    default: {
      return [step];
    }
  }
}

function transformStepPair(
  a: Step,
  b: Step,
  aWinsTie: boolean
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  // 1. spliceText vs spliceText (same root, same path)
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

  // 2. spliceChildren vs spliceChildren (same root, same path)
  if (
    a.kind === 'spliceChildren' &&
    b.kind === 'spliceChildren' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    return {
      aPrime: transformChildrenSplice(a, b, aWinsTie),
      bPrime: transformChildrenSplice(b, a, !aWinsTie),
    };
  }

  // 3. spliceChildren vs moveNode
  if (a.kind === 'spliceChildren' && b.kind === 'moveNode') {
    const res = transformSpliceChildrenAgainstMove(a, b, aWinsTie);
    return { aPrime: res.splicePrime, bPrime: res.movePrime };
  }
  if (a.kind === 'moveNode' && b.kind === 'spliceChildren') {
    const res = transformSpliceChildrenAgainstMove(b, a, !aWinsTie);
    return { aPrime: res.movePrime, bPrime: res.splicePrime };
  }

  // 4. spliceChildren vs splitNode (same root)
  if (
    a.kind === 'spliceChildren' &&
    b.kind === 'splitNode' &&
    a.root === b.root
  ) {
    const res = transformSpliceChildrenAgainstSplit(a, b, aWinsTie);
    return { aPrime: res.splicePrime, bPrime: res.splitPrime };
  }
  if (
    a.kind === 'splitNode' &&
    b.kind === 'spliceChildren' &&
    a.root === b.root
  ) {
    const res = transformSpliceChildrenAgainstSplit(b, a, !aWinsTie);
    return { aPrime: res.splitPrime, bPrime: res.splicePrime };
  }

  // 5. spliceChildren vs joinNodes (same root)
  if (
    a.kind === 'spliceChildren' &&
    b.kind === 'joinNodes' &&
    a.root === b.root
  ) {
    const res = transformSpliceChildrenAgainstJoin(a, b);
    return { aPrime: res.splicePrime, bPrime: res.joinPrime };
  }
  if (
    a.kind === 'joinNodes' &&
    b.kind === 'spliceChildren' &&
    a.root === b.root
  ) {
    const res = transformSpliceChildrenAgainstJoin(b, a);
    return { aPrime: res.joinPrime, bPrime: res.splicePrime };
  }

  // 6. Descendant step inside a node removed by spliceChildren
  if (b.kind === 'spliceChildren' && b.removed.length > 0) {
    const aTarget = getStepTargetPath(a);
    if (aTarget) {
      const remIdx = isInsideRemovedRange(aTarget.path, aTarget.root, b);
      if (remIdx !== -1) {
        const nextRemoved = b.removed.slice();
        nextRemoved[remIdx] = applyRelativeStepToRemovedNode(
          nextRemoved[remIdx],
          a,
          b.path.length + 1
        );
        return {
          aPrime: [],
          bPrime: [{ ...b, removed: nextRemoved }],
        };
      }
    }
  }
  if (a.kind === 'spliceChildren' && a.removed.length > 0) {
    const bTarget = getStepTargetPath(b);
    if (bTarget) {
      const remIdx = isInsideRemovedRange(bTarget.path, bTarget.root, a);
      if (remIdx !== -1) {
        const nextRemoved = a.removed.slice();
        nextRemoved[remIdx] = applyRelativeStepToRemovedNode(
          nextRemoved[remIdx],
          b,
          a.path.length + 1
        );
        return {
          aPrime: [{ ...a, removed: nextRemoved }],
          bPrime: [],
        };
      }
    }
  }

  // 7. spliceText vs splitNode (same root, same path)
  if (
    a.kind === 'spliceText' &&
    b.kind === 'splitNode' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const res = transformSpliceTextAgainstSplit(a, b, aWinsTie);
    return { aPrime: res.textPrime, bPrime: res.splitPrime };
  }
  if (
    a.kind === 'splitNode' &&
    b.kind === 'spliceText' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const res = transformSpliceTextAgainstSplit(b, a, !aWinsTie);
    return { aPrime: res.splitPrime, bPrime: res.textPrime };
  }

  // 8. spliceText vs joinNodes (same root, on joined right leaf or left leaf)
  if (a.kind === 'spliceText' && b.kind === 'joinNodes' && a.root === b.root) {
    if (pathEquals(a.path, b.path)) {
      return {
        aPrime: [
          {
            ...a,
            offset: a.offset + b.position,
            path: leftSiblingPath(b.path),
          },
        ],
        bPrime: [b],
      };
    }
    if (isImmediateLeftSibling(a.path, b.path)) {
      const delta = a.insert.length - a.removed.length;
      return {
        aPrime: [a],
        bPrime: [{ ...b, position: b.position + delta }],
      };
    }
  }
  if (a.kind === 'joinNodes' && b.kind === 'spliceText' && a.root === b.root) {
    if (pathEquals(b.path, a.path)) {
      return {
        aPrime: [a],
        bPrime: [
          {
            ...b,
            offset: b.offset + a.position,
            path: leftSiblingPath(a.path),
          },
        ],
      };
    }
    if (isImmediateLeftSibling(b.path, a.path)) {
      const delta = b.insert.length - b.removed.length;
      return {
        aPrime: [{ ...a, position: a.position + delta }],
        bPrime: [b],
      };
    }
  }

  // 9. splitNode vs splitNode (same root, same path)
  if (
    a.kind === 'splitNode' &&
    b.kind === 'splitNode' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    if (a.position < b.position || (a.position === b.position && aWinsTie)) {
      return {
        aPrime: [a],
        bPrime: [
          {
            ...b,
            path: rightSiblingPath(b.path),
            position: b.position - a.position,
          },
        ],
      };
    }
    return {
      aPrime: [
        {
          ...a,
          path: rightSiblingPath(a.path),
          position: a.position - b.position,
        },
      ],
      bPrime: [b],
    };
  }

  // 10. joinNodes vs joinNodes (same root)
  if (a.kind === 'joinNodes' && b.kind === 'joinNodes' && a.root === b.root) {
    if (pathEquals(a.path, b.path)) {
      return { aPrime: [], bPrime: [] };
    }
    if (isImmediateLeftSibling(a.path, b.path)) {
      return {
        aPrime: [a],
        bPrime: [
          {
            ...b,
            path: leftSiblingPath(b.path),
            position: a.position + b.position,
          },
        ],
      };
    }
    if (isImmediateLeftSibling(b.path, a.path)) {
      return {
        aPrime: [
          {
            ...a,
            path: leftSiblingPath(a.path),
            position: b.position + a.position,
          },
        ],
        bPrime: [b],
      };
    }
  }

  // 11. splitNode vs joinNodes (same root, adjacent or same path)
  if (a.kind === 'splitNode' && b.kind === 'joinNodes' && a.root === b.root) {
    if (isImmediateLeftSibling(a.path, b.path)) {
      return {
        aPrime: [a],
        bPrime: [
          {
            ...b,
            path: rightSiblingPath(b.path),
            position: Math.max(0, b.position - a.position),
          },
        ],
      };
    }
    if (pathEquals(a.path, b.path)) {
      return {
        aPrime: [
          {
            ...a,
            path: leftSiblingPath(b.path),
            position: b.position + a.position,
          },
        ],
        bPrime: [b],
      };
    }
  }
  if (a.kind === 'joinNodes' && b.kind === 'splitNode' && a.root === b.root) {
    if (isImmediateLeftSibling(b.path, a.path)) {
      return {
        aPrime: [
          {
            ...a,
            path: rightSiblingPath(a.path),
            position: Math.max(0, a.position - b.position),
          },
        ],
        bPrime: [b],
      };
    }
    if (pathEquals(b.path, a.path)) {
      return {
        aPrime: [a],
        bPrime: [
          {
            ...b,
            path: leftSiblingPath(a.path),
            position: a.position + b.position,
          },
        ],
      };
    }
  }

  // 12. moveNode vs moveNode (including nested moves and mutual cycles)
  if (a.kind === 'moveNode' && b.kind === 'moveNode') {
    const aNoop = a.fromRoot === a.toRoot && pathEquals(a.from, a.to);
    const bNoop = b.fromRoot === b.toRoot && pathEquals(b.from, b.to);
    if (aNoop && bNoop) return { aPrime: [], bPrime: [] };
    if (aNoop) return { aPrime: [], bPrime: [b] };
    if (bNoop) return { aPrime: [a], bPrime: [] };

    if (a.fromRoot === b.fromRoot && pathEquals(a.from, b.from)) {
      if (aWinsTie) {
        return {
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
        };
      }
      return {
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

    // Mutual cycle detection: a moves into b's subtree AND b moves into a's subtree!
    const aInS = moveTargetInS(a);
    const bInS = moveTargetInS(b);
    const aIntoB =
      a.toRoot === b.fromRoot &&
      (pathEquals(aInS.parent, b.from) || pathIsAncestor(b.from, aInS.parent));
    const bIntoA =
      b.toRoot === a.fromRoot &&
      (pathEquals(bInS.parent, a.from) || pathIsAncestor(a.from, bInS.parent));
    if (aIntoB && bIntoA) {
      if (aWinsTie) {
        return {
          aPrime: [invertStep(b), a],
          bPrime: [],
        };
      }
      return {
        aPrime: [],
        bPrime: [invertStep(a), b],
      };
    }

    const aFrom = mapPath(a.from, b, a.fromRoot);
    const bFrom = mapPath(b.from, a, b.fromRoot);
    if (!aFrom || !bFrom) {
      return {
        aPrime: aFrom ? [{ ...a, from: aFrom }] : [],
        bPrime: bFrom ? [{ ...b, from: bFrom }] : [],
      };
    }
    const aFromRoot =
      a.fromRoot === b.fromRoot && pathIsAncestor(b.from, a.from)
        ? b.toRoot
        : a.fromRoot;
    const bFromRoot =
      b.fromRoot === a.fromRoot && pathIsAncestor(a.from, b.from)
        ? a.toRoot
        : b.fromRoot;

    const aTarget = mapMoveTargetAcrossMove(a, b, aFrom, aFromRoot, aWinsTie);
    const bTarget = mapMoveTargetAcrossMove(b, a, bFrom, bFromRoot, !aWinsTie);
    return {
      aPrime: [
        {
          from: aFrom,
          ...(aFromRoot !== undefined ? { fromRoot: aFromRoot } : {}),
          kind: 'moveNode',
          to: aTarget.to,
          ...(aTarget.toRoot !== undefined ? { toRoot: aTarget.toRoot } : {}),
        },
      ],
      bPrime: [
        {
          from: bFrom,
          ...(bFromRoot !== undefined ? { fromRoot: bFromRoot } : {}),
          kind: 'moveNode',
          to: bTarget.to,
          ...(bTarget.toRoot !== undefined ? { toRoot: bTarget.toRoot } : {}),
        },
      ],
    };
  }

  // 13. recordOp vs recordOp (same collection, same id -> later writer wins LWW)
  if (
    a.kind === 'recordOp' &&
    b.kind === 'recordOp' &&
    a.collection === b.collection &&
    a.id === b.id
  ) {
    if (!aWinsTie) {
      return {
        aPrime: [{ ...a, prev: b.next }],
        bPrime: [],
      };
    }
    return {
      aPrime: [],
      bPrime: [{ ...b, prev: a.next }],
    };
  }

  // 14. setProps / setLeafMarks / setMeta on same target -> per-key LWW
  if (
    a.kind === 'setProps' &&
    b.kind === 'setProps' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const { aPatch, bPatch } = transformPatchPair(
      a.prev,
      a.next,
      b.prev,
      b.next,
      aWinsTie
    );
    return {
      aPrime: aPatch ? [{ ...a, next: aPatch.next, prev: aPatch.prev }] : [],
      bPrime: bPatch ? [{ ...b, next: bPatch.next, prev: bPatch.prev }] : [],
    };
  }
  if (
    a.kind === 'setLeafMarks' &&
    b.kind === 'setLeafMarks' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    const { aPatch, bPatch } = transformPatchPair(
      a.prev,
      a.next,
      b.prev,
      b.next,
      aWinsTie
    );
    return {
      aPrime: aPatch ? [{ ...a, next: aPatch.next, prev: aPatch.prev }] : [],
      bPrime: bPatch ? [{ ...b, next: bPatch.next, prev: bPatch.prev }] : [],
    };
  }
  if (a.kind === 'setMeta' && b.kind === 'setMeta') {
    const { aPatch, bPatch } = transformPatchPair(
      a.prev,
      a.next,
      b.prev,
      b.next,
      aWinsTie
    );
    return {
      aPrime: aPatch ? [{ ...a, next: aPatch.next, prev: aPatch.prev }] : [],
      bPrime: bPatch ? [{ ...b, next: bPatch.next, prev: bPatch.prev }] : [],
    };
  }

  // 15. rootOp vs rootOp on same root
  if (
    a.kind === 'rootOp' &&
    b.kind === 'rootOp' &&
    a.root === b.root &&
    a.op === b.op
  ) {
    return !aWinsTie
      ? { aPrime: [{ ...a, prev: b.next }], bPrime: [] }
      : { aPrime: [], bPrime: [{ ...b, prev: a.next }] };
  }

  // 16. General independent structural path mapping
  return {
    aPrime: transformSingleStepOverRemote(a, b),
    bPrime: transformSingleStepOverRemote(b, a),
  };
}

/**
 * Symmetric 2D OT transform of two concurrent step sequences from the same base state.
 * Preserves TP-1: apply(apply(S, bSteps), aPrime) === apply(apply(S, aSteps), bPrime).
 * When `aWinsTie` is true, `aSteps` is ordered before `bSteps` on ties.
 */
export function transformStepLists(
  aSteps: readonly Step[],
  bSteps: readonly Step[],
  aWinsTie: boolean
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  let curB: Step[] = bSteps.slice();
  const finalA: Step[] = [];

  for (const aStep of aSteps) {
    let curA: Step[] = [aStep];
    const nextB: Step[] = [];
    for (const bStep of curB) {
      let bPieces: Step[] = [bStep];
      const nextA: Step[] = [];
      for (const aPiece of curA) {
        let aSub: Step[] = [aPiece];
        const nextBPieces: Step[] = [];
        for (const bPiece of bPieces) {
          const nextASub: Step[] = [];
          let bSub: Step[] = [bPiece];
          for (const ai of aSub) {
            const nextBSub: Step[] = [];
            for (const bi of bSub) {
              const { aPrime, bPrime } = transformStepPair(ai, bi, aWinsTie);
              nextASub.push(...aPrime);
              nextBSub.push(...bPrime);
            }
            bSub = nextBSub;
          }
          aSub = nextASub;
          nextBPieces.push(...bSub);
        }
        nextA.push(...aSub);
        bPieces = nextBPieces;
      }
      curA = nextA;
      nextB.push(...bPieces);
    }
    finalA.push(...curA);
    curB = nextB;
  }

  return { aPrime: finalA, bPrime: curB };
}

export function rebaseStepsOverRemote(
  localSteps: readonly Step[],
  remoteSteps: readonly Step[],
  localWinsTie: boolean
): Step[] {
  return transformStepLists(localSteps, remoteSteps, localWinsTie).aPrime;
}
