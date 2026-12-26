import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { needsPlateDistBuild } from '../../../tooling/scripts/ensure-platejs-dist.mjs';
import {
  isBrowserProdCacheDisabled,
  resolveBrowserProdCacheRoot,
  restoreBrowserProdCache,
  saveBrowserProdCache,
} from './www-browser-prod/cache.mjs';
import {
  computeBrowserProdInputDigest,
  computeBrowserProdStatSignature,
  isBrowserProdFresh,
  readBrowserProdManifest,
  writeManifestAtomically,
} from './www-browser-prod/digest.mjs';
import {
  BROWSER_PROD_DIST_DIR,
  BROWSER_PROD_MANIFEST_VERSION,
  canServeRoutesFromBrowserProd,
  resolveBrowserServerMode,
  WWW_BROWSER_PROD_BUILD_PATHS,
} from './www-browser-prod/routes.mjs';

export {
  BROWSER_PROD_DIST_DIR,
  BROWSER_PROD_MANIFEST_VERSION,
  canServeRoutesFromBrowserProd,
  computeBrowserProdInputDigest,
  computeBrowserProdStatSignature,
  isBrowserProdCacheDisabled,
  isBrowserProdFresh,
  resolveBrowserProdCacheRoot,
  resolveBrowserServerMode,
  restoreBrowserProdCache,
  saveBrowserProdCache,
  WWW_BROWSER_PROD_BUILD_PATHS,
};

const WORKSPACE_REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const BUILD_LOCK_POLL_INTERVAL_MS = 200;
const BUILD_LOCK_TIMEOUT_MS = 600_000;

export const browserProdBuildLockPath = (appRoot) => {
  const hash = createHash('sha256')
    .update(realpathSync(appRoot))
    .digest('hex')
    .slice(0, 12);
  const lockParent =
    process.platform !== 'win32' && existsSync('/tmp') ? '/tmp' : tmpdir();
  return path.join(lockParent, `plate-www-browser-prod-build-${hash}.lock`);
};

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

export const tryAcquireBuildLock = (lockPath, nowMs = Date.now()) => {
  try {
    const fd = openSync(lockPath, 'wx');
    try {
      writeFileSync(fd, `${process.pid}\n`, 'utf-8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error) {
    if (error?.code !== 'EEXIST') return false;
    try {
      const ownerPid = Number.parseInt(
        readFileSync(lockPath, 'utf-8').trim(),
        10
      );
      if (isProcessAlive(ownerPid)) return false;
      const lockAgeMs = nowMs - statSync(lockPath).mtimeMs;
      if (Number.isNaN(ownerPid) && lockAgeMs < 5000) return false;
      unlinkSync(lockPath);
      return tryAcquireBuildLock(lockPath, nowMs);
    } catch {
      return false;
    }
  }
};

const waitDelay = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });

export const acquireBuildLock = async (
  lockPath,
  signal,
  timeoutMs = BUILD_LOCK_TIMEOUT_MS
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return false;
    if (tryAcquireBuildLock(lockPath)) return true;
    await waitDelay(BUILD_LOCK_POLL_INTERVAL_MS, signal);
  }
  throw new Error(
    `Timed out waiting ${timeoutMs}ms for www browser-prod build lock at ${lockPath}`
  );
};

const runChild = (cwd, command, args, env, onActiveChild) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: 'inherit',
    });

    onActiveChild?.(child);

    child.once('error', (error) => {
      onActiveChild?.(null);
      reject(error);
    });

    child.once('close', (code, signal) => {
      onActiveChild?.(null);
      resolve({ code, signal });
    });
  });

/**
 * @param {{ appRoot: string; distDirName?: string; env?: Record<string, string | undefined>; force?: boolean; onActiveChild?: ((child: import('node:child_process').ChildProcess | null) => void); signal?: AbortSignal }} options
 */
