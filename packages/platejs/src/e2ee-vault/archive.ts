import { canonicalJson, bytesToHex } from '../internal/engine-kit';
import {
  sha256Hex,
  encodeInjectiveFields,
  randomBytes,
  hkdfDeriveAesGcmKey,
  toArrayBuffer,
  bytesToBase64Url,
  base64UrlToBytes,
  TEXT_ENCODER,
  signEd25519,
  timingSafeEqualStrings,
  verifyEd25519,
  TEXT_DECODER,
  importX25519PrivateKeyFromSeed,
  containsBytes,
  containsBytesAsciiCaseInsensitive,
} from './crypto';
import { type EscrowShare, combineEscrowShares } from './escrow';
import {
  generateEphemeralPairingKeyPair,
  deriveEphemeralSharedSecret,
} from './pairing';
import {
  MIN_PBKDF2_ITERATIONS,
  MAX_PBKDF2_ITERATIONS,
  type RecoveryWrappingKeyPair,
  deriveRecoveryWrappingKeyPair,
} from './recovery';

/** Format magic string identifying serialized `.platevault.enc` v1 archives. */
export const VAULT_ARCHIVE_MAGIC = 'PLATEVAULT1';

/** Authenticated encryption and key-derivation suite identifier for v1 vault archives. */
export const VAULT_ARCHIVE_CIPHER = 'aes-256-gcm+hkdf-sha256';

/** Hard upper size limit in bytes (16 MiB) enforced when sealing or inspecting a vault archive. */
export const HARD_MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;

/** Minimum UTF-8 byte length for forbidden plaintext tokens during archive opacity scans. */
export const MIN_FORBIDDEN_TOKEN_BYTES = 8;

/** Encrypted-inside-archive snapshot of a single document's markdown, editor JSON, and optional oplog. */
export interface VaultArchiveDocumentEntry {
  readonly docId: string;
  readonly epochRecordsJson?: string;
  readonly markdown: string;
  readonly oplogBase64?: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly valueJson: string;
}

/** Plaintext workspace payload sealed inside a `.platevault.enc` v1 archive's AES-256-GCM ciphertext. */
export interface VaultArchivePayload {
  readonly docs: readonly VaultArchiveDocumentEntry[];
  readonly exportedAt: number;
  readonly headEpochIds: Readonly<
    Record<string, Readonly<{ epochId: string; seq: number }>>
  >;
  readonly linkedDocIds: readonly string[];
  readonly roomMetadata?: Readonly<Record<string, string>>;
  readonly spaceId: string;
  readonly version: 1;
}

/** Asymmetric X25519+AES-GCM key wrap granting either a recovery phrase or org escrow access to the archive DEK. */
export type VaultArchiveKeyWrap =
  | Readonly<{
      ephemeralPublicKey: string;
      iterations: number;
      iv: string;
      kdfSalt: string;
      kind: 'recovery-phrase';
      recipientPublicKey: string;
      salt: string;
      wrappedDek: string;
    }>
  | Readonly<{
      commitmentSha256: string;
      ephemeralPublicKey: string;
      escrowId: string;
      iv: string;
      kind: 'org-escrow';
      recipientPublicKey: string;
      salt: string;
      threshold: number;
      totalShares: number;
      wrappedDek: string;
    }>;

/** Serialized `.platevault.enc` v1 envelope containing header commitments, DEK wraps, ciphertext, and optional Ed25519 signature. */
export interface PlateVaultArchive {
  readonly aadSha256: string;
  readonly archiveId: string;
  readonly archiveSha256: string;
  readonly backupSeq: number;
  readonly cipher: typeof VAULT_ARCHIVE_CIPHER;
  readonly ciphertext: string;
  readonly createdAt: number;
  readonly dekCommitmentSha256: string;
  readonly headEpochDigestSha256: string;
  readonly iv: string;
  readonly keyWraps: readonly [VaultArchiveKeyWrap, ...VaultArchiveKeyWrap[]];
  readonly magic: typeof VAULT_ARCHIVE_MAGIC;
  readonly salt: string;
  readonly sig?: string;
  readonly signerDeviceId?: string;
  readonly spaceId: string;
  readonly version: 1;
}

