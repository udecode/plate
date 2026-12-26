import { cloneValue, type Descendant, type Path, type Step } from '../core';
import { validateStep } from '../core/step-validate';

/** Symbol registering the Eg-walker branch constructor for `platejs/sync/local` interop. */
export const EG_WALKER_CTOR =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.egWalkerCtor');

/** Version 4 sync wire envelope carrying plaintext steps or ciphertext. */
export interface WireEnvelopeV4 {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly change?: unknown;
  readonly clientBaseRevision?: number;
  readonly clientSeq: number;
  readonly encryptedPayload?: string;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly originalSteps?: readonly Step[];
  readonly revision?: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
  readonly version: 4;
  readonly [key: string]: unknown;
}

/** Synchronous end-to-end encryption cipher for sync wire envelopes. */
export interface E2EECipher {
  readonly decrypt: (ciphertext: string, aad: string) => string;
  readonly encrypt: (plaintext: string, aad: string) => string;
}

/** Asynchronous end-to-end encryption cipher for sync wire envelopes. */
export interface AsyncE2EECipher {
  readonly decrypt: (ciphertext: string, aad: string) => Promise<string>;
  readonly encrypt: (plaintext: string, aad: string) => Promise<string>;
}

const WIRE_STEP_OPTIONS = {
  allowBuiltIns: false,
  allowSetSelection: false,
  maxNodeDepth: 64,
  maxPathDepth: 64,
  maxPropDepth: 16,
} as const;

/** Returns true when `steps` is an array of valid vNext wire steps. */
export function isValidWireSteps(steps: unknown): steps is readonly Step[] {
  if (!Array.isArray(steps)) return false;
  for (let i = 0; i < steps.length; i += 1) {
    if (!Object.hasOwn(steps, i)) return false;
    if (validateStep(steps[i], WIRE_STEP_OPTIONS) !== null) return false;
  }
  return true;
}

/** Strictly validates an array of wire steps before server admission or remote apply. */
export function validateWireSteps(steps: unknown): readonly Step[] {
  if (!Array.isArray(steps)) {
    throw new Error('Invalid wire steps: expected array');
  }
  for (let i = 0; i < steps.length; i += 1) {
    if (!Object.hasOwn(steps, i)) {
      throw new Error(`Invalid wire step at index ${i}: sparse array hole`);
    }
    const err = validateStep(steps[i], WIRE_STEP_OPTIONS);
    if (err !== null) {
      throw new Error(`Invalid wire step at index ${i}: ${err}`);
    }
  }
  return steps as readonly Step[];
}

/** Returns true when `value` has the minimal v4 sync wire envelope shape. */
export function isWireEnvelopeV4(value: unknown): value is WireEnvelopeV4 {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 4 &&
    typeof rec.actorId === 'string' &&
    typeof rec.clientSeq === 'number'
  );
}

/** Returns true when a wire envelope carries an encrypted payload. */
export function isEncryptedEnvelope(envelope: WireEnvelopeV4): boolean {
  return (
    typeof envelope.encryptedPayload === 'string' &&
    envelope.encryptedPayload.length > 0
  );
}

/** Builds the canonical AAD string binding actor, sequence, and base revision. */
export function wireAad(
  actorId: string,
  clientSeq: number,
  baseRevision: number
): string {
  return `v4:${actorId}:${clientSeq}:${baseRevision}`;
}

function getEncryptedPayloadOrNull(
  envelope: WireEnvelopeV4
): { readonly aad: string; readonly payload: string } | null {
  if (
    !Object.hasOwn(envelope, 'encryptedPayload') ||
    envelope.encryptedPayload === undefined
  ) {
    return null;
  }
  if (
    typeof envelope.encryptedPayload !== 'string' ||
    envelope.encryptedPayload.length === 0
  ) {
    throw new Error('Invalid wire encryptedPayload: expected non-empty string');
  }
  return {
    aad: wireAad(
      envelope.actorId,
      envelope.clientSeq,
      envelope.clientBaseRevision ?? envelope.baseRevision
    ),
    payload: envelope.encryptedPayload,
  };
}

