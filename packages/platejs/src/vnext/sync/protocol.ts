import {
  applyStep,
  cloneValue,
  type Descendant,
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
      // Later-admitted op (!winsTie) wins LWW on colliding keys so both sides converge.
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
  aWinsTie: boolean
): Path {
  const aFromParent = a.from.slice(0, -1);
  const aFromIdx = a.from[aFromParent.length];
  const aToParent = a.to.slice(0, -1);
  const aToIdx = a.to[aToParent.length];

  // Express a's target insertion gap in pre-move state S before removing a.from.
  const gapParent: Path = aToParent;
  const origGapA =
    a.fromRoot === a.toRoot &&
    pathEquals(aFromParent, aToParent) &&
    aToIdx > aFromIdx
      ? aToIdx + 1
      : aToIdx;
  let gapIdx = origGapA;

  // Map gapParent across b.
  const mappedParent =
    gapParent.length === 0
      ? []
      : (mapPath(gapParent, b, a.toRoot) ?? gapParent);
  const bFromParent = b.from.slice(0, -1);
  const bFromIdx = b.from[bFromParent.length];
  const bToParent = b.to.slice(0, -1);
  const bToIdx = b.to[bToParent.length];
  const origGapB =
    b.fromRoot === b.toRoot &&
    pathEquals(bFromParent, bToParent) &&
    bToIdx > bFromIdx
      ? bToIdx + 1
      : bToIdx;

  // Adjust gapIdx across b's removal then insertion using S-space gap order to prevent false collisions.
  if (
    b.fromRoot === a.toRoot &&
    pathEquals(bFromParent, gapParent) &&
    bFromIdx < origGapA
  ) {
    gapIdx -= 1;
  }
  if (b.toRoot === a.toRoot && pathEquals(bToParent, mappedParent)) {
    const bTargetGapInS = pathEquals(bToParent, gapParent) ? origGapB : bToIdx;
    if (bTargetGapInS < origGapA || (bTargetGapInS === origGapA && !aWinsTie)) {
      gapIdx += 1;
    }
  }

  // Convert gap in post-b state back to post-removal of aPrimeFrom.
  const aPrimeFromParent = aPrimeFrom.slice(0, -1);
  const aPrimeFromIdx = aPrimeFrom[aPrimeFromParent.length];
  if (
    a.fromRoot === a.toRoot &&
    pathEquals(aPrimeFromParent, mappedParent) &&
    aPrimeFromIdx < gapIdx
  ) {
    gapIdx -= 1;
  }

  return [...mappedParent, Math.max(0, gapIdx)];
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

  // textStep deletes across split position (tStart <= pos < tEnd)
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
      const fromParent = step.to.slice(0, -1);
      const toIdx = step.to[fromParent.length];
      let nextTo: Path | null = null;
      if (remote.kind === 'spliceChildren' && remote.root === step.toRoot) {
        if (pathEquals(fromParent, remote.path)) {
          let adjusted = toIdx;
          if (remote.index <= adjusted) {
            adjusted = Math.max(
              remote.index,
              adjusted + remote.insert.length - remote.removed.length
            );
          }
          nextTo = [...fromParent, adjusted];
        } else if (fromParent.length > 0) {
          const mappedParent = mapPath(fromParent, remote, step.toRoot);
          if (mappedParent === null) return [];
          nextTo = [...mappedParent, toIdx];
        } else {
          nextTo = step.to;
        }
      } else {
        nextTo = mapPath(step.to, remote, step.toRoot);
        if (nextTo === null) return [];
      }
      return [{ ...step, from: nextFrom, to: nextTo }];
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

  // 3. Descendant step inside a node removed by spliceChildren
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

  // 4. spliceText vs splitNode (same root, same path)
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

  // 5. spliceText vs joinNodes (same root, on joined right leaf or left leaf)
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

  // 6. splitNode vs splitNode (same root, same path)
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

  // 7. joinNodes vs joinNodes (same root)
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

  // 8. splitNode vs joinNodes (same root, adjacent or same path)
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

  // 9. moveNode vs moveNode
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
    const aFrom = mapPath(a.from, b, a.fromRoot);
    const bFrom = mapPath(b.from, a, b.fromRoot);
    if (!aFrom || !bFrom) {
      return {
        aPrime: aFrom ? [{ ...a, from: aFrom }] : [],
        bPrime: bFrom ? [{ ...b, from: bFrom }] : [],
      };
    }
    const aTo = mapMoveTargetAcrossMove(a, b, aFrom, aWinsTie);
    const bTo = mapMoveTargetAcrossMove(b, a, bFrom, !aWinsTie);
    return {
      aPrime: [{ ...a, from: aFrom, to: aTo }],
      bPrime: [{ ...b, from: bFrom, to: bTo }],
    };
  }

  // 10. recordOp vs recordOp (same collection, same id -> later writer wins LWW)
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

  // 11. setProps / setLeafMarks / setMeta on same target -> per-key LWW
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

  // 12. rootOp vs rootOp on same root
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

  // 13. General independent structural path mapping
  return {
    aPrime: transformSingleStepOverRemote(a, b),
    bPrime: transformSingleStepOverRemote(b, a),
  };
}

/**
 * Symmetric 2D OT transform of two concurrent step sequences from the same base state.
 * Preserves TP-1: apply(apply(S, bSteps), aPrime) === apply(apply(S, aSteps), bPrime).
 * When `aWinsTie` is true, `aSteps` is ordered before `bSteps` on ties (e.g. already-committed
 * server steps `aSteps` against unacked local pending steps `bSteps`).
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
