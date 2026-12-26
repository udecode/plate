import {
  aesGcmHkdf,
  decodeAeadParams,
  encodeInjectiveFields,
  isAllZero,
  randomBytes,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';
import {
  isNonNegInt,
  isObj,
  isValidCutoff,
  resolveScopeGraph,
  unwrapEpochKey,
} from './epochs';
import { collectAncestorEpochIds } from './ratchet-geometry';
import type {
  DeviceIdentity,
  E2eeEpochMember,
  EncryptedEnvelope,
  EnvelopeAuditMetadata,
  EnvelopeKind,
  KeyEpochId,
  KeyEpochRecord,
  RelayBaseVersionAnchor,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
  VersionVector,
} from './types';
import { isSafeObjectKey } from './utf8';

const DOMAIN_ENV_V1 = 'local-sync-envelope-v1';
const DOMAIN_ENV_V2 = 'local-sync-envelope-v2';
const DOMAIN_ENV_SIG = 'local-sync-envelope-sig-v2';
const DOMAIN_ENV_ANCHOR = 'local-sync-envelope-base-anchor-v1';
const ENV_ALG = 'aes-256-gcm+hkdf+ed25519' as const;

type EnvelopeCore = Readonly<{
  baseAnchor?: RelayBaseVersionAnchor;
  ciphertext: string;
  dekId?: string;
  docId: string;
  epochId: string;
  iv: string;
  kind: string;
  retentionBucket?: string;
  salt: string;
  spaceId: string;
  version: 1 | 2;
  writerDeviceId: string;
}>;

export function isValidRelayBaseVersionAnchor(
  v: unknown
): v is RelayBaseVersionAnchor {
  if (!isObj(v)) return false;
  const { baseFrontiers: bf, dagDigest: dd, revision: rev } = v;
  return (
    (rev === undefined || isNonNegInt(rev)) &&
    (dd === undefined || (typeof dd === 'string' && dd.length > 0)) &&
    (bf === undefined ||
      (Array.isArray(bf) &&
        bf.every(
          (f) => typeof f === 'string' && f.length > 0 && !f.includes('\0')
        )))
  );
}

const buildEnvelopeAad = (e: EnvelopeCore): Uint8Array<ArrayBuffer> => {
  const f = [
    e.version === 2 ? DOMAIN_ENV_V2 : DOMAIN_ENV_V1,
    e.spaceId,
    e.docId,
    e.epochId,
    e.kind,
    e.writerDeviceId,
  ];
  if (e.version === 2) f.push(e.retentionBucket ?? '', e.dekId ?? '');
  return encodeInjectiveFields(f);
};

function buildEnvelopeSigData(e: EnvelopeCore): Uint8Array<ArrayBuffer> {
  const f: string[] = [
    DOMAIN_ENV_SIG,
    String(e.version),
    e.spaceId,
    e.docId,
    e.epochId,
    e.kind,
    e.writerDeviceId,
    e.version === 2 ? (e.retentionBucket ?? '') : '',
    e.version === 2 ? (e.dekId ?? '') : '',
    e.salt,
    e.iv,
    e.ciphertext,
  ];
  const a = e.baseAnchor;
  if (a !== undefined) {
    if (a.baseFrontiers?.some((frontier) => frontier.includes('\0'))) {
      throw new TypeError('Invalid baseFrontiers');
    }
    f.push(
      DOMAIN_ENV_ANCHOR,
      a.revision !== undefined ? String(a.revision) : '',
      a.dagDigest ?? '',
      a.baseFrontiers !== undefined
        ? [...a.baseFrontiers].sort().join('\0')
        : ''
    );
  }
  return encodeInjectiveFields(f);
}

/** Encrypts and signs plaintext into a v1 or v2 encrypted envelope. */
export async function encryptEnvelope(
  options: Readonly<{
    baseAnchor?: RelayBaseVersionAnchor;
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
): Promise<EncryptedEnvelope> {
  const { baseAnchor: a, dek, docId, identity, kind, spaceId } = options;
  if (a !== undefined && !isValidRelayBaseVersionAnchor(a)) {
    throw new TypeError('Invalid baseAnchor');
  }
  const iv = randomBytes(12);
  const salt = randomBytes(16);
  if (isAllZero(salt)) salt[0] = 1;

  const baseAnchor: RelayBaseVersionAnchor | undefined = a
    ? {
        ...(a.baseFrontiers !== undefined
          ? { baseFrontiers: [...a.baseFrontiers] }
          : {}),
        ...(a.dagDigest !== undefined ? { dagDigest: a.dagDigest } : {}),
        ...(a.revision !== undefined ? { revision: a.revision } : {}),
      }
    : undefined;

  const meta = {
    algorithm: ENV_ALG,
    ...(baseAnchor ? { baseAnchor } : {}),
    docId,
    epochId: options.epochRecord.epochId,
    iv: toBase64Url(iv),
    kind,
    salt: toBase64Url(salt),
    spaceId,
    writerDeviceId: identity.deviceId,
    ...(dek
      ? {
          dekId: dek.dekId,
          retentionBucket: dek.retentionBucket,
          version: 2 as const,
        }
      : { version: 1 as const }),
  };

  const ct = await aesGcmHkdf(
    'encrypt',
    dek?.dekKey ?? options.epochKey,
    buildEnvelopeAad({ ...meta, ciphertext: '' }),
    salt,
    iv,
    toBytes(options.plaintext)
  );
  const unsigned = { ...meta, ciphertext: toBase64Url(ct) };
  const sig = await signEd25519(
    identity.signingKeyPair.privateKey,
    buildEnvelopeSigData(unsigned)
  );
  return { ...unsigned, sig };
}

function evaluateEnvelopeRevocationAccess(
  env: EncryptedEnvelope,
  targetEp: KeyEpochRecord,
  graph: VerifiedKeyEpochGraph
): Readonly<{
  audit: EnvelopeAuditMetadata;
  cutoffRequired: boolean;
  missingCutoff: boolean;
  revokedCutoff?: VersionVector;
}> {
  const {
    convergedMembers,
    epochs,
    excludedEpochIds: excl,
    hasConcurrentHeads,
    heads,
    latestEpoch,
    membersByEpochId: memByEp,
  } = graph;
  const tid = targetEp.epochId;
  const byId = new Map(epochs.map((e) => [e.epochId, e]));
  const ancs = collectAncestorEpochIds([tid], byId);
  const wid = env.writerDeviceId;
  const canWrite = (ms?: readonly E2eeEpochMember[]) =>
    (ms ?? []).some((m) => m.deviceId === wid && m.role !== 'read');
  const writerAuthorizedAtHead = canWrite(convergedMembers);

  let cutoffReq = false;
  let missing = false;
  let cutoff: VersionVector | undefined;

  for (const ep of epochs) {
    const eid = ep.epochId;
    if (ancs.has(eid) || excl.has(eid) || canWrite(memByEp.get(eid))) continue;
    const explicit = ep.ops.some(
      (o) =>
        (o.kind === 'revoke' && o.deviceId === wid) ||
        (o.kind === 'set-role' && o.deviceId === wid && o.role === 'read')
    );
    const liveP = ep.parentEpochIds.filter((p) => !excl.has(p));
    if (
      !explicit &&
      (!liveP.length || !liveP.every((p) => canWrite(memByEp.get(p))))
    ) {
      continue;
    }
    cutoffReq = true;
    const rc = ep.revokedCutoff;
    if (!rc || !isValidCutoff(rc) || !Object.hasOwn(rc, wid)) {
      missing = true;
    } else if (!cutoff) {
      cutoff = { ...rc };
    } else {
      const next: Record<string, number> = {};
      for (const [k, v] of Object.entries(cutoff)) {
        if (isSafeObjectKey(k) && Object.hasOwn(rc, k)) {
          next[k] = Math.min(v, rc[k]);
        }
      }
      cutoff = next;
    }
  }

  if (
    (cutoffReq && (!cutoff || !Object.hasOwn(cutoff, wid))) ||
    (!writerAuthorizedAtHead && !cutoffReq)
  ) {
    cutoffReq = true;
    missing = true;
  }

  const headIds = heads.map((h) => h.epochId);
  const isHead = headIds.includes(tid);
  return {
    audit: {
      epochDepth: targetEp.depth,
      epochId: tid,
      epochLag: Math.max(0, latestEpoch.depth - targetEp.depth),
      headEpochIds: headIds,
      status: cutoffReq
        ? 'revoked-cutoff'
        : isHead
          ? hasConcurrentHeads
            ? 'concurrent-branch'
            : 'current'
          : 'lagging',
      writerAuthorizedAtHead,
      writerDeviceId: wid,
    },
    cutoffRequired: cutoffReq,
    missingCutoff: missing,
    ...(cutoff ? { revokedCutoff: cutoff } : {}),
  };
}

export async function verifyEnvelopeAuthAndAccess<
  TMalformed extends 'invalid-ciphertext' | 'invalid-signature',
>(
  env: EncryptedEnvelope,
  graph: VerifiedKeyEpochGraph,
  malformedReason: TMalformed
): Promise<
  | readonly [
      true,
      ReturnType<typeof evaluateEnvelopeRevocationAccess>,
      KeyEpochRecord,
      'admin' | 'edit',
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
    ]
  | readonly [
      false,
      (
        | TMalformed
        | 'invalid-signature'
        | 'key-pending'
        | 'unauthorized'
        | 'unsupported-version'
      ),
      string,
      readonly KeyEpochId[],
    ]
> {
  const heads = graph.heads.map((h) => h.epochId);
  if (env.version !== 1 && env.version !== 2) {
    return [false, 'unsupported-version', 'Unsupported version', heads];
  }
  if (
    env.baseAnchor !== undefined &&
    !isValidRelayBaseVersionAnchor(env.baseAnchor)
  ) {
    return [false, malformedReason, 'Invalid baseAnchor', heads];
  }
  const ep = graph.epochs.find((e) => e.epochId === env.epochId);
  if (!ep) return [false, 'key-pending', 'Unknown key epoch', heads];
  const eid = ep.epochId;
  if (graph.excludedEpochIds.has(eid)) {
    return [false, 'unauthorized', 'Excluded epoch', heads];
  }
  const writer = graph.membersByEpochId
    .get(eid)
    ?.find((m) => m.deviceId === env.writerDeviceId);
  if (!writer || writer.role === 'read') {
    return [false, 'unauthorized', 'Writer unauthorized', heads];
  }
  let iv: Uint8Array<ArrayBuffer>;
  let salt: Uint8Array<ArrayBuffer>;
  let ct: Uint8Array<ArrayBuffer>;
  try {
    [iv, salt, ct] = decodeAeadParams(env.iv, env.salt, env.ciphertext);
  } catch {
    return [false, malformedReason, 'Invalid envelope encoding', heads];
  }
  if (
    !(await verifyEd25519(
      writer.signingPublicKey,
      env.sig,
      buildEnvelopeSigData(env)
    ))
  ) {
    return [
      false,
      'invalid-signature',
      'Envelope signature verification failed',
      heads,
    ];
  }
  return [
    true,
    evaluateEnvelopeRevocationAccess(env, ep, graph),
    ep,
    writer.role,
    iv,
    salt,
    ct,
  ];
}

/** Verifies, authorizes, and decrypts an encrypted envelope for a device identity. */
export async function decryptEnvelope(
  options: Readonly<{
    allowRevokedWithCutoff?: boolean;
    envelope: EncryptedEnvelope;
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    resolveDek?: (
      epochId: KeyEpochId,
      retentionBucket: string,
      dekId: string
    ) => Promise<CryptoKey | null> | CryptoKey | null;
    trustedGenesisEpochId?: KeyEpochId;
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
> {
  const {
    allowRevokedWithCutoff,
    envelope: env,
    epochs,
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    identity,
    resolveDek,
    trustedGenesisEpochId: tGen,
    verifiedGraph: vg,
  } = options;
  const fail = (
    reason: UnreadableEnvelopeReason,
    audit?: EnvelopeAuditMetadata
  ) => ({ ...(audit ? { audit } : {}), ok: false as const, reason });
  if (env.docId !== docId || env.spaceId !== spaceId) {
    return fail('unauthorized');
  }
  if (env.version !== 1 && env.version !== 2) {
    return fail('unsupported-version');
  }

  const sg = await resolveScopeGraph(spaceId, docId, vg, epochs, tGen);
  if (!sg[0]) return fail(sg[1]);
  const graph = sg[1];

  const auth = await verifyEnvelopeAuthAndAccess(
    env,
    graph,
    'invalid-ciphertext'
  );
  if (!auth[0]) return fail(auth[1]);
  const [, access, ep, role, iv, salt, ct] = auth;
  const { audit, cutoffRequired, missingCutoff, revokedCutoff } = access;

  if (
    cutoffRequired &&
    (!allowRevokedWithCutoff ||
      missingCutoff ||
      !revokedCutoff ||
      !Object.hasOwn(revokedCutoff, env.writerDeviceId) ||
      revokedCutoff[env.writerDeviceId] <= 0)
  ) {
    return fail('stale-epoch', audit);
  }

  const unwrapped = await unwrapEpochKey(ep, identity, {
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    ...(tGen !== undefined ? { trustedGenesisEpochId: tGen } : {}),
    verifiedGraph: graph,
  });
  if (!unwrapped.ok) return fail(unwrapped.reason, audit);

  let baseKey = unwrapped.epochKey;
  if (env.version === 2) {
    if (!resolveDek) return fail('unauthorized', audit);
    const dek = await resolveDek(env.epochId, env.retentionBucket, env.dekId);
    if (!dek) return fail('crypto-shredded', audit);
    baseKey = dek;
  }

  try {
    const plaintext = await aesGcmHkdf(
      'decrypt',
      baseKey,
      buildEnvelopeAad(env),
      salt,
      iv,
      ct
    );
    return {
      audit,
      ok: true,
      plaintext,
      ...(cutoffRequired && revokedCutoff ? { revokedCutoff } : {}),
      role,
    };
  } catch {
    return fail('invalid-ciphertext', audit);
  }
}
