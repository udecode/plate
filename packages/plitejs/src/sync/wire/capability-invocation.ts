import { canonicalJsonString } from '../../core/canonical-digest';
import {
  type CapabilityToken,
  parseCapabilityToken,
  toWireCapabilityHop,
  type VerifiedCapability,
  verifyCapability,
  type VerifyCapabilityOptions,
} from './capability';
import {
  CAPABILITY_INVOCATION_PREFIX,
  isPositiveSafeTimestamp,
  isSafeScopeIdentifier,
  MAX_NONCE_LENGTH,
} from './capability-scope';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  fromBase64Url,
  randomNonce,
  signEd25519Bytes,
  type SigningInput,
  toBase64Url,
  verifyEd25519ByDid,
} from './did-key';
import { isPlainObject } from './json';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DOMAIN_CAP_INVOCATION = 'sync-cap-v1:invocation';

/** Audience-signed proof-of-possession invocation proving control of `capability.audience`. */
export type CapabilityInvocation = Readonly<{
  capability: CapabilityToken;
  expiresAt: number;
  issuedAt: number;
  nonce: string;
  room: string;
  signature: string;
  version: 1;
}>;

/** Options for `createCapabilityInvocation`. */
export type CreateCapabilityInvocationOptions = Readonly<{
  capability: CapabilityToken;
  expiresAt: number;
  issuedAt?: number;
  nonce?: string;
  room: string;
  signer: SigningInput;
}>;

/** Options for `verifyCapabilityInvocation`. */
export type VerifyCapabilityInvocationOptions = VerifyCapabilityOptions &
  Readonly<{
    room: string;
    /** Optional replay guard returning `true` if the invocation nonce was already used. */
    seenNonce?: (
      nonce: string,
      context: Readonly<{ audience: DidKey; expiresAt: number; room: string }>
    ) => Promise<boolean> | boolean;
  }>;

/** Discriminated verification result returned by `verifyCapabilityInvocation`. */
export type VerifyCapabilityInvocationResult =
  | Readonly<{
      invocation: CapabilityInvocation;
      ok: true;
      verified: VerifiedCapability;
    }>
  | Readonly<{
      code:
        | 'attenuation-violation'
        | 'depth-exceeded'
        | 'expired'
        | 'invalid-invocation'
        | 'invalid-signature'
        | 'invalid-token'
        | 'not-yet-valid'
        | 'principal-mismatch'
        | 'replayed-nonce'
        | 'resource-mismatch'
        | 'revoked'
        | 'room-mismatch'
        | 'untrusted-root';
      ok: false;
      reason: string;
      revokedCid?: string;
    }>;

const invocationSignPayload = (
  room: string,
  capabilityCid: string,
  issuedAt: number,
  expiresAt: number,
  nonce: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_CAP_INVOCATION,
    room,
    capabilityCid,
    String(issuedAt),
    String(expiresAt),
    nonce,
  ]);

/**
 * Creates an audience-signed `pcapi1.<base64url>` invocation proving live
 * possession of `capability.audience`'s private key for a specific sync room.
 */
export const createCapabilityInvocation = async (
  options: CreateCapabilityInvocationOptions
): Promise<string> => {
  const signerDid = didKeyOf(options.signer);

  if (signerDid !== options.capability.audience) {
    throw new Error(
      `Invocation signer (${signerDid}) must match capability audience (${options.capability.audience}).`
    );
  }
  if (!isSafeScopeIdentifier(options.room, 256)) {
    throw new TypeError('Invocation room must be a valid non-empty string.');
  }
  const issuedAt = options.issuedAt ?? Date.now();

  if (
    !isPositiveSafeTimestamp(issuedAt) ||
    !isPositiveSafeTimestamp(options.expiresAt) ||
    options.expiresAt <= issuedAt
  ) {
    throw new RangeError(
      'Invocation requires valid positive timestamps with expiresAt > issuedAt.'
    );
  }

  const nonce = options.nonce ?? randomNonce();

  if (!isSafeScopeIdentifier(nonce, MAX_NONCE_LENGTH)) {
    throw new TypeError('Invalid invocation nonce.');
  }

  const signature = await signEd25519Bytes(
    options.signer,
    invocationSignPayload(
      options.room,
      options.capability.cid,
      issuedAt,
      options.expiresAt,
      nonce
    )
  );

  const wirePayload = {
    capability: toWireCapabilityHop(options.capability),
    expiresAt: options.expiresAt,
    issuedAt,
    nonce,
    room: options.room,
    signature,
    version: 1 as const,
  };

  return `${CAPABILITY_INVOCATION_PREFIX}${toBase64Url(UTF8_ENCODER.encode(canonicalJsonString(wirePayload)))}`;
};

