import { readFileSync } from 'node:fs';

import { normalizeSourceUrl } from '../shared/secure-fetch';
import {
  bundleCachePaths,
  isNonSymlinkDirectory,
  isRegularNonSymlinkFile,
  readVerifiedCachedBundle,
  type ResolvedBundle,
  writeBundleToCacheOrTemp,
} from './cache';
import {
  decodeUtf8,
  fetchAuthed,
  formatHttpError,
  isTransientManifestStatus,
  MAX_METADATA_BYTES,
  MAX_RELEASE_BYTES,
  readCappedBytes,
  scrubSecret,
  type VerifyFetch,
  writeCacheTextIfChanged,
} from './http';
import {
  DEFAULT_RELEASE_VERSION,
  isPinnedReleaseVersion,
  isRequestedReleaseVersion,
  parseReleaseManifest,
  type ReleaseManifest,
  type ReleasePublicKeyJwk,
  verifyReleaseBundle,
  verifyReleaseSignature,
} from './signature';

export { scrubSecret, type VerifyFetch };

const HEADER_TOKEN_PATTERN = /^[\u0021-\u007E]+$/;

const downloadVerifiedBundle = async (
  input: Readonly<{
    apiKey: string;
    baseUrl: string;
    cacheDir: string;
    expectedManifest?: ReleaseManifest;
    fetchImpl: VerifyFetch;
    publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>;
    updateLatest: boolean;
    version: string;
  }>
): Promise<ResolvedBundle> => {
  const response = await fetchAuthed(
    `${input.baseUrl}/verify/releases/${encodeURIComponent(input.version)}`,
    input.apiKey,
    input.fetchImpl
  );

  if (!response.ok) {
    throw new Error(
      await formatHttpError(response, 'download plate-verify', input.apiKey)
    );
  }

  const resolvedVersion =
    response.headers.get('x-plate-verify-version')?.trim() ?? input.version;
  const expectedSha256 =
    response.headers.get('x-plate-verify-sha256')?.trim() ?? '';
  const signature =
    response.headers.get('x-plate-verify-signature')?.trim() ?? '';
  const kid =
    response.headers.get('x-plate-verify-kid')?.trim() ?? 'release-v1';

  if (!expectedSha256 || !signature) {
    throw new Error(
      'Release response is missing X-Plate-Verify-Sha256 or X-Plate-Verify-Signature headers.'
    );
  }
  if (!isPinnedReleaseVersion(resolvedVersion)) {
    throw new Error(
      `Release response returned an invalid version "${resolvedVersion}".`
    );
  }
  if (
    input.expectedManifest &&
    (resolvedVersion !== input.expectedManifest.version ||
      expectedSha256 !== input.expectedManifest.sha256)
  ) {
    throw new Error(
      'Downloaded plate-verify release does not match the verified release manifest.'
    );
  }
  if (
    input.version !== DEFAULT_RELEASE_VERSION &&
    resolvedVersion !== input.version
  ) {
    throw new Error(
      `Requested plate-verify ${input.version}, but server returned ${resolvedVersion}.`
    );
  }

  const bytes = await readCappedBytes(
    response,
    MAX_RELEASE_BYTES,
    'plate-verify bundle'
  );

  if (bytes.byteLength === 0) {
    throw new Error('Downloaded plate-verify bundle was empty.');
  }

  await verifyReleaseBundle({
    bytes,
    expectedSha256,
    kid,
    publicKeys: input.publicKeys,
    signature,
    version: resolvedVersion,
  });

  const manifest: ReleaseManifest = {
    kid,
    sha256: expectedSha256,
    signature,
    version: resolvedVersion,
  };

  return writeBundleToCacheOrTemp(
    input.cacheDir,
    manifest,
    bytes,
    input.updateLatest
  );
};

const tryReadVerifiedLatestCachedBundle = async (
  cacheDir: string,
  publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>
): Promise<ResolvedBundle | null> => {
  if (!isNonSymlinkDirectory(cacheDir)) return null;
  const { latestPath } = bundleCachePaths(cacheDir, '0.0.0');
  if (!isRegularNonSymlinkFile(latestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(latestPath, 'utf-8')) as {
      version?: unknown;
    };
    if (
      typeof parsed.version !== 'string' ||
      !isPinnedReleaseVersion(parsed.version)
    ) {
      return null;
    }
    const cachedPath = await readVerifiedCachedBundle(
      cacheDir,
      parsed.version,
      publicKeys
    );
    return cachedPath ? { path: cachedPath } : null;
  } catch {
    return null;
  }
};

