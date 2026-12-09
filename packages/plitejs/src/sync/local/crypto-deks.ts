import {
  encodeInjectiveFields,
  fromBase64Url,
  sha256HexBytes,
  toBase64Url,
  toCryptoBytes,
} from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import {
  DOMAIN_DEK_SLOT_AAD,
  DOMAIN_DEK_SLOT_KEY,
  DOMAIN_DEK_SLOT_SIG,
  UTF8_DECODER,
  UTF8_ENCODER,
  type DeviceIdentity,
  type E2eeEpochMember,
  type E2eeMemberRole,
  type KeyEpochId,
  type KeyEpochRecord,
  type UnreadableEnvelopeReason,
  type VerifiedKeyEpochGraph,
  canonicalJsonString,
  epochKeyRoleCache,
  getSubtle,
  isNonEmptyString,
  isValidKeyEpochId,
  verifyEd25519,
} from './crypto-identity';
import { LocalSyncError } from './errors';

/** Unwrapped retention-bucket DEK bound to a single key epoch and retention bucket. */
export type ShreddableRetentionDek = Readonly<{
  dekId: string;
  dekKey: CryptoKey;
  rawKeyDigest: string;
  retentionBucket: string;
}>;

/** Persisted epoch-wrapped write-once DEK slot for NIST SP 800-88 Rev. 2 cryptographic erasure. */
export type ShreddableDekSlot = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  dekId: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  retentionBucket: string;
  salt: string;
  sig: string;
  spaceId: string;
  version: 1;
  wrappedKey: string;
  writerDeviceId: string;
}>;

/** Resolver callback supplied to `decryptEnvelope` for v2 shreddable-DEK envelopes. */
export type ResolveEnvelopeDek = (
  ref: Readonly<{
    dekId: string;
    epochId: KeyEpochId;
    epochKey: CryptoKey;
    retentionBucket: string;
  }>
) => Promise<CryptoKey | 'shredded' | null> | CryptoKey | 'shredded' | null;

const VALID_DEK_OR_BUCKET_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;

/** Check whether a value is a valid retention bucket identifier for shreddable DEK scoping. */
export const isValidRetentionBucket = (value: unknown): value is string =>
  typeof value === 'string' && VALID_DEK_OR_BUCKET_PATTERN.test(value);

/** Check whether a value is a valid data encryption key identifier for v2 envelopes and DEK slots. */
export const isValidDekId = (value: unknown): value is string =>
  typeof value === 'string' && VALID_DEK_OR_BUCKET_PATTERN.test(value);

/** Type guard verifying that a value has the signed v1 persisted shreddable DEK slot shape. */
export const isShreddableDekSlot = (
  value: unknown
): value is ShreddableDekSlot =>
  isPlainObject(value) &&
  value.version === 1 &&
  value.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
  isValidDekId(value.dekId) &&
  isNonEmptyString(value.docId) &&
  isValidKeyEpochId(value.epochId) &&
  isNonEmptyString(value.iv) &&
  isValidRetentionBucket(value.retentionBucket) &&
  isNonEmptyString(value.salt) &&
  isNonEmptyString(value.sig) &&
  isNonEmptyString(value.spaceId) &&
  isNonEmptyString(value.wrappedKey) &&
  isNonEmptyString(value.writerDeviceId);

export const resolveEpochMembersForSignature = (
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): readonly E2eeEpochMember[] | null => {
  if (Array.isArray(membersOrGraph)) {
    return membersOrGraph;
  }
  if (membersOrGraph && 'membersByEpochId' in membersOrGraph) {
    return membersOrGraph.membersByEpochId.get(epochRecord.epochId) ?? null;
  }
  if (epochRecord.depth === 0) {
    const adds: E2eeEpochMember[] = [];
    let idx = 0;

    for (const op of epochRecord.ops) {
      if (op.kind === 'add') {
        adds.push({
          agreementPublicKey: op.member.agreementPublicKey,
          algorithm: 'ed25519-x25519',
          deviceId: op.member.deviceId,
          leafIndex: idx,
          role: op.member.role,
          signingPublicKey: op.member.signingPublicKey,
        });
        idx += 1;
      }
    }

    return adds;
  }

  return null;
};

const dekSlotKeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_DEK_SLOT_KEY,
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    writerDeviceId,
  ]);

const dekSlotAadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_DEK_SLOT_AAD,
    '1',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    writerDeviceId,
    salt,
  ]);

