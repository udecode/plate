import { readFileSync } from 'node:fs';

import { writeFileAtomic } from '../shared/safe-path';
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
  DEFAULT_RELEASE_VERSION,
  isPinnedReleaseVersion,
  isRequestedReleaseVersion,
  parseReleaseManifest,
  type ReleaseManifest,
  type ReleasePublicKeyJwk,
  verifyReleaseBundle,
  verifyReleaseSignature,
} from './signature';

export type VerifyFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

const RELEASE_FETCH_TIMEOUT_MS = 30_000;
const MAX_RELEASE_BYTES = 16 * 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const HEADER_TOKEN_PATTERN = /^[\u0021-\u007E]+$/;

const decoder = new TextDecoder();

const readCappedBytes = async (
  response: Response,
  maxBytes: number,
  label: string
): Promise<Uint8Array> => {
  const contentLength = response.headers.get('content-length');

  if (contentLength) {
    const declared = Number(contentLength);

    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Unexpected ${label} size (${declared} bytes exceeds ${maxBytes}-byte limit).`
      );
    }
  }

  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());

    if (bytes.byteLength > maxBytes) {
      throw new Error(
        `Unexpected ${label} size (${bytes.byteLength} bytes exceeds ${maxBytes}-byte limit).`
      );
    }

    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `Unexpected ${label} size (exceeds ${maxBytes}-byte limit).`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return combined;
};

export const scrubSecret = (message: string, secret?: string): string =>
  secret ? message.replaceAll(secret, '[REDACTED]') : message;

const formatHttpError = async (
  response: Response,
  label: string,
  apiKey: string
): Promise<string> => {
  let detail = '';

  try {
    const rawBytes = await readCappedBytes(
      response,
      MAX_METADATA_BYTES,
      'error response'
    );
    const text = decoder.decode(rawBytes).trim();

    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: unknown };

        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          detail = parsed.error.trim();
        }
      } catch {
        detail = text;
      }
    }
  } catch {
    // Ignore unreadable or oversized error response bodies.
  }

  const sanitized = scrubSecret(detail, apiKey)
    .replaceAll(/[\r\n\t]+/g, ' ')
    .slice(0, 200);
  const hint =
    response.status === 401
      ? 'Check PLATE_VERIFY_KEY.'
      : response.status === 403
        ? 'An active Plate Business or Enterprise key is required.'
        : '';

  return `Failed to ${label} (HTTP ${response.status})${sanitized ? `: ${sanitized}` : ''}.${hint ? ` ${hint}` : ''}`;
};

const fetchAuthed = async (
  url: string,
  apiKey: string,
  fetchImpl: VerifyFetch,
  accept?: string
): Promise<Response> =>
  fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(accept ? { Accept: accept } : {}),
    },
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(RELEASE_FETCH_TIMEOUT_MS),
  });

const writeCacheTextIfChanged = async (
  filePath: string,
  expected: string
): Promise<void> => {
  if (isRegularNonSymlinkFile(filePath)) {
    try {
      if (readFileSync(filePath, 'utf-8') === expected) return;
    } catch {
      // Rewrite unreadable cache metadata best-effort.
    }
  }

  await writeFileAtomic(filePath, expected, { mode: 0o600 }).catch(
    () => undefined
  );
};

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

const isTransientManifestStatus = (status: number): boolean =>
  status >= 500 || status === 429 || status === 408;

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

    rawManifest = JSON.parse(decoder.decode(rawBytes));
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
