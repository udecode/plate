import {
  base64UrlToBytes,
  bytesToBase64Url,
  deriveX25519PublicKeyFromSeed,
  encodeInjectiveFields,
  hkdfDeriveAesGcmKey,
  importX25519PublicKey,
  randomBytes,
  sha256Hex,
  timingSafeEqualStrings,
  toArrayBuffer,
} from './e2ee-vault-01';
import {
  deriveEphemeralSharedSecret,
  generateEphemeralPairingKeyPair,
} from './e2ee-vault-02';

/** Individual GF(256) Shamir secret share carrying root and per-share SHA-256 commitments. */
export interface EscrowShare {
  readonly commitmentSha256: string;
  readonly escrowId: string;
  readonly index: number;
  readonly shareCommitmentSha256: string;
  readonly shareData: string;
  readonly threshold: number;
  readonly totalShares: number;
  readonly trusteeId?: string;
  readonly version: 1;
}

/** Escrow share asymmetrically sealed to a trustee or requester X25519 key with AES-256-GCM. */
export interface WrappedEscrowShare {
  readonly commitmentSha256: string;
  readonly ephemeralPublicKey: string;
  readonly escrowId: string;
  readonly index: number;
  readonly iv: string;
  readonly recipientPublicKey: string;
  readonly salt: string;
  readonly shareCommitmentSha256: string;
  readonly spaceId: string;
  readonly threshold: number;
  readonly totalShares: number;
  readonly trusteeId: string;
  readonly version: 1;
  readonly wrappedShare: string;
}

/** Provisioned organization escrow X25519 public key paired with its M-of-N Shamir shares. */
export interface EscrowKeyBundle {
  readonly commitmentSha256: string;
  readonly escrowId: string;
  readonly escrowPublicKey: string;
  readonly shares: readonly EscrowShare[];
  readonly threshold: number;
  readonly totalShares: number;
}

/** Discriminated outcome of reconstructing a 32-byte escrow secret from Shamir shares. */
export type CombineEscrowSharesResult =
  | Readonly<{
      commitmentSha256: string;
      escrowId: string;
      ok: true;
      secret: Uint8Array;
    }>
  | Readonly<{
      badShareIndexes?: readonly number[];
      ok: false;
      reason:
        | 'commitment-mismatch'
        | 'duplicate-index'
        | 'insufficient-shares'
        | 'invalid-share'
        | 'mismatched-metadata';
    }>;

// Constant-loop bitwise GF(256) multiply under Rijndael polynomial 0x11b
function shamirGfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let result = 0;
  for (let i = 0; i < 8; i++) {
    const mask = -(y & 1);
    result ^= x & mask;
    const hi = -((x >>> 7) & 1);
    x = ((x << 1) ^ (0x1b & hi)) & 0xff;
    y >>>= 1;
  }
  return result;
}

function shamirGfPow(base: number, exp: number): number {
  let result = 1;
  let b = base & 0xff;
  let e = exp;
  while (e > 0) {
    if ((e & 1) !== 0) result = shamirGfMul(result, b);
    b = shamirGfMul(b, b);
    e >>>= 1;
  }
  return result;
}

function shamirGfInv(a: number): number {
  if ((a & 0xff) === 0) throw new Error('GF(256) division by zero');
  return shamirGfPow(a, 254);
}

function shamirEvalPoly(coeffs: Uint8Array, x: number): number {
  let acc = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = shamirGfMul(acc, x) ^ coeffs[i];
  }
  return acc;
}

function shamirLagrangeAtX(
  xs: readonly number[],
  ys: readonly number[],
  targetX: number
): number {
  let result = 0;
  for (let i = 0; i < xs.length; i++) {
    let num = 1;
    let den = 1;
    for (let j = 0; j < xs.length; j++) {
      if (i === j) continue;
      num = shamirGfMul(num, targetX ^ xs[j]);
      den = shamirGfMul(den, xs[i] ^ xs[j]);
    }
    const lagrange = shamirGfMul(num, shamirGfInv(den));
    result ^= shamirGfMul(ys[i], lagrange);
  }
  return result;
}

