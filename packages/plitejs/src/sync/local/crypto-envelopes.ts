import {
  encodeInjectiveFields,
  fromBase64Url,
  toBase64Url,
  toCryptoBytes,
} from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import {
  isValidPeerId,
  parsePeerId,
  type VersionVector,
  versionVectorGet,
} from './coordinates';
import {
  type ResolveEnvelopeDek,
  isValidDekId,
  isValidRetentionBucket,
  resolveEpochMembersForSignature,
} from './crypto-deks';
import { ensureVerifiedGraphForEpochs } from './crypto-epoch-graph';
import { unwrapEpochKey } from './crypto-epochs';
import {
  DOMAIN_ENVELOPE_AAD,
  DOMAIN_ENVELOPE_KEY,
  DOMAIN_ENVELOPE_SIG,
  DOMAIN_ENVELOPE_V2_AAD,
  DOMAIN_ENVELOPE_V2_KEY,
  DOMAIN_ENVELOPE_V2_SIG,
  UTF8_ENCODER,
  type DeviceIdentity,
  type E2eeEpochMember,
  type E2eeMemberRole,
  type EnvelopeAuditMetadata,
  type EnvelopeLagStatus,
  type KeyEpochId,
  type KeyEpochRecord,
  type UnreadableEnvelopeReason,
  type VerifiedKeyEpochGraph,
  canonicalJsonString,
  epochKeyRoleCache,
  getSubtle,
  graphInternalsMap,
  sha256Hex,
  verifyEd25519,
} from './crypto-identity';
import { LocalSyncError } from './errors';

/** Storage chunk kind carried by an `EncryptedEnvelope`. */
export type EnvelopeKind =
  | 'blob'
  | 'inc'
  | 'shallow'
  | 'snap'
  | 'snap-chunk'
  | 'snap-manifest';

/**
 * Pure-TS WebCrypto authenticated envelope (`HKDF-SHA-256` per-envelope key +
 * `AES-256-GCM` + domain-separated `Ed25519` Encrypt-then-Sign).
 * Version 1 derives directly from `epochKey`; version 2 derives from a shreddable
 * per-`(epochId, retentionBucket, dekId)` DEK so cryptographic erasure destroys only
 * the DEK slot while keeping the epoch graph and history hashes intact.
 */
export type EncryptedEnvelopeV1 = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  ciphertext: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  kind: EnvelopeKind;
  salt: string;
  sig: string;
  spaceId: string;
  version: 1;
  writerDeviceId: string;
}>;

/** Version 2 encrypted oplog or snapshot envelope whose payload uses a shreddable retention DEK. */
export type EncryptedEnvelopeV2 = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  ciphertext: string;
  dekId: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  kind: EnvelopeKind;
  retentionBucket: string;
  salt: string;
  sig: string;
  spaceId: string;
  version: 2;
  writerDeviceId: string;
}>;

/** Signed and authenticated sync envelope in either v1 epoch-key or v2 shreddable-DEK format. */
export type EncryptedEnvelope = EncryptedEnvelopeV1 | EncryptedEnvelopeV2;

/** In-memory shreddable retention DEK bound to one `(epochId, retentionBucket, dekId)`. */

export type UnreadableEnvelope = Readonly<{
  docId: string;
  envelopeId: string;
  epochId: KeyEpochId;
  reason: UnreadableEnvelopeReason;
  writerDeviceId: string;
}>;

const envelopeKeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  writerDeviceId: string,
  kind: EnvelopeKind
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_KEY,
    spaceId,
    docId,
    epochId,
    writerDeviceId,
    kind,
  ]);

const envelopeV2KeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string,
  kind: EnvelopeKind
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_V2_KEY,
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    writerDeviceId,
    kind,
  ]);

const envelopeAadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  kind: EnvelopeKind,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_AAD,
    '1',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    kind,
    writerDeviceId,
    salt,
  ]);

const envelopeV2AadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  kind: EnvelopeKind,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_V2_AAD,
    '2',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    kind,
    writerDeviceId,
    salt,
  ]);

