import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  canonicalJson,
  encodeInjectiveFields,
  HARD_MAX_ARCHIVE_BYTES,
  hkdfDeriveAesGcmKey,
  MAX_PBKDF2_ITERATIONS,
  MIN_PBKDF2_ITERATIONS,
  randomBytes,
  sha256Hex,
  signEd25519,
  TEXT_ENCODER,
  timingSafeEqualStrings,
  toArrayBuffer,
  VAULT_ARCHIVE_CIPHER,
  VAULT_ARCHIVE_MAGIC,
  verifyEd25519,
} from './e2ee-vault-01';
import {
  deriveEphemeralSharedSecret,
  generateEphemeralPairingKeyPair,
} from './e2ee-vault-02';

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

export async function computeHeadEpochDigest(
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

export async function computeDekCommitment(dek: Uint8Array): Promise<string> {
  return sha256Hex(encodeInjectiveFields(['platevault-dek-commit-v1', dek]));
}

export function encodeDekWrapAad(options: {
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

export function encodeArchivePayloadAad(header: {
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

export async function computeArchiveDigest(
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

export async function unwrapDekAsymmetric(options: {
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
