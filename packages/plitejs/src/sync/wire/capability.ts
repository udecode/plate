import { canonicalJsonString } from '../../core/canonical-digest';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import {
  capabilityCoversResource,
  CAPABILITY_TOKEN_PREFIX,
  type CapabilityScope,
  isAttenuatedScope,
  isPositiveSafeTimestamp,
  isSafeScopeIdentifier,
  isValidVersionVector,
  MAX_CAPABILITY_CHAIN_DEPTH,
  MAX_NONCE_LENGTH,
  MAX_REASON_LENGTH,
  normalizeCapabilityScope,
} from './capability-scope';
import { normalizeVersionVector, type VersionVector } from './coordinates';
import { SYNC_MAX_GRANT_META_BYTES } from './delegated';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  fromBase64Url,
  isValidDidKey,
  randomNonce,
  signEd25519Bytes,
  type SigningInput,
  toBase64Url,
  verifyEd25519ByDid,
} from './did-key';
import { isPlainObject, readJsonMeta } from './json';
import { sha256HexSync } from './sha256';

export {
  CAPABILITY_INVOCATION_PREFIX,
  CAPABILITY_TOKEN_PREFIX,
  type CapabilityScope,
  MAX_CAPABILITY_CHAIN_DEPTH,
  normalizeSyncGrantScope,
  syncGrantScopeFromCapability,
} from './capability-scope';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const DOMAIN_CAP_CID = 'sync-cap-v1:cid';
const DOMAIN_CAP_TOKEN = 'sync-cap-v1:token';
const DOMAIN_CAP_REVOCATION = 'sync-cap-v1:revocation';

/** Self-contained, content-addressed, Ed25519-signed capability token. */
export type CapabilityToken = Readonly<{
  audience: DidKey;
  cid: string;
  expiresAt?: number;
  issuedAt: number;
  issuer: DidKey;
  maxDelegationDepth: number;
  meta?: Readonly<Record<string, unknown>>;
  nonce: string;
  notBefore?: number;
  proof?: CapabilityToken;
  scope: CapabilityScope;
  signature: string;
  version: 1;
}>;

/** Offline-verifiable, convergent G-Set capability revocation statement. */
export type CapabilityRevocation = Readonly<{
  cid: string;
  issuer: DidKey;
  reason?: string;
  revokedAt: number;
  revokedCutoff?: VersionVector;
  signature: string;
  version: 1;
}>;

/** Options for `issueCapability`. */
export type IssueCapabilityOptions = Readonly<{
  audience: DidKey;
  expiresAt?: number;
  issuedAt?: number;
  issuer: SigningInput;
  maxDelegationDepth?: number;
  meta?: Readonly<Record<string, unknown>>;
  nonce?: string;
  notBefore?: number;
  scope: CapabilityScope;
  sensitivityLattice?: SensitivityLattice;
}>;

/** Options for `attenuateCapability`. */
export type AttenuateCapabilityOptions = Readonly<{
  audience: DidKey;
  expiresAt?: number;
  issuedAt?: number;
  issuer: SigningInput;
  maxDelegationDepth?: number;
  meta?: Readonly<Record<string, unknown>>;
  nonce?: string;
  notBefore?: number;
  parent: CapabilityToken;
  scope: CapabilityScope;
  sensitivityLattice?: SensitivityLattice;
}>;

/** Options for `revokeCapability`. */
export type RevokeCapabilityOptions = Readonly<{
  cid: string;
  issuer: SigningInput;
  reason?: string;
  revokedAt?: number;
  revokedCutoff?: VersionVector;
}>;

