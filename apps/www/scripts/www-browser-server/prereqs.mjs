import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ensureRegistry, hasRegistryOutputs } from '../registry-cache.mjs';

export const SERVER_START_TIMEOUT_MS = 300_000;
export const SHARED_DIST_DIR_NAME = '.next-plite-browser';

const REQUIRED_GENERATED_MANIFESTS = [
  'src/generated/api-reference-manifest.json',
  'src/generated/component-props-manifest.json',
  'src/generated/docs-search-index-en.json',
  'src/generated/docs-search-index-cn.json',
  'src/generated/docs-search-api-anchors.json',
];
const DEV_SOURCE_OUTPUTS = [
  '.source-dev/browser.ts',
  '.source-dev/dynamic.ts',
  '.source-dev/server.ts',
  '.source-dev/source.config.mjs',
];

const maxMtimeMs = (targetPath) => {
  let latest = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let stat;
    try {
      stat = statSync(current);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
    if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    if (stat.isDirectory()) {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        stack.push(path.join(current, entry.name));
      }
    }
  }
  return latest;
};

export const isDevSourceFresh = (appRoot) => {
  let minOutputMtimeMs = Number.POSITIVE_INFINITY;
  for (const relPath of DEV_SOURCE_OUTPUTS) {
    const fullPath = path.join(appRoot, relPath);
    if (!existsSync(fullPath)) return false;
    const stat = statSync(fullPath);
    if (stat.size === 0) return false;
    if (stat.mtimeMs < minOutputMtimeMs) minOutputMtimeMs = stat.mtimeMs;
  }

  const repoRoot = path.resolve(appRoot, '../..');
  const docsDir = path.join(repoRoot, 'content/docs');
  if (!existsSync(docsDir)) return false;

  const newestInputMtimeMs = Math.max(
    maxMtimeMs(path.join(appRoot, 'source.config.ts')),
    maxMtimeMs(docsDir)
  );
  return minOutputMtimeMs >= newestInputMtimeMs;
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

export const sharedDistLockPath = (appRoot) => {
  const expectedRoot = realpathSync(appRoot);
  const lockDir =
    process.platform !== 'win32' && existsSync('/tmp') ? '/tmp' : tmpdir();
  return path.join(
    lockDir,
    `plate-www-browser-${createHash('sha256').update(expectedRoot).digest('hex').slice(0, 12)}.lock`
  );
};

export const acquireSharedDistLock = (lockPath) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, `${process.pid}\n`, 'utf-8');
      closeSync(fd);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') return false;
      try {
        const ownerPid = Number(readFileSync(lockPath, 'utf-8').trim());
        if (isProcessAlive(ownerPid)) return false;
        unlinkSync(lockPath);
      } catch {
        return false;
      }
    }
  }
  return false;
};

const runSetupChild = (appRoot, command, args, env, onActiveChild) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: appRoot,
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

export const ensureWwwBrowserPrereqs = async ({
  appRoot,
  env = process.env,
  onActiveChild,
  signal,
}) => {
  if (env.PLATE_WWW_PREREQS_READY === '1') return true;

  const skipRegistryBuild = env.PLATE_WWW_SKIP_REGISTRY_BUILD === '1';

  if (!skipRegistryBuild || !hasRegistryOutputs(appRoot)) {
    ensureRegistry(appRoot, {
      onlyIfMissing: skipRegistryBuild,
      quiet: skipRegistryBuild,
    });
    if (signal?.aborted) return false;
  }

  const missingManifests = REQUIRED_GENERATED_MANIFESTS.some(
    (manifestPath) => !existsSync(path.join(appRoot, manifestPath))
  );

  if (missingManifests) {
    const manifestsResult = await runSetupChild(
      appRoot,
      'pnpm',
      ['run', 'build:manifests'],
      { ...env },
      onActiveChild
    );

    if (signal?.aborted) return false;
    if (manifestsResult.code !== 0) {
      throw new Error(
        `pnpm run build:manifests failed with exit code ${manifestsResult.code ?? 1}`
      );
    }
  }

  if (!isDevSourceFresh(appRoot)) {
    const docsResult = await runSetupChild(
      appRoot,
      'pnpm',
      ['run', 'build:source:dev'],
      { ...env, PLATE_WWW_DYNAMIC_DOCS: '1' },
      onActiveChild
    );

    if (signal?.aborted) return false;
    if (docsResult.code !== 0) {
      throw new Error(
        `pnpm run build:source:dev failed with exit code ${docsResult.code ?? 1}`
      );
    }
  }

  return true;
};

export const prepareWwwBrowserPrereqs = ensureWwwBrowserPrereqs;
