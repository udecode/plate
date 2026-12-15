import {
  cloneValue,
  isSafeObjectKey,
  mapPath,
  type Path,
  pathEquals,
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

function rebaseStepPathOverRemote(step: Step, remote: Step): Step {
  if (
    remote.kind !== 'spliceChildren' &&
    remote.kind !== 'moveNode' &&
    remote.kind !== 'splitNode' &&
    remote.kind !== 'joinNodes'
  ) {
    return step;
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
      if (step.root !== remRoot) return step;
      if (
        step.kind === 'spliceChildren' &&
        remote.kind === 'spliceChildren' &&
        pathEquals(step.path, remote.path)
      ) {
        if (remote.index <= step.index) {
          return {
            ...step,
            index: Math.max(
              remote.index,
              step.index + remote.insert.length - remote.removed.length
            ),
          };
        }
        return step;
      }
      const mapped = mapPath(step.path, remote);
      return mapped ? { ...step, path: mapped } : step;
    }
    case 'moveNode': {
      const remRoot =
        remote.kind === 'moveNode' ? remote.fromRoot : remote.root;
      const nextFrom =
        step.fromRoot === remRoot
          ? (mapPath(step.from, remote) ?? step.from)
          : step.from;
      const nextTo =
        step.toRoot === remRoot
          ? (mapPath(step.to, remote) ?? step.to)
          : step.to;
      return { ...step, from: nextFrom, to: nextTo };
    }
    default: {
      return step;
    }
  }
}

function transformStepPair(
  local: Step,
  remote: Step,
  localWinsTie: boolean
): { readonly localPrime: Step[]; readonly remotePrime: Step[] } {
  if (
    local.kind === 'spliceText' &&
    remote.kind === 'spliceText' &&
    local.root === remote.root &&
    pathEquals(local.path, remote.path)
  ) {
    const localOp = {
      insert: local.insert,
      offset: local.offset,
      remove: local.removed.length,
    };
    const remoteOp = {
      insert: remote.insert,
      offset: remote.offset,
      remove: remote.removed.length,
    };
    const lTransformed = transformTextSplice(localOp, remoteOp, localWinsTie);
    const rTransformed = transformTextSplice(remoteOp, localOp, !localWinsTie);
    return {
      localPrime: lTransformed.map((t) => {
        const sliceStart = t.removedOffset ?? 0;
        return {
          insert: t.insert,
          kind: 'spliceText' as const,
          offset: t.offset,
          path: local.path,
          removed: local.removed.slice(sliceStart, sliceStart + t.remove),
          ...(local.root !== undefined ? { root: local.root } : {}),
        };
      }),
      remotePrime: rTransformed.map((t) => {
        const sliceStart = t.removedOffset ?? 0;
        return {
          insert: t.insert,
          kind: 'spliceText' as const,
          offset: t.offset,
          path: remote.path,
          removed: remote.removed.slice(sliceStart, sliceStart + t.remove),
          ...(remote.root !== undefined ? { root: remote.root } : {}),
        };
      }),
    };
  }
  return {
    localPrime: [rebaseStepPathOverRemote(local, remote)],
    remotePrime: [rebaseStepPathOverRemote(remote, local)],
  };
}

export function rebaseStepsOverRemote(
  localSteps: readonly Step[],
  remoteSteps: readonly Step[],
  localWinsTie: boolean
): Step[] {
  let curRemote: Step[] = remoteSteps.slice();
  const finalLocal: Step[] = [];

  for (const localStep of localSteps) {
    let curLocals: Step[] = [localStep];
    const nextRemote: Step[] = [];
    for (const remoteStep of curRemote) {
      let curR: Step[] = [remoteStep];
      const nextLocals: Step[] = [];
      for (const l of curLocals) {
        let lList: Step[] = [l];
        const updatedR: Step[] = [];
        for (const r of curR) {
          let rList: Step[] = [r];
          const nextLList: Step[] = [];
          for (const li of lList) {
            const nextRList: Step[] = [];
            let liPieces: Step[] = [li];
            for (const ri of rList) {
              const nextLiPieces: Step[] = [];
              let riPieces: Step[] = [ri];
              for (const lip of liPieces) {
                const nextRiPieces: Step[] = [];
                for (const rip of riPieces) {
                  const { localPrime, remotePrime } = transformStepPair(
                    lip,
                    rip,
                    localWinsTie
                  );
                  nextLiPieces.push(...localPrime);
                  nextRiPieces.push(...remotePrime);
                }
                riPieces = nextRiPieces;
              }
              liPieces = nextLiPieces;
              nextRList.push(...riPieces);
            }
            nextLList.push(...liPieces);
            rList = nextRList;
          }
          lList = nextLList;
          updatedR.push(...rList);
        }
        nextLocals.push(...lList);
        curR = updatedR;
      }
      curLocals = nextLocals;
      nextRemote.push(...curR);
    }
    finalLocal.push(...curLocals);
    curRemote = nextRemote;
  }

  return finalLocal;
}