/** Options for `verifyCapability`. */
export type VerifyCapabilityOptions = Readonly<{
  /** When `false`, skips `notBefore`/`expiresAt` wall-clock enforcement (for historical audits). Defaults to `true`. */
  checkExpiration?: boolean;
  /** Optional evaluation clock in Unix epoch ms (defaults to `Date.now()`). */
  now?: number;
  /** Optional target resource the leaf capability must authorize. */
  resource?: string;
  /** Optional unordered collection of signed revocations merged as a convergent G-Set. */
  revocations?: Iterable<CapabilityRevocation>;
  /** Optional sensitivity lattice governing clearance validation and attenuation (defaults to `DEFAULT_SENSITIVITY_LATTICE`). */
  sensitivityLattice?: SensitivityLattice;
  /** Trusted root authority `did:key`s that may originate a capability chain. */
  trustRoots: Iterable<DidKey>;
}>;

/** Verified capability summary returned on successful chain verification. */
export type VerifiedCapability = Readonly<{
  audience: DidKey;
  chain: readonly CapabilityToken[];
  cid: string;
  effectiveExpiresAt?: number;
  effectiveNotBefore?: number;
  /** Applicable verified revocations that carried a causal `revokedCutoff` (caller evaluates against op VV). */
  revocationCutoffs: ReadonlyArray<
    Readonly<{
      cid: string;
      cutoff: VersionVector;
      issuer: DidKey;
    }>
  >;
  rootIssuer: DidKey;
  scope: CapabilityScope;
}>;

/** Discriminated verification result returned by `verifyCapability`. */
export type VerifyCapabilityResult =
  | Readonly<{ ok: true; verified: VerifiedCapability }>
  | Readonly<{
      code:
        | 'attenuation-violation'
        | 'depth-exceeded'
        | 'expired'
        | 'invalid-signature'
        | 'invalid-token'
        | 'not-yet-valid'
        | 'principal-mismatch'
        | 'resource-mismatch'
        | 'revoked'
        | 'untrusted-root';
      ok: false;
      reason: string;
      revokedCid?: string;
    }>;

type UnsignedCapabilityBody = Readonly<{
  audience: DidKey;
  expiresAt?: number;
  issuedAt: number;
  issuer: DidKey;
  maxDelegationDepth: number;
  meta?: Readonly<Record<string, unknown>>;
  nonce: string;
  notBefore?: number;
  proofCid?: string;
  scope: CapabilityScope;
  version: 1;
}>;

const computeCapabilityCid = (body: UnsignedCapabilityBody): string =>
  sha256HexSync(
    encodeInjectiveFields([DOMAIN_CAP_CID, canonicalJsonString(body)])
  );

const capabilitySignPayload = (cid: string): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([DOMAIN_CAP_TOKEN, cid]);

const revocationSignPayload = (
  cid: string,
  issuer: DidKey,
  revokedAt: number,
  reason?: string,
  revokedCutoff?: VersionVector
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_CAP_REVOCATION,
    cid,
    issuer,
    String(revokedAt),
    reason ?? '',
    revokedCutoff ? canonicalJsonString(revokedCutoff) : '',
  ]);

const validateTimestamp = (value: number | undefined, label: string): void => {
  if (value !== undefined && !isPositiveSafeTimestamp(value)) {
    throw new TypeError(`Capability ${label} must be a positive safe integer.`);
  }
};

