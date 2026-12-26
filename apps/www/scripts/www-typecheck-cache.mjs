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

import { findLatestCachedHash } from './registry-cache/store.mjs';

const SOURCE_CACHE_VERSION = 1;
const DEFAULT_MAX_ENTRIES = 8;
const DOC_PATH_EXT_RE = /\.(?:mdx?|json)$/u;
const SOURCE_CONFIG_INPUTS = [
  'source.config.ts',
  'src/lib/code-title-icon.ts',
  'src/lib/rehype-component.ts',
  'src/lib/rehype-npm-command.ts',
  'node_modules/fumadocs-mdx/package.json',
];
const SOURCE_REQUIRED_FILES = [
  'browser.ts',
  'dynamic.ts',
  'server.ts',
  'source.config.mjs',
];
const TYPECHECK_REGISTRY_FILES = [
  'public/r/registry.json',
  'src/__registry__/index.tsx',
  'src/__registry__/registry-metadata.json',
  'src/__registry__/create-preview/index.js',
];
const TYPECHECK_REGISTRY_ICONS_DIR = 'src/__registry__/create-preview/icons';

export function isWwwTypecheckCacheDisabled(env = process.env) {
  return (
    env.PLATE_WWW_TYPECHECK_CACHE === '0' ||
    env.TURBO_FORCE === 'true' ||
    env.TURBO_FORCE === '1'
  );
}

export function resolveGitCommonDir(startDir) {
  let current = path.resolve(startDir);
  while (true) {
    const dotGit = path.join(current, '.git');
    if (existsSync(dotGit)) {
      try {
        const stat = statSync(dotGit);
        if (stat.isDirectory()) return dotGit;
        if (stat.isFile()) {
          const line = readFileSync(dotGit, 'utf-8').trim();
          const match = /^gitdir:\s*(.+)$/u.exec(line);
          if (match) {
            const gitDir = path.resolve(current, match[1].trim());
            const commonFile = path.join(gitDir, 'commondir');
            if (existsSync(commonFile)) {
              return path.resolve(
                gitDir,
                readFileSync(commonFile, 'utf-8').trim()
              );
            }
            return gitDir;
          }
        }
      } catch {
        break;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const res = spawnSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: startDir, encoding: 'utf-8' }
  );
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim();
  }
  return null;
}

export function resolveWwwTypecheckCacheRoot(appRoot, env = process.env) {
  if (isWwwTypecheckCacheDisabled(env)) return null;
  if (env.PLATE_WWW_TYPECHECK_CACHE_DIR?.trim()) {
    return path.resolve(env.PLATE_WWW_TYPECHECK_CACHE_DIR.trim());
  }
  const commonDir = resolveGitCommonDir(appRoot);
  if (!commonDir) return null;
  return path.join(commonDir, 'cache', 'www-typecheck');
}

function collectRelativeFileContents(dir, prefix = '', out = new Map()) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRelativeFileContents(full, rel, out);
    } else if (entry.isFile()) {
      const stat = statSync(full);
      out.set(rel, {
        atime: stat.atime,
        content: readFileSync(full),
        mtime: stat.mtime,
      });
    }
  }
  return out;
}