async function computeEscrowRootCommitment(options: {
  escrowId: string;
  secret: Uint8Array;
  threshold: number;
  totalShares: number;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-escrow-commit-v1',
      options.escrowId,
      String(options.threshold),
      String(options.totalShares),
      options.secret,
    ])
  );
}

async function computeEscrowShareCommitment(options: {
  escrowId: string;
  index: number;
  shareBytes: Uint8Array;
  threshold: number;
  totalShares: number;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-escrow-share-v1',
      options.escrowId,
      String(options.index),
      String(options.threshold),
      String(options.totalShares),
      options.shareBytes,
    ])
  );
}

/** Splits a 32-byte secret into M-of-N committed GF(256) Shamir shares. */
export async function splitEscrowSecret(options: {
  escrowId: string;
  secret: Uint8Array;
  threshold: number;
  totalShares: number;
  trusteeIds?: readonly string[];
}): Promise<
  Readonly<{
    commitmentSha256: string;
    escrowId: string;
    shares: readonly EscrowShare[];
    threshold: number;
    totalShares: number;
  }>
> {
  const { escrowId, secret, threshold, totalShares, trusteeIds } = options;
  if (!escrowId || escrowId.trim().length === 0) {
    throw new Error('escrowId is required');
  }
  if (secret.byteLength !== 32) {
    throw new Error('Escrow secret must be exactly 32 bytes');
  }
  if (
    !Number.isInteger(threshold) ||
    !Number.isInteger(totalShares) ||
    threshold < 2 ||
    threshold > totalShares ||
    totalShares > 255
  ) {
    throw new Error(
      'Escrow threshold/totalShares must satisfy 2 <= M <= N <= 255'
    );
  }
  if (trusteeIds !== undefined) {
    if (trusteeIds.length !== totalShares) {
      throw new Error('trusteeIds length must match totalShares');
    }
    const seen = new Set<string>();
    for (const tid of trusteeIds) {
      const norm = tid.trim();
      if (!norm || seen.has(norm)) {
        throw new Error('trusteeIds must be unique non-empty strings');
      }
      seen.add(norm);
    }
  }

  const commitmentSha256 = await computeEscrowRootCommitment({
    escrowId,
    secret,
    threshold,
    totalShares,
  });

  const shareBuffers = Array.from(
    { length: totalShares },
    () => new Uint8Array(secret.byteLength)
  );
  const coeffs = new Uint8Array(threshold);
  for (let byteIdx = 0; byteIdx < secret.byteLength; byteIdx++) {
    coeffs[0] = secret[byteIdx] ?? 0;
    if (threshold > 1) {
      crypto.getRandomValues(coeffs.subarray(1));
    }
    for (let s = 0; s < totalShares; s++) {
      shareBuffers[s][byteIdx] = shamirEvalPoly(coeffs, s + 1);
    }
  }
  coeffs.fill(0);

  const shares: EscrowShare[] = [];
  for (let s = 0; s < totalShares; s++) {
    const index = s + 1;
    const shareBytes = shareBuffers[s];
    const shareCommitmentSha256 = await computeEscrowShareCommitment({
      escrowId,
      index,
      shareBytes,
      threshold,
      totalShares,
    });
    const base: EscrowShare = {
      commitmentSha256,
      escrowId,
      index,
      shareCommitmentSha256,
      shareData: bytesToBase64Url(shareBytes),
      threshold,
      totalShares,
      version: 1,
    };
    shares.push(
      trusteeIds ? { ...base, trusteeId: trusteeIds[s].trim() } : base
    );
  }

  return {
    commitmentSha256,
    escrowId,
    shares,
    threshold,
    totalShares,
  };
}