const signCapabilityBody = async (
  options: Readonly<{
    audience: DidKey;
    expiresAt: number | undefined;
    issuedAt: number;
    issuer: SigningInput;
    issuerDid: DidKey;
    maxDelegationDepth: number;
    meta: Readonly<Record<string, unknown>> | undefined;
    nonce: string | undefined;
    notBefore: number | undefined;
    proof?: CapabilityToken;
    scope: CapabilityScope;
  }>
): Promise<CapabilityToken> => {
  if (!isPositiveSafeTimestamp(options.issuedAt)) {
    throw new TypeError('Capability issuedAt must be a positive safe integer.');
  }
  validateTimestamp(options.notBefore, 'notBefore');
  validateTimestamp(options.expiresAt, 'expiresAt');
  if (
    options.notBefore !== undefined &&
    options.expiresAt !== undefined &&
    options.notBefore > options.expiresAt
  ) {
    throw new RangeError('Capability notBefore cannot exceed expiresAt.');
  }
  const nonce = options.nonce ?? randomNonce();

  if (!isSafeScopeIdentifier(nonce, MAX_NONCE_LENGTH)) {
    throw new TypeError('Invalid capability nonce.');
  }
  let meta: Readonly<Record<string, unknown>> | undefined;

  if (options.meta !== undefined) {
    const parsedMeta = readJsonMeta(options.meta, SYNC_MAX_GRANT_META_BYTES);

    if (!parsedMeta) throw new TypeError('Invalid capability meta.');
    meta = parsedMeta;
  }
  const body: UnsignedCapabilityBody = {
    audience: options.audience,
    ...(options.expiresAt !== undefined
      ? { expiresAt: options.expiresAt }
      : {}),
    issuedAt: options.issuedAt,
    issuer: options.issuerDid,
    maxDelegationDepth: options.maxDelegationDepth,
    ...(meta !== undefined ? { meta } : {}),
    nonce,
    ...(options.notBefore !== undefined
      ? { notBefore: options.notBefore }
      : {}),
    ...(options.proof ? { proofCid: options.proof.cid } : {}),
    scope: options.scope,
    version: 1 as const,
  };
  const cid = computeCapabilityCid(body);
  const signature = await signEd25519Bytes(
    options.issuer,
    capabilitySignPayload(cid)
  );

  return Object.freeze({
    ...body,
    cid,
    ...(options.proof ? { proof: options.proof } : {}),
    signature,
  });
};

/** Issues a root Ed25519-signed `CapabilityToken`. */
export const issueCapability = async (
  options: IssueCapabilityOptions
): Promise<CapabilityToken> => {
  const issuerDid = didKeyOf(options.issuer);

  if (!isValidDidKey(options.audience)) {
    throw new TypeError('Capability audience must be a valid Ed25519 did:key.');
  }

  const scope = normalizeCapabilityScope(
    options.scope,
    options.audience,
    options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE
  );

  if (!scope) {
    throw new TypeError('Invalid CapabilityScope.');
  }

  const maxDelegationDepth = options.maxDelegationDepth ?? 0;

  if (
    !Number.isSafeInteger(maxDelegationDepth) ||
    maxDelegationDepth < 0 ||
    maxDelegationDepth > MAX_CAPABILITY_CHAIN_DEPTH
  ) {
    throw new RangeError(
      `Capability maxDelegationDepth must be an integer between 0 and ${MAX_CAPABILITY_CHAIN_DEPTH}.`
    );
  }

  return signCapabilityBody({
    audience: options.audience,
    expiresAt: options.expiresAt,
    issuedAt: options.issuedAt ?? Date.now(),
    issuer: options.issuer,
    issuerDid,
    maxDelegationDepth,
    meta: options.meta,
    nonce: options.nonce,
    notBefore: options.notBefore,
    scope,
  });
};

/**
 * Attenuates an existing `CapabilityToken` offline, producing a child token
 * signed by `parent.audience` with monotonically narrowed scope, depth, and
 * validity window.
 */