/**
 * Verifies an audience-signed `pcapi1.<base64url>` invocation token and its
 * underlying `CapabilityToken` chain. Bare `pcap1.` tokens are always rejected.
 */
export const verifyCapabilityInvocation = async (
  token: string,
  options: VerifyCapabilityInvocationOptions
): Promise<VerifyCapabilityInvocationResult> => {
  if (
    typeof token !== 'string' ||
    !token.startsWith(CAPABILITY_INVOCATION_PREFIX)
  ) {
    return Object.freeze({
      code: 'invalid-invocation' as const,
      ok: false as const,
      reason:
        'Expected an audience-signed capability invocation (pcapi1.*); bare capability tokens are not accepted.',
    });
  }

  const bytes = fromBase64Url(token.slice(CAPABILITY_INVOCATION_PREFIX.length));

  if (!bytes) {
    return Object.freeze({
      code: 'invalid-invocation' as const,
      ok: false as const,
      reason: 'Malformed base64url capability invocation.',
    });
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return Object.freeze({
      code: 'invalid-invocation' as const,
      ok: false as const,
      reason: 'Malformed JSON inside capability invocation.',
    });
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== 1 ||
    !isSafeScopeIdentifier(parsed.room, 256) ||
    !isPositiveSafeTimestamp(parsed.issuedAt) ||
    !isPositiveSafeTimestamp(parsed.expiresAt) ||
    parsed.expiresAt <= parsed.issuedAt ||
    !isSafeScopeIdentifier(parsed.nonce, MAX_NONCE_LENGTH) ||
    typeof parsed.signature !== 'string' ||
    parsed.signature.length === 0
  ) {
    return Object.freeze({
      code: 'invalid-invocation' as const,
      ok: false as const,
      reason: 'Missing or invalid fields in capability invocation.',
    });
  }

  if (parsed.room !== options.room) {
    return Object.freeze({
      code: 'room-mismatch' as const,
      ok: false as const,
      reason: `Invocation room "${parsed.room}" does not match target room "${options.room}".`,
    });
  }

  const capability = parseCapabilityToken(parsed.capability, 0);

  if (!capability) {
    return Object.freeze({
      code: 'invalid-token' as const,
      ok: false as const,
      reason: 'Malformed capability chain inside invocation.',
    });
  }

  const now = options.now ?? Date.now();

  if (options.checkExpiration !== false) {
    if (now < parsed.issuedAt) {
      return Object.freeze({
        code: 'not-yet-valid' as const,
        ok: false as const,
        reason: 'Invocation issuedAt is in the future.',
      });
    }
    if (now >= parsed.expiresAt) {
      return Object.freeze({
        code: 'expired' as const,
        ok: false as const,
        reason: 'Invocation has expired.',
      });
    }
  }

  const [invSigOk, capResult] = await Promise.all([
    verifyEd25519ByDid(
      capability.audience,
      parsed.signature,
      invocationSignPayload(
        parsed.room,
        capability.cid,
        parsed.issuedAt,
        parsed.expiresAt,
        parsed.nonce
      )
    ),
    verifyCapability(capability, options),
  ]);

  if (!invSigOk) {
    return Object.freeze({
      code: 'invalid-signature' as const,
      ok: false as const,
      reason:
        'Invocation signature does not match capability audience public key.',
    });
  }

  if (!capResult.ok) {
    return capResult;
  }

  // A live capability invocation is strictly post-cutoff; any verified
  // revocation on the chain (including causal cutoff revocations) blocks live use.
  if (capResult.verified.revocationCutoffs.length > 0) {
    return Object.freeze({
      code: 'revoked' as const,
      ok: false as const,
      reason: 'Capability chain has been revoked for live invocations.',
    });
  }

  if (options.seenNonce) {
    const replayed = await options.seenNonce(parsed.nonce, {
      audience: capability.audience,
      expiresAt: parsed.expiresAt,
      room: parsed.room,
    });

    if (replayed) {
      return Object.freeze({
        code: 'replayed-nonce' as const,
        ok: false as const,
        reason: 'Capability invocation nonce was already used.',
      });
    }
  }

  return Object.freeze({
    invocation: Object.freeze({
      capability,
      expiresAt: parsed.expiresAt,
      issuedAt: parsed.issuedAt,
      nonce: parsed.nonce,
      room: parsed.room,
      signature: parsed.signature,
      version: 1 as const,
    }),
    ok: true as const,
    verified: capResult.verified,
  });
};
