import { canonicalJsonString } from '../../core/canonical-digest';
import type { Frontiers } from './coordinates';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  isValidDidKey,
  sha256HexBytes,
  signEd25519Bytes,
  type SigningInput,
  verifyEd25519ByDid,
} from './did-key';
import { hasLoneSurrogate, isPlainObject } from './json';

const DOMAIN_ERASURE_CERT_ID = 'editor-erasure-cert-v1:id';
const DOMAIN_ERASURE_CERT_SIG = 'editor-erasure-cert-v1:sig';
const DOMAIN_DESTROYED_KEY_DIGEST = 'editor-erasure-cert-v1:key-digest';

const MAX_ID_LENGTH = 256;
const MAX_REASON_LENGTH = 1024;

/** NIST SP 800-88 Rev. 2 sanitization method honestly distinguishing Cryptographic Erase from plaintext purge. */
export type ErasureMethod = 'cryptographic-erasure' | 'storage-purge';

/** Explicit replica boundary covered by an `ErasureCertificate` (never overclaims uncontacted offline backups). */
export type ErasureReplicaScope = 'local-and-remote' | 'local-replica';

/** Legal or policy basis for erasure. */
export type ErasureBasis = 'gdpr-art-17' | 'policy' | 'retention-expiry';

/**
 * Authenticated payload-free causal tombstone header preserved for shredded oplog entries
 * so Merkle-DAG provenance and audit chains remain verifiable without retaining erased plaintext.
 */
export type ShreddedEntryHeader = Readonly<{
  capabilityCid?: string;
  contentHash: string;
  depHashes?: readonly string[];
  deps: readonly string[];
  id: string;
  signature?: string;
  signer?: DidKey;
}>;

/** Target scope sanitized by an `ErasureCertificate`. */
export type ErasureTarget = Readonly<{
  blobUri?: string;
  docId?: string;
  epochIds?: readonly string[];
  retentionBuckets?: readonly string[];
  room?: string;
  scope: 'before-frontier' | 'blob' | 'document' | 'room';
}>;

/** Signed NIST SP 800-88 Rev. 2 / GDPR Art. 17 erasure certificate. */
export type ErasureCertificate = Readonly<{
  auditHeadHash?: string;
  basis: ErasureBasis;
  certificateId: string;
  coveredEnvelopeIds: readonly string[];
  destroyedKeyDigests: readonly string[];
  erasedAt: number;
  frontiers?: Frontiers;
  kind: 'erasure-certificate';
  ledgerHeadHash?: string;
  method: ErasureMethod;
  reason?: string;
  replicaScope: ErasureReplicaScope;
  shreddedBlobUris: readonly string[];
  shreddedDekIds: readonly string[];
  shreddedEntryHeaders?: readonly ShreddedEntryHeader[];
  shreddedEpochIds: readonly string[];
  signature: string;
  signer: DidKey;
  standard: 'NIST-SP-800-88-Rev2';
  target: ErasureTarget;
  version: 1;
}>;

/** Options for `issueErasureCertificate`. */
export type IssueErasureCertificateOptions = Readonly<{
  auditHeadHash?: string;
  basis: ErasureBasis;
  coveredEnvelopeIds?: readonly string[];
  destroyedKeyDigests?: readonly string[];
  erasedAt?: number;
  frontiers?: Frontiers;
  ledgerHeadHash?: string;
  method: ErasureMethod;
  reason?: string;
  replicaScope: ErasureReplicaScope;
  shreddedBlobUris?: readonly string[];
  shreddedDekIds?: readonly string[];
  shreddedEntryHeaders?: readonly ShreddedEntryHeader[];
  shreddedEpochIds?: readonly string[];
  signer: SigningInput;
  target: ErasureTarget;
}>;

/** Verification result for `verifyErasureCertificate`. */
export type VerifyErasureCertificateResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      code: 'invalid-format' | 'invalid-signature' | 'untrusted-signer';
      ok: false;
      reason: string;
    }>;

const isSafeId = (value: unknown, maxLen = MAX_ID_LENGTH): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLen &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

const isPositiveTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const sortedUnique = (items?: readonly string[]): readonly string[] =>
  Object.freeze(items ? [...new Set(items)].sort() : []);

/**
 * Computes a non-secret SHA-256 commitment over destroyed key-slot metadata
 * (NEVER pass raw symmetric key bytes to this function).
 */
export const computeDestroyedKeyDigest = async (
  metadata: Readonly<Record<string, unknown>>
): Promise<string> =>
  sha256HexBytes(
    encodeInjectiveFields([
      DOMAIN_DESTROYED_KEY_DIGEST,
      canonicalJsonString(metadata),
    ])
  );

const computeCertificateId = async (
  unsigned: Omit<ErasureCertificate, 'certificateId' | 'signature'>
): Promise<string> =>
  sha256HexBytes(
    encodeInjectiveFields([
      DOMAIN_ERASURE_CERT_ID,
      canonicalJsonString(unsigned),
    ])
  );

