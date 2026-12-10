import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, constants as osConstants, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

import { writeFileAtomic } from './shared/safe-path';
import { normalizeSourceUrl } from './shared/secure-fetch';

export type ReleasePublicKeyJwk = Readonly<{
  crv: 'Ed25519';
  kid: string;
  kty: 'OKP';
  x: string;
}>;

export type VerifyFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export type VerifyPassthroughOptions = Readonly<{
  cacheDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: VerifyFetch;
  platform?: NodeJS.Platform;
  releasePublicKeys?: Readonly<Record<string, ReleasePublicKeyJwk>>;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
}>;

type ReleaseManifest = Readonly<{
  kid: string;
  sha256: string;
  signature: string;
  version: string;
}>;

type ResolvedBundle = Readonly<{
  cleanup?: () => void;
  path: string;
}>;

type BootstrapArgs = Readonly<{
  apiUrl?: string;
  apiUrlError?: string;
  offline: boolean;
}>;

const EXECUTABLE_NAME = 'plate-verify';
const DEFAULT_VERIFY_API_URL = 'https://api.platejs.org';
const DEFAULT_RELEASE_VERSION = 'latest';
const RELEASE_FETCH_TIMEOUT_MS = 30_000;
const MAX_RELEASE_BYTES = 16 * 1024 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const SHA256_HEX_PATTERN = /^[\da-f]{64}$/;
const PINNED_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[\dA-Za-z.-]+)?$/;
const BASE64URL_PATTERN = /^[\w-]+$/;
const HEADER_TOKEN_PATTERN = /^[\u0021-\u007E]+$/;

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
const decoder = new TextDecoder();

const isPinnedReleaseVersion = (value: string): boolean =>
  PINNED_VERSION_PATTERN.test(value) && !value.includes('..');

const isRequestedReleaseVersion = (value: string): boolean =>
  value === DEFAULT_RELEASE_VERSION || isPinnedReleaseVersion(value);

const fromBase64Url = (encoded: string): Uint8Array<ArrayBuffer> | null => {
  if (!BASE64URL_PATTERN.test(encoded)) return null;
  const padded = encoded
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(encoded.length / 4) * 4, '=');

  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  } catch {
    return null;
  }
};

const candidateNames = (platform: NodeJS.Platform): readonly string[] =>
  platform === 'win32'
    ? [`${EXECUTABLE_NAME}.exe`, `${EXECUTABLE_NAME}.cmd`, EXECUTABLE_NAME]
    : [EXECUTABLE_NAME];

const isExecutableFile = (
  filePath: string,
  platform: NodeJS.Platform
): boolean => {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(
      filePath,
      platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    );

    return true;
  } catch {
    return false;
  }
};

const isRegularNonSymlinkFile = (filePath: string): boolean => {
  try {
    return lstatSync(filePath).isFile();
  } catch {
    return false;
  }
};

const isNonSymlinkDirectory = (dirPath: string): boolean => {
  try {
    const stat = lstatSync(dirPath);

    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
};

const ancestorBinDirectories = (cwd: string): readonly string[] => {
  const directories: string[] = [];
  let current = resolve(cwd);

  while (true) {
    directories.push(join(current, 'node_modules', '.bin'));
    const parent = dirname(current);

    if (parent === current) break;
    current = parent;
  }

  return directories;
};

/**
 * Locate a `plate-verify` executable in ancestor `node_modules/.bin` folders
 * before scanning `PATH`.
 */
export const findPlateVerifyExecutable = (
  options: Pick<VerifyPassthroughOptions, 'cwd' | 'env' | 'platform'> = {}
): string | null => {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const names = candidateNames(platform);
  const pathValue = env.PATH ?? env.Path ?? '';
  const searchDirs = [
    ...ancestorBinDirectories(cwd),
    ...pathValue.split(delimiter).filter((entry) => entry.length > 0),
  ];

  for (const directory of searchDirs) {
    for (const name of names) {
      const candidate = join(directory, name);

      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }

  return null;
};

const signalExitCode = (signal: NodeJS.Signals | null): number => {
  if (!signal) return 1;
  const signalNumber = osConstants.signals[signal];

  return typeof signalNumber === 'number' ? 128 + signalNumber : 1;
};

const parseBootstrapArgs = (args: readonly string[]): BootstrapArgs => {
  let apiUrl: string | undefined;
  let apiUrlError: string | undefined;
  let offline = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];

    if (arg === '--') break;
    if (arg === '--offline') {
      offline = true;
    } else if (arg === '--api-url') {
      const next = args[i + 1];
      const trimmed = next?.trim() ?? '';

      if (!trimmed || trimmed.startsWith('-')) {
        apiUrlError = '--api-url requires a value.';
      } else {
        apiUrl = trimmed;
        apiUrlError = undefined;
        i += 1;
      }
    } else if (arg?.startsWith('--api-url=')) {
      apiUrlError = 'Use "--api-url <url>" instead of "--api-url=<url>".';
    }
  }

  return { apiUrl, apiUrlError, offline };
};

