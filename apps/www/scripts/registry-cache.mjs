import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const REGISTRY_CACHE_SCHEMA_VERSION = 1;
const DEFAULT_MAX_CACHE_ENTRIES = 5;
const TMP_STALE_MS = 10 * 60 * 1000;
const RECENT_TOUCH_GRACE_MS = 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 300_000;
const LOCK_POLL_MS = 100;
const CORRUPT_LOCK_GRACE_MS = 5000;
const sleepView = new Int32Array(new SharedArrayBuffer(4));

const TEST_FILE_RE = /\.(?:spec|test|slow)\.[cm]?[jt]sx?$/u;
const HEX_64_RE = /^[0-9a-f]{64}$/u;
const SKIP_REGISTRY_DIRS = new Set([
  '__fixtures__',
  '__snapshots__',
  '__tests__',
  'changelog',
]);

const REGISTRY_SCRIPT_INPUTS = [
  'scripts/build-registry.mts',
  'scripts/create-preview-trees.mts',
  'scripts/ensure-registry.mjs',
  'scripts/icon-names.mts',
  'scripts/icon-placeholders.mts',
  'scripts/lucide-icons.mts',
  'scripts/registry-build-publication.mts',
  'scripts/registry-build-targets.mts',
  'scripts/registry-cache.mjs',
  'scripts/registry-dependencies.mts',
  'scripts/registry-imports.mts',
  'scripts/registry-index.mts',
  'scripts/registry-installed-targets.mts',
  'scripts/registry-package-dependencies.mts',
  'scripts/registry-package-version.mts',
  'scripts/registry-style-materializer.mts',
  'scripts/registry-style-transform.mts',
  'scripts/registry-transform-cache.mts',
  'scripts/vendored-shadcn.mts',
];

const REGISTRY_SCRIPT_INPUT_DIRS = [
  'scripts/registry-imports',
  'scripts/registry-package-dependencies',
];

const REGISTRY_LIB_INPUTS = [
  'src/lib/plate-create-catalog.ts',
  'src/lib/plate-create-commands.ts',
  'src/lib/plate-create-config.ts',
  'src/lib/plate-create-theme.ts',
  'src/lib/plate-create.ts',
  'src/lib/plate-registry-config.ts',
  'src/lib/plate-registry-styles.ts',
  'src/lib/registry-icon-placeholder.ts',
  'src/lib/registry-payload.ts',
  'src/lib/registry-response.ts',
];

const REPO_RELATIVE_INPUTS = [
  'packages/platejs/package.json',
  'tooling/entrypoints/entrypoint-dag.mjs',
];

const REPO_RELATIVE_INPUT_DIRS = ['tooling/entrypoints/dag'];

const REQUIRED_OUTPUT_FILES = [
  'public/r/registry.json',
  'src/__registry__/generation.json',
  'src/__registry__/registry-metadata.json',
  'src/__registry__/index.tsx',
  'src/__registry__/overlays/manifest.json',
  'src/__registry__/create-preview/index.js',
];

const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const toPosix = (filePath) => filePath.split(path.sep).join('/');

function walkRegistrySourceFiles(rootDir, currentDir, results) {
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_REGISTRY_DIRS.has(entry.name)) continue;
      walkRegistrySourceFiles(rootDir, fullPath, results);
    } else if (entry.isFile()) {
      if (TEST_FILE_RE.test(entry.name)) continue;
      results.push({
        absPath: fullPath,
        key: toPosix(path.relative(rootDir, fullPath)),
      });
    }
  }
}

export function listRegistryCacheInputs(appRoot) {
  const repoRoot = path.resolve(appRoot, '../..');
  const inputs = [];

  walkRegistrySourceFiles(appRoot, path.join(appRoot, 'src/registry'), inputs);

  for (const relPath of [
    'components.json',
    'package.json',
    ...REGISTRY_SCRIPT_INPUTS,
    ...REGISTRY_LIB_INPUTS,
  ]) {
    const absPath = path.join(appRoot, relPath);
    if (existsSync(absPath)) {
      inputs.push({ absPath, key: relPath });
    }
  }

  for (const relDir of REGISTRY_SCRIPT_INPUT_DIRS) {
    walkRegistrySourceFiles(appRoot, path.join(appRoot, relDir), inputs);
  }

  for (const relPath of REPO_RELATIVE_INPUTS) {
    const absPath = path.join(repoRoot, relPath);
    if (existsSync(absPath)) {
      inputs.push({ absPath, key: `../../${relPath}` });
    }
  }

  for (const relDir of REPO_RELATIVE_INPUT_DIRS) {
    const dirInputs = [];
    walkRegistrySourceFiles(repoRoot, path.join(repoRoot, relDir), dirInputs);
    for (const { absPath, key } of dirInputs) {
      inputs.push({ absPath, key: `../../${key}` });
    }
  }

  inputs.sort((left, right) => byCodeUnit(left.key, right.key));
  return inputs;
}