/** Generates an X25519 escrow seed, derives its public key, splits it into M-of-N shares, and zeroes the seed. */
export async function createEscrowKeyBundle(options: {
  escrowId: string;
  secret?: Uint8Array;
  threshold: number;
  totalShares: number;
  trusteeIds?: readonly string[];
}): Promise<EscrowKeyBundle> {
  const seed = options.secret
    ? new Uint8Array(options.secret)
    : randomBytes(32);
  if (seed.byteLength !== 32) {
    throw new Error('Escrow X25519 seed must be exactly 32 bytes');
  }
  const [escrowPublicKey, split] = await Promise.all([
    deriveX25519PublicKeyFromSeed(seed),
    splitEscrowSecret({
      escrowId: options.escrowId,
      secret: seed,
      threshold: options.threshold,
      totalShares: options.totalShares,
      trusteeIds: options.trusteeIds,
    }),
  ]);
  seed.fill(0);
  return {
    ...split,
    escrowPublicKey,
  };
}

/** Reconstructs a 32-byte escrow secret via Lagrange interpolation and attributes corrupt or inconsistent shares. */
export async function combineEscrowShares(
  shares: readonly EscrowShare[],
  options?: Readonly<{ expectedCommitmentSha256?: string }>
): Promise<CombineEscrowSharesResult> {
  if (!Array.isArray(shares) || shares.length === 0) {
    return { ok: false, reason: 'insufficient-shares' };
  }
  const [first] = shares;
  if (
    !first ||
    first.version !== 1 ||
    !first.escrowId ||
    !Number.isInteger(first.threshold) ||
    !Number.isInteger(first.totalShares) ||
    first.threshold < 2 ||
    first.threshold > first.totalShares ||
    first.totalShares > 255 ||
    !/^[0-9a-f]{64}$/.test(first.commitmentSha256)
  ) {
    return { ok: false, reason: 'invalid-share' };
  }
  if (
    options?.expectedCommitmentSha256 &&
    !timingSafeEqualStrings(
      first.commitmentSha256,
      options.expectedCommitmentSha256
    )
  ) {
    return { ok: false, reason: 'commitment-mismatch' };
  }

  const seenIndices = new Set<number>();
  const decoded: Array<{ bytes: Uint8Array; index: number }> = [];
  const badShareIndexes: number[] = [];

  for (const share of shares) {
    if (
      !share ||
      share.version !== 1 ||
      share.escrowId !== first.escrowId ||
      share.threshold !== first.threshold ||
      share.totalShares !== first.totalShares ||
      !timingSafeEqualStrings(share.commitmentSha256, first.commitmentSha256)
    ) {
      return { ok: false, reason: 'mismatched-metadata' };
    }
    if (
      !Number.isInteger(share.index) ||
      share.index < 1 ||
      share.index > first.totalShares
    ) {
      return { ok: false, reason: 'invalid-share' };
    }
    if (seenIndices.has(share.index)) {
      return { ok: false, reason: 'duplicate-index' };
    }
    seenIndices.add(share.index);
    const bytes = base64UrlToBytes(share.shareData);
    if (!bytes || bytes.byteLength !== 32) {
      return { ok: false, reason: 'invalid-share' };
    }
    const expectedShareCommit = await computeEscrowShareCommitment({
      escrowId: share.escrowId,
      index: share.index,
      shareBytes: bytes,
      threshold: share.threshold,
      totalShares: share.totalShares,
    });
    if (
      !/^[0-9a-f]{64}$/.test(share.shareCommitmentSha256) ||
      !timingSafeEqualStrings(expectedShareCommit, share.shareCommitmentSha256)
    ) {
      badShareIndexes.push(share.index);
    }
    decoded.push({ bytes, index: share.index });
  }

  if (badShareIndexes.length > 0) {
    return { badShareIndexes, ok: false, reason: 'commitment-mismatch' };
  }
  if (decoded.length < first.threshold) {
    return { ok: false, reason: 'insufficient-shares' };
  }

  const baseSlice = decoded.slice(0, first.threshold);
  const baseXs = baseSlice.map((entry) => entry.index);
  const secret = new Uint8Array(32);

  for (let byteIdx = 0; byteIdx < 32; byteIdx++) {
    const baseYs = baseSlice.map((entry) => entry.bytes[byteIdx]);
    secret[byteIdx] = shamirLagrangeAtX(baseXs, baseYs, 0);
    // Verify every oversupplied share lies on the exact same polynomial
    for (let extra = first.threshold; extra < decoded.length; extra++) {
      const candidate = decoded[extra];
      const expectedY = shamirLagrangeAtX(baseXs, baseYs, candidate.index);
      if (
        candidate.bytes[byteIdx] !== expectedY &&
        !badShareIndexes.includes(candidate.index)
      ) {
        badShareIndexes.push(candidate.index);
      }
    }
  }

  if (badShareIndexes.length > 0) {
    secret.fill(0);
    return { badShareIndexes, ok: false, reason: 'commitment-mismatch' };
  }

  const actualCommitment = await computeEscrowRootCommitment({
    escrowId: first.escrowId,
    secret,
    threshold: first.threshold,
    totalShares: first.totalShares,
  });
  if (!timingSafeEqualStrings(actualCommitment, first.commitmentSha256)) {
    secret.fill(0);
    return { ok: false, reason: 'commitment-mismatch' };
  }

  return {
    commitmentSha256: first.commitmentSha256,
    escrowId: first.escrowId,
    ok: true,
    secret,
  };
}