export const attenuateCapability = async (
  options: AttenuateCapabilityOptions
): Promise<CapabilityToken> => {
  const { parent } = options;
  const issuerDid = didKeyOf(options.issuer);

  if (issuerDid !== parent.audience) {
    throw new Error(
      `Attenuation issuer (${issuerDid}) must match parent audience (${parent.audience}).`
    );
  }
  if (!isValidDidKey(options.audience)) {
    throw new TypeError('Capability audience must be a valid Ed25519 did:key.');
  }
  if (parent.maxDelegationDepth < 1) {
    throw new Error(
      'Parent capability has maxDelegationDepth 0 and cannot be further delegated.'
    );
  }

  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const scope = normalizeCapabilityScope(
    options.scope,
    options.audience,
    lattice
  );

  if (!scope) {
    throw new TypeError('Invalid CapabilityScope.');
  }
  if (
    !isAttenuatedScope(
      parent.scope,
      scope,
      parent.audience,
      options.audience,
      lattice
    )
  ) {
    throw new Error(
      'Child capability scope widens parent scope; attenuation must be monotonic.'
    );
  }

  const expiresAt = options.expiresAt ?? parent.expiresAt;

  if (
    parent.expiresAt !== undefined &&
    (expiresAt === undefined ||
      !isPositiveSafeTimestamp(expiresAt) ||
      expiresAt > parent.expiresAt)
  ) {
    throw new RangeError(
      'Child capability expiresAt must not exceed parent expiresAt.'
    );
  }

  const notBefore = options.notBefore ?? parent.notBefore;

  if (
    parent.notBefore !== undefined &&
    (notBefore === undefined ||
      !isPositiveSafeTimestamp(notBefore) ||
      notBefore < parent.notBefore)
  ) {
    throw new RangeError(
      'Child capability notBefore must not precede parent notBefore.'
    );
  }

  const maxDelegationDepth =
    options.maxDelegationDepth ?? parent.maxDelegationDepth - 1;

  if (
    !Number.isSafeInteger(maxDelegationDepth) ||
    maxDelegationDepth < 0 ||
    maxDelegationDepth >= parent.maxDelegationDepth
  ) {
    throw new RangeError(
      `Child maxDelegationDepth must be strictly less than parent (${parent.maxDelegationDepth}).`
    );
  }

  return signCapabilityBody({
    audience: options.audience,
    expiresAt,
    issuedAt: options.issuedAt ?? Date.now(),
    issuer: options.issuer,
    issuerDid,
    maxDelegationDepth,
    meta: options.meta,
    nonce: options.nonce,
    notBefore,
    proof: parent,
    scope,
  });
};

/** Signs an offline-verifiable, convergent `CapabilityRevocation` record. */
export const revokeCapability = async (
  options: RevokeCapabilityOptions
): Promise<CapabilityRevocation> => {
  if (
    typeof options.cid !== 'string' ||
    !SHA256_HEX_PATTERN.test(options.cid)
  ) {
    throw new TypeError('Revocation cid must be a 64-char hex SHA-256.');
  }
  const issuerDid = didKeyOf(options.issuer);
  const revokedAt = options.revokedAt ?? Date.now();

  if (!isPositiveSafeTimestamp(revokedAt)) {
    throw new TypeError('revokedAt must be a positive safe integer.');
  }
  if (
    options.reason !== undefined &&
    !isSafeScopeIdentifier(options.reason, MAX_REASON_LENGTH)
  ) {
    throw new TypeError('Invalid revocation reason.');
  }
  let revokedCutoff: VersionVector | undefined;

  if (options.revokedCutoff !== undefined) {
    if (!isValidVersionVector(options.revokedCutoff)) {
      throw new TypeError('Invalid revokedCutoff version vector.');
    }
    revokedCutoff = normalizeVersionVector(options.revokedCutoff);
  }

  const signature = await signEd25519Bytes(
    options.issuer,
    revocationSignPayload(
      options.cid,
      issuerDid,
      revokedAt,
      options.reason,
      revokedCutoff
    )
  );

  return Object.freeze({
    cid: options.cid,
    issuer: issuerDid,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    revokedAt,
    ...(revokedCutoff !== undefined ? { revokedCutoff } : {}),
    signature,
    version: 1 as const,
  });
};