/** Public-key recipient configuration requiring at least one of recovery-phrase or org-escrow wrapping. */
export type VaultSealRecipients =
  | Readonly<{
      escrow?: Readonly<{
        commitmentSha256: string;
        escrowId: string;
        publicKey: string;
        threshold: number;
        totalShares: number;
      }>;
      recovery: Readonly<{
        iterations: number;
        kdfSalt: string;
        publicKey: string;
      }>;
    }>
  | Readonly<{
      escrow: Readonly<{
        commitmentSha256: string;
        escrowId: string;
        publicKey: string;
        threshold: number;
        totalShares: number;
      }>;
      recovery?: Readonly<{
        iterations: number;
        kdfSalt: string;
        publicKey: string;
      }>;
    }>;

async function computeHeadEpochDigest(
  headEpochIds: Readonly<
    Record<string, Readonly<{ epochId: string; seq: number }>>
  >
): Promise<string> {
  const entries = Object.keys(headEpochIds)
    .sort()
    .flatMap((docId) => {
      const head = headEpochIds[docId];
      return [docId, head.epochId, String(head.seq)];
    });
  return sha256Hex(
    encodeInjectiveFields(['platevault-head-epochs-v1', ...entries])
  );
}

async function computeDekCommitment(dek: Uint8Array): Promise<string> {
  return sha256Hex(encodeInjectiveFields(['platevault-dek-commit-v1', dek]));
}

function encodeDekWrapAad(options: {
  archiveId: string;
  backupSeq: number;
  dekCommitmentSha256: string;
  spaceId: string;
  wrapMeta:
    | Readonly<{
        iterations: number;
        kdfSalt: string;
        kind: 'recovery-phrase';
        recipientPublicKey: string;
        salt: string;
      }>
    | Readonly<{
        commitmentSha256: string;
        escrowId: string;
        kind: 'org-escrow';
        recipientPublicKey: string;
        salt: string;
        threshold: number;
        totalShares: number;
      }>;
}): Uint8Array {
  const base = [
    'platevault-wrap-v1',
    VAULT_ARCHIVE_MAGIC,
    '1',
    options.archiveId,
    options.spaceId,
    String(options.backupSeq),
    options.dekCommitmentSha256,
    options.wrapMeta.kind,
    options.wrapMeta.recipientPublicKey,
    options.wrapMeta.salt,
  ];
  if (options.wrapMeta.kind === 'recovery-phrase') {
    base.push(options.wrapMeta.kdfSalt, String(options.wrapMeta.iterations));
  } else {
    base.push(
      options.wrapMeta.escrowId,
      String(options.wrapMeta.threshold),
      String(options.wrapMeta.totalShares),
      options.wrapMeta.commitmentSha256
    );
  }
  return encodeInjectiveFields(base);
}

function encodeArchivePayloadAad(header: {
  archiveId: string;
  backupSeq: number;
  cipher: typeof VAULT_ARCHIVE_CIPHER;
  createdAt: number;
  dekCommitmentSha256: string;
  headEpochDigestSha256: string;
  iv: string;
  keyWraps: readonly VaultArchiveKeyWrap[];
  magic: typeof VAULT_ARCHIVE_MAGIC;
  salt: string;
  spaceId: string;
  version: 1;
}): Uint8Array {
  return encodeInjectiveFields([
    'platevault-payload-v1',
    header.magic,
    String(header.version),
    header.archiveId,
    header.spaceId,
    String(header.backupSeq),
    String(header.createdAt),
    header.cipher,
    header.salt,
    header.iv,
    header.dekCommitmentSha256,
    header.headEpochDigestSha256,
    canonicalJson(header.keyWraps),
  ]);
}

async function computeArchiveDigest(
  aadSha256: string,
  ciphertext: string
): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields(['platevault-archive-v1', aadSha256, ciphertext])
  );
}

function encodeArchiveSignatureInput(
  archiveSha256: string,
  signerDeviceId: string
): Uint8Array {
  return encodeInjectiveFields([
    'platevault-archive-sig-v1',
    archiveSha256,
    signerDeviceId,
  ]);
}

async function wrapDekAsymmetric(options: {
  aad: Uint8Array;
  dek: Uint8Array;
  recipientPublicKey: string;
  salt: Uint8Array;
}): Promise<
  Readonly<{ ephemeralPublicKey: string; iv: string; wrappedDek: string }>
> {
  const eph = await generateEphemeralPairingKeyPair();
  const shared = await deriveEphemeralSharedSecret(
    eph.privateKey,
    options.recipientPublicKey
  );
  const iv = randomBytes(12);
  try {
    const kek = await hkdfDeriveAesGcmKey(shared, options.salt, options.aad);
    const wrapped = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          additionalData: toArrayBuffer(options.aad),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        kek,
        toArrayBuffer(options.dek)
      )
    );
    return {
      ephemeralPublicKey: eph.publicKey,
      iv: bytesToBase64Url(iv),
      wrappedDek: bytesToBase64Url(wrapped),
    };
  } finally {
    shared.fill(0);
  }
}