const safeHomedir = (): string => {
  try {
    return homedir();
  } catch {
    return '';
  }
};

const resolveCacheDir = (
  cwd: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  explicitCacheDir?: string
): string => {
  if (explicitCacheDir) return resolve(cwd, explicitCacheDir);

  const envCache = env.PLATE_VERIFY_CACHE_DIR?.trim();

  if (envCache) return resolve(cwd, envCache);

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();

    if (localAppData) return resolve(cwd, join(localAppData, EXECUTABLE_NAME));
  } else {
    const xdgCache = env.XDG_CACHE_HOME?.trim();

    if (xdgCache) return resolve(cwd, join(xdgCache, EXECUTABLE_NAME));
  }

  const homeFromEnv =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || ''
      : env.HOME?.trim() || '';
  const resolvedHome = homeFromEnv || safeHomedir();

  if (resolvedHome) {
    return resolve(cwd, join(resolvedHome, '.cache', EXECUTABLE_NAME));
  }

  return join(tmpdir(), `${EXECUTABLE_NAME}-cache`);
};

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

const verifyReleaseSignature = async (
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
  const actualSha256 = createHash('sha256').update(input.bytes).digest('hex');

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

const bundleCachePaths = (cacheDir: string, version: string) => ({
  bundlePath: join(cacheDir, `${EXECUTABLE_NAME}-${version}.mjs`),
  latestPath: join(cacheDir, 'latest.json'),
  metaPath: join(cacheDir, `${EXECUTABLE_NAME}-${version}.meta.json`),
});

const parseReleaseManifest = (raw: unknown): ReleaseManifest | null => {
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

const readCachedLatestVersion = (cacheDir: string): string | null => {
  if (!isNonSymlinkDirectory(cacheDir)) return null;

  const latestPath = join(cacheDir, 'latest.json');

  if (!isRegularNonSymlinkFile(latestPath)) return null;

  try {
    const parsed = JSON.parse(readFileSync(latestPath, 'utf-8')) as {
      version?: unknown;
    };

    return typeof parsed.version === 'string' &&
      isPinnedReleaseVersion(parsed.version)
      ? parsed.version
      : null;
  } catch {
    return null;
  }
};

const readVerifiedCachedBundle = async (
  cacheDir: string,
  version: string,
  publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>,
  expectedManifest?: ReleaseManifest
): Promise<string | null> => {
  if (!isPinnedReleaseVersion(version) || !isNonSymlinkDirectory(cacheDir)) {
    return null;
  }

  const { bundlePath, metaPath } = bundleCachePaths(cacheDir, version);

  if (!isRegularNonSymlinkFile(bundlePath)) return null;

  let manifest: ReleaseManifest | null = expectedManifest ?? null;

  if (!manifest) {
    if (!isRegularNonSymlinkFile(metaPath)) return null;

    try {
      manifest = parseReleaseManifest(
        JSON.parse(readFileSync(metaPath, 'utf-8'))
      );
    } catch {
      return null;
    }

    if (!manifest || manifest.version !== version) return null;
  }

  try {
    const bytes = readFileSync(bundlePath);

    await verifyReleaseBundle({
      bytes,
      expectedSha256: manifest.sha256,
      kid: manifest.kid,
      publicKeys,
      signature: manifest.signature,
      version: manifest.version,
    });

    return bundlePath;
  } catch {
    return null;
  }
};

const writeBundleToCacheOrTemp = async (
  cacheDir: string,
  manifest: ReleaseManifest,
  bytes: Uint8Array,
  updateLatest: boolean
): Promise<ResolvedBundle> => {
  try {
    await fs.mkdir(cacheDir, { mode: 0o700, recursive: true });
    const cacheDirStat = await fs.lstat(cacheDir);

    if (cacheDirStat.isSymbolicLink() || !cacheDirStat.isDirectory()) {
      throw new Error(`Refusing non-directory cache path "${cacheDir}".`);
    }

    const { bundlePath, latestPath, metaPath } = bundleCachePaths(
      cacheDir,
      manifest.version
    );

    await writeFileAtomic(bundlePath, Buffer.from(bytes), { mode: 0o700 });
    await writeFileAtomic(metaPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });

    if (updateLatest) {
      await writeFileAtomic(
        latestPath,
        `${JSON.stringify({ version: manifest.version }, null, 2)}\n`,
        { mode: 0o600 }
      );
    }

    return { path: bundlePath };
  } catch {
    const tempDir = mkdtempSync(join(tmpdir(), `${EXECUTABLE_NAME}-run-`));
    const tempBundlePath = join(tempDir, `${EXECUTABLE_NAME}.mjs`);

    writeFileSync(tempBundlePath, bytes, { mode: 0o700 });

    return {
      cleanup: () => {
        try {
          rmSync(tempDir, { force: true, maxRetries: 3, recursive: true });
        } catch {
          // Ignore transient cleanup errors so child exit codes are preserved.
        }
      },
      path: tempBundlePath,
    };
  }
};

const scrubSecret = (message: string, secret?: string): string =>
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

const resolveRemoteVerifyBundle = async (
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

  const manifestRes = await fetchAuthed(
    `${baseUrl}/verify/releases/latest?format=manifest`,
    input.apiKey,
    input.fetchImpl,
    'application/json'
  );

  if (!manifestRes.ok) {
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
    // Refresh latest.json and meta.json best-effort so offline runs see the current latest.
    if (isNonSymlinkDirectory(input.cacheDir)) {
      const { latestPath, metaPath } = bundleCachePaths(
        input.cacheDir,
        manifest.version
      );

      await writeFileAtomic(
        metaPath,
        `${JSON.stringify(manifest, null, 2)}\n`,
        {
          mode: 0o600,
        }
      ).catch(() => undefined);
      await writeFileAtomic(
        latestPath,
        `${JSON.stringify({ version: manifest.version }, null, 2)}\n`,
        { mode: 0o600 }
      ).catch(() => undefined);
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

const resolveCachedVerifyBundle = async (
  cacheDir: string,
  requestedVersion: string,
  publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>
): Promise<string | null> => {
  const version =
    requestedVersion === DEFAULT_RELEASE_VERSION
      ? readCachedLatestVersion(cacheDir)
      : requestedVersion;

  if (!version) return null;

  return readVerifiedCachedBundle(cacheDir, version, publicKeys);
};

const resolveCliEsbuildNodeModulesDir = (): string | null => {
  try {
    const req = createRequire(import.meta.url);
    const esbuildPkgPath = req.resolve('esbuild/package.json');

    return dirname(dirname(esbuildPkgPath));
  } catch {
    return null;
  }
};

const withCliEsbuildNodePath = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv => {
  const esbuildNodeModulesDir = resolveCliEsbuildNodeModulesDir();

  if (!esbuildNodeModulesDir) return env;

  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const existingEntries = (env.NODE_PATH ?? '')
    .split(pathDelimiter)
    .filter((entry) => entry.length > 0);

  if (existingEntries.includes(esbuildNodeModulesDir)) return env;

  return {
    ...env,
    NODE_PATH: [...existingEntries, esbuildNodeModulesDir].join(pathDelimiter),
  };
};

const spawnChild = (
  command: string,
  args: readonly string[],
  options: Readonly<{
    cwd: string;
    env: NodeJS.ProcessEnv;
    platform: NodeJS.Platform;
    shell?: boolean;
    stderr: Pick<NodeJS.WriteStream, 'write'>;
  }>
): number => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    env: withCliEsbuildNodePath(options.env, options.platform),
    ...(options.shell ? { shell: true } : {}),
    stdio: 'inherit',
  });

  if (result.error) {
    options.stderr.write(
      `Failed to run "${command}": ${result.error.message}\n`
    );

    return 1;
  }

  return result.status ?? signalExitCode(result.signal);
};

/**
 * Forward `plate verify [args...]` verbatim to a local `plate-verify` binary,
 * or fetch, Ed25519-verify, and cache the signed release bundle when
 * `PLATE_VERIFY_KEY` is set.
 */
export const runVerifyPassthrough = async (
  args: readonly string[],
  options: VerifyPassthroughOptions = {}
): Promise<number> => {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const stderr = options.stderr ?? process.stderr;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const publicKeys = options.releasePublicKeys ?? PINNED_RELEASE_PUBLIC_KEYS;

  const executable = findPlateVerifyExecutable({ cwd, env, platform });

  if (executable) {
    return spawnChild(executable, args, {
      cwd,
      env,
      platform,
      shell: platform === 'win32' && executable.toLowerCase().endsWith('.cmd'),
      stderr,
    });
  }

  const bootstrapArgs = parseBootstrapArgs(args);
  const cacheDir = resolveCacheDir(cwd, env, platform, options.cacheDir);
  const requestedVersion =
    env.PLATE_VERIFY_VERSION?.trim() || DEFAULT_RELEASE_VERSION;

  if (bootstrapArgs.offline) {
    const cachedPath = await resolveCachedVerifyBundle(
      cacheDir,
      requestedVersion,
      publicKeys
    );

    if (!cachedPath) {
      stderr.write(
        'plate-verify is not installed and no verified cached bundle is available for --offline mode.\n'
      );

      return 2;
    }

    return spawnChild(process.execPath, [cachedPath, ...args], {
      cwd,
      env,
      platform,
      stderr,
    });
  }

  const apiKey = env.PLATE_VERIFY_KEY?.trim();

  if (apiKey) {
    if (bootstrapArgs.apiUrlError) {
      stderr.write(`plate verify error: ${bootstrapArgs.apiUrlError}\n`);

      return 2;
    }

    const apiUrl =
      bootstrapArgs.apiUrl ||
      env.PLATE_VERIFY_API_URL?.trim() ||
      DEFAULT_VERIFY_API_URL;
    let resolved: ResolvedBundle;

    try {
      resolved = await resolveRemoteVerifyBundle({
        apiKey,
        apiUrl,
        cacheDir,
        fetchImpl,
        publicKeys,
        requestedVersion,
      });
    } catch (error) {
      const message = scrubSecret(
        error instanceof Error ? error.message : String(error),
        apiKey
      );

      stderr.write(`plate verify error: ${message}\n`);

      return 2;
    }

    try {
      return spawnChild(process.execPath, [resolved.path, ...args], {
        cwd,
        env,
        platform,
        stderr,
      });
    } finally {
      resolved.cleanup?.();
    }
  }

  const cachedPath = await resolveCachedVerifyBundle(
    cacheDir,
    requestedVersion,
    publicKeys
  );

  if (cachedPath) {
    return spawnChild(process.execPath, [cachedPath, ...args], {
      cwd,
      env,
      platform,
      stderr,
    });
  }

  stderr.write(
    'plate-verify executable was not found in node_modules/.bin or PATH. Install plate-verify before running "plate verify".\n'
  );

  return 1;
};
