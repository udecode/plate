import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  byCodeUnit,
  isWorktreeRegistryFresh,
  REQUIRED_OUTPUT_FILES,
} from './inputs.mjs';

const DEFAULT_MAX_CACHE_ENTRIES = 5;
const TMP_STALE_MS = 10 * 60 * 1000;
const RECENT_TOUCH_GRACE_MS = 60 * 1000;
const HEX_64_RE = /^[0-9a-f]{64}$/u;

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

export function findLatestCachedHash(appRoot, options = {}) {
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