export const resolveRemoteVerifyBundle = async (
  input: Readonly<{
    apiKey: string;
    apiUrl: string;
    cacheDir: string;
    fetchImpl: VerifyFetch;
    publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>;
    requestedVersion: string;
  }>
): Promise<ResolvedBundle> => {
  if (!HEADER_TOKEN_PATTERN.test(input.apiKey)) {
    throw new Error(
      'PLATE_VERIFY_KEY contains invalid characters and cannot be sent in an Authorization header.'
    );
  }
  if (!isRequestedReleaseVersion(input.requestedVersion)) {
    throw new Error(
      `Invalid PLATE_VERIFY_VERSION "${input.requestedVersion}".`
    );
  }

  const baseUrl = normalizeSourceUrl(input.apiUrl);

  if (input.requestedVersion !== DEFAULT_RELEASE_VERSION) {
    const cachedPath = await readVerifiedCachedBundle(
      input.cacheDir,
      input.requestedVersion,
      input.publicKeys
    );

    if (cachedPath) return { path: cachedPath };

    return downloadVerifiedBundle({
      apiKey: input.apiKey,
      baseUrl,
      cacheDir: input.cacheDir,
      fetchImpl: input.fetchImpl,
      publicKeys: input.publicKeys,
      updateLatest: false,
      version: input.requestedVersion,
    });
  }

  let manifestRes: Response;
  try {
    manifestRes = await fetchAuthed(
      `${baseUrl}/verify/releases/latest?format=manifest`,
      input.apiKey,
      input.fetchImpl,
      'application/json'
    );
  } catch (error) {
    const cached = await tryReadVerifiedLatestCachedBundle(
      input.cacheDir,
      input.publicKeys
    );
    if (cached) return cached;
    throw error;
  }

  if (!manifestRes.ok) {
    if (isTransientManifestStatus(manifestRes.status)) {
      const cached = await tryReadVerifiedLatestCachedBundle(
        input.cacheDir,
        input.publicKeys
      );
      if (cached) return cached;
    }
    throw new Error(
      await formatHttpError(
        manifestRes,
        'fetch plate-verify release manifest',
        input.apiKey
      )
    );
  }

  let rawManifest: unknown;

  try {
    const rawBytes = await readCappedBytes(
      manifestRes,
      MAX_METADATA_BYTES,
      'release manifest'
    );

    rawManifest = JSON.parse(decodeUtf8(rawBytes));
  } catch (error) {
    const cached = await tryReadVerifiedLatestCachedBundle(
      input.cacheDir,
      input.publicKeys
    );
    if (cached) return cached;
    if (error instanceof Error && error.message.includes('size')) {
      throw error;
    }
    throw new Error('Release manifest response was not valid JSON.', {
      cause: error,
    });
  }

  const manifest = parseReleaseManifest(rawManifest);

  if (!manifest) {
    throw new Error('Release manifest is missing required integrity fields.');
  }

  await verifyReleaseSignature({
    kid: manifest.kid,
    publicKeys: input.publicKeys,
    sha256: manifest.sha256,
    signature: manifest.signature,
    version: manifest.version,
  });

  const cachedPath = await readVerifiedCachedBundle(
    input.cacheDir,
    manifest.version,
    input.publicKeys,
    manifest
  );

  if (cachedPath) {
    // Refresh latest.json and meta.json best-effort when stale so offline runs see the current latest.
    if (isNonSymlinkDirectory(input.cacheDir)) {
      const { latestPath, metaPath } = bundleCachePaths(
        input.cacheDir,
        manifest.version
      );

      await writeCacheTextIfChanged(
        metaPath,
        `${JSON.stringify(manifest, null, 2)}\n`
      );
      await writeCacheTextIfChanged(
        latestPath,
        `${JSON.stringify({ version: manifest.version }, null, 2)}\n`
      );
    }

    return { path: cachedPath };
  }

  return downloadVerifiedBundle({
    apiKey: input.apiKey,
    baseUrl,
    cacheDir: input.cacheDir,
    expectedManifest: manifest,
    fetchImpl: input.fetchImpl,
    publicKeys: input.publicKeys,
    updateLatest: true,
    version: manifest.version,
  });
};
