import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { sha256Hex, writeFileAtomic } from '../shared/safe-path';
import {
  DEFAULT_RELEASE_VERSION,
  isPinnedReleaseVersion,
  parseReleaseManifest,
  type ReleaseManifest,
  type ReleasePublicKeyJwk,
  verifyReleaseBundle,
} from './signature';

export const EXECUTABLE_NAME = 'plate-verify';

export type ResolvedBundle = Readonly<{
  cleanup?: () => void;
  path: string;
}>;

export const isRegularNonSymlinkFile = (filePath: string): boolean => {
  try {
    return lstatSync(filePath).isFile();
  } catch {
    return false;
  }
};

export const isNonSymlinkDirectory = (dirPath: string): boolean => {
  try {
    const stat = lstatSync(dirPath);

    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
};

const safeHomedir = (): string => {
  try {
    return homedir();
  } catch {
    return '';
  }
};

export const resolveCacheDir = (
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

export const bundleCachePaths = (cacheDir: string, version: string) => ({
  bundlePath: join(cacheDir, `${EXECUTABLE_NAME}-${version}.mjs`),
  latestPath: join(cacheDir, 'latest.json'),
  metaPath: join(cacheDir, `${EXECUTABLE_NAME}-${version}.meta.json`),
});

export const readCachedLatestVersion = (
  cacheDir: string,
  cacheDirVerified = false
): string | null => {
  if (!cacheDirVerified && !isNonSymlinkDirectory(cacheDir)) return null;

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

export const readVerifiedCachedBundle = async (
  cacheDir: string,
  version: string,
  publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>,
  expectedManifest?: ReleaseManifest,
  cacheDirVerified = false
): Promise<string | null> => {
  if (
    !isPinnedReleaseVersion(version) ||
    (!cacheDirVerified && !isNonSymlinkDirectory(cacheDir))
  ) {
    return null;
  }

  const { bundlePath, metaPath } = bundleCachePaths(cacheDir, version);

  if (!isRegularNonSymlinkFile(bundlePath)) return null;

  if (expectedManifest) {
    if (expectedManifest.version !== version) return null;

    try {
      const bytes = readFileSync(bundlePath);

      return sha256Hex(bytes) === expectedManifest.sha256 ? bundlePath : null;
    } catch {
      return null;
    }
  }

  if (!isRegularNonSymlinkFile(metaPath)) return null;

  let manifest: ReleaseManifest | null;

  try {
    manifest = parseReleaseManifest(
      JSON.parse(readFileSync(metaPath, 'utf-8'))
    );
  } catch {
    return null;
  }

  if (!manifest || manifest.version !== version) return null;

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

export const writeBundleToCacheOrTemp = async (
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

export const resolveCachedVerifyBundle = async (
  cacheDir: string,
  requestedVersion: string,
  publicKeys: Readonly<Record<string, ReleasePublicKeyJwk>>
): Promise<string | null> => {
  if (!isNonSymlinkDirectory(cacheDir)) return null;

  const version =
    requestedVersion === DEFAULT_RELEASE_VERSION
      ? readCachedLatestVersion(cacheDir, true)
      : requestedVersion;

  if (!version) return null;

  return readVerifiedCachedBundle(
    cacheDir,
    version,
    publicKeys,
    undefined,
    true
  );
};