export const buildWwwBrowserProdIfStale = async ({
  appRoot,
  distDirName = BROWSER_PROD_DIST_DIR,
  env = process.env,
  force = false,
  onActiveChild,
  signal,
}) => {
  const repoRoot = path.resolve(appRoot, '../..');
  const hasPrebuiltPlatejs = (env.PLATE_DIST_PREBUILT ?? '')
    .split(',')
    .map((item) => item.trim())
    .includes('platejs');
  const shouldRunDistEnsure =
    !hasPrebuiltPlatejs &&
    (path.resolve(repoRoot) !== WORKSPACE_REPO_ROOT ||
      needsPlateDistBuild(repoRoot, { env }));
  if (shouldRunDistEnsure) {
    const distEnsureResult = await runChild(
      repoRoot,
      process.execPath,
      ['tooling/scripts/ensure-platejs-dist.mjs'],
      { ...env },
      onActiveChild
    );
    if (signal?.aborted) return null;
    if (distEnsureResult.code !== 0) {
      throw new Error(
        `node tooling/scripts/ensure-platejs-dist.mjs failed with exit code ${distEnsureResult.code ?? 1}`
      );
    }
  }

  const lockPath = browserProdBuildLockPath(appRoot);
  const locked = await acquireBuildLock(lockPath, signal);
  if (!locked) return null;

  try {
    const shouldForce = force || env.PLATE_WWW_BROWSER_FORCE_BUILD === '1';
    const statSignature = computeBrowserProdStatSignature(appRoot);
    const existingManifest = shouldForce
      ? null
      : readBrowserProdManifest(appRoot, distDirName);

    if (
      existingManifest &&
      typeof existingManifest.inputDigest === 'string' &&
      existingManifest.statSignature === statSignature
    ) {
      saveBrowserProdCache(appRoot, distDirName, existingManifest.inputDigest, {
        env,
      });
      return {
        built: false,
        distDirName,
        inputDigest: existingManifest.inputDigest,
      };
    }

    const inputDigest = computeBrowserProdInputDigest(appRoot);

    if (existingManifest && existingManifest.inputDigest === inputDigest) {
      writeManifestAtomically(
        path.join(appRoot, distDirName),
        inputDigest,
        statSignature
      );
      saveBrowserProdCache(appRoot, distDirName, inputDigest, { env });
      return { built: false, distDirName, inputDigest };
    }

    if (
      !shouldForce &&
      restoreBrowserProdCache(
        appRoot,
        distDirName,
        inputDigest,
        statSignature,
        { env }
      )
    ) {
      return { built: false, cached: true, distDirName, inputDigest };
    }

    const buildEnv = {
      ...env,
      NEXT_PUBLIC_PLATE_BROWSER_HANDLE: '1',
      NODE_ENV: 'production',
      PLATE_BUILD_BASIC: '0',
      PLATE_WWW_BROWSER_PROD: '1',
      PLATE_WWW_DIST_DIR: distDirName,
      PLATE_WWW_DYNAMIC_DOCS: '1',
      PLATE_WWW_PLITE: '1',
      PLATE_WWW_SKIP_MDX_INIT: '1',
      PLATE_WWW_SYNC_DEMO: '1',
    };

    const buildResult = await runChild(
      appRoot,
      process.execPath,
      [
        'scripts/build-next.mjs',
        '--turbopack',
        '--debug-build-paths',
        WWW_BROWSER_PROD_BUILD_PATHS.join(','),
      ],
      buildEnv,
      onActiveChild
    );

    if (signal?.aborted) return null;
    if (buildResult.code !== 0) {
      throw new Error(
        `www browser-prod build failed with exit code ${buildResult.code ?? 1}`
      );
    }

    writeManifestAtomically(
      path.join(appRoot, distDirName),
      inputDigest,
      computeBrowserProdStatSignature(appRoot)
    );
    saveBrowserProdCache(appRoot, distDirName, inputDigest, { env });
    return { built: true, distDirName, inputDigest };
  } finally {
    rmSync(lockPath, { force: true });
  }
};