function encodeEscrowWrapAad(fields: {
  commitmentSha256: string;
  escrowId: string;
  index: number;
  recipientPublicKey: string;
  shareCommitmentSha256: string;
  spaceId: string;
  threshold: number;
  totalShares: number;
  trusteeId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-escrow-wrap-v1',
    fields.spaceId,
    fields.escrowId,
    String(fields.index),
    String(fields.threshold),
    String(fields.totalShares),
    fields.trusteeId,
    fields.recipientPublicKey,
    fields.commitmentSha256,
    fields.shareCommitmentSha256,
  ]);
}

/** Encrypts a single escrow share to a recipient's X25519 public key using ephemeral ECDH and AES-256-GCM. */
export async function wrapEscrowShareForRecipient(options: {
  recipientPublicKey: string;
  share: EscrowShare;
  spaceId: string;
  trusteeId: string;
}): Promise<WrappedEscrowShare> {
  const shareBytes = base64UrlToBytes(options.share.shareData);
  if (!shareBytes || shareBytes.byteLength !== 32) {
    throw new Error('Invalid shareData length');
  }
  const recipientKey = await importX25519PublicKey(options.recipientPublicKey);
  if (!recipientKey) {
    throw new Error('Invalid recipient X25519 public key');
  }
  const eph = await generateEphemeralPairingKeyPair();
  const shared = await deriveEphemeralSharedSecret(
    eph.privateKey,
    options.recipientPublicKey
  );
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const aad = encodeEscrowWrapAad({
    commitmentSha256: options.share.commitmentSha256,
    escrowId: options.share.escrowId,
    index: options.share.index,
    recipientPublicKey: options.recipientPublicKey,
    shareCommitmentSha256: options.share.shareCommitmentSha256,
    spaceId: options.spaceId,
    threshold: options.share.threshold,
    totalShares: options.share.totalShares,
    trusteeId: options.trusteeId,
  });
  const aesKey = await hkdfDeriveAesGcmKey(shared, salt, aad);
  shared.fill(0);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        additionalData: toArrayBuffer(aad),
        iv: toArrayBuffer(iv),
        name: 'AES-GCM',
      },
      aesKey,
      toArrayBuffer(shareBytes)
    )
  );
  return {
    commitmentSha256: options.share.commitmentSha256,
    ephemeralPublicKey: eph.publicKey,
    escrowId: options.share.escrowId,
    index: options.share.index,
    iv: bytesToBase64Url(iv),
    recipientPublicKey: options.recipientPublicKey,
    salt: bytesToBase64Url(salt),
    shareCommitmentSha256: options.share.shareCommitmentSha256,
    spaceId: options.spaceId,
    threshold: options.share.threshold,
    totalShares: options.share.totalShares,
    trusteeId: options.trusteeId,
    version: 1,
    wrappedShare: bytesToBase64Url(ct),
  };
}

