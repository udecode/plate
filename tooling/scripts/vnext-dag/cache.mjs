import { execFile } from 'node:child_process';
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
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { commonDir } from '../check-steps.mjs';

const execFileAsync = promisify(execFile);

const CACHE_VERSION = 'v2';
const MAX_RESULT_CACHE_ENTRIES = 32;
const PRUNE_RESULT_CACHE_THRESHOLD = 48;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ANALYZER_FILES = [
  path.join(SCRIPT_DIR, 'cache.mjs'),
  path.join(SCRIPT_DIR, 'closures.mjs'),
  path.join(SCRIPT_DIR, 'layer-rules.mjs'),
  path.join(SCRIPT_DIR, 'source-scan.mjs'),
  path.join(SCRIPT_DIR, '..', 'check-vnext-dag.mjs'),
  path.join(SCRIPT_DIR, '..', 'verify-vnext-benchmarks.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-esbuild.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-esbuild', 'ast-helpers.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-esbuild', 'ast-imports.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-esbuild', 'dom-globals.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-ratchet.json'),
  path.join(SCRIPT_DIR, '..', 'vnext-wavea-bundles.mjs'),
];
const CONFIG_FILES = [
  'packages/platejs/package.json',
  'packages/platejs/scripts/subpath-source-map.json',
  'packages/platejs/tsconfig.json',
  'pnpm-lock.yaml',
];

let cachedAnalyzerVersion = null;

export function getVnextDagAnalyzerVersion() {
  if (cachedAnalyzerVersion) return cachedAnalyzerVersion;
  const hasher = createHash('sha256');
  hasher.update(`${CACHE_VERSION}\0`);
  for (const file of ANALYZER_FILES) {
    hasher.update(`${path.relative(path.join(SCRIPT_DIR, '..'), file)}\0`);
    hasher.update(readFileSync(file));
    hasher.update('\0');
  }
  cachedAnalyzerVersion = hasher.digest('hex').slice(0, 24);
  return cachedAnalyzerVersion;
}

const readEsbuildVersion = (resolveRoot) => {
  for (const candidate of [
    path.join(resolveRoot, 'node_modules/esbuild/package.json'),
    path.join(
      resolveRoot,
      'packages/platejs/node_modules/esbuild/package.json'
    ),
  ]) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf-8'));
      if (typeof parsed?.version === 'string') return parsed.version;
    } catch {
      // Try next candidate.
    }
  }
  return 'unknown';
};

export function isVnextDagCacheDisabled({
  env = process.env,
  noCache = false,
} = {}) {
  return Boolean(
    noCache ||
    env.PLATE_VNEXT_DAG_NO_CACHE === '1' ||
    env.PLATE_VNEXT_DAG_NO_CACHE === 'true' ||
    env.TURBO_FORCE === '1' ||
    env.TURBO_FORCE === 'true' ||
    env.FAST_CHECK_SEED === 'random' ||
    env.STEP_READS_LOG
  );
}

export function resolveVnextDagCacheDir(rootDir, env = process.env) {
  const explicit = env.PLATE_VNEXT_DAG_CACHE_DIR?.trim();
  if (explicit) return explicit;
  const common = commonDir(rootDir);
  if (!common) return null;
  return path.join(common, 'plate-vnext-dag-cache', CACHE_VERSION);
}

const gitBlobSha = (absPath) => {
  try {
    const stat = statSync(absPath);
    if (!stat.isFile()) return null;
    const buf = readFileSync(absPath);
    return createHash('sha1')
      .update(`blob ${buf.length}\0`)
      .update(buf)
      .digest('hex');
  } catch {
    return null;
  }
};

export async function collectVnextFileShas(
  rootDir,
  vnextRoot,
  { extraPaths = [] } = {}
) {
  if (!existsSync(path.join(rootDir, '.git'))) return null;
  const relRoot = path.relative(rootDir, vnextRoot).replaceAll('\\', '/');
  if (!relRoot || relRoot.startsWith('..')) return null;

  const gitPaths = [relRoot, ...extraPaths];
  const gitOpts = {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  };
  try {
    const [lsRes, diffRes, othersRes] = await Promise.all([
      execFileAsync(
        'git',
        ['ls-files', '-s', '-z', '--', ...gitPaths],
        gitOpts
      ),
      execFileAsync(
        'git',
        ['diff-files', '--name-only', '-z', '--', ...gitPaths],
        gitOpts
      ),
      execFileAsync(
        'git',
        ['ls-files', '--others', '--exclude-standard', '-z', '--', relRoot],
        gitOpts
      ),
    ]);
    const shas = new Map();
    for (const row of lsRes.stdout.split('\0')) {
      if (!row) continue;
      const tab = row.indexOf('\t');
      if (tab === -1) continue;
      const relPath = row.slice(tab + 1);
      const meta = row.slice(0, tab).split(' ');
      shas.set(
        path.resolve(rootDir, relPath),
        meta[2] === '0' ? meta[1] : null
      );
    }
    for (const relPath of [
      ...diffRes.stdout.split('\0'),
      ...othersRes.stdout.split('\0'),
    ]) {
      if (!relPath) continue;
      shas.set(path.resolve(rootDir, relPath), null);
    }
    for (const [absPath, sha] of shas) {
      if (sha !== null) continue;
      const diskSha = gitBlobSha(absPath);
      if (diskSha) shas.set(absPath, diskSha);
      else shas.delete(absPath);
    }
    return shas;
  } catch {
    return null;
  }
}