async function unwrapDekAsymmetric(options: {
  aad: Uint8Array;
  ephemeralPublicKey: string;
  iv: string;
  recipientPrivateKey: CryptoKey;
  salt: string;
  wrappedDek: string;
}): Promise<Uint8Array | null> {
  const saltBytes = base64UrlToBytes(options.salt);
  const ivBytes = base64UrlToBytes(options.iv);
  const ctBytes = base64UrlToBytes(options.wrappedDek);
  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !ctBytes ||
    ctBytes.byteLength < 48
  ) {
    return null;
  }
  let shared: Uint8Array;
  try {
    shared = await deriveEphemeralSharedSecret(
      options.recipientPrivateKey,
      options.ephemeralPublicKey
    );
  } catch {
    return null;
  }
  try {
    const kek = await hkdfDeriveAesGcmKey(shared, saltBytes, options.aad);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(options.aad),
          iv: toArrayBuffer(ivBytes),
          name: 'AES-GCM',
        },
        kek,
        toArrayBuffer(ctBytes)
      )
    );
    return plain.byteLength === 32 ? plain : null;
  } catch {
    return null;
  } finally {
    shared.fill(0);
  }
}

/**
 * Encrypts a workspace payload under a fresh random DEK, wraps the DEK to public
 * recovery and/or escrow keys, binds all header fields in AAD, and optionally signs the archive.
 */