const envelopeSignatureBytes = (
  envelope: Omit<EncryptedEnvelopeV1, 'sig'> | Omit<EncryptedEnvelopeV2, 'sig'>
): Uint8Array<ArrayBuffer> => {
  if (envelope.version === 2) {
    return toCryptoBytes(
      UTF8_ENCODER.encode(
        `${DOMAIN_ENVELOPE_V2_SIG}${canonicalJsonString({
          algorithm: envelope.algorithm,
          ciphertext: envelope.ciphertext,
          dekId: envelope.dekId,
          docId: envelope.docId,
          epochId: envelope.epochId,
          iv: envelope.iv,
          kind: envelope.kind,
          retentionBucket: envelope.retentionBucket,
          salt: envelope.salt,
          spaceId: envelope.spaceId,
          version: envelope.version,
          writerDeviceId: envelope.writerDeviceId,
        })}`
      )
    );
  }

  return toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_ENVELOPE_SIG}${canonicalJsonString({
        algorithm: envelope.algorithm,
        ciphertext: envelope.ciphertext,
        docId: envelope.docId,
        epochId: envelope.epochId,
        iv: envelope.iv,
        kind: envelope.kind,
        salt: envelope.salt,
        spaceId: envelope.spaceId,
        version: envelope.version,
        writerDeviceId: envelope.writerDeviceId,
      })}`
    )
  );
};

export const envelopeIdOf = (envelope: EncryptedEnvelope): Promise<string> =>
  sha256Hex(canonicalJsonString(envelope));

/**
 * Encrypts and signs a plaintext payload under `epochRecord` using a fresh 128-bit
 * HKDF salt + 96-bit IV and Ed25519 Encrypt-then-Sign.
 */
export const encryptEnvelope = async (
  options: Readonly<{
    /** Optional shreddable retention DEK; when supplied emits a `version: 2` envelope. */
    dek?: Readonly<{
      dekId: string;
      dekKey: CryptoKey;
      retentionBucket: string;
    }>;
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    kind: EnvelopeKind;
    members?: readonly E2eeEpochMember[];
    plaintext: Uint8Array;
    spaceId: string;
  }>
): Promise<EncryptedEnvelope> => {
  const {
    dek,
    docId,
    epochKey,
    epochRecord,
    identity,
    kind,
    plaintext,
    spaceId,
  } = options;

  if (epochRecord.spaceId !== spaceId || epochRecord.docId !== docId) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'epochRecord does not match envelope (spaceId, docId).'
    );
  }
  if (
    dek &&
    (!isValidDekId(dek.dekId) || !isValidRetentionBucket(dek.retentionBucket))
  ) {
    throw new LocalSyncError(
      'invalid-payload',
      'Shreddable DEK requires valid dekId and retentionBucket.'
    );
  }

  // Fail fast when writer lacks `'admin' | 'edit'` role (via explicit members, cached epochKey role, or genesis ops).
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

  const subtle = getSubtle();
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);

  crypto.getRandomValues(saltBytes);
  crypto.getRandomValues(ivBytes);

  const salt = toBase64Url(saltBytes);
  const iv = toBase64Url(ivBytes);
  const info = dek
    ? envelopeV2KeyInfo(
        spaceId,
        docId,
        epochRecord.epochId,
        dek.retentionBucket,
        dek.dekId,
        identity.deviceId,
        kind
      )
    : envelopeKeyInfo(
        spaceId,
        docId,
        epochRecord.epochId,
        identity.deviceId,
        kind
      );
  const aad = dek
    ? envelopeV2AadBytes(
        spaceId,
        docId,
        epochRecord.epochId,
        dek.retentionBucket,
        dek.dekId,
        kind,
        identity.deviceId,
        salt
      )
    : envelopeAadBytes(
        spaceId,
        docId,
        epochRecord.epochId,
        kind,
        identity.deviceId,
        salt
      );
  const perEnvelopeKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info,
      name: 'HKDF',
      salt: toCryptoBytes(saltBytes),
    },
    dek ? dek.dekKey : epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const cipherRaw = new Uint8Array(
    await subtle.encrypt(
      { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
      perEnvelopeKey,
      toCryptoBytes(plaintext)
    )
  );
  const unsigned:
    | Omit<EncryptedEnvelopeV1, 'sig'>
    | Omit<EncryptedEnvelopeV2, 'sig'> = dek
    ? {
        algorithm: 'aes-256-gcm+hkdf+ed25519',
        ciphertext: toBase64Url(cipherRaw),
        dekId: dek.dekId,
        docId,
        epochId: epochRecord.epochId,
        iv,
        kind,
        retentionBucket: dek.retentionBucket,
        salt,
        spaceId,
        version: 2,
        writerDeviceId: identity.deviceId,
      }
    : {
        algorithm: 'aes-256-gcm+hkdf+ed25519',
        ciphertext: toBase64Url(cipherRaw),
        docId,
        epochId: epochRecord.epochId,
        iv,
        kind,
        salt,
        spaceId,
        version: 1,
        writerDeviceId: identity.deviceId,
      };
  const sigRaw = new Uint8Array(
    await subtle.sign(
      'Ed25519',
      identity.signingKeyPair.privateKey,
      envelopeSignatureBytes(unsigned)
    )
  );

  return Object.freeze({
    ...unsigned,
    sig: toBase64Url(sigRaw),
  });
};

/** Verifies envelope version, writer write-role authorization, salt/IV lengths, and Ed25519 signature without holding a DEK. */
export const verifyEnvelopeSignature = async (
  envelope: EncryptedEnvelope,
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): Promise<
  | Readonly<{ ok: true; role: 'admin' | 'edit' }>
  | Readonly<{
      ok: false;
      reason: 'invalid-signature' | 'unauthorized' | 'unsupported-version';
    }>
> => {
  if (
    !isPlainObject(envelope) ||
    (envelope.version !== 1 && envelope.version !== 2) ||
    envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519'
  ) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    envelope.version === 2 &&
    (!isValidDekId(envelope.dekId) ||
      !isValidRetentionBucket(envelope.retentionBucket))
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  if (
    envelope.spaceId !== epochRecord.spaceId ||
    envelope.docId !== epochRecord.docId ||
    envelope.epochId !== epochRecord.epochId ||
    (envelope.kind !== 'inc' &&
      envelope.kind !== 'snap' &&
      envelope.kind !== 'shallow' &&
      envelope.kind !== 'snap-chunk' &&
      envelope.kind !== 'snap-manifest' &&
      envelope.kind !== 'blob')
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const members = resolveEpochMembersForSignature(epochRecord, membersOrGraph);

  if (!members) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }

  const member = members.find((m) => m.deviceId === envelope.writerDeviceId);

  if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }

  const saltBytes = fromBase64Url(envelope.salt);
  const ivBytes = fromBase64Url(envelope.iv);
  const cipherBytes = fromBase64Url(envelope.ciphertext);

  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !cipherBytes ||
    cipherBytes.byteLength < 16
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const { sig, ...unsigned } = envelope;
  const valid = await verifyEd25519(
    member.signingPublicKey,
    sig,
    envelopeSignatureBytes(unsigned)
  );

  if (!valid) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  return Object.freeze({ ok: true, role: member.role });
};

/** Evaluates causal revocation/downgrade and cutoff intersection for `envelope` against `verifiedGraph`. */
export const evaluateEnvelopeCausalAccess = (
  envelope: EncryptedEnvelope,
  verifiedGraph: VerifiedKeyEpochGraph
): Readonly<{
  audit: EnvelopeAuditMetadata;
  cutoffRequired: boolean;
  missingCutoff: boolean;
  revokedCutoff?: VersionVector;
  targetEpochExcluded: boolean;
}> => {
  const internals = graphInternalsMap.get(verifiedGraph);
  const targetEpoch = verifiedGraph.epochs.find(
    (e) => e.epochId === envelope.epochId
  );
  const headEpochIds = Object.freeze(verifiedGraph.heads.map((h) => h.epochId));
  const maxHeadDepth = verifiedGraph.latestEpoch.depth;
  const targetDepth = targetEpoch?.depth ?? 0;
  const epochLag = Math.max(0, maxHeadDepth - targetDepth);

  const convergedWriter = verifiedGraph.convergedMembers.find(
    (m) => m.deviceId === envelope.writerDeviceId
  );
  const writerAuthorizedAtHead =
    convergedWriter !== undefined &&
    (convergedWriter.role === 'admin' || convergedWriter.role === 'edit');

  const targetEpochExcluded = verifiedGraph.excludedEpochIds.has(
    envelope.epochId
  );

  if (!targetEpoch || targetEpochExcluded || !internals) {
    return Object.freeze({
      audit: Object.freeze({
        epochDepth: targetDepth,
        epochId: envelope.epochId,
        epochLag,
        headEpochIds,
        status: 'revoked-cutoff' as const,
        writerAuthorizedAtHead,
        writerDeviceId: envelope.writerDeviceId,
      }),
      cutoffRequired: true,
      missingCutoff: true,
      targetEpochExcluded: true,
    });
  }

  const targetAnc =
    internals.ancestorsByEpochId.get(targetEpoch.epochId) ?? new Set<string>();
  let cutoffRequired = false;
  let missingCutoff = false;
  let intersectedCutoff: VersionVector | undefined;

  // Scan ALL non-excluded epochs outside `Anc(targetEpoch) U {targetEpoch}` (descendants AND concurrent branches).
  // Capture every transition where `writerDeviceId` lost write access (revoked or downgraded to `'read'`).
  for (const other of verifiedGraph.epochs) {
    if (
      other.epochId === targetEpoch.epochId ||
      targetAnc.has(other.epochId) ||
      verifiedGraph.excludedEpochIds.has(other.epochId)
    ) {
      continue;
    }

    const otherMembers =
      verifiedGraph.membersByEpochId.get(other.epochId) ?? [];
    const otherWriter = otherMembers.find(
      (m) => m.deviceId === envelope.writerDeviceId
    );
    const otherHasWrite =
      otherWriter !== undefined &&
      (otherWriter.role === 'admin' || otherWriter.role === 'edit');

    if (otherHasWrite) continue;

    // Skip defeated revocations from cycle tie-breaks where `writerDeviceId` won seniority.
    if (
      internals.defeatedRevocations
        .get(other.epochId)
        ?.has(envelope.writerDeviceId)
    ) {
      continue;
    }

    // Only treat `other` as initiating a write-loss transition when either:
    // (a) `other.ops` explicitly revokes or downgrades `writerDeviceId` to `'read'`, OR
    // (b) every non-excluded parent of `other` still granted write access (not when a merge
    //     simply inherits an already-revoked parent branch).
    const explicitWriteLoss = other.ops.some(
      (op) =>
        (op.kind === 'revoke' && op.deviceId === envelope.writerDeviceId) ||
        (op.kind === 'set-role' &&
          op.deviceId === envelope.writerDeviceId &&
          op.role === 'read')
    );
    const nonExcludedParents = other.parentEpochIds.filter(
      (pid) => !verifiedGraph.excludedEpochIds.has(pid)
    );
    const allParentsHadWrite =
      nonExcludedParents.length > 0 &&
      nonExcludedParents.every((pid) => {
        const pm = (verifiedGraph.membersByEpochId.get(pid) ?? []).find(
          (m) => m.deviceId === envelope.writerDeviceId
        );

        return pm !== undefined && (pm.role === 'admin' || pm.role === 'edit');
      });

    if (!explicitWriteLoss && !allParentsHadWrite) continue;

    cutoffRequired = true;
    if (other.revokedCutoff === undefined) {
      missingCutoff = true;
    } else if (intersectedCutoff === undefined) {
      intersectedCutoff = other.revokedCutoff;
    } else {
      const tightened: Record<string, number> = {};

      for (const [peer, prevLimit] of Object.entries(intersectedCutoff)) {
        const nextLimit = Object.hasOwn(other.revokedCutoff, peer)
          ? other.revokedCutoff[peer]
          : 0;
        const minLimit = Math.min(prevLimit, nextLimit);

        if (minLimit > 0) tightened[peer] = minLimit;
      }
      intersectedCutoff = Object.freeze(tightened);
    }
  }

  if (!writerAuthorizedAtHead && !cutoffRequired) {
    // Fallback guard: writer lost write access at converged state via concurrent conflict.
    cutoffRequired = true;
    missingCutoff = true;
  }

  const isHead = verifiedGraph.heads.some(
    (h) => h.epochId === targetEpoch.epochId
  );
  const status: EnvelopeLagStatus = cutoffRequired
    ? 'revoked-cutoff'
    : isHead
      ? verifiedGraph.hasConcurrentHeads
        ? 'concurrent-branch'
        : 'current'
      : 'lagging';

  return Object.freeze({
    audit: Object.freeze({
      epochDepth: targetEpoch.depth,
      epochId: targetEpoch.epochId,
      epochLag,
      headEpochIds,
      status,
      writerAuthorizedAtHead,
      writerDeviceId: envelope.writerDeviceId,
    }),
    cutoffRequired,
    missingCutoff,
    ...(intersectedCutoff !== undefined
      ? { revokedCutoff: intersectedCutoff }
      : {}),
    targetEpochExcluded: false,
  });
};

/**
 * Pure deterministic envelope verification and decryption against a verified causal epoch DAG.
 * Never rejects based on `maxEpochLag` on the read path (lag is relay admission policy + audit metadata only).
 */
export const decryptEnvelope = async (
  options: Readonly<{
    allowRevokedWithCutoff?: boolean;
    envelope: EncryptedEnvelope;
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    /** Resolver for v2 shreddable-DEK envelopes. */
    resolveDek?: ResolveEnvelopeDek;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }>
): Promise<
  | Readonly<{
      audit: EnvelopeAuditMetadata;
      ok: true;
      plaintext: Uint8Array;
      revokedCutoff?: VersionVector;
      role: 'admin' | 'edit';
    }>
  | Readonly<{
      audit?: EnvelopeAuditMetadata;
      ok: false;
      reason: UnreadableEnvelopeReason;
    }>
> => {
  const { envelope, expectedDocId, expectedSpaceId, identity } = options;

  if (
    !isPlainObject(envelope) ||
    (envelope.version !== 1 && envelope.version !== 2) ||
    envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519'
  ) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    envelope.spaceId !== expectedSpaceId ||
    envelope.docId !== expectedDocId
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  let graph = options.verifiedGraph ?? null;

  if (!graph && options.epochs) {
    graph = await ensureVerifiedGraphForEpochs(
      options.epochs,
      expectedSpaceId,
      expectedDocId
    );
  }
  if (!graph) {
    return Object.freeze({ ok: false, reason: 'key-pending' });
  }

  const epochRecord = graph.epochs.find((r) => r.epochId === envelope.epochId);

  if (!epochRecord) {
    return Object.freeze({ ok: false, reason: 'key-pending' });
  }

  const sigCheck = await verifyEnvelopeSignature(envelope, epochRecord, graph);

  if (!sigCheck.ok) {
    return sigCheck;
  }

  const access = evaluateEnvelopeCausalAccess(envelope, graph);

  if (access.targetEpochExcluded) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'stale-epoch',
    });
  }

  if (
    access.cutoffRequired &&
    (!options.allowRevokedWithCutoff ||
      access.missingCutoff ||
      access.revokedCutoff === undefined)
  ) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'stale-epoch',
    });
  }

  const unwrapped = await unwrapEpochKey(epochRecord, identity, {
    verifiedGraph: graph,
  });

  if (!unwrapped.ok) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: unwrapped.reason,
    });
  }

  const saltBytes = fromBase64Url(envelope.salt);
  const ivBytes = fromBase64Url(envelope.iv);
  const cipherBytes = fromBase64Url(envelope.ciphertext);

  if (!saltBytes || !ivBytes || !cipherBytes) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'invalid-ciphertext',
    });
  }
  let baseKey: CryptoKey = unwrapped.epochKey;

  if (envelope.version === 2) {
    if (!options.resolveDek) {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'key-unavailable',
      });
    }
    const resolved = await options.resolveDek({
      dekId: envelope.dekId,
      epochId: envelope.epochId,
      epochKey: unwrapped.epochKey,
      retentionBucket: envelope.retentionBucket,
    });

    if (resolved === 'shredded') {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'crypto-shredded',
      });
    }
    if (!resolved) {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'key-unavailable',
      });
    }
    baseKey = resolved;
  }

  const info =
    envelope.version === 2
      ? envelopeV2KeyInfo(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.retentionBucket,
          envelope.dekId,
          envelope.writerDeviceId,
          envelope.kind
        )
      : envelopeKeyInfo(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.writerDeviceId,
          envelope.kind
        );
  const aad =
    envelope.version === 2
      ? envelopeV2AadBytes(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.retentionBucket,
          envelope.dekId,
          envelope.kind,
          envelope.writerDeviceId,
          envelope.salt
        )
      : envelopeAadBytes(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.kind,
          envelope.writerDeviceId,
          envelope.salt
        );

  try {
    const perEnvelopeKey = await getSubtle().deriveKey(
      {
        hash: 'SHA-256',
        info,
        name: 'HKDF',
        salt: toCryptoBytes(saltBytes),
      },
      baseKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const plainRaw = new Uint8Array(
      await getSubtle().decrypt(
        { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
        perEnvelopeKey,
        toCryptoBytes(cipherBytes)
      )
    );

    return Object.freeze({
      audit: access.audit,
      ok: true,
      plaintext: plainRaw,
      ...(access.cutoffRequired && access.revokedCutoff !== undefined
        ? { revokedCutoff: access.revokedCutoff }
        : {}),
      role: sigCheck.role,
    });
  } catch {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'invalid-ciphertext',
    });
  }
};

/** Checks whether an op `(peer, counter)` falls at or below a signed `revokedCutoff`. */
export const isWithinRevokedCutoff = (
  cutoff: VersionVector,
  peer: string,
  counter: number
): boolean => {
  const parsed = parsePeerId(peer);

  if (!parsed || !isValidPeerId(parsed)) return false;

  return counter <= versionVectorGet(cutoff, parsed);
};
