import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ensureRegistry, hasRegistryOutputs } from '../registry-cache.mjs';
import {
  computeSourceInputHash,
  resolveWwwTypecheckCacheRoot,
  restoreCachedDir,
  saveCachedDir,
} from '../www-typecheck-cache.mjs';

export const SERVER_START_TIMEOUT_MS = 300_000;
export const SHARED_DIST_DIR_NAME = '.next-plite-browser';

const REQUIRED_GENERATED_MANIFEST_NAMES = [
  'api-reference-manifest.json',
  'component-props-manifest.json',
  'docs-search-index-en.json',
  'docs-search-index-cn.json',
  'docs-search-api-anchors.json',
];
const REQUIRED_GENERATED_MANIFESTS = REQUIRED_GENERATED_MANIFEST_NAMES.map(
  (name) => `src/generated/${name}`
);
const DEV_SOURCE_REQUIRED_FILES = [
  'browser.ts',
  'dynamic.ts',
  'server.ts',
  'source.config.mjs',
];
const DEV_SOURCE_OUTPUTS = DEV_SOURCE_REQUIRED_FILES.map(
  (name) => `.source-dev/${name}`
);
const MANIFEST_INPUT_GIT_PATHS = [
  'packages/platejs/package.json',
  'packages/platejs/src',
  'content/docs',
  'apps/www/src/registry',
  'apps/www/scripts/build-api-reference.mts',
  'apps/www/scripts/build-api-reference',
  'apps/www/scripts/build-component-props.mts',
  'apps/www/scripts/build-component-props',
  'apps/www/scripts/build-search-index.mts',
  'apps/www/src/lib/docs-search.ts',
  'apps/www/src/lib/docs-sidebar.ts',
  'apps/www/src/lib/docs-nav-helpers.ts',
  'apps/www/src/lib/docs-nav-metadata.ts',
];