export function computeRegistryCacheHash(appRoot) {
  const hash = createHash('sha256');
  hash.update(`schema:${REGISTRY_CACHE_SCHEMA_VERSION}\0`);

  for (const { absPath, key } of listRegistryCacheInputs(appRoot)) {
    hash.update(key);
    hash.update('\0');
    hash.update(readFileSync(absPath));
    hash.update('\0');
  }

  return hash.digest('hex');
}

export function computeRegistryStatSignature(appRoot) {
  const hash = createHash('sha256');
  hash.update(`registry-stat:v${REGISTRY_CACHE_SCHEMA_VERSION}\0`);

  for (const { absPath, key } of listRegistryCacheInputs(appRoot)) {
    const st = statSync(absPath);
    hash.update(`${key}\0${st.size}\0${st.mtimeMs}\n`);
  }
  for (const relPath of REQUIRED_OUTPUT_FILES) {
    const absPath = path.join(appRoot, relPath);
    if (!existsSync(absPath)) return null;
    const st = statSync(absPath);
    hash.update(`out:${relPath}\0${st.size}\0${st.mtimeMs}\n`);
  }

  return hash.digest('hex');
}

const registryStatStampPath = (appRoot) =>
  path.join(appRoot, 'node_modules/.cache/plate-www/registry-stat.json');

function readFreshRegistryStatStamp(appRoot) {
  const stampPath = registryStatStampPath(appRoot);
  if (!existsSync(stampPath)) return null;
  try {
    const stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
    if (
      stamp?.schemaVersion !== REGISTRY_CACHE_SCHEMA_VERSION ||
      typeof stamp.generation !== 'string' ||
      typeof stamp.cacheHash !== 'string' ||
      typeof stamp.statSignature !== 'string'
    ) {
      return null;
    }
    const current = computeRegistryStatSignature(appRoot);
    if (!current || current !== stamp.statSignature) return null;
    return { cacheHash: stamp.cacheHash, generation: stamp.generation };
  } catch {
    return null;
  }
}