const certificateSignatureBytes = (
  certificateId: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([DOMAIN_ERASURE_CERT_SIG, certificateId]);

/** Mint and Ed25519-sign a NIST SP 800-88 Rev. 2 `ErasureCertificate`. */
export const issueErasureCertificate = async (
  options: IssueErasureCertificateOptions
): Promise<ErasureCertificate> => {
  const erasedAt = options.erasedAt ?? Date.now();

  if (!isPositiveTimestamp(erasedAt)) {
    throw new TypeError(
      'issueErasureCertificate erasedAt must be a positive timestamp.'
    );
  }
  if (
    options.method !== 'cryptographic-erasure' &&
    options.method !== 'storage-purge'
  ) {
    throw new TypeError('Invalid erasure method.');
  }
  if (
    options.replicaScope !== 'local-replica' &&
    options.replicaScope !== 'local-and-remote'
  ) {
    throw new TypeError('Invalid erasure replicaScope.');
  }
  if (
    options.basis !== 'gdpr-art-17' &&
    options.basis !== 'policy' &&
    options.basis !== 'retention-expiry'
  ) {
    throw new TypeError('Invalid erasure basis.');
  }
  if (
    options.reason !== undefined &&
    !isSafeId(options.reason, MAX_REASON_LENGTH)
  ) {
    throw new TypeError('Invalid erasure reason.');
  }

  const signer = didKeyOf(options.signer);
  const target: ErasureTarget = Object.freeze({
    ...(options.target.blobUri ? { blobUri: options.target.blobUri } : {}),
    ...(options.target.docId ? { docId: options.target.docId } : {}),
    ...(options.target.epochIds
      ? { epochIds: sortedUnique(options.target.epochIds) }
      : {}),
    ...(options.target.retentionBuckets
      ? { retentionBuckets: sortedUnique(options.target.retentionBuckets) }
      : {}),
    ...(options.target.room ? { room: options.target.room } : {}),
    scope: options.target.scope,
  });

  const unsigned: Omit<ErasureCertificate, 'certificateId' | 'signature'> = {
    ...(options.auditHeadHash ? { auditHeadHash: options.auditHeadHash } : {}),
    basis: options.basis,
    coveredEnvelopeIds: sortedUnique(options.coveredEnvelopeIds),
    destroyedKeyDigests: sortedUnique(options.destroyedKeyDigests),
    erasedAt,
    ...(options.frontiers ? { frontiers: [...options.frontiers] } : {}),
    kind: 'erasure-certificate',
    ...(options.ledgerHeadHash
      ? { ledgerHeadHash: options.ledgerHeadHash }
      : {}),
    method: options.method,
    ...(options.reason ? { reason: options.reason } : {}),
    replicaScope: options.replicaScope,
    shreddedBlobUris: sortedUnique(options.shreddedBlobUris),
    shreddedDekIds: sortedUnique(options.shreddedDekIds),
    ...(options.shreddedEntryHeaders && options.shreddedEntryHeaders.length > 0
      ? {
          shreddedEntryHeaders: Object.freeze([
            ...options.shreddedEntryHeaders,
          ]),
        }
      : {}),
    shreddedEpochIds: sortedUnique(options.shreddedEpochIds),
    signer,
    standard: 'NIST-SP-800-88-Rev2',
    target,
    version: 1,
  };

  const certificateId = await computeCertificateId(unsigned);
  const signature = await signEd25519Bytes(
    options.signer,
    certificateSignatureBytes(certificateId)
  );

  return Object.freeze({
    ...unsigned,
    certificateId,
    signature,
  });
};

/** Offline-verify an `ErasureCertificate`'s canonical hash, Ed25519 signature, and trust roots. */
export const verifyErasureCertificate = async (
  cert: unknown,
  options?: Readonly<{
    trustRoots?: Iterable<DidKey>;
  }>
): Promise<VerifyErasureCertificateResult> => {
  if (
    !isPlainObject(cert) ||
    cert.version !== 1 ||
    cert.kind !== 'erasure-certificate' ||
    cert.standard !== 'NIST-SP-800-88-Rev2' ||
    typeof cert.certificateId !== 'string' ||
    typeof cert.signature !== 'string' ||
    !isValidDidKey(cert.signer) ||
    !isPositiveTimestamp(cert.erasedAt) ||
    (cert.method !== 'cryptographic-erasure' &&
      cert.method !== 'storage-purge') ||
    (cert.replicaScope !== 'local-replica' &&
      cert.replicaScope !== 'local-and-remote') ||
    !isPlainObject(cert.target) ||
    !Array.isArray(cert.coveredEnvelopeIds) ||
    !Array.isArray(cert.destroyedKeyDigests) ||
    !Array.isArray(cert.shreddedBlobUris) ||
    !Array.isArray(cert.shreddedDekIds) ||
    !Array.isArray(cert.shreddedEpochIds)
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'Malformed ErasureCertificate.',
    });
  }

  if (options?.trustRoots !== undefined) {
    const trusted = new Set(options.trustRoots);

    if (!trusted.has(cert.signer)) {
      return Object.freeze({
        code: 'untrusted-signer',
        ok: false,
        reason: `ErasureCertificate signer "${cert.signer}" is not in trustRoots.`,
      });
    }
  }

  const { certificateId, signature, ...unsigned } = cert;
  const expectedId = await computeCertificateId(
    unsigned as Omit<ErasureCertificate, 'certificateId' | 'signature'>
  );

  if (expectedId !== certificateId) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason:
        'ErasureCertificate certificateId does not match canonical contents.',
    });
  }

  const validSig = await verifyEd25519ByDid(
    cert.signer,
    signature,
    certificateSignatureBytes(certificateId)
  );

  if (!validSig) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'ErasureCertificate Ed25519 signature verification failed.',
    });
  }

  return Object.freeze({ ok: true });
};
