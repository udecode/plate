import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TSBUILDINFO_CACHE_SCHEMA_VERSION = 1;
const DEFAULT_TSBUILDINFO_FILES = ['tsconfig.typecheck.tsbuildinfo'];

const DEFAULT_MAX_AGE_MS = 30 * 60 * 1000;
const TMP_STALE_MS = 10 * 60 * 1000;
const TSBUILDINFO_PREFIX = '{"version":';

function isFreshRequested(env = process.env) {
  return !['', '0', 'false', undefined].includes(env.TURBO_FORCE);
}

function readTypescriptVersion(appRoot) {
  const candidates = [
    path.join(appRoot, 'node_modules/typescript/package.json'),
    path.join(appRoot, '../../node_modules/typescript/package.json'),
  ];

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf-8'));
      if (typeof parsed?.version === 'string' && parsed.version.length > 0) {
        return parsed.version;
      }
    } catch {
      // Try next candidate.
    }
  }

  return 'unknown';
}

export function resolveTsbuildinfoCacheDir(
  appRoot,
  { cacheDir, env = process.env, tsVersion } = {}
) {
  if (env.PLATE_TSBUILDINFO_CACHE === '0' || isFreshRequested(env)) {
    return null;
  }

  let baseDir = cacheDir
    ? path.resolve(cacheDir)
    : env.PLATE_TSBUILDINFO_CACHE_DIR
      ? path.resolve(env.PLATE_TSBUILDINFO_CACHE_DIR)
      : null;

  if (!baseDir) {
    const result = spawnSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: appRoot, encoding: 'utf-8' }
    );
    if (result.status !== 0) return null;
    const commonDir = result.stdout.trim();
    if (!commonDir) return null;
    baseDir = path.join(commonDir, 'cache', 'www-tsbuildinfo');
  }

  const version = (tsVersion ?? readTypescriptVersion(appRoot)).replaceAll(
    /[^0-9A-Za-z._-]/gu,
    '_'
  );

  return path.join(
    baseDir,
    `v${TSBUILDINFO_CACHE_SCHEMA_VERSION}`,
    `ts-${version}`
  );
}

export function isValidTsbuildinfoFile(filePath) {
  let fd;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size < TSBUILDINFO_PREFIX.length) return false;
    fd = openSync(filePath, 'r');
    const buffer = Buffer.alloc(TSBUILDINFO_PREFIX.length);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    return (
      bytesRead === buffer.length &&
      buffer.toString('utf-8') === TSBUILDINFO_PREFIX
    );
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure on read handle.
      }
    }
  }
}