function writeRegistryStatStamp(appRoot, { cacheHash, generation }) {
  try {
    const statSignature = computeRegistryStatSignature(appRoot);
    if (!statSignature || !generation) return;
    const stampPath = registryStatStampPath(appRoot);
    mkdirSync(path.dirname(stampPath), { recursive: true });
    const tmpPath = `${stampPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(
      tmpPath,
      `${JSON.stringify({
        cacheHash,
        generation,
        schemaVersion: REGISTRY_CACHE_SCHEMA_VERSION,
        statSignature,
      })}\n`
    );
    renameSync(tmpPath, stampPath);
  } catch {
    // Best-effort stat stamp write.
  }
}

export function resolveRegistryCacheDir(appRoot, { cacheDir } = {}) {
  if (cacheDir) return cacheDir;
  if (process.env.PLATE_REGISTRY_CACHE === '0') return null;
  if (process.env.PLATE_REGISTRY_CACHE_DIR) {
    return path.resolve(process.env.PLATE_REGISTRY_CACHE_DIR);
  }

  const result = spawnSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: appRoot, encoding: 'utf-8' }
  );
  if (result.status !== 0) return null;
  const commonDir = result.stdout.trim();
  if (!commonDir) return null;

  return path.join(commonDir, 'cache', 'registry');
}

export function hasRegistryOutputs(appRoot) {
  return REQUIRED_OUTPUT_FILES.every((relPath) =>
    existsSync(path.join(appRoot, relPath))
  );
}

export function isWorktreeRegistryFresh(appRoot, cacheHash) {
  if (!hasRegistryOutputs(appRoot)) return false;

  let marker;
  let manifestRaw;
  let manifest;
  try {
    marker = JSON.parse(
      readFileSync(
        path.join(appRoot, 'src/__registry__/generation.json'),
        'utf-8'
      )
    );
    manifestRaw = readFileSync(
      path.join(appRoot, 'src/__registry__/overlays/manifest.json'),
      'utf-8'
    );
    manifest = JSON.parse(manifestRaw);
  } catch {
    return false;
  }

  if (
    !marker?.generation ||
    marker.cacheHash !== cacheHash ||
    manifest?.generation !== marker.generation ||
    marker.manifestSha256 !== sha256(manifestRaw)
  ) {
    return false;
  }

  return marker.generation;
}

function copyDirFast(sourceDir, targetDir) {
  mkdirSync(path.dirname(targetDir), { recursive: true });
  if (process.platform === 'darwin') {
    const clone = spawnSync('cp', ['-Rc', sourceDir, targetDir], {
      stdio: 'ignore',
    });
    if (clone.status === 0) return;
    rmSync(targetDir, { force: true, recursive: true });
  }
  cpSync(sourceDir, targetDir, { recursive: true });
}

function swapDirectoryAtomically(stagedDir, destinationDir, token) {
  mkdirSync(path.dirname(destinationDir), { recursive: true });
  const backupDir = `${destinationDir}.backup-${token}`;
  const hadDestination = existsSync(destinationDir);

  if (hadDestination) {
    renameSync(destinationDir, backupDir);
  }
  try {
    renameSync(stagedDir, destinationDir);
  } catch (error) {
    if (hadDestination) {
      renameSync(backupDir, destinationDir);
    }
    throw error;
  }

  return { backupDir, destinationDir, hadDestination };
}

function touchEntry(dirPath) {
  try {
    const now = new Date();
    utimesSync(dirPath, now, now);
  } catch {
    // Best-effort LRU touch.
  }
}

export function restoreRegistryFromCache(appRoot, cacheHash, options = {}) {
  const cacheDir = resolveRegistryCacheDir(appRoot, options);
  if (!cacheDir) return false;

  const entryDir = path.join(cacheDir, cacheHash);
  const readyPath = path.join(entryDir, '.ready');
  if (!existsSync(readyPath)) return false;

  if (
    !REQUIRED_OUTPUT_FILES.every((relPath) =>
      existsSync(path.join(entryDir, relPath))
    )
  ) {
    return false;
  }

  touchEntry(entryDir);

  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const buildRoot = path.join(appRoot, '.registry-build');
  const stageDir = path.join(buildRoot, `restore-${token}`);
  const swapped = [];

  try {
    mkdirSync(stageDir, { recursive: true });

    const stagedPublic = path.join(stageDir, 'public/r');
    const stagedRegistry = path.join(stageDir, 'src/__registry__');
    copyDirFast(path.join(entryDir, 'public/r'), stagedPublic);
    copyDirFast(path.join(entryDir, 'src/__registry__'), stagedRegistry);

    swapped.push(
      swapDirectoryAtomically(
        stagedPublic,
        path.join(appRoot, 'public/r'),
        token
      )
    );
    swapped.push(
      swapDirectoryAtomically(
        stagedRegistry,
        path.join(appRoot, 'src/__registry__'),
        token
      )
    );

    for (const entry of swapped) {
      if (entry.hadDestination) {
        rmSync(entry.backupDir, { force: true, recursive: true });
      }
    }

    return Boolean(isWorktreeRegistryFresh(appRoot, cacheHash));
  } catch {
    for (const entry of swapped.toReversed()) {
      try {
        rmSync(entry.destinationDir, { force: true, recursive: true });
        if (entry.hadDestination) {
          renameSync(entry.backupDir, entry.destinationDir);
        }
      } catch {
        // Best-effort rollback before falling back to full build.
      }
    }
    return false;
  } finally {
    rmSync(stageDir, { force: true, recursive: true });
  }
}

function findLatestCachedHash(appRoot, options = {}) {
  const cacheDir = resolveRegistryCacheDir(appRoot, options);
  if (!cacheDir) return null;

  let names;
  try {
    names = readdirSync(cacheDir);
  } catch {
    return null;
  }

  const completed = [];
  for (const name of names) {
    if (!HEX_64_RE.test(name)) continue;
    const entryDir = path.join(cacheDir, name);
    if (!existsSync(path.join(entryDir, '.ready'))) continue;
    if (
      !REQUIRED_OUTPUT_FILES.every((relPath) =>
        existsSync(path.join(entryDir, relPath))
      )
    ) {
      continue;
    }
    try {
      const stat = statSync(entryDir);
      if (stat.isDirectory()) completed.push({ mtimeMs: stat.mtimeMs, name });
    } catch {
      continue;
    }
  }

  completed.sort(
    (left, right) =>
      right.mtimeMs - left.mtimeMs || byCodeUnit(left.name, right.name)
  );
  return completed[0]?.name ?? null;
}

export function pruneRegistryCache(
  cacheDir,
  keepHash,
  { maxEntries = DEFAULT_MAX_CACHE_ENTRIES, now = Date.now() } = {}
) {
  let names;
  try {
    names = readdirSync(cacheDir);
  } catch {
    return;
  }

  const completed = [];
  for (const name of names) {
    const fullPath = path.join(cacheDir, name);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (name.startsWith('.tmp-')) {
      if (now - stat.mtimeMs > TMP_STALE_MS) {
        rmSync(fullPath, { force: true, recursive: true });
      }
      continue;
    }

    if (!HEX_64_RE.test(name) || !stat.isDirectory()) continue;
    completed.push({ fullPath, mtimeMs: stat.mtimeMs, name });
  }

  completed.sort(
    (left, right) =>
      right.mtimeMs - left.mtimeMs || byCodeUnit(left.name, right.name)
  );

  const kept = new Set();
  if (keepHash) kept.add(keepHash);
  for (const entry of completed) {
    if (kept.size >= maxEntries) break;
    kept.add(entry.name);
  }

  for (const entry of completed) {
    if (kept.has(entry.name)) continue;
    if (now - entry.mtimeMs < RECENT_TOUCH_GRACE_MS) continue;
    rmSync(entry.fullPath, { force: true, recursive: true });
  }
}

export function saveRegistryToCache(appRoot, cacheHash, options = {}) {
  const cacheDir = resolveRegistryCacheDir(appRoot, options);
  if (!cacheDir) return false;
  if (!isWorktreeRegistryFresh(appRoot, cacheHash)) return false;

  const entryDir = path.join(cacheDir, cacheHash);
  const readyPath = path.join(entryDir, '.ready');

  try {
    mkdirSync(cacheDir, { recursive: true });
  } catch {
    return false;
  }

  if (existsSync(readyPath)) {
    touchEntry(entryDir);
    pruneRegistryCache(cacheDir, cacheHash, options);
    return true;
  }

  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const tempDir = path.join(
    cacheDir,
    `.tmp-${cacheHash.slice(0, 12)}-${token}`
  );

  try {
    mkdirSync(tempDir, { recursive: true });
    copyDirFast(path.join(appRoot, 'public/r'), path.join(tempDir, 'public/r'));
    copyDirFast(
      path.join(appRoot, 'src/__registry__'),
      path.join(tempDir, 'src/__registry__')
    );

    writeFileSync(path.join(tempDir, '.ready'), `${cacheHash}\n`);

    try {
      renameSync(tempDir, entryDir);
    } catch (error) {
      if (!existsSync(readyPath)) {
        throw error;
      }
      rmSync(tempDir, { force: true, recursive: true });
    }

    touchEntry(entryDir);
    pruneRegistryCache(cacheDir, cacheHash, options);
    return true;
  } catch {
    rmSync(tempDir, { force: true, recursive: true });
    return false;
  }
}

function sleepMs(ms) {
  Atomics.wait(sleepView, 0, 0, ms);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function readLockFile(lockPath) {
  let raw;
  try {
    raw = readFileSync(lockPath, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'missing' };
    throw error;
  }

  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0
    ) {
      return { kind: 'valid', owner: parsed };
    }
  } catch {
    // Handle a concurrent creator mid-write or a truncated lock file via mtime grace.
  }

  let mtimeMs = Date.now();
  try {
    ({ mtimeMs } = statSync(lockPath));
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'missing' };
  }
  return { kind: 'unreadable', mtimeMs };
}

function recoverDeadEnsureLock(buildRoot, lockPath, expected) {
  const recoverSuffix =
    expected.kind === 'valid'
      ? expected.owner.token
      : `corrupt-${Math.floor(expected.mtimeMs)}`;
  const recoverPath = path.join(
    buildRoot,
    `ensure-lock.recover-${recoverSuffix}`
  );
  const recoverPayload = `${JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    token: recoverSuffix,
  })}\n`;

  try {
    writeFileSync(recoverPath, recoverPayload, { flag: 'wx' });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const recoverState = readLockFile(recoverPath);
    if (
      (recoverState.kind === 'valid' &&
        !isProcessAlive(recoverState.owner.pid)) ||
      (recoverState.kind === 'unreadable' &&
        Date.now() - recoverState.mtimeMs >= CORRUPT_LOCK_GRACE_MS)
    ) {
      rmSync(recoverPath, { force: true });
    }
    return false;
  }

  try {
    const current = readLockFile(lockPath);
    if (
      expected.kind === 'valid' &&
      current.kind === 'valid' &&
      current.owner.token === expected.owner.token &&
      !isProcessAlive(current.owner.pid)
    ) {
      rmSync(lockPath, { force: true });
      return true;
    }
    if (
      expected.kind === 'unreadable' &&
      current.kind === 'unreadable' &&
      Math.floor(current.mtimeMs) === Math.floor(expected.mtimeMs) &&
      Date.now() - current.mtimeMs >= CORRUPT_LOCK_GRACE_MS
    ) {
      rmSync(lockPath, { force: true });
      return true;
    }
    return false;
  } finally {
    rmSync(recoverPath, { force: true });
  }
}

function acquireEnsureLock(appRoot) {
  const buildRoot = path.join(appRoot, '.registry-build');
  const lockPath = path.join(buildRoot, 'ensure-lock');
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
  const payload = `${JSON.stringify(
    {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      token,
    },
    null,
    2
  )}\n`;
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;

  mkdirSync(buildRoot, { recursive: true });

  while (true) {
    try {
      writeFileSync(lockPath, payload, { flag: 'wx' });
      return { lockPath, token };
    } catch (error) {
      if (error?.code === 'ENOENT') {
        mkdirSync(buildRoot, { recursive: true });
        continue;
      }
      if (error?.code !== 'EEXIST') throw error;
    }

    const state = readLockFile(lockPath);
    if (state.kind === 'missing') continue;

    const isRecoverable =
      (state.kind === 'valid' && !isProcessAlive(state.owner.pid)) ||
      (state.kind === 'unreadable' &&
        Date.now() - state.mtimeMs >= CORRUPT_LOCK_GRACE_MS);
    if (isRecoverable && recoverDeadEnsureLock(buildRoot, lockPath, state)) {
      continue;
    }

    if (Date.now() >= deadline) {
      const ownerDetail =
        state.kind === 'valid'
          ? ` owned by running pid ${state.owner.pid}`
          : '';
      throw new Error(
        `Timed out waiting for registry ensure lock${ownerDetail}.`
      );
    }

    sleepMs(LOCK_POLL_MS);
  }
}

function releaseEnsureLock({ lockPath, token }) {
  const current = readLockFile(lockPath);
  if (current.kind === 'valid' && current.owner.token === token) {
    rmSync(lockPath, { force: true });
  }
}

function hasActiveBuildLock(appRoot) {
  const state = readLockFile(path.join(appRoot, '.registry-build/lock'));
  return state.kind === 'valid' && isProcessAlive(state.owner.pid);
}

function waitForActiveBuildLock(appRoot) {
  const lockPath = path.join(appRoot, '.registry-build/lock');
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;

  while (true) {
    const state = readLockFile(lockPath);
    if (state.kind === 'missing') return;
    if (state.kind === 'valid' && !isProcessAlive(state.owner.pid)) return;
    if (
      state.kind === 'unreadable' &&
      Date.now() - state.mtimeMs >= CORRUPT_LOCK_GRACE_MS
    ) {
      return;
    }
    if (Date.now() >= deadline) {
      const ownerDetail =
        state.kind === 'valid'
          ? ` owned by running pid ${state.owner.pid}`
          : '';
      throw new Error(
        `Timed out waiting for registry build lock${ownerDetail}.`
      );
    }
    sleepMs(LOCK_POLL_MS);
  }
}

export function ensureRegistry(
  appRoot,
  {
    cacheDir,
    extraArgs = [],
    force = false,
    onlyIfMissing = false,
    quiet = false,
  } = {}
) {
  const ensureLockPath = path.join(appRoot, '.registry-build/ensure-lock');
  const buildLockPath = path.join(appRoot, '.registry-build/lock');
  const hasAnyLock = existsSync(ensureLockPath) || existsSync(buildLockPath);

  if (onlyIfMissing && !force && !hasAnyLock && hasRegistryOutputs(appRoot)) {
    return { status: 'present' };
  }

  if (!force && !hasAnyLock && hasRegistryOutputs(appRoot)) {
    const statHit = readFreshRegistryStatStamp(appRoot);
    if (statHit) {
      if (!quiet) {
        console.info(`Registry generation ${statHit.generation} is fresh.`);
      }
      return {
        cacheHash: statHit.cacheHash,
        generation: statHit.generation,
        status: 'fresh',
      };
    }
  }

  const cacheHash = computeRegistryCacheHash(appRoot);

  if (!force && !hasAnyLock) {
    const freshGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
    if (freshGeneration) {
      writeRegistryStatStamp(appRoot, {
        cacheHash,
        generation: freshGeneration,
      });
      if (!quiet) {
        console.info(`Registry generation ${freshGeneration} is fresh.`);
      }
      return { cacheHash, generation: freshGeneration, status: 'fresh' };
    }
  }

  const ensureLock = acquireEnsureLock(appRoot);
  try {
    waitForActiveBuildLock(appRoot);

    if (onlyIfMissing && !force && hasRegistryOutputs(appRoot)) {
      return { status: 'present' };
    }

    if (!force) {
      const freshGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
      if (freshGeneration) {
        writeRegistryStatStamp(appRoot, {
          cacheHash,
          generation: freshGeneration,
        });
        if (!quiet) {
          console.info(`Registry generation ${freshGeneration} is fresh.`);
        }
        return { cacheHash, generation: freshGeneration, status: 'fresh' };
      }

      if (restoreRegistryFromCache(appRoot, cacheHash, { cacheDir })) {
        const restoredGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
        if (restoredGeneration) {
          writeRegistryStatStamp(appRoot, {
            cacheHash,
            generation: restoredGeneration,
          });
        }
        if (!quiet) {
          console.info(
            `Restored registry outputs from cache (${cacheHash.slice(0, 12)}).`
          );
        }
        return { cacheHash, status: 'cache-hit' };
      }

      if (onlyIfMissing) {
        const latestHash = findLatestCachedHash(appRoot, { cacheDir });
        if (
          latestHash &&
          restoreRegistryFromCache(appRoot, latestHash, { cacheDir })
        ) {
          if (!quiet) {
            console.info(
              `Restored latest cached registry outputs (${latestHash.slice(0, 12)}).`
            );
          }
          return { cacheHash: latestHash, status: 'cache-hit-latest' };
        }
      }
    }

    const args = [
      'exec',
      'tsx',
      '--tsconfig',
      './scripts/tsconfig.scripts.json',
      'scripts/build-registry.mts',
      `--cache-hash=${cacheHash}`,
      ...(force ? ['--force'] : []),
      ...extraArgs,
    ];
    const result = spawnSync('pnpm', args, {
      cwd: appRoot,
      env: cacheDir
        ? { ...process.env, PLATE_REGISTRY_CACHE_DIR: cacheDir }
        : process.env,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      if (
        !force &&
        (hasActiveBuildLock(appRoot) ||
          isWorktreeRegistryFresh(appRoot, cacheHash))
      ) {
        waitForActiveBuildLock(appRoot);
        const racedGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
        if (racedGeneration) {
          if (!quiet) {
            console.info(`Registry generation ${racedGeneration} is fresh.`);
          }
          return { cacheHash, generation: racedGeneration, status: 'fresh' };
        }
      }
      throw new Error(
        `build-registry.mts failed with exit code ${result.status ?? 1}`
      );
    }

    const rebuiltGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
    if (rebuiltGeneration) {
      writeRegistryStatStamp(appRoot, {
        cacheHash,
        generation: rebuiltGeneration,
      });
    }
    return { cacheHash, status: 'rebuilt' };
  } finally {
    releaseEnsureLock(ensureLock);
  }
}