function buildEncryptedEnvelope(
  params: {
    readonly actorId: string;
    readonly baseRevision: number;
    readonly clientSeq: number;
    readonly timestamp: number;
  },
  encryptedPayload: string,
  label: string
): WireEnvelopeV4 {
  if (typeof encryptedPayload !== 'string' || encryptedPayload.length === 0) {
    throw new Error(`${label} returned empty encryptedPayload`);
  }
  return {
    actorId: params.actorId,
    baseRevision: params.baseRevision,
    clientSeq: params.clientSeq,
    encryptedPayload,
    steps: [],
    timestamp: params.timestamp,
    version: 4,
  };
}

/** Packs validated editor steps into a plaintext or encrypted v4 envelope. */
export function packWireV4(params: {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly cipher?: E2EECipher;
  readonly clientSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp?: number;
}): WireEnvelopeV4 {
  const { actorId, baseRevision, cipher, clientSeq, steps } = params;
  const timestamp = params.timestamp ?? Date.now();
  const filtered = steps.filter((s) => s.kind !== 'setSelection');
  validateWireSteps(filtered);
  if (cipher) {
    const aad = wireAad(actorId, clientSeq, baseRevision);
    return buildEncryptedEnvelope(
      { actorId, baseRevision, clientSeq, timestamp },
      cipher.encrypt(JSON.stringify(filtered), aad),
      'E2EE cipher'
    );
  }
  return {
    actorId,
    baseRevision,
    clientSeq,
    steps: cloneValue(filtered),
    timestamp,
    version: 4,
  };
}

/** Unpacks and validates editor steps from a v4 wire envelope. */
export function unpackWireV4(
  envelope: WireEnvelopeV4,
  cipher?: E2EECipher
): readonly Step[] {
  const enc = getEncryptedPayloadOrNull(envelope);
  if (enc) {
    if (!cipher) {
      throw new Error(
        'Encrypted wire envelope requires an E2EECipher to unpack'
      );
    }
    const parsed: unknown = JSON.parse(cipher.decrypt(enc.payload, enc.aad));
    return cloneValue(validateWireSteps(parsed));
  }
  return cloneValue(validateWireSteps(envelope.steps));
}

/** Asynchronously encrypts and packs validated steps into a v4 wire envelope. */
export async function packWireV4Async(params: {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly cipher: AsyncE2EECipher;
  readonly clientSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp?: number;
}): Promise<WireEnvelopeV4> {
  const { actorId, baseRevision, cipher, clientSeq, steps } = params;
  const timestamp = params.timestamp ?? Date.now();
  const filtered = steps.filter((s) => s.kind !== 'setSelection');
  validateWireSteps(filtered);
  const aad = wireAad(actorId, clientSeq, baseRevision);
  return buildEncryptedEnvelope(
    { actorId, baseRevision, clientSeq, timestamp },
    await cipher.encrypt(JSON.stringify(filtered), aad),
    'Async E2EE cipher'
  );
}

/** Asynchronously decrypts and validates steps from a v4 wire envelope. */
export async function unpackWireV4Async(
  envelope: WireEnvelopeV4,
  cipher: AsyncE2EECipher
): Promise<readonly Step[]> {
  const enc = getEncryptedPayloadOrNull(envelope);
  if (enc) {
    const parsed: unknown = JSON.parse(
      await cipher.decrypt(enc.payload, enc.aad)
    );
    return cloneValue(validateWireSteps(parsed));
  }
  return cloneValue(validateWireSteps(envelope.steps));
}

/** Serializes a v4 wire envelope to a JSON string. */
export function serializeWireEnvelope(envelope: WireEnvelopeV4): string {
  return JSON.stringify(envelope);
}

/** Parses and validates a JSON string as a v4 wire envelope. */
export function deserializeWireEnvelope(raw: string): WireEnvelopeV4 {
  const parsed = JSON.parse(raw) as WireEnvelopeV4;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 4) {
    throw new Error('Invalid WireEnvelopeV4 payload');
  }
  return parsed;
}

export type { Descendant, Path };
