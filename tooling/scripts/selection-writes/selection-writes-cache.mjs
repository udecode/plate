import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { ts } from './selection-writes-ast.mjs';

const CACHE_VERSION = 'v1';
const MAX_INCREMENTAL_CHANGED = 40;
const MAX_INCREMENTAL_CLOSURE = 150;
const MAX_SNAPSHOT_FILES = 8;

const require = createRequire(import.meta.url);

export function isSelectionWritesCacheDisabled(env = process.env) {
  return (
    Boolean(env.STEP_READS_LOG) ||
    env.PLATE_SELECTION_WRITES_CACHE === '0' ||
    env.TURBO_FORCE === 'true' ||
    env.TURBO_FORCE === '1'
  );
}

function resolveGitCommonDirFast(repoRoot) {
  const dotGit = path.join(repoRoot, '.git');
  if (!existsSync(dotGit)) return null;
  try {
    const stat = statSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    if (!stat.isFile()) return null;
    const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, 'utf-8'));
    if (!match) return null;
    const gitDir = path.resolve(repoRoot, match[1].trim());
    const commonFile = path.join(gitDir, 'commondir');
    if (existsSync(commonFile)) {
      return path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim());
    }
    return gitDir;
  } catch {
    return null;
  }
}

function resolveCacheDir(repoRoot, env = process.env) {
  if (isSelectionWritesCacheDisabled(env)) return null;
  if (env.PLATE_SELECTION_WRITES_CACHE_DIR?.trim()) {
    return path.resolve(env.PLATE_SELECTION_WRITES_CACHE_DIR.trim());
  }
  const commonDir = resolveGitCommonDirFast(repoRoot);
  if (!commonDir) return null;
  return path.join(commonDir, 'cache', 'selection-writes', CACHE_VERSION);
}

