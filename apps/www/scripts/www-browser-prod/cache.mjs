import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { resolveGitCommonDir } from '../www-typecheck-cache.mjs';
import { writeManifestAtomically } from './digest.mjs';
import { BROWSER_PROD_MANIFEST_VERSION } from './routes.mjs';

const CACHE_META_FILENAME = '.www-browser-prod-cache-meta.json';
const CACHE_READY_FILENAME = '.ready';
export const DEFAULT_MAX_ENTRIES = 10;
const PATH_REWRITE_FILES = [
  'required-server-files.json',
  'required-server-files.js',
];

export const isBrowserProdCacheDisabled = (env = process.env) =>
  env.PLATE_WWW_BROWSER_PROD_CACHE === '0' ||
  env.TURBO_FORCE === 'true' ||
  env.TURBO_FORCE === '1';

export const resolveBrowserProdCacheRoot = (appRoot, env = process.env) => {
  if (isBrowserProdCacheDisabled(env)) return null;
  if (env.PLATE_WWW_BROWSER_PROD_CACHE_DIR?.trim()) {
    return path.resolve(env.PLATE_WWW_BROWSER_PROD_CACHE_DIR.trim());
  }
  const commonDir = resolveGitCommonDir(appRoot);
  if (!commonDir) return null;
  return path.join(commonDir, 'cache', 'www-browser-prod');
};

const cloneDirEntries = (
  srcDir,
  destDir,
  { skipTopLevel = new Set() } = {}
) => {
  mkdirSync(destDir, { recursive: true });
  const entries = readdirSync(srcDir).filter((name) => !skipTopLevel.has(name));
  if (entries.length === 0) return;
  if (process.platform === 'darwin') {
    const sources = entries.map((name) => path.join(srcDir, name));
    const cloned = spawnSync('cp', ['-cR', ...sources, destDir], {
      stdio: 'ignore',
    });
    if (cloned.status === 0) return;
    for (const name of entries) {
      rmSync(path.join(destDir, name), { force: true, recursive: true });
    }
  }
  for (const name of entries) {
    cpSync(path.join(srcDir, name), path.join(destDir, name), {
      recursive: true,
    });
  }
};