/** Validates and freezes a wire `CapabilityRevocation` shape (signature verified separately). */
const parseCapabilityRevocation = (
  raw: unknown
): CapabilityRevocation | null => {
  if (!isPlainObject(raw) || raw.version !== 1) return null;
  if (
    typeof raw.cid !== 'string' ||
    !SHA256_HEX_PATTERN.test(raw.cid) ||
    !isValidDidKey(raw.issuer) ||
    !isPositiveSafeTimestamp(raw.revokedAt) ||
    typeof raw.signature !== 'string' ||
    raw.signature.length === 0
  ) {
    return null;
  }
  if (
    raw.reason !== undefined &&
    !isSafeScopeIdentifier(raw.reason, MAX_REASON_LENGTH)
  ) {
    return null;
  }
  let revokedCutoff: VersionVector | undefined;

  if (raw.revokedCutoff !== undefined) {
    if (!isValidVersionVector(raw.revokedCutoff)) return null;
    revokedCutoff = normalizeVersionVector(raw.revokedCutoff);
  }

  return Object.freeze({
    cid: raw.cid,
    issuer: raw.issuer,
    ...(raw.reason !== undefined ? { reason: raw.reason } : {}),
    revokedAt: raw.revokedAt,
    ...(revokedCutoff !== undefined ? { revokedCutoff } : {}),
    signature: raw.signature,
    version: 1 as const,
  });
};

/** Recursively parses and validates a `CapabilityToken` shape with pre-parse depth ceiling. */
export const parseCapabilityToken = (
  raw: unknown,
  depth = 0
): CapabilityToken | null => {
  if (depth > MAX_CAPABILITY_CHAIN_DEPTH) return null;
  if (!isPlainObject(raw) || raw.version !== 1) return null;
  if (
    !isValidDidKey(raw.issuer) ||
    !isValidDidKey(raw.audience) ||
    !isPositiveSafeTimestamp(raw.issuedAt) ||
    !isSafeScopeIdentifier(raw.nonce, MAX_NONCE_LENGTH) ||
    typeof raw.signature !== 'string' ||
    raw.signature.length === 0 ||
    typeof raw.maxDelegationDepth !== 'number' ||
    !Number.isSafeInteger(raw.maxDelegationDepth) ||
    raw.maxDelegationDepth < 0 ||
    raw.maxDelegationDepth > MAX_CAPABILITY_CHAIN_DEPTH
  ) {
    return null;
  }
  if (raw.notBefore !== undefined && !isPositiveSafeTimestamp(raw.notBefore)) {
    return null;
  }
  if (raw.expiresAt !== undefined && !isPositiveSafeTimestamp(raw.expiresAt)) {
    return null;
  }
  if (
    raw.notBefore !== undefined &&
    raw.expiresAt !== undefined &&
    raw.notBefore > raw.expiresAt
  ) {
    return null;
  }

  let meta: Readonly<Record<string, unknown>> | undefined;

  if (raw.meta !== undefined) {
    const parsedMeta = readJsonMeta(raw.meta, SYNC_MAX_GRANT_META_BYTES);

    if (!parsedMeta) return null;
    meta = parsedMeta;
  }

  const scope = normalizeCapabilityScope(raw.scope, raw.audience);

  if (!scope) return null;

  let proof: CapabilityToken | undefined;

  if (raw.proof !== undefined) {
    const parsedProof = parseCapabilityToken(raw.proof, depth + 1);

    if (!parsedProof) return null;
    proof = parsedProof;
  }

  const body: UnsignedCapabilityBody = {
    audience: raw.audience,
    ...(raw.expiresAt !== undefined ? { expiresAt: raw.expiresAt } : {}),
    issuedAt: raw.issuedAt,
    issuer: raw.issuer,
    maxDelegationDepth: raw.maxDelegationDepth,
    ...(meta !== undefined ? { meta } : {}),
    nonce: raw.nonce,
    ...(raw.notBefore !== undefined ? { notBefore: raw.notBefore } : {}),
    ...(proof ? { proofCid: proof.cid } : {}),
    scope,
    version: 1 as const,
  };
  const expectedCid = computeCapabilityCid(body);

  if (raw.cid !== undefined && raw.cid !== expectedCid) return null;

  return Object.freeze({
    ...body,
    cid: expectedCid,
    ...(proof ? { proof } : {}),
    signature: raw.signature,
  });
};