export function computeCheckerFingerprint(repoRoot) {
  const hash = createHash('sha256');
  let tsVersion = 'unknown';
  try {
    tsVersion = require('@typescript/typescript6/package.json').version;
  } catch {
    // Ignore version lookup failures.
  }
  hash.update(`selection-writes:${CACHE_VERSION}\0ts:${tsVersion}\0`);

  const scriptFiles = [
    path.join(repoRoot, 'tsconfig.json'),
    path.join(repoRoot, 'tooling/scripts/check-selection-writes.mjs'),
  ];
  const helperDir = path.join(repoRoot, 'tooling/scripts/selection-writes');
  if (existsSync(helperDir)) {
    for (const entry of readdirSync(helperDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name)
    )) {
      if (entry.isFile() && entry.name.endsWith('.mjs')) {
        scriptFiles.push(path.join(helperDir, entry.name));
      }
    }
  }
  const packagesDir = path.join(repoRoot, 'packages');
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name)
    )) {
      if (!entry.isDirectory() || entry.name === 'test') continue;
      const pkgJson = path.join(packagesDir, entry.name, 'package.json');
      if (existsSync(pkgJson)) scriptFiles.push(pkgJson);
    }
  }

  for (const file of scriptFiles) {
    if (!existsSync(file)) continue;
    hash.update(path.relative(repoRoot, file).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function collectSourceFileHashes(repoRoot, absFiles) {
  if (!existsSync(path.join(repoRoot, '.git'))) return null;
  const gitOpts = {
    cwd: repoRoot,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  };
  const tracked = spawnSync(
    'git',
    ['ls-files', '-s', '-z', '--', 'packages'],
    gitOpts
  );
  if (tracked.status !== 0) return null;
  const dirty = spawnSync(
    'git',
    ['diff-files', '--name-only', '-z', '--', 'packages'],
    gitOpts
  );
  if (dirty.status !== 0) return null;

  const gitBlobByRel = new Map();
  for (const entry of tracked.stdout.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const rel = entry.slice(tab + 1);
    const parts = entry.slice(0, tab).split(' ');
    if (parts[1]) gitBlobByRel.set(rel, parts[1]);
  }
  const dirtySet = new Set(dirty.stdout.split('\0').filter(Boolean));

  const hashes = new Map();
  for (const abs of absFiles) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
    const blob = gitBlobByRel.get(rel);
    if (blob && !dirtySet.has(rel)) {
      hashes.set(rel, `git:${blob}`);
    } else {
      const sha = createHash('sha256').update(readFileSync(abs)).digest('hex');
      hashes.set(rel, `sha:${sha}`);
    }
  }
  return hashes;
}

export function extractFileGraphMetadata(program, root, files, safeRealpath) {
  const realRoot = safeRealpath(root);
  const relOf = (fileName) => {
    const resolved = safeRealpath(fileName);
    const rel = path.relative(realRoot, resolved).split(path.sep).join('/');
    return rel.startsWith('..') ? null : rel;
  };
  const metaByRel = new Map();
  for (const abs of files) {
    const sf = program.getSourceFile(abs);
    if (!sf) continue;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const imports = new Set();
    const { resolvedModules } = sf;
    if (resolvedModules && typeof resolvedModules.forEach === 'function') {
      resolvedModules.forEach((mod) => {
        const target = mod?.resolvedModule?.resolvedFileName;
        if (!target || target.includes(`${path.sep}node_modules${path.sep}`)) {
          return;
        }
        const targetRel = relOf(target);
        if (targetRel && targetRel !== rel) imports.add(targetRel);
      });
    }
    const hasAmbient =
      !ts.isExternalModule(sf) || /\bdeclare\s+global\b/u.test(sf.text);
    metaByRel.set(rel, {
      hasAmbient,
      imports: [...imports].sort((a, b) => a.localeCompare(b)),
    });
  }
  return metaByRel;
}

function looksAmbientText(absPath) {
  try {
    const text = readFileSync(absPath, 'utf-8');
    if (/\bdeclare\s+global\b/u.test(text)) return true;
    return !/\b(?:import|export)\b/u.test(text);
  } catch {
    return true;
  }
}

export function readSelectionWritesSnapshot(
  repoRoot,
  checkerHash,
  { env = process.env } = {}
) {
  const dir = resolveCacheDir(repoRoot, env);
  if (!dir) return null;
  const file = path.join(dir, `snapshot-${checkerHash.slice(0, 16)}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.version === CACHE_VERSION &&
      parsed.checkerHash === checkerHash &&
      parsed.files &&
      typeof parsed.files === 'object'
    ) {
      return parsed;
    }
  } catch {
    // Ignore corrupt snapshot.
  }
  return null;
}

function pruneSnapshots(dir, keepName) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const entries = [];
  for (const name of names) {
    if (!name.startsWith('snapshot-') || !name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    try {
      entries.push({ full, mtimeMs: statSync(full).mtimeMs, name });
    } catch {
      // Ignore vanished files.
    }
  }
  if (entries.length <= MAX_SNAPSHOT_FILES) return;
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  for (const entry of entries.slice(MAX_SNAPSHOT_FILES)) {
    if (entry.name !== keepName) rmSync(entry.full, { force: true });
  }
}

export function writeSelectionWritesSnapshot(
  repoRoot,
  checkerHash,
  filesMap,
  { env = process.env } = {}
) {
  const dir = resolveCacheDir(repoRoot, env);
  if (!dir) return false;
  const fileName = `snapshot-${checkerHash.slice(0, 16)}.json`;
  const target = path.join(dir, fileName);
  const tmp = path.join(dir, `.${checkerHash.slice(0, 12)}.${process.pid}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      tmp,
      JSON.stringify({
        checkerHash,
        files: filesMap,
        version: CACHE_VERSION,
      })
    );
    renameSync(tmp, target);
    pruneSnapshots(dir, fileName);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}

export function planIncrementalSelectionWrites({
  absByRel,
  currentHashes,
  snapshot,
}) {
  if (!snapshot) return { mode: 'full' };

  const prevFiles = snapshot.files;
  const changed = [];
  const removed = [];

  for (const [rel, hash] of currentHashes) {
    const prev = prevFiles[rel];
    if (!prev || prev.hash !== hash) changed.push(rel);
  }
  for (const rel of Object.keys(prevFiles)) {
    if (!currentHashes.has(rel)) removed.push(rel);
  }

  if (changed.length === 0 && removed.length === 0) {
    return { mode: 'cached' };
  }
  if (changed.length + removed.length > MAX_INCREMENTAL_CHANGED) {
    return { mode: 'full' };
  }

  for (const rel of removed) {
    if (prevFiles[rel]?.hasAmbient) return { mode: 'full' };
  }
  for (const rel of changed) {
    if (prevFiles[rel]?.hasAmbient) return { mode: 'full' };
    const abs = absByRel.get(rel);
    if (!abs || looksAmbientText(abs)) return { mode: 'full' };
  }

  const reverseDeps = new Map();
  for (const [rel, entry] of Object.entries(prevFiles)) {
    if (!currentHashes.has(rel)) continue;
    for (const imp of entry.imports ?? []) {
      let set = reverseDeps.get(imp);
      if (!set) {
        set = new Set();
        reverseDeps.set(imp, set);
      }
      set.add(rel);
    }
  }

  const affected = new Set();
  const queue = [...changed, ...removed];
  const visited = new Set(queue);
  for (const rel of changed) affected.add(rel);

  while (queue.length > 0) {
    const cur = queue.shift();
    const importers = reverseDeps.get(cur);
    if (!importers) continue;
    for (const importer of importers) {
      if (visited.has(importer)) continue;
      visited.add(importer);
      affected.add(importer);
      if (affected.size > MAX_INCREMENTAL_CLOSURE) {
        return { mode: 'full' };
      }
      queue.push(importer);
    }
  }

  return {
    affected: [...affected].sort((a, b) => a.localeCompare(b)),
    mode: 'incremental',
  };
}