const pruneCacheEntries = (cacheRoot, keepDigest, maxEntries) => {
  let names;
  try {
    names = readdirSync(cacheRoot);
  } catch {
    return;
  }
  const now = Date.now();
  const entries = [];
  for (const name of names) {
    const full = path.join(cacheRoot, name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (name.startsWith('.tmp-')) {
      if (now - stat.mtimeMs > 15 * 60 * 1000) {
        rmSync(full, { force: true, recursive: true });
      }
      continue;
    }
    if (!stat.isDirectory() || !/^[0-9a-f]{64}$/u.test(name)) continue;
    entries.push({ full, mtimeMs: stat.mtimeMs, name });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  const kept = new Set(keepDigest ? [keepDigest] : []);
  for (const entry of entries) {
    if (kept.size >= maxEntries) break;
    kept.add(entry.name);
  }
  for (const entry of entries) {
    if (!kept.has(entry.name)) {
      rmSync(entry.full, { force: true, recursive: true });
    }
  }
};

const rewritePathMetadata = (stageDir, meta, targetAppRoot, targetRepoRoot) => {
  const seen = new Set();
  const pairs = [];
  const addPair = (from, to) => {
    if (!from || !to || from === to || seen.has(from)) return;
    seen.add(from);
    pairs.push([from, to]);
  };
  addPair(meta.appRoot, targetAppRoot);
  addPair(meta.rawAppRoot, targetAppRoot);
  addPair(meta.repoRoot, targetRepoRoot);
  addPair(meta.rawRepoRoot, targetRepoRoot);
  // Replace longer appRoot before repoRoot so nested prefixes stay exact.
  pairs.sort((a, b) => b[0].length - a[0].length);

  for (const rel of PATH_REWRITE_FILES) {
    const full = path.join(stageDir, rel);
    if (!existsSync(full)) return false;
    let text = readFileSync(full, 'utf-8');
    for (const [from, to] of pairs) {
      if (text.includes(from)) {
        text = text.replaceAll(from, to);
      }
    }
    if (rel === 'required-server-files.json') {
      try {
        JSON.parse(text);
      } catch {
        return false;
      }
    }
    writeFileSync(full, text, 'utf-8');
  }
  return true;
};

/**
 * @param {string} appRoot
 * @param {string} distDirName
 * @param {string} inputDigest
 * @param {{ env?: Record<string, string | undefined>; maxEntries?: number }} [options]
 */
export const saveBrowserProdCache = (
  appRoot,
  distDirName,
  inputDigest,
  { env = process.env, maxEntries = DEFAULT_MAX_ENTRIES } = {}
) => {
  const cacheRoot = resolveBrowserProdCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const distDir = path.join(appRoot, distDirName);
  if (
    !existsSync(path.join(distDir, 'BUILD_ID')) ||
    !existsSync(path.join(distDir, 'required-server-files.json'))
  ) {
    return false;
  }
  const entryDir = path.join(cacheRoot, inputDigest);
  const readyPath = path.join(entryDir, CACHE_READY_FILENAME);
  try {
    mkdirSync(cacheRoot, { recursive: true });
    if (existsSync(readyPath)) {
      const now = new Date();
      utimesSync(entryDir, now, now);
      pruneCacheEntries(cacheRoot, inputDigest, maxEntries);
      return true;
    }
    const resolvedAppRoot = realpathSync(appRoot);
    const resolvedRepoRoot = realpathSync(path.resolve(appRoot, '../..'));
    const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
    const tmpDir = path.join(
      cacheRoot,
      `.tmp-${inputDigest.slice(0, 12)}-${token}`
    );
    const payloadDir = path.join(tmpDir, 'dist');
    try {
      // Omit Next's 500MB+ Turbopack build cache dir; `next start` only reads
      // compiled server/static outputs and top-level manifests.
      cloneDirEntries(distDir, payloadDir, {
        skipTopLevel: new Set(['cache']),
      });
      const rawAppRoot = path.resolve(appRoot);
      const rawRepoRoot = path.resolve(appRoot, '../..');
      writeFileSync(
        path.join(tmpDir, CACHE_META_FILENAME),
        `${JSON.stringify({
          appRoot: resolvedAppRoot,
          inputDigest,
          rawAppRoot,
          rawRepoRoot,
          repoRoot: resolvedRepoRoot,
          version: BROWSER_PROD_MANIFEST_VERSION,
        })}\n`,
        'utf-8'
      );
      writeFileSync(
        path.join(tmpDir, CACHE_READY_FILENAME),
        `${inputDigest}\n`
      );
      try {
        renameSync(tmpDir, entryDir);
      } catch (error) {
        if (!existsSync(readyPath)) throw error;
        rmSync(tmpDir, { force: true, recursive: true });
      }
      pruneCacheEntries(cacheRoot, inputDigest, maxEntries);
      return true;
    } catch {
      rmSync(tmpDir, { force: true, recursive: true });
      return false;
    }
  } catch {
    return false;
  }
};

/**
 * @param {string} appRoot
 * @param {string} distDirName
 * @param {string} inputDigest
 * @param {string} statSignature
 * @param {{ env?: Record<string, string | undefined> }} [options]
 */
export const restoreBrowserProdCache = (
  appRoot,
  distDirName,
  inputDigest,
  statSignature,
  { env = process.env } = {}
) => {
  const cacheRoot = resolveBrowserProdCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const entryDir = path.join(cacheRoot, inputDigest);
  const readyPath = path.join(entryDir, CACHE_READY_FILENAME);
  const metaPath = path.join(entryDir, CACHE_META_FILENAME);
  const payloadDir = path.join(entryDir, 'dist');
  if (
    !existsSync(readyPath) ||
    !existsSync(metaPath) ||
    !existsSync(path.join(payloadDir, 'BUILD_ID'))
  ) {
    return false;
  }

  let meta;
  try {
    meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
  } catch {
    return false;
  }
  if (
    meta?.version !== BROWSER_PROD_MANIFEST_VERSION ||
    meta.inputDigest !== inputDigest ||
    typeof meta.appRoot !== 'string' ||
    typeof meta.repoRoot !== 'string'
  ) {
    return false;
  }

  try {
    const now = new Date();
    utimesSync(entryDir, now, now);
  } catch {
    // Best-effort LRU touch.
  }

  const distDir = path.join(appRoot, distDirName);
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stageDir = `${distDir}.restore-${token}`;
  const backupDir = `${distDir}.backup-${token}`;
  const hadDist = existsSync(distDir);

  try {
    cloneDirEntries(payloadDir, stageDir);
    const resolvedAppRoot = realpathSync(appRoot);
    const resolvedRepoRoot = realpathSync(path.resolve(appRoot, '../..'));
    if (
      !rewritePathMetadata(stageDir, meta, resolvedAppRoot, resolvedRepoRoot)
    ) {
      rmSync(stageDir, { force: true, recursive: true });
      return false;
    }
    writeManifestAtomically(stageDir, inputDigest, statSignature);
    if (hadDist) renameSync(distDir, backupDir);
    renameSync(stageDir, distDir);
    if (hadDist) rmSync(backupDir, { force: true, recursive: true });
    return true;
  } catch {
    rmSync(stageDir, { force: true, recursive: true });
    if (hadDist && !existsSync(distDir) && existsSync(backupDir)) {
      try {
        renameSync(backupDir, distDir);
      } catch {
        // Best-effort rollback.
      }
    }
    return false;
  }
};
