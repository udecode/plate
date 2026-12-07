import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  containsBytes,
  containsBytesAsciiCaseInsensitive,
  deriveRecoveryWrappingKeyPair,
  HARD_MAX_ARCHIVE_BYTES,
  hkdfDeriveAesGcmKey,
  importX25519PrivateKeyFromSeed,
  MAX_PBKDF2_ITERATIONS,
  MIN_FORBIDDEN_TOKEN_BYTES,
  MIN_PBKDF2_ITERATIONS,
  type RecoveryWrappingKeyPair,
  sha256Hex,
  TEXT_DECODER,
  TEXT_ENCODER,
  timingSafeEqualStrings,
  toArrayBuffer,
  VAULT_ARCHIVE_CIPHER,
  VAULT_ARCHIVE_MAGIC,
} from './e2ee-vault-01';
import { combineEscrowShares, type EscrowShare } from './e2ee-vault-04';
import {
  computeArchiveDigest,
  computeDekCommitment,
  computeHeadEpochDigest,
  encodeArchivePayloadAad,
  encodeDekWrapAad,
  type PlateVaultArchive,
  unwrapDekAsymmetric,
  type VaultArchiveKeyWrap,
  type VaultArchivePayload,
} from './e2ee-vault-05';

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
