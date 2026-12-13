import { sha256Hex } from '../shared/safe-path';

export type ReleasePublicKeyJwk = Readonly<{
  crv: 'Ed25519';
  kid: string;
  kty: 'OKP';
  x: string;
}>;

export type ReleaseManifest = Readonly<{
  kid: string;
  sha256: string;
  signature: string;
  version: string;
}>;

export const DEFAULT_RELEASE_VERSION = 'latest';

const SHA256_HEX_PATTERN = /^[\da-f]{64}$/;
const PINNED_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[\dA-Za-z.-]+)?$/;
const BASE64URL_PATTERN = /^[\w-]+$/;

export const PINNED_RELEASE_PUBLIC_KEYS: Readonly<
  Record<string, ReleasePublicKeyJwk>
> = Object.freeze({
  'plate-release-v1': Object.freeze({
    crv: 'Ed25519',
    kid: 'plate-release-v1',
    kty: 'OKP',
    x: 'ut1NVrUVHfHLkSIZt-9rt1OJOR7dUN2N3lcKnT65mww',
  }),
});

const encoder = new TextEncoder();

export const isPinnedReleaseVersion = (value: string): boolean =>
  PINNED_VERSION_PATTERN.test(value) && !value.includes('..');

export const isRequestedReleaseVersion = (value: string): boolean =>
  value === DEFAULT_RELEASE_VERSION || isPinnedReleaseVersion(value);

const fromBase64Url = (encoded: string): Uint8Array<ArrayBuffer> | null => {
  if (!BASE64URL_PATTERN.test(encoded) || encoded.length % 4 === 1) {
    return null;
  }

  return new Uint8Array(Buffer.from(encoded, 'base64url'));
};

export const parseReleaseManifest = (raw: unknown): ReleaseManifest | null => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const { kid, sha256, signature, version } = record;

  if (
    typeof version !== 'string' ||
    !isPinnedReleaseVersion(version) ||
    typeof sha256 !== 'string' ||
    !SHA256_HEX_PATTERN.test(sha256) ||
    typeof signature !== 'string' ||
    signature.length === 0 ||
    typeof kid !== 'string' ||
    kid.length === 0
  ) {
    return null;
  }

  return { kid, sha256, signature, version };
};

export const verifyReleaseSignature = async (
  input: Readonly<{
    kid: string;
    publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>;
    sha256: string;
    signature: string;
    version: string;
  }>
): Promise<void> => {
  if (!isPinnedReleaseVersion(input.version)) {
    throw new Error(`Invalid plate-verify release version "${input.version}".`);
  }
  if (!SHA256_HEX_PATTERN.test(input.sha256)) {
    throw new Error('Release metadata has an invalid SHA-256 digest.');
  }

  const publicKeyJwk = Object.hasOwn(input.publicKeys, input.kid)
    ? input.publicKeys[input.kid]
    : undefined;

  if (!publicKeyJwk) {
    throw new Error(
      `Release signing key id "${input.kid}" is not in the pinned trust store.`
    );
  }

  const sigBytes = fromBase64Url(input.signature);

  if (!sigBytes) {
    throw new Error('Malformed Ed25519 release signature.');
  }

  const key = await crypto.subtle.importKey(
    'jwk',
    { crv: 'Ed25519', kty: 'OKP', x: publicKeyJwk.x },
    { name: 'Ed25519' },
    false,
    ['verify']
  );

  const valid = await crypto.subtle.verify(
    'Ed25519',
    key,
    sigBytes,
    encoder.encode(`plate-verify:${input.version}:${input.sha256}`)
  );

  if (!valid) {
    throw new Error('Bundle Ed25519 release signature verification failed.');
  }
};

export const verifyReleaseBundle = async (
  input: Readonly<{
    bytes: Uint8Array;
    expectedSha256: string;
    kid: string;
    publicKeys?: Readonly<Record<string, ReleasePublicKeyJwk>>;
    signature: string;
    version: string;
  }>
): Promise<string> => {
  const actualSha256 = sha256Hex(input.bytes);

  if (actualSha256 !== input.expectedSha256) {
    throw new Error(
      `Bundle SHA-256 mismatch: expected ${input.expectedSha256}, got ${actualSha256}.`
    );
  }

  await verifyReleaseSignature({
    kid: input.kid,
    publicKeys: input.publicKeys ?? PINNED_RELEASE_PUBLIC_KEYS,
    sha256: actualSha256,
    signature: input.signature,
    version: input.version,
  });

  return actualSha256;
};