type WireCapabilityHop = Readonly<{
  audience: DidKey;
  expiresAt?: number;
  issuedAt: number;
  issuer: DidKey;
  maxDelegationDepth: number;
  meta?: Readonly<Record<string, unknown>>;
  nonce: string;
  notBefore?: number;
  proof?: WireCapabilityHop;
  scope: CapabilityScope;
  signature: string;
  version: 1;
}>;

export const toWireCapabilityHop = (
  token: CapabilityToken
): WireCapabilityHop => ({
  audience: token.audience,
  ...(token.expiresAt !== undefined ? { expiresAt: token.expiresAt } : {}),
  issuedAt: token.issuedAt,
  issuer: token.issuer,
  maxDelegationDepth: token.maxDelegationDepth,
  ...(token.meta !== undefined ? { meta: token.meta } : {}),
  nonce: token.nonce,
  ...(token.notBefore !== undefined ? { notBefore: token.notBefore } : {}),
  ...(token.proof ? { proof: toWireCapabilityHop(token.proof) } : {}),
  scope: token.scope,
  signature: token.signature,
  version: 1 as const,
});

/** Encodes a `CapabilityToken` chain into a compact `pcap1.<base64url>` string (omitting derived CIDs). */
export const encodeCapabilityToken = (token: CapabilityToken): string =>
  `${CAPABILITY_TOKEN_PREFIX}${toBase64Url(UTF8_ENCODER.encode(canonicalJsonString(toWireCapabilityHop(token))))}`;

/** Decodes a compact `pcap1.<base64url>` string into a validated `CapabilityToken` chain, or returns `null`. */
export const decodeCapabilityToken = (
  encoded: string
): CapabilityToken | null => {
  if (
    typeof encoded !== 'string' ||
    !encoded.startsWith(CAPABILITY_TOKEN_PREFIX)
  ) {
    return null;
  }
  const bytes = fromBase64Url(encoded.slice(CAPABILITY_TOKEN_PREFIX.length));

  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(UTF8_DECODER.decode(bytes));

    return parseCapabilityToken(parsed, 0);
  } catch {
    return null;
  }
};

/**
 * Verifies a `CapabilityToken` chain offline:
 * - structural validity, CID integrity, and pre-parse depth ceiling (`<= 8`)
 * - Ed25519 signature on every hop (verified in parallel)
 * - trusted root authority (`root.issuer ∈ trustRoots`)
 * - principal chaining (`child.issuer === parent.audience`)
 * - monotonic scope attenuation, depth decrease, and temporal containment
 * - convergent G-Set revocations (valid iff signed by token's issuer or an ancestor issuer)
 */