export const computeGeneratedManifestsHash = (appRoot) => {
  const repoRoot = path.resolve(appRoot, '../..');
  if (!existsSync(path.join(repoRoot, '.git'))) return null;
  const gitOpts = {
    cwd: repoRoot,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  };
  const tracked = spawnSync(
    'git',
    ['ls-files', '-s', '-z', '--', ...MANIFEST_INPUT_GIT_PATHS],
    gitOpts
  );
  if (tracked.status !== 0) return null;
  const dirty = spawnSync(
    'git',
    ['diff-files', '--name-only', '-z', '--', ...MANIFEST_INPUT_GIT_PATHS],
    gitOpts
  );
  const others = spawnSync(
    'git',
    [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...MANIFEST_INPUT_GIT_PATHS,
    ],
    gitOpts
  );
  if (dirty.status !== 0 || others.status !== 0) return null;

  const hash = createHash('sha256');
  hash.update('manifests:v1\0');
  hash.update(tracked.stdout);
  hash.update('\0dirty\0');
  const dirtyPaths = [
    ...new Set([
      ...dirty.stdout.split('\0').filter(Boolean),
      ...others.stdout.split('\0').filter(Boolean),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  for (const rel of dirtyPaths) {
    const full = path.join(repoRoot, rel);
    if (!existsSync(full)) {
      hash.update(`deleted:${rel}\0`);
      continue;
    }
    hash.update(`dirty:${rel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  const metadataPath = path.join(
    appRoot,
    'src/__registry__/registry-metadata.json'
  );
  if (existsSync(metadataPath)) {
    hash.update('registry-metadata\0');
    hash.update(readFileSync(metadataPath));
    hash.update('\0');
  }
  return hash.digest('hex');
};

export const restoreGeneratedManifestsCache = (appRoot, hash, env) => {
  if (!hash) return false;
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const entryDir = path.join(cacheRoot, 'manifests', hash);
  if (!existsSync(path.join(entryDir, '.ready'))) return false;
  const filesDir = path.join(entryDir, 'files');
  if (
    !REQUIRED_GENERATED_MANIFEST_NAMES.every((name) =>
      existsSync(path.join(filesDir, name))
    )
  ) {
    return false;
  }
  try {
    const genDir = path.join(appRoot, 'src/generated');
    mkdirSync(genDir, { recursive: true });
    for (const name of REQUIRED_GENERATED_MANIFEST_NAMES) {
      cpSync(path.join(filesDir, name), path.join(genDir, name));
    }
    return true;
  } catch {
    return false;
  }
};

export const saveGeneratedManifestsCache = (appRoot, hash, env) => {
  if (!hash) return false;
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const genDir = path.join(appRoot, 'src/generated');
  if (
    !REQUIRED_GENERATED_MANIFEST_NAMES.every((name) =>
      existsSync(path.join(genDir, name))
    )
  ) {
    return false;
  }
  const entryDir = path.join(cacheRoot, 'manifests', hash);
  if (existsSync(path.join(entryDir, '.ready'))) return true;
  const stageDir = path.join(
    appRoot,
    '.tmp',
    `manifests-stage-${process.pid}-${Date.now()}`
  );
  try {
    mkdirSync(stageDir, { recursive: true });
    for (const name of REQUIRED_GENERATED_MANIFEST_NAMES) {
      cpSync(path.join(genDir, name), path.join(stageDir, name));
    }
    return saveCachedDir(
      appRoot,
      'manifests',
      hash,
      stageDir,
      REQUIRED_GENERATED_MANIFEST_NAMES,
      { env }
    );
  } catch {
    return false;
  } finally {
    rmSync(stageDir, { force: true, recursive: true });
  }
};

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
    const manifestsHash = computeGeneratedManifestsHash(appRoot);
    if (!restoreGeneratedManifestsCache(appRoot, manifestsHash, env)) {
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
      saveGeneratedManifestsCache(appRoot, manifestsHash, env);
    }
  } else {
    const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
    if (cacheRoot && !existsSync(path.join(cacheRoot, 'manifests'))) {
      const manifestsHash = computeGeneratedManifestsHash(appRoot);
      saveGeneratedManifestsCache(appRoot, manifestsHash, env);
    }
  }

  const devSourceEnv = { ...env, PLATE_WWW_DYNAMIC_DOCS: '1' };
  const devSourceDir = path.join(appRoot, '.source-dev');
  if (!isDevSourceFresh(appRoot)) {
    const devSourceHash = computeSourceInputHash(appRoot, devSourceEnv);
    if (
      !restoreCachedDir(
        appRoot,
        'source-dev',
        devSourceHash,
        devSourceDir,
        DEV_SOURCE_REQUIRED_FILES,
        { env: devSourceEnv, preserveMtimes: false }
      )
    ) {
      const docsResult = await runSetupChild(
        appRoot,
        'pnpm',
        ['run', 'build:source:dev'],
        devSourceEnv,
        onActiveChild
      );

      if (signal?.aborted) return false;
      if (docsResult.code !== 0) {
        throw new Error(
          `pnpm run build:source:dev failed with exit code ${docsResult.code ?? 1}`
        );
      }
      saveCachedDir(
        appRoot,
        'source-dev',
        devSourceHash,
        devSourceDir,
        DEV_SOURCE_REQUIRED_FILES,
        { env: devSourceEnv }
      );
    }
  } else {
    const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
    if (cacheRoot && !existsSync(path.join(cacheRoot, 'source-dev'))) {
      const devSourceHash = computeSourceInputHash(appRoot, devSourceEnv);
      saveCachedDir(
        appRoot,
        'source-dev',
        devSourceHash,
        devSourceDir,
        DEV_SOURCE_REQUIRED_FILES,
        { env: devSourceEnv }
      );
    }
  }

  return true;
};

export const prepareWwwBrowserPrereqs = ensureWwwBrowserPrereqs;
