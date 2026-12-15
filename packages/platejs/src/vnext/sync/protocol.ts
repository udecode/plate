import { cloneValue, type Step, transformTextSplice } from '../core';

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
    return JSON.parse(cipher.decrypt(envelope.encryptedPayload)) as Step[];
  }
  return envelope.steps;
}

export function rebaseStepsOverRemote(
  localSteps: readonly Step[],
  remoteSteps: readonly Step[],
  localWinsTie: boolean
): Step[] {
  let out: Step[] = localSteps.slice();
  for (const remote of remoteSteps) {
    if (remote.kind !== 'spliceText') continue;
    const nextOut: Step[] = [];
    for (const local of out) {
      if (
        local.kind === 'spliceText' &&
        local.root === remote.root &&
        local.path.length === remote.path.length &&
        local.path.every((v, i) => v === remote.path[i])
      ) {
        const transformed = transformTextSplice(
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
          localWinsTie
        );
        for (const t of transformed) {
          nextOut.push({
            insert: t.insert,
            kind: 'spliceText',
            offset: t.offset,
            path: local.path,
            removed: local.removed.slice(0, t.remove),
            ...(local.root !== undefined ? { root: local.root } : {}),
          });
        }
      } else {
        nextOut.push(local);
      }
    }
    out = nextOut;
  }
  return out;
}