const TS_SOURCE_RE = /\.(?:ts|tsx)$/u;
const IGNORED_SOURCE_RE =
  /(?:^|\/)(?:__tests__|dist|node_modules)\/|\.(?:spec|test|d)\./u;

export async function computeVnextDagFingerprint({
  includeWaveA,
  isFinalLayout,
  requiredNames,
  resolveRoot,
  rootDir,
  vnextRoot,
}) {
  if (!isFinalLayout) return null;
  const fileShas = await collectVnextFileShas(rootDir, vnextRoot, {
    extraPaths: CONFIG_FILES,
  });
  if (!fileShas) return null;

  const hasher = createHash('sha256');
  hasher.update(`analyzer:${getVnextDagAnalyzerVersion()}\0`);
  hasher.update(`esbuild:${readEsbuildVersion(resolveRoot)}\0`);
  hasher.update(`waveA:${includeWaveA ? 1 : 0}\0`);
  hasher.update(
    `req:${[...requiredNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',')}\0`
  );

  for (const rel of CONFIG_FILES) {
    const abs = path.resolve(rootDir, rel);
    const sha = fileShas.get(abs) ?? gitBlobSha(abs);
    hasher.update(`cfg:${rel}:${sha ?? 'missing'}\0`);
  }

  const vnextPrefix = vnextRoot.endsWith(path.sep)
    ? vnextRoot
    : `${vnextRoot}${path.sep}`;
  const sourceEntries = [];
  for (const [absPath, sha] of fileShas) {
    if (!absPath.startsWith(vnextPrefix)) continue;
    const rel = absPath.slice(vnextPrefix.length).replaceAll('\\', '/');
    if (!TS_SOURCE_RE.test(rel) || IGNORED_SOURCE_RE.test(rel)) continue;
    sourceEntries.push([rel, sha]);
  }
  sourceEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [rel, sha] of sourceEntries) {
    hasher.update(`f:${rel}:${sha}\0`);
  }

  return {
    fileCount: sourceEntries.length,
    fileShas,
    inputHash: hasher.digest('hex'),
  };
}

export function readVnextDagResultCache(cacheDir, inputHash) {
  const file = path.join(cacheDir, 'results', `${inputHash.slice(0, 32)}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.inputHash === inputHash &&
      parsed.errors?.length === 0 &&
      Number.isSafeInteger(parsed.fileCount) &&
      typeof parsed.isFinalLayout === 'boolean' &&
      Array.isArray(parsed.logs)
    ) {
      return parsed;
    }
  } catch {
    // Corrupt entry fails closed to live execution.
  }
  return null;
}

const pruneResultCacheDir = (resultsDir) => {
  try {
    const names = readdirSync(resultsDir).filter((n) => n.endsWith('.json'));
    if (names.length <= PRUNE_RESULT_CACHE_THRESHOLD) return;
    const ranked = names
      .map((name) => {
        const full = path.join(resultsDir, name);
        try {
          return { full, mtimeMs: statSync(full).mtimeMs };
        } catch {
          return { full, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of ranked.slice(MAX_RESULT_CACHE_ENTRIES)) {
      rmSync(item.full, { force: true });
    }
  } catch {
    // Best-effort pruning.
  }
};

export function writeVnextDagResultCache(cacheDir, inputHash, payload) {
  const resultsDir = path.join(cacheDir, 'results');
  const file = path.join(resultsDir, `${inputHash.slice(0, 32)}.json`);
  try {
    mkdirSync(resultsDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...payload, inputHash })}\n`);
    renameSync(tmp, file);
    pruneResultCacheDir(resultsDir);
  } catch {
    // Best-effort cache write.
  }
}

export function readVersionedCache(file, version) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.version === version &&
      parsed.entries &&
      typeof parsed.entries === 'object' &&
      !Array.isArray(parsed.entries)
    ) {
      return parsed.entries;
    }
  } catch {
    // Corrupt cache fails closed to fresh scan.
  }
  return null;
}

export function writeVersionedCacheAtomic(file, version, entries) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ entries, version })}\n`);
    renameSync(tmp, file);
  } catch {
    // Best-effort cache write.
  }
}