function copyFileFastAtomic(sourcePath, targetPath) {
  const targetDir = path.dirname(targetPath);
  mkdirSync(targetDir, { recursive: true });
  const tempPath = path.join(
    targetDir,
    `.${path.basename(targetPath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  );

  try {
    let cloned = false;
    if (process.platform === 'darwin') {
      const clone = spawnSync('cp', ['-c', sourcePath, tempPath], {
        stdio: 'ignore',
      });
      cloned = clone.status === 0;
      if (!cloned) {
        rmSync(tempPath, { force: true });
      }
    }
    if (!cloned) {
      copyFileSync(sourcePath, tempPath);
    }
    renameSync(tempPath, targetPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function pruneStaleTempFiles(dir, now = Date.now()) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }

  for (const name of entries) {
    if (!name.startsWith('.') || !name.endsWith('.tmp')) continue;
    const fullPath = path.join(dir, name);
    try {
      const stat = statSync(fullPath);
      if (now - stat.mtimeMs > TMP_STALE_MS) {
        rmSync(fullPath, { force: true });
      }
    } catch {
      // Ignore concurrent cleanup.
    }
  }
}

function shouldSaveTsbuildinfo(
  appRoot,
  cachedPath,
  {
    env = process.env,
    forceSave = false,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    now = Date.now(),
  } = {}
) {
  if (
    forceSave ||
    env.PLATE_TSBUILDINFO_CACHE_ALWAYS_SAVE === '1' ||
    env.PSTACK_LAND_CHECK === '1'
  ) {
    return true;
  }

  let stat;
  try {
    stat = statSync(cachedPath);
  } catch {
    return true;
  }

  if (now - stat.mtimeMs >= maxAgeMs) {
    return true;
  }

  const status = spawnSync(
    'git',
    ['status', '--porcelain', '--untracked-files=no'],
    { cwd: appRoot, encoding: 'utf-8' }
  );
  if (status.status !== 0 || status.stdout.trim() !== '') {
    return false;
  }

  const ahead = spawnSync('git', ['rev-list', '--count', 'origin/next..HEAD'], {
    cwd: appRoot,
    encoding: 'utf-8',
  });
  return ahead.status === 0 && ahead.stdout.trim() === '0';
}

export function restoreTsbuildinfoFromCache(
  appRoot,
  {
    cacheDir,
    env = process.env,
    files = DEFAULT_TSBUILDINFO_FILES,
    tsVersion,
  } = {}
) {
  const resolvedDir = resolveTsbuildinfoCacheDir(appRoot, {
    cacheDir,
    env,
    tsVersion,
  });
  if (!resolvedDir) {
    return { restored: [], skipped: [...files] };
  }

  const restored = [];
  const skipped = [];

  for (const fileName of files) {
    const localPath = path.join(appRoot, fileName);
    const cachedPath = path.join(resolvedDir, fileName);

    if (!isValidTsbuildinfoFile(cachedPath)) {
      skipped.push(fileName);
      continue;
    }

    let cachedStat;
    try {
      cachedStat = statSync(cachedPath);
    } catch {
      skipped.push(fileName);
      continue;
    }

    let shouldRestore = true;
    try {
      const localStat = statSync(localPath);
      if (
        localStat.isFile() &&
        isValidTsbuildinfoFile(localPath) &&
        cachedStat.mtimeMs <= localStat.mtimeMs
      ) {
        shouldRestore = false;
      }
    } catch {
      // Missing or unreadable local tsbuildinfo should be seeded from cache.
    }

    if (!shouldRestore) {
      skipped.push(fileName);
      continue;
    }

    try {
      copyFileFastAtomic(cachedPath, localPath);
      restored.push(fileName);
    } catch {
      skipped.push(fileName);
    }
  }

  return { restored, skipped };
}

export function saveTsbuildinfoToCache(
  appRoot,
  {
    cacheDir,
    env = process.env,
    files = DEFAULT_TSBUILDINFO_FILES,
    forceSave = false,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    now = Date.now(),
    tsVersion,
  } = {}
) {
  const resolvedDir = resolveTsbuildinfoCacheDir(appRoot, {
    cacheDir,
    env,
    tsVersion,
  });
  if (!resolvedDir) {
    return { saved: [], skipped: [...files] };
  }

  const saved = [];
  const skipped = [];

  for (const fileName of files) {
    const localPath = path.join(appRoot, fileName);
    const cachedPath = path.join(resolvedDir, fileName);

    if (
      !isValidTsbuildinfoFile(localPath) ||
      !shouldSaveTsbuildinfo(appRoot, cachedPath, {
        env,
        forceSave,
        maxAgeMs,
        now,
      })
    ) {
      skipped.push(fileName);
      continue;
    }

    try {
      copyFileFastAtomic(localPath, cachedPath);
      saved.push(fileName);
    } catch {
      skipped.push(fileName);
    }
  }

  pruneStaleTempFiles(resolvedDir, now);

  return { saved, skipped };
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const [command, ...rest] = process.argv.slice(2);
  const appRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..'
  );
  const forceSave = rest.includes('--force-save');

  if (command === 'restore') {
    restoreTsbuildinfoFromCache(appRoot);
  } else if (command === 'save') {
    saveTsbuildinfoToCache(appRoot, { forceSave });
  } else {
    console.error(
      'Usage: node scripts/tsbuildinfo-cache.mjs <restore|save> [--force-save]'
    );
    process.exit(1);
  }
}