export const verifyCapability = async (
  rawToken: CapabilityToken,
  options: VerifyCapabilityOptions
): Promise<VerifyCapabilityResult> => {
  const leaf = parseCapabilityToken(rawToken, 0);

  if (!leaf) {
    return Object.freeze({
      code: 'invalid-token' as const,
      ok: false as const,
      reason: 'Malformed capability token or exceeded maximum chain depth.',
    });
  }

  // Unwind leaf -> root into root -> leaf order.
  const reversed: CapabilityToken[] = [];
  let cursor: CapabilityToken | undefined = leaf;

  while (cursor) {
    if (reversed.length > MAX_CAPABILITY_CHAIN_DEPTH + 1) {
      return Object.freeze({
        code: 'depth-exceeded' as const,
        ok: false as const,
        reason: `Capability chain exceeds maximum depth of ${MAX_CAPABILITY_CHAIN_DEPTH}.`,
      });
    }
    reversed.push(cursor);
    cursor = cursor.proof;
  }

  const chain = reversed.reverse();
  const root = chain[0];
  const trustRootSet = new Set(options.trustRoots);

  if (!trustRootSet.has(root.issuer)) {
    return Object.freeze({
      code: 'untrusted-root' as const,
      ok: false as const,
      reason: `Root issuer ${root.issuer} is not in trustRoots.`,
    });
  }

  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;

  if (
    root.scope.clearance !== undefined &&
    !lattice.isValid(root.scope.clearance)
  ) {
    return Object.freeze({
      code: 'invalid-token' as const,
      ok: false as const,
      reason:
        'Root capability clearance is invalid for the active sensitivity lattice.',
    });
  }

  // Check structural chaining, attenuation, and temporal bounds across hops.
  let effectiveNotBefore = root.notBefore;
  let effectiveExpiresAt = root.expiresAt;

  for (let i = 1; i < chain.length; i += 1) {
    const parent = chain[i - 1];
    const child = chain[i];

    if (child.issuer !== parent.audience) {
      return Object.freeze({
        code: 'principal-mismatch' as const,
        ok: false as const,
        reason: `Hop ${i} issuer (${child.issuer}) does not match parent audience (${parent.audience}).`,
      });
    }
    if (
      parent.maxDelegationDepth < 1 ||
      child.maxDelegationDepth >= parent.maxDelegationDepth
    ) {
      return Object.freeze({
        code: 'depth-exceeded' as const,
        ok: false as const,
        reason: `Hop ${i} maxDelegationDepth (${child.maxDelegationDepth}) is not strictly less than parent (${parent.maxDelegationDepth}).`,
      });
    }
    if (
      !isAttenuatedScope(
        parent.scope,
        child.scope,
        parent.audience,
        child.audience,
        lattice
      )
    ) {
      return Object.freeze({
        code: 'attenuation-violation' as const,
        ok: false as const,
        reason: `Hop ${i} widens parent capability scope.`,
      });
    }
    if (
      parent.expiresAt !== undefined &&
      (child.expiresAt === undefined || child.expiresAt > parent.expiresAt)
    ) {
      return Object.freeze({
        code: 'attenuation-violation' as const,
        ok: false as const,
        reason: `Hop ${i} extends expiresAt past parent.`,
      });
    }
    if (
      parent.notBefore !== undefined &&
      (child.notBefore === undefined || child.notBefore < parent.notBefore)
    ) {
      return Object.freeze({
        code: 'attenuation-violation' as const,
        ok: false as const,
        reason: `Hop ${i} lowers notBefore before parent.`,
      });
    }
    if (child.notBefore !== undefined) {
      effectiveNotBefore =
        effectiveNotBefore === undefined
          ? child.notBefore
          : Math.max(effectiveNotBefore, child.notBefore);
    }
    if (child.expiresAt !== undefined) {
      effectiveExpiresAt =
        effectiveExpiresAt === undefined
          ? child.expiresAt
          : Math.min(effectiveExpiresAt, child.expiresAt);
    }
  }

  if (
    effectiveNotBefore !== undefined &&
    effectiveExpiresAt !== undefined &&
    effectiveNotBefore > effectiveExpiresAt
  ) {
    return Object.freeze({
      code: 'expired' as const,
      ok: false as const,
      reason: 'Capability effective validity window is empty.',
    });
  }

  if (options.checkExpiration !== false) {
    const now = options.now ?? Date.now();

    if (effectiveNotBefore !== undefined && now < effectiveNotBefore) {
      return Object.freeze({
        code: 'not-yet-valid' as const,
        ok: false as const,
        reason: 'Capability is not yet valid.',
      });
    }
    if (effectiveExpiresAt !== undefined && now >= effectiveExpiresAt) {
      return Object.freeze({
        code: 'expired' as const,
        ok: false as const,
        reason: 'Capability has expired.',
      });
    }
  }

  if (
    options.resource !== undefined &&
    !capabilityCoversResource(leaf.scope.resource, options.resource)
  ) {
    return Object.freeze({
      code: 'resource-mismatch' as const,
      ok: false as const,
      reason: `Capability resource "${leaf.scope.resource}" does not cover "${options.resource}".`,
    });
  }

  // Verify every hop's Ed25519 signature in parallel.
  const sigChecks = await Promise.all(
    chain.map((hop) =>
      verifyEd25519ByDid(
        hop.issuer,
        hop.signature,
        capabilitySignPayload(hop.cid)
      )
    )
  );

  for (let i = 0; i < sigChecks.length; i += 1) {
    if (!sigChecks[i]) {
      return Object.freeze({
        code: 'invalid-signature' as const,
        ok: false as const,
        reason: `Invalid Ed25519 signature at capability hop ${i}.`,
      });
    }
  }

  // Evaluate convergent G-Set revocations (order-independent!).
  const revocationCutoffs: Array<
    Readonly<{ cid: string; cutoff: VersionVector; issuer: DidKey }>
  > = [];

  if (options.revocations) {
    const cidIndex = new Map<string, number>();

    for (let i = 0; i < chain.length; i += 1) {
      cidIndex.set(chain[i].cid, i);
    }

    // Collect candidate revocations targeting any hop in this chain from authorized ancestor issuers.
    const candidates: CapabilityRevocation[] = [];

    for (const rawRev of options.revocations) {
      const rev = parseCapabilityRevocation(rawRev);

      if (!rev) continue;
      const targetIdx = cidIndex.get(rev.cid);

      if (targetIdx === undefined) continue;

      let authorized = false;

      for (let j = 0; j <= targetIdx; j += 1) {
        if (chain[j].issuer === rev.issuer) {
          authorized = true;
          break;
        }
      }
      if (!authorized) continue;
      candidates.push(rev);
    }

    if (candidates.length > 0) {
      // Deterministic sort so revocation reporting is 100% arrival-order independent!
      candidates.sort((a, b) => {
        const idxDiff = (cidIndex.get(a.cid) ?? 0) - (cidIndex.get(b.cid) ?? 0);

        if (idxDiff !== 0) return idxDiff;
        if (a.cid !== b.cid) return a.cid < b.cid ? -1 : 1;

        return a.issuer < b.issuer ? -1 : a.issuer > b.issuer ? 1 : 0;
      });

      const revSigChecks = await Promise.all(
        candidates.map((rev) =>
          verifyEd25519ByDid(
            rev.issuer,
            rev.signature,
            revocationSignPayload(
              rev.cid,
              rev.issuer,
              rev.revokedAt,
              rev.reason,
              rev.revokedCutoff
            )
          )
        )
      );

      for (let i = 0; i < candidates.length; i += 1) {
        if (!revSigChecks[i]) continue;
        const rev = candidates[i];

        if (rev.revokedCutoff !== undefined) {
          revocationCutoffs.push(
            Object.freeze({
              cid: rev.cid,
              cutoff: rev.revokedCutoff,
              issuer: rev.issuer,
            })
          );
        } else {
          return Object.freeze({
            code: 'revoked' as const,
            ok: false as const,
            reason: `Capability ${rev.cid} was revoked by ${rev.issuer}.`,
            revokedCid: rev.cid,
          });
        }
      }
    }
  }

  return Object.freeze({
    ok: true as const,
    verified: Object.freeze({
      audience: leaf.audience,
      chain: Object.freeze(chain),
      cid: leaf.cid,
      ...(effectiveExpiresAt !== undefined ? { effectiveExpiresAt } : {}),
      ...(effectiveNotBefore !== undefined ? { effectiveNotBefore } : {}),
      revocationCutoffs: Object.freeze(revocationCutoffs),
      rootIssuer: root.issuer,
      scope: leaf.scope,
    }),
  });
};