function pruneGroupCache(groupDir, keepHash, maxEntries = DEFAULT_MAX_ENTRIES) {
  let names;
  try {
    names = readdirSync(groupDir);
  } catch {
    return;
  }
  const entries = [];
  const now = Date.now();
  for (const name of names) {
    const full = path.join(groupDir, name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (name.startsWith('.tmp-')) {
      if (now - stat.mtimeMs > 10 * 60 * 1000) {
        rmSync(full, { force: true, recursive: true });
      }
      continue;
    }
    if (!stat.isDirectory() || !/^[0-9a-f]{64}$/u.test(name)) continue;
    entries.push({ full, mtimeMs: stat.mtimeMs, name });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  const kept = new Set(keepHash ? [keepHash] : []);
  for (const entry of entries) {
    if (kept.size >= maxEntries) break;
    kept.add(entry.name);
  }
  for (const entry of entries) {
    if (kept.has(entry.name)) continue;
    rmSync(entry.full, { force: true, recursive: true });
  }
}

export function restoreCachedDir(
  appRoot,
  group,
  hash,
  targetDir,
  requiredFiles,
  { env = process.env, preserveMtimes = true } = {}
) {
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const entryDir = path.join(cacheRoot, group, hash);
  const readyPath = path.join(entryDir, '.ready');
  if (!existsSync(readyPath)) return false;
  const payloadDir = path.join(entryDir, 'files');
  if (!requiredFiles.every((rel) => existsSync(path.join(payloadDir, rel)))) {
    return false;
  }

  try {
    const now = new Date();
    utimesSync(entryDir, now, now);
  } catch {
    // Best-effort LRU touch.
  }

  const before = preserveMtimes ? collectRelativeFileContents(targetDir) : null;
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stageDir = `${targetDir}.restore-${token}`;
  const backupDir = `${targetDir}.backup-${token}`;
  const hadTarget = existsSync(targetDir);

  try {
    mkdirSync(path.dirname(targetDir), { recursive: true });
    cpSync(payloadDir, stageDir, { recursive: true });
    if (before?.size) {
      const restored = collectRelativeFileContents(stageDir);
      for (const [rel, entry] of restored) {
        const prev = before.get(rel);
        if (prev && prev.content.equals(entry.content)) {
          utimesSync(path.join(stageDir, rel), prev.atime, prev.mtime);
        }
      }
    }
    if (hadTarget) renameSync(targetDir, backupDir);
    renameSync(stageDir, targetDir);
    if (hadTarget) rmSync(backupDir, { force: true, recursive: true });
    return true;
  } catch {
    rmSync(stageDir, { force: true, recursive: true });
    if (hadTarget && !existsSync(targetDir) && existsSync(backupDir)) {
      try {
        renameSync(backupDir, targetDir);
      } catch {
        // Best-effort rollback.
      }
    }
    return false;
  }
}

export function saveCachedDir(
  appRoot,
  group,
  hash,
  sourceDir,
  requiredFiles,
  { env = process.env, maxEntries = DEFAULT_MAX_ENTRIES } = {}
) {
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  if (!requiredFiles.every((rel) => existsSync(path.join(sourceDir, rel)))) {
    return false;
  }
  const groupDir = path.join(cacheRoot, group);
  const entryDir = path.join(groupDir, hash);
  const readyPath = path.join(entryDir, '.ready');
  try {
    mkdirSync(groupDir, { recursive: true });
    if (existsSync(readyPath)) {
      const now = new Date();
      utimesSync(entryDir, now, now);
      pruneGroupCache(groupDir, hash, maxEntries);
      return true;
    }
    const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
    const tmpDir = path.join(groupDir, `.tmp-${hash.slice(0, 12)}-${token}`);
    mkdirSync(tmpDir, { recursive: true });
    cpSync(sourceDir, path.join(tmpDir, 'files'), { recursive: true });
    writeFileSync(path.join(tmpDir, '.ready'), `${hash}\n`);
    try {
      renameSync(tmpDir, entryDir);
    } catch (error) {
      if (!existsSync(readyPath)) throw error;
      rmSync(tmpDir, { force: true, recursive: true });
    }
    pruneGroupCache(groupDir, hash, maxEntries);
    return true;
  } catch {
    return false;
  }
}

export function hasTypecheckRegistryInputs(appRoot) {
  if (
    !TYPECHECK_REGISTRY_FILES.every((rel) =>
      existsSync(path.join(appRoot, rel))
    )
  ) {
    return false;
  }
  const iconsDir = path.join(appRoot, TYPECHECK_REGISTRY_ICONS_DIR);
  try {
    return existsSync(iconsDir) && readdirSync(iconsDir).length > 0;
  } catch {
    return false;
  }
}

export function ensureTypecheckRegistryInputs(
  appRoot,
  { env = process.env } = {}
) {
  if (hasTypecheckRegistryInputs(appRoot)) return true;
  if (env.PLATE_REGISTRY_CACHE === '0') return false;
  const commonDir = resolveGitCommonDir(appRoot);
  const registryCacheDir = env.PLATE_REGISTRY_CACHE_DIR
    ? path.resolve(env.PLATE_REGISTRY_CACHE_DIR)
    : commonDir
      ? path.join(commonDir, 'cache', 'registry')
      : null;
  if (!registryCacheDir) return false;
  const latestHash = findLatestCachedHash(appRoot, {
    cacheDir: registryCacheDir,
  });
  if (!latestHash) return false;
  const entryDir = path.join(registryCacheDir, latestHash);
  const srcIcons = path.join(entryDir, TYPECHECK_REGISTRY_ICONS_DIR);
  if (
    !TYPECHECK_REGISTRY_FILES.every((rel) =>
      existsSync(path.join(entryDir, rel))
    ) ||
    !existsSync(srcIcons)
  ) {
    return false;
  }
  try {
    for (const rel of TYPECHECK_REGISTRY_FILES) {
      const dest = path.join(appRoot, rel);
      if (existsSync(dest)) continue;
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(path.join(entryDir, rel), dest);
    }
    const destIcons = path.join(appRoot, TYPECHECK_REGISTRY_ICONS_DIR);
    if (!existsSync(destIcons)) {
      mkdirSync(path.dirname(destIcons), { recursive: true });
      cpSync(srcIcons, destIcons, { recursive: true });
    }
    return hasTypecheckRegistryInputs(appRoot);
  } catch {
    return false;
  }
}

function collectDocPaths(dir, prefix = '', out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectDocPaths(path.join(dir, entry.name), rel, out);
    } else if (entry.isFile() && DOC_PATH_EXT_RE.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

export function computeSourceInputHash(appRoot, env = process.env) {
  const hash = createHash('sha256');
  hash.update(`source:v${SOURCE_CACHE_VERSION}\0`);
  for (const key of [
    'PLATE_WWW_DYNAMIC_DOCS',
    'PLATE_WWW_ASYNC_DOCS',
    'PLATE_WWW_CODE_HIGHLIGHT',
    'PLATE_WWW_DISABLE_CODE_HIGHLIGHT',
  ]) {
    hash.update(`env:${key}=${env[key] ?? ''}\0`);
  }
  for (const rel of SOURCE_CONFIG_INPUTS) {
    const full = path.join(appRoot, rel);
    if (!existsSync(full)) continue;
    hash.update(`file:${rel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  const docsDir = path.resolve(appRoot, '../../content/docs');
  for (const rel of collectDocPaths(docsDir)) {
    hash.update(`doc:${rel}\0`);
  }
  return hash.digest('hex');
}

export function hasCompleteSourceDir(appRoot) {
  const browserPath = path.join(appRoot, '.source/browser.ts');
  const serverPath = path.join(appRoot, '.source/server.ts');
  if (!existsSync(browserPath) || !existsSync(serverPath)) return false;
  const browser = readFileSync(browserPath, 'utf-8').trimEnd();
  const server = readFileSync(serverPath, 'utf-8').trimEnd();
  return (
    browser.includes('export default browserCollections;') &&
    browser.endsWith('export default browserCollections;') &&
    server.includes('export const docs =') &&
    server.endsWith(');')
  );
}

export function ensureSourceDir(appRoot, { env = process.env } = {}) {
  const sourceDir = path.join(appRoot, '.source');
  if (hasCompleteSourceDir(appRoot)) {
    const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
    if (cacheRoot) {
      const inputHash = computeSourceInputHash(appRoot, env);
      if (!existsSync(path.join(cacheRoot, 'source', inputHash, '.ready'))) {
        saveCachedDir(
          appRoot,
          'source',
          inputHash,
          sourceDir,
          SOURCE_REQUIRED_FILES,
          { env }
        );
      }
    }
    return { status: 'present' };
  }
  const inputHash = computeSourceInputHash(appRoot, env);
  if (
    restoreCachedDir(
      appRoot,
      'source',
      inputHash,
      sourceDir,
      SOURCE_REQUIRED_FILES,
      {
        env,
        preserveMtimes: true,
      }
    ) &&
    hasCompleteSourceDir(appRoot)
  ) {
    return { status: 'cache-hit' };
  }

  const fumadocsBin = path.join(appRoot, 'node_modules/.bin/fumadocs-mdx');
  const result = existsSync(fumadocsBin)
    ? spawnSync(fumadocsBin, ['source.config.ts', '.source'], {
        cwd: appRoot,
        env,
        stdio: 'inherit',
      })
    : spawnSync('pnpm', ['run', 'build:source'], {
        cwd: appRoot,
        env,
        stdio: 'inherit',
      });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);

  saveCachedDir(
    appRoot,
    'source',
    inputHash,
    sourceDir,
    SOURCE_REQUIRED_FILES,
    {
      env,
    }
  );
  return { status: 'built' };
}