export async function sealVaultArchive(
  options: VaultSealRecipients &
    Readonly<{
      archiveId?: string;
      backupSeq: number;
      createdAt?: number;
      payload: VaultArchivePayload;
      signer?: Readonly<{ deviceId: string; signingPrivateKey: CryptoKey }>;
    }>
): Promise<PlateVaultArchive> {
  if (!options.recovery && !options.escrow) {
    throw new Error(
      'At least one recipient wrap (recovery or escrow) is required'
    );
  }
  if (!Number.isSafeInteger(options.backupSeq) || options.backupSeq < 0) {
    throw new Error('backupSeq must be a non-negative safe integer');
  }
  if (!options.payload.spaceId) {
    throw new Error('payload.spaceId is required');
  }
  const archiveId = options.archiveId ?? `pv_${bytesToHex(randomBytes(12))}`;
  const createdAt = options.createdAt ?? Date.now();
  const dek = randomBytes(32);
  const salt = randomBytes(16);
  const iv = randomBytes(12);

  try {
    const dekCommitmentSha256 = await computeDekCommitment(dek);
    const headEpochDigestSha256 = await computeHeadEpochDigest(
      options.payload.headEpochIds
    );
    const wraps: VaultArchiveKeyWrap[] = [];

    if (options.recovery) {
      const { iterations, kdfSalt, publicKey } = options.recovery;
      if (
        !Number.isInteger(iterations) ||
        iterations < MIN_PBKDF2_ITERATIONS ||
        iterations > MAX_PBKDF2_ITERATIONS
      ) {
        throw new Error('Invalid recovery PBKDF2 iterations');
      }
      if ((base64UrlToBytes(kdfSalt)?.byteLength ?? 0) !== 16) {
        throw new Error('Invalid recovery kdfSalt');
      }
      const wrapSalt = randomBytes(16);
      const wrapSaltB64 = bytesToBase64Url(wrapSalt);
      const wrapAad = encodeDekWrapAad({
        archiveId,
        backupSeq: options.backupSeq,
        dekCommitmentSha256,
        spaceId: options.payload.spaceId,
        wrapMeta: {
          iterations,
          kdfSalt,
          kind: 'recovery-phrase',
          recipientPublicKey: publicKey,
          salt: wrapSaltB64,
        },
      });
      const wrapped = await wrapDekAsymmetric({
        aad: wrapAad,
        dek,
        recipientPublicKey: publicKey,
        salt: wrapSalt,
      });
      wraps.push({
        ephemeralPublicKey: wrapped.ephemeralPublicKey,
        iterations,
        iv: wrapped.iv,
        kdfSalt,
        kind: 'recovery-phrase',
        recipientPublicKey: publicKey,
        salt: wrapSaltB64,
        wrappedDek: wrapped.wrappedDek,
      });
    }

    if (options.escrow) {
      const { commitmentSha256, escrowId, publicKey, threshold, totalShares } =
        options.escrow;
      if (
        !escrowId ||
        !/^[0-9a-f]{64}$/.test(commitmentSha256) ||
        !Number.isInteger(threshold) ||
        !Number.isInteger(totalShares) ||
        threshold < 2 ||
        threshold > totalShares ||
        totalShares > 255
      ) {
        throw new Error('Invalid escrow recipient parameters');
      }
      const wrapSalt = randomBytes(16);
      const wrapSaltB64 = bytesToBase64Url(wrapSalt);
      const wrapAad = encodeDekWrapAad({
        archiveId,
        backupSeq: options.backupSeq,
        dekCommitmentSha256,
        spaceId: options.payload.spaceId,
        wrapMeta: {
          commitmentSha256,
          escrowId,
          kind: 'org-escrow',
          recipientPublicKey: publicKey,
          salt: wrapSaltB64,
          threshold,
          totalShares,
        },
      });
      const wrapped = await wrapDekAsymmetric({
        aad: wrapAad,
        dek,
        recipientPublicKey: publicKey,
        salt: wrapSalt,
      });
      wraps.push({
        commitmentSha256,
        ephemeralPublicKey: wrapped.ephemeralPublicKey,
        escrowId,
        iv: wrapped.iv,
        kind: 'org-escrow',
        recipientPublicKey: publicKey,
        salt: wrapSaltB64,
        threshold,
        totalShares,
        wrappedDek: wrapped.wrappedDek,
      });
    }

    const keyWraps = wraps as [VaultArchiveKeyWrap, ...VaultArchiveKeyWrap[]];
    const saltB64 = bytesToBase64Url(salt);
    const ivB64 = bytesToBase64Url(iv);
    const aadBytes = encodeArchivePayloadAad({
      archiveId,
      backupSeq: options.backupSeq,
      cipher: VAULT_ARCHIVE_CIPHER,
      createdAt,
      dekCommitmentSha256,
      headEpochDigestSha256,
      iv: ivB64,
      keyWraps,
      magic: VAULT_ARCHIVE_MAGIC,
      salt: saltB64,
      spaceId: options.payload.spaceId,
      version: 1,
    });
    const aadSha256 = await sha256Hex(aadBytes);
    const payloadKey = await hkdfDeriveAesGcmKey(
      dek,
      salt,
      TEXT_ENCODER.encode('platevault-payload-key-v1')
    );
    const plaintext = TEXT_ENCODER.encode(JSON.stringify(options.payload));
    const ctBytes = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          additionalData: toArrayBuffer(aadBytes),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        payloadKey,
        toArrayBuffer(plaintext)
      )
    );
    const ciphertext = bytesToBase64Url(ctBytes);
    const archiveSha256 = await computeArchiveDigest(aadSha256, ciphertext);

    let archive: PlateVaultArchive = {
      aadSha256,
      archiveId,
      archiveSha256,
      backupSeq: options.backupSeq,
      cipher: VAULT_ARCHIVE_CIPHER,
      ciphertext,
      createdAt,
      dekCommitmentSha256,
      headEpochDigestSha256,
      iv: ivB64,
      keyWraps,
      magic: VAULT_ARCHIVE_MAGIC,
      salt: saltB64,
      spaceId: options.payload.spaceId,
      version: 1,
    };

    if (options.signer) {
      const sig = await signEd25519(
        options.signer.signingPrivateKey,
        encodeArchiveSignatureInput(archiveSha256, options.signer.deviceId)
      );
      archive = {
        ...archive,
        sig,
        signerDeviceId: options.signer.deviceId,
      };
    }

    const totalSize = TEXT_ENCODER.encode(JSON.stringify(archive)).byteLength;
    if (totalSize > HARD_MAX_ARCHIVE_BYTES) {
      throw new Error(
        `Sealed archive (${totalSize} bytes) exceeds maximum (${HARD_MAX_ARCHIVE_BYTES} bytes)`
      );
    }

    return archive;
  } finally {
    dek.fill(0);
  }
}

/** Recomputes AAD and archive digests and verifies the detached Ed25519 signature over a vault archive. */
export async function verifyVaultArchiveSignature(
  archive: PlateVaultArchive,
  signerSigningPublicKey: string
): Promise<boolean> {
  if (!archive.sig || !archive.signerDeviceId) return false;
  const aadBytes = encodeArchivePayloadAad(archive);
  const expectedAad = await sha256Hex(aadBytes);
  if (!timingSafeEqualStrings(expectedAad, archive.aadSha256)) return false;
  const expectedDigest = await computeArchiveDigest(
    expectedAad,
    archive.ciphertext
  );
  if (!timingSafeEqualStrings(expectedDigest, archive.archiveSha256)) {
    return false;
  }
  return verifyEd25519(
    signerSigningPublicKey,
    encodeArchiveSignatureInput(expectedDigest, archive.signerDeviceId),
    archive.sig
  );
}