const dekSlotSignatureBytes = (
  slot: Omit<ShreddableDekSlot, 'sig'>
): Uint8Array<ArrayBuffer> =>
  toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_DEK_SLOT_SIG}${canonicalJsonString({
        algorithm: slot.algorithm,
        dekId: slot.dekId,
        docId: slot.docId,
        epochId: slot.epochId,
        iv: slot.iv,
        retentionBucket: slot.retentionBucket,
        salt: slot.salt,
        spaceId: slot.spaceId,
        version: slot.version,
        wrappedKey: slot.wrappedKey,
        writerDeviceId: slot.writerDeviceId,
      })}`
    )
  );

/**
 * Generates a fresh 256-bit shreddable retention DEK and wraps it under `epochKey` into an
 * authenticated write-once `ShreddableDekSlot` bound to `(spaceId, docId, epochId, retentionBucket, dekId)`.
 */
export const createShreddableDekSlot = async (
  options: Readonly<{
    dekId?: string;
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    members?: readonly E2eeEpochMember[];
    retentionBucket?: string;
    spaceId: string;
  }>
): Promise<
  Readonly<{ dek: ShreddableRetentionDek; slot: ShreddableDekSlot }>
> => {
  const { docId, epochKey, epochRecord, identity, spaceId } = options;
  const retentionBucket = options.retentionBucket ?? 'default';

  if (!isValidRetentionBucket(retentionBucket)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid retentionBucket "${String(retentionBucket)}".`
    );
  }
  if (epochRecord.spaceId !== spaceId || epochRecord.docId !== docId) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'epochRecord does not match DEK slot (spaceId, docId).'
    );
  }

  let writerRole: E2eeMemberRole | null = null;

  if (options.members) {
    writerRole =
      options.members.find((m) => m.deviceId === identity.deviceId)?.role ??
      null;
  } else {
    const cached = epochKeyRoleCache.get(epochKey);

    if (
      cached &&
      cached.deviceId === identity.deviceId &&
      cached.epochId === epochRecord.epochId
    ) {
      writerRole = cached.role;
    } else if (epochRecord.depth === 0) {
      for (const op of epochRecord.ops) {
        if (op.kind === 'add' && op.member.deviceId === identity.deviceId) {
          writerRole = op.member.role;
          break;
        }
      }
    }
  }
  if (writerRole !== null && writerRole !== 'admin' && writerRole !== 'edit') {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${identity.deviceId}" lacks write role in epoch ${epochRecord.epochId}.`
    );
  }

  const randomSuffix = new Uint8Array(12);
  const rawDekBytes = new Uint8Array(32);
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);

  crypto.getRandomValues(randomSuffix);
  crypto.getRandomValues(rawDekBytes);
  crypto.getRandomValues(saltBytes);
  crypto.getRandomValues(ivBytes);

  const dekId = options.dekId ?? `dek-${toBase64Url(randomSuffix)}`;

  if (!isValidDekId(dekId)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid dekId "${String(dekId)}".`
    );
  }

  const subtle = getSubtle();
  const [rawKeyDigest, dekKey] = await Promise.all([
    sha256HexBytes(rawDekBytes),
    subtle.importKey('raw', toCryptoBytes(rawDekBytes), 'HKDF', false, [
      'deriveKey',
      'deriveBits',
    ]),
  ]);

  const salt = toBase64Url(saltBytes);
  const iv = toBase64Url(ivBytes);
  const info = dekSlotKeyInfo(
    spaceId,
    docId,
    epochRecord.epochId,
    retentionBucket,
    dekId,
    identity.deviceId
  );
  const aad = dekSlotAadBytes(
    spaceId,
    docId,
    epochRecord.epochId,
    retentionBucket,
    dekId,
    identity.deviceId,
    salt
  );
  const wrapKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info,
      name: 'HKDF',
      salt: toCryptoBytes(saltBytes),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const wrappedRaw = new Uint8Array(
    await subtle.encrypt(
      { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
      wrapKey,
      toCryptoBytes(rawDekBytes)
    )
  );
  rawDekBytes.fill(0);

  const unsigned: Omit<ShreddableDekSlot, 'sig'> = {
    algorithm: 'aes-256-gcm+hkdf+ed25519',
    dekId,
    docId,
    epochId: epochRecord.epochId,
    iv,
    retentionBucket,
    salt,
    spaceId,
    version: 1,
    wrappedKey: toBase64Url(wrappedRaw),
    writerDeviceId: identity.deviceId,
  };
  const sigRaw = new Uint8Array(
    await subtle.sign(
      'Ed25519',
      identity.signingKeyPair.privateKey,
      dekSlotSignatureBytes(unsigned)
    )
  );

  return Object.freeze({
    dek: Object.freeze({
      dekId,
      dekKey,
      rawKeyDigest,
      retentionBucket,
    }),
    slot: Object.freeze({
      ...unsigned,
      sig: toBase64Url(sigRaw),
    }),
  });
};

/** Verifies Ed25519 signature and writer write-role on a `ShreddableDekSlot` without unwrapping it. */
export const verifyShreddableDekSlotSignature = async (
  slot: ShreddableDekSlot,
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): Promise<
  | Readonly<{ ok: true; role: 'admin' | 'edit' }>
  | Readonly<{
      ok: false;
      reason: 'invalid-signature' | 'unauthorized' | 'unsupported-version';
    }>
> => {
  if (!isShreddableDekSlot(slot)) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    slot.spaceId !== epochRecord.spaceId ||
    slot.docId !== epochRecord.docId ||
    slot.epochId !== epochRecord.epochId
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const members = resolveEpochMembersForSignature(epochRecord, membersOrGraph);

  if (!members) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }
  const member = members.find((m) => m.deviceId === slot.writerDeviceId);

  if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }
  const saltBytes = fromBase64Url(slot.salt);
  const ivBytes = fromBase64Url(slot.iv);
  const wrappedBytes = fromBase64Url(slot.wrappedKey);

  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !wrappedBytes ||
    wrappedBytes.byteLength < 16
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const { sig, ...unsigned } = slot;
  const valid = await verifyEd25519(
    member.signingPublicKey,
    sig,
    dekSlotSignatureBytes(unsigned)
  );

  if (!valid) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  return Object.freeze({ ok: true, role: member.role });
};

/** Unwraps an authenticated `ShreddableDekSlot` using `epochKey`. */
export const unwrapShreddableDekSlot = async (
  options: Readonly<{
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    expectedDocId: string;
    expectedSpaceId: string;
    membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph;
    slot: ShreddableDekSlot;
  }>
): Promise<
  | Readonly<{ dek: ShreddableRetentionDek; ok: true }>
  | Readonly<{ ok: false; reason: UnreadableEnvelopeReason }>
> => {
  const {
    epochKey,
    epochRecord,
    expectedDocId,
    expectedSpaceId,
    membersOrGraph,
    slot,
  } = options;

  if (slot.spaceId !== expectedSpaceId || slot.docId !== expectedDocId) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const sigCheck = await verifyShreddableDekSlotSignature(
    slot,
    epochRecord,
    membersOrGraph
  );

  if (!sigCheck.ok) return sigCheck;

  const saltBytes = fromBase64Url(slot.salt);
  const ivBytes = fromBase64Url(slot.iv);
  const wrappedBytes = fromBase64Url(slot.wrappedKey);

  if (!saltBytes || !ivBytes || !wrappedBytes) {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }

  try {
    const subtle = getSubtle();
    const wrapKey = await subtle.deriveKey(
      {
        hash: 'SHA-256',
        info: dekSlotKeyInfo(
          slot.spaceId,
          slot.docId,
          slot.epochId,
          slot.retentionBucket,
          slot.dekId,
          slot.writerDeviceId
        ),
        name: 'HKDF',
        salt: toCryptoBytes(saltBytes),
      },
      epochKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const rawDekBytes = new Uint8Array(
      await subtle.decrypt(
        {
          additionalData: dekSlotAadBytes(
            slot.spaceId,
            slot.docId,
            slot.epochId,
            slot.retentionBucket,
            slot.dekId,
            slot.writerDeviceId,
            slot.salt
          ),
          iv: toCryptoBytes(ivBytes),
          name: 'AES-GCM',
        },
        wrapKey,
        toCryptoBytes(wrappedBytes)
      )
    );

    if (rawDekBytes.byteLength !== 32) {
      rawDekBytes.fill(0);

      return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
    }
    const rawKeyDigest = await sha256HexBytes(rawDekBytes);
    const dekKey = await subtle.importKey(
      'raw',
      toCryptoBytes(rawDekBytes),
      'HKDF',
      false,
      ['deriveKey', 'deriveBits']
    );
    rawDekBytes.fill(0);

    return Object.freeze({
      dek: Object.freeze({
        dekId: slot.dekId,
        dekKey,
        rawKeyDigest,
        retentionBucket: slot.retentionBucket,
      }),
      ok: true,
    });
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }
};

export const encodeJsonBytes = (value: unknown): Uint8Array =>
  UTF8_ENCODER.encode(canonicalJsonString(value));

/** Decodes UTF-8 JSON bytes safely, returning `null` on malformed input. */
export const decodeJsonBytes = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }
};