/** Decrypts a wrapped escrow share with the recipient's X25519 private key and checks its share commitment. */
export async function unwrapEscrowShare(
  wrapped: WrappedEscrowShare,
  recipientPrivateKey: CryptoKey
): Promise<
  | Readonly<{ ok: true; share: EscrowShare }>
  | Readonly<{
      ok: false;
      reason: 'commitment-mismatch' | 'decryption-failed' | 'invalid-format';
    }>
> {
  if (
    !wrapped ||
    wrapped.version !== 1 ||
    !wrapped.spaceId ||
    !wrapped.escrowId ||
    !wrapped.trusteeId ||
    !Number.isInteger(wrapped.index) ||
    wrapped.index < 1 ||
    wrapped.index > 255
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  const salt = base64UrlToBytes(wrapped.salt);
  const iv = base64UrlToBytes(wrapped.iv);
  const ct = base64UrlToBytes(wrapped.wrappedShare);
  if (
    !salt ||
    salt.byteLength !== 16 ||
    !iv ||
    iv.byteLength !== 12 ||
    !ct ||
    ct.byteLength < 48
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  let shared: Uint8Array;
  try {
    shared = await deriveEphemeralSharedSecret(
      recipientPrivateKey,
      wrapped.ephemeralPublicKey
    );
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  }
  const aad = encodeEscrowWrapAad(wrapped);
  try {
    const aesKey = await hkdfDeriveAesGcmKey(shared, salt, aad);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(aad),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        aesKey,
        toArrayBuffer(ct)
      )
    );
    if (plain.byteLength !== 32) {
      return { ok: false, reason: 'decryption-failed' };
    }
    const expectedShareCommit = await computeEscrowShareCommitment({
      escrowId: wrapped.escrowId,
      index: wrapped.index,
      shareBytes: plain,
      threshold: wrapped.threshold,
      totalShares: wrapped.totalShares,
    });
    if (
      !timingSafeEqualStrings(
        expectedShareCommit,
        wrapped.shareCommitmentSha256
      )
    ) {
      plain.fill(0);
      return { ok: false, reason: 'commitment-mismatch' };
    }
    return {
      ok: true,
      share: {
        commitmentSha256: wrapped.commitmentSha256,
        escrowId: wrapped.escrowId,
        index: wrapped.index,
        shareCommitmentSha256: wrapped.shareCommitmentSha256,
        shareData: bytesToBase64Url(plain),
        threshold: wrapped.threshold,
        totalShares: wrapped.totalShares,
        trusteeId: wrapped.trusteeId,
        version: 1,
      },
    };
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  } finally {
    shared.fill(0);
  }
}

/** Unwraps a trustee's escrow share and re-encrypts it directly to a recovery requester's public key. */
export async function rewrapEscrowShareForRequester(options: {
  requesterRecoveryPublicKey: string;
  trusteePrivateKey: CryptoKey;
  wrapped: WrappedEscrowShare;
}): Promise<
  | Readonly<{ ok: true; rewrapped: WrappedEscrowShare }>
  | Readonly<{
      ok: false;
      reason: 'commitment-mismatch' | 'decryption-failed' | 'invalid-format';
    }>
> {
  const unwrapped = await unwrapEscrowShare(
    options.wrapped,
    options.trusteePrivateKey
  );
  if (!unwrapped.ok) return unwrapped;
  const rewrapped = await wrapEscrowShareForRecipient({
    recipientPublicKey: options.requesterRecoveryPublicKey,
    share: unwrapped.share,
    spaceId: options.wrapped.spaceId,
    trusteeId: options.wrapped.trusteeId,
  });
  return { ok: true, rewrapped };
}