const ARCHIVE_ALLOWED_KEYS = new Set([
  'aadSha256',
  'archiveId',
  'archiveSha256',
  'backupSeq',
  'cipher',
  'ciphertext',
  'createdAt',
  'dekCommitmentSha256',
  'headEpochDigestSha256',
  'iv',
  'keyWraps',
  'magic',
  'salt',
  'sig',
  'signerDeviceId',
  'spaceId',
  'version',
]);

const RECOVERY_WRAP_ALLOWED_KEYS = new Set([
  'ephemeralPublicKey',
  'iterations',
  'iv',
  'kdfSalt',
  'kind',
  'recipientPublicKey',
  'salt',
  'wrappedDek',
]);

const ESCROW_WRAP_ALLOWED_KEYS = new Set([
  'commitmentSha256',
  'ephemeralPublicKey',
  'escrowId',
  'iv',
  'kind',
  'recipientPublicKey',
  'salt',
  'threshold',
  'totalShares',
  'wrappedDek',
]);

function looksLikePlaintextJsonBytes(bytes: Uint8Array): boolean {
  let i = 0;
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 ||
      bytes[i] === 0x09 ||
      bytes[i] === 0x0a ||
      bytes[i] === 0x0d)
  ) {
    i += 1;
  }
  if (i >= bytes.length) return false;
  const first = bytes[i];
  if (first !== 0x7b && first !== 0x5b && first !== 0x22) return false;
  try {
    const text = TEXT_DECODER.decode(bytes);
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates archive integrity and opacity, unwraps the DEK using a recovery phrase,
 * M-of-N escrow shares, or raw escrow secret, and decrypts the workspace payload.
 */
export async function openVaultArchive(
  archive: PlateVaultArchive,
  credentials:
    | Readonly<{
        expectedSpaceId?: string;
        kind: 'recovery-phrase';
        phrase: string;
      }>
    | Readonly<{
        expectedCommitmentSha256?: string;
        expectedSpaceId?: string;
        kind: 'org-escrow';
        shares: readonly EscrowShare[];
      }>
    | Readonly<{
        escrowId: string;
        expectedSpaceId?: string;
        kind: 'org-escrow-secret';
        secret: Uint8Array;
      }>
): Promise<
  | Readonly<{ freshness: 'unknown'; ok: true; payload: VaultArchivePayload }>
  | Readonly<{
      ok: false;
      reason:
        | 'decryption-failed'
        | 'dek-commitment-mismatch'
        | 'integrity-mismatch'
        | 'invalid-credentials'
        | 'invalid-format'
        | 'space-mismatch'
        | 'wrap-not-found';
    }>
> {
  const inspection = await inspectVaultArchiveOpacity(archive, {
    maxPbkdf2Iterations: MAX_PBKDF2_ITERATIONS,
    minPbkdf2Iterations: MIN_PBKDF2_ITERATIONS,
  });
  if (!inspection.ok) {
    const isIntegrity = inspection.reasons.some(
      (r) => r.includes('aadSha256') || r.includes('archiveSha256')
    );
    return {
      ok: false,
      reason: isIntegrity ? 'integrity-mismatch' : 'invalid-format',
    };
  }
  if (
    credentials.expectedSpaceId &&
    archive.spaceId !== credentials.expectedSpaceId
  ) {
    return { ok: false, reason: 'space-mismatch' };
  }

  let dek: Uint8Array | null = null;
  if (credentials.kind === 'recovery-phrase') {
    const wrap = archive.keyWraps.find(
      (
        entry
      ): entry is Extract<VaultArchiveKeyWrap, { kind: 'recovery-phrase' }> =>
        entry.kind === 'recovery-phrase'
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    const kdfSalt = base64UrlToBytes(wrap.kdfSalt);
    if (!kdfSalt || kdfSalt.byteLength !== 16) {
      return { ok: false, reason: 'invalid-format' };
    }
    let kp: RecoveryWrappingKeyPair;
    try {
      kp = await deriveRecoveryWrappingKeyPair(credentials.phrase, {
        iterations: wrap.iterations,
        salt: kdfSalt,
      });
    } catch {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        iterations: wrap.iterations,
        kdfSalt: wrap.kdfSalt,
        kind: 'recovery-phrase',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: kp.privateKey,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  } else if (credentials.kind === 'org-escrow') {
    const wrap = archive.keyWraps.find(
      (entry): entry is Extract<VaultArchiveKeyWrap, { kind: 'org-escrow' }> =>
        entry.kind === 'org-escrow'
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    if (
      credentials.expectedCommitmentSha256 &&
      !timingSafeEqualStrings(
        wrap.commitmentSha256,
        credentials.expectedCommitmentSha256
      )
    ) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const combined = await combineEscrowShares(credentials.shares, {
      expectedCommitmentSha256: wrap.commitmentSha256,
    });
    if (!combined.ok || combined.escrowId !== wrap.escrowId) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const escrowPriv = await importX25519PrivateKeyFromSeed(
      combined.secret,
      false
    );
    combined.secret.fill(0);
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        commitmentSha256: wrap.commitmentSha256,
        escrowId: wrap.escrowId,
        kind: 'org-escrow',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
        threshold: wrap.threshold,
        totalShares: wrap.totalShares,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: escrowPriv,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  } else {
    const wrap = archive.keyWraps.find(
      (entry): entry is Extract<VaultArchiveKeyWrap, { kind: 'org-escrow' }> =>
        entry.kind === 'org-escrow' && entry.escrowId === credentials.escrowId
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    if (credentials.secret.byteLength !== 32) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const escrowPriv = await importX25519PrivateKeyFromSeed(
      credentials.secret,
      false
    );
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        commitmentSha256: wrap.commitmentSha256,
        escrowId: wrap.escrowId,
        kind: 'org-escrow',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
        threshold: wrap.threshold,
        totalShares: wrap.totalShares,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: escrowPriv,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  }

  if (!dek) {
    return { ok: false, reason: 'decryption-failed' };
  }

  try {
    const dekCommit = await computeDekCommitment(dek);
    if (!timingSafeEqualStrings(dekCommit, archive.dekCommitmentSha256)) {
      return { ok: false, reason: 'dek-commitment-mismatch' };
    }
    const saltBytes = base64UrlToBytes(archive.salt);
    const ivBytes = base64UrlToBytes(archive.iv);
    const ctBytes = base64UrlToBytes(archive.ciphertext);
    if (!saltBytes || !ivBytes || !ctBytes) {
      return { ok: false, reason: 'invalid-format' };
    }
    const aadBytes = encodeArchivePayloadAad(archive);
    const payloadKey = await hkdfDeriveAesGcmKey(
      dek,
      saltBytes,
      TEXT_ENCODER.encode('platevault-payload-key-v1')
    );
    const plainBytes = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(aadBytes),
          iv: toArrayBuffer(ivBytes),
          name: 'AES-GCM',
        },
        payloadKey,
        toArrayBuffer(ctBytes)
      )
    );
    const parsed = JSON.parse(
      TEXT_DECODER.decode(plainBytes)
    ) as VaultArchivePayload;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.spaceId !== archive.spaceId ||
      !Array.isArray(parsed.docs)
    ) {
      return { ok: false, reason: 'space-mismatch' };
    }
    const computedHeads = await computeHeadEpochDigest(parsed.headEpochIds);
    if (!timingSafeEqualStrings(computedHeads, archive.headEpochDigestSha256)) {
      return { ok: false, reason: 'integrity-mismatch' };
    }
    return { freshness: 'unknown', ok: true, payload: parsed };
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  } finally {
    dek.fill(0);
  }
}

/**
 * Audits an untrusted vault archive for strict schema compliance, digest integrity,
 * PBKDF2 and rollback bounds, ciphertext opacity, and absence of forbidden plaintext tokens.
 */
export async function inspectVaultArchiveOpacity(
  archive: unknown,
  options?: Readonly<{
    forbiddenSubstrings?: readonly string[];
    maxArchiveBytes?: number;
    maxPbkdf2Iterations?: number;
    minBackupSeq?: number;
    minPbkdf2Iterations?: number;
    requireSigned?: boolean;
  }>
): Promise<
  | Readonly<{ archive: PlateVaultArchive; byteLength: number; ok: true }>
  | Readonly<{ ok: false; reasons: readonly string[] }>
> {
  const reasons: string[] = [];
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) {
    return { ok: false, reasons: ['archive must be a plain object'] };
  }
  const rec = archive as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!ARCHIVE_ALLOWED_KEYS.has(key)) {
      reasons.push(`unexpected archive field: ${key}`);
    }
  }
  const serialized = JSON.stringify(rec);
  const { byteLength } = TEXT_ENCODER.encode(serialized);
  const maxBytes = options?.maxArchiveBytes ?? HARD_MAX_ARCHIVE_BYTES;
  if (byteLength > maxBytes) {
    reasons.push(`archive size ${byteLength} exceeds max ${maxBytes}`);
  }
  if (rec.magic !== VAULT_ARCHIVE_MAGIC) reasons.push('invalid archive magic');
  if (rec.version !== 1) reasons.push('unsupported archive version');
  if (rec.cipher !== VAULT_ARCHIVE_CIPHER) {
    reasons.push('unsupported archive cipher');
  }
  if (typeof rec.archiveId !== 'string' || rec.archiveId.length === 0) {
    reasons.push('missing archiveId');
  }
  if (typeof rec.spaceId !== 'string' || rec.spaceId.length === 0) {
    reasons.push('missing spaceId');
  }
  if (
    typeof rec.backupSeq !== 'number' ||
    !Number.isSafeInteger(rec.backupSeq) ||
    rec.backupSeq < 0
  ) {
    reasons.push('invalid backupSeq');
  } else if (
    options?.minBackupSeq !== undefined &&
    rec.backupSeq < options.minBackupSeq
  ) {
    reasons.push(
      `backupSeq ${rec.backupSeq} regresses below minimum ${options.minBackupSeq}`
    );
  }
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) {
    reasons.push('invalid createdAt');
  }
  for (const hexField of [
    'aadSha256',
    'archiveSha256',
    'dekCommitmentSha256',
    'headEpochDigestSha256',
  ] as const) {
    const val = rec[hexField];
    if (typeof val !== 'string' || !/^[0-9a-f]{64}$/.test(val)) {
      reasons.push(`invalid ${hexField}`);
    }
  }
  const saltBytes =
    typeof rec.salt === 'string' ? base64UrlToBytes(rec.salt) : null;
  if (!saltBytes || saltBytes.byteLength !== 16) reasons.push('invalid salt');
  const ivBytes = typeof rec.iv === 'string' ? base64UrlToBytes(rec.iv) : null;
  if (!ivBytes || ivBytes.byteLength !== 12) reasons.push('invalid iv');
  const ctBytes =
    typeof rec.ciphertext === 'string'
      ? base64UrlToBytes(rec.ciphertext)
      : null;
  if (!ctBytes || ctBytes.byteLength < 28) {
    reasons.push('invalid ciphertext');
  } else if (looksLikePlaintextJsonBytes(ctBytes)) {
    reasons.push('ciphertext contains plaintext JSON');
  }

  if (
    options?.requireSigned &&
    (typeof rec.signerDeviceId !== 'string' ||
      rec.signerDeviceId.length === 0 ||
      typeof rec.sig !== 'string' ||
      (base64UrlToBytes(rec.sig)?.byteLength ?? 0) !== 64)
  ) {
    reasons.push('archive must carry a valid Ed25519 signerDeviceId and sig');
  }

  const minIter = options?.minPbkdf2Iterations ?? MIN_PBKDF2_ITERATIONS;
  const maxIter = options?.maxPbkdf2Iterations ?? MAX_PBKDF2_ITERATIONS;

  if (!Array.isArray(rec.keyWraps) || rec.keyWraps.length === 0) {
    reasons.push('keyWraps must be a non-empty array');
  } else {
    const seenKinds = new Set<string>();
    for (const rawWrap of rec.keyWraps) {
      if (!rawWrap || typeof rawWrap !== 'object' || Array.isArray(rawWrap)) {
        reasons.push('invalid keyWrap entry');
        continue;
      }
      const w = rawWrap as Record<string, unknown>;
      if (w.kind === 'recovery-phrase') {
        if (seenKinds.has('recovery-phrase')) {
          reasons.push('duplicate recovery-phrase keyWrap');
        }
        seenKinds.add('recovery-phrase');
        for (const k of Object.keys(w)) {
          if (!RECOVERY_WRAP_ALLOWED_KEYS.has(k)) {
            reasons.push(`unexpected recovery keyWrap field: ${k}`);
          }
        }
        if (
          typeof w.iterations !== 'number' ||
          !Number.isInteger(w.iterations) ||
          w.iterations < minIter ||
          w.iterations > maxIter
        ) {
          reasons.push(
            `recovery keyWrap iterations out of allowed range [${minIter}, ${maxIter}]`
          );
        }
        if (
          typeof w.kdfSalt !== 'string' ||
          (base64UrlToBytes(w.kdfSalt)?.byteLength ?? 0) !== 16
        ) {
          reasons.push('invalid recovery kdfSalt');
        }
      } else if (w.kind === 'org-escrow') {
        if (seenKinds.has('org-escrow')) {
          reasons.push('duplicate org-escrow keyWrap');
        }
        seenKinds.add('org-escrow');
        for (const k of Object.keys(w)) {
          if (!ESCROW_WRAP_ALLOWED_KEYS.has(k)) {
            reasons.push(`unexpected escrow keyWrap field: ${k}`);
          }
        }
        if (
          typeof w.escrowId !== 'string' ||
          w.escrowId.length === 0 ||
          typeof w.commitmentSha256 !== 'string' ||
          !/^[0-9a-f]{64}$/.test(w.commitmentSha256) ||
          typeof w.threshold !== 'number' ||
          typeof w.totalShares !== 'number' ||
          !Number.isInteger(w.threshold) ||
          !Number.isInteger(w.totalShares) ||
          w.threshold < 2 ||
          w.threshold > w.totalShares ||
          w.totalShares > 255
        ) {
          reasons.push('invalid org-escrow keyWrap metadata');
        }
      } else {
        reasons.push(`unsupported keyWrap kind: ${String(w.kind)}`);
        continue;
      }
      if (
        typeof w.ephemeralPublicKey !== 'string' ||
        (base64UrlToBytes(w.ephemeralPublicKey)?.byteLength ?? 0) !== 32 ||
        typeof w.recipientPublicKey !== 'string' ||
        (base64UrlToBytes(w.recipientPublicKey)?.byteLength ?? 0) !== 32 ||
        typeof w.salt !== 'string' ||
        (base64UrlToBytes(w.salt)?.byteLength ?? 0) !== 16 ||
        typeof w.iv !== 'string' ||
        (base64UrlToBytes(w.iv)?.byteLength ?? 0) !== 12 ||
        typeof w.wrappedDek !== 'string' ||
        (base64UrlToBytes(w.wrappedDek)?.byteLength ?? 0) < 48
      ) {
        reasons.push(`malformed crypto fields on ${String(w.kind)} keyWrap`);
      }
    }
  }

  if (reasons.length === 0) {
    const typed = rec as unknown as PlateVaultArchive;
    const expectedAad = await sha256Hex(encodeArchivePayloadAad(typed));
    if (!timingSafeEqualStrings(expectedAad, typed.aadSha256)) {
      reasons.push('aadSha256 mismatch');
    }
    const expectedArchive = await computeArchiveDigest(
      expectedAad,
      typed.ciphertext
    );
    if (!timingSafeEqualStrings(expectedArchive, typed.archiveSha256)) {
      reasons.push('archiveSha256 mismatch');
    }
  }

  // Deep forbidden-token scan (only tokens >= 8 bytes to prevent false positives in random ciphertext).
  // Scans decoded ciphertext in-place as raw bytes (zero large string allocations for 16 MiB archives).
  if (options?.forbiddenSubstrings && options.forbiddenSubstrings.length > 0) {
    const headerOnly = JSON.stringify({ ...rec, ciphertext: '' }).toLowerCase();
    for (const token of options.forbiddenSubstrings) {
      const tokenBytes = TEXT_ENCODER.encode(token);
      if (tokenBytes.byteLength < MIN_FORBIDDEN_TOKEN_BYTES) continue;
      const lower = token.toLowerCase();
      const lowerBytes = TEXT_ENCODER.encode(lower);
      const b64u = bytesToBase64Url(tokenBytes);
      const b64 = btoa(
        Array.from(tokenBytes, (b) => String.fromCharCode(b)).join('')
      ).replace(/=+$/g, '');
      const hex = bytesToHex(tokenBytes);
      const hexBytes = TEXT_ENCODER.encode(hex);
      if (
        serialized.includes(token) ||
        headerOnly.includes(lower) ||
        serialized.includes(b64u) ||
        serialized.includes(b64) ||
        headerOnly.includes(hex) ||
        (ctBytes !== null &&
          (containsBytes(ctBytes, tokenBytes) ||
            containsBytesAsciiCaseInsensitive(ctBytes, lowerBytes) ||
            containsBytesAsciiCaseInsensitive(ctBytes, hexBytes)))
      ) {
        reasons.push(`forbidden plaintext token detected in archive`);
        break;
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  return {
    archive: rec as unknown as PlateVaultArchive,
    byteLength,
    ok: true,
  };
}
