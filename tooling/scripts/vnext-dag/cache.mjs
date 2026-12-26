import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { commonDir } from '../check-steps.mjs';

const execFileAsync = promisify(execFile);

const CACHE_VERSION = 'v1';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ANALYZER_FILES = [
  path.join(SCRIPT_DIR, 'cache.mjs'),
  path.join(SCRIPT_DIR, 'closures.mjs'),
  path.join(SCRIPT_DIR, 'layer-rules.mjs'),
  path.join(SCRIPT_DIR, 'source-scan.mjs'),
  path.join(SCRIPT_DIR, '..', 'vnext-esbuild.mjs'),
];

let cachedAnalyzerVersion = null;

export function getVnextDagAnalyzerVersion() {
  if (cachedAnalyzerVersion) return cachedAnalyzerVersion;
  const hasher = createHash('sha256');
  hasher.update(`${CACHE_VERSION}\0`);
  for (const file of ANALYZER_FILES) {
    hasher.update(`${path.basename(file)}\0`);
    hasher.update(readFileSync(file));
    hasher.update('\0');
  }
  cachedAnalyzerVersion = hasher.digest('hex').slice(0, 24);
  return cachedAnalyzerVersion;
}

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

export async function collectVnextFileShas(rootDir, vnextRoot) {
  if (!existsSync(path.join(rootDir, '.git'))) return null;
  const relRoot = path.relative(rootDir, vnextRoot).replaceAll('\\', '/');
  if (!relRoot || relRoot.startsWith('..')) return null;

  const gitOpts = {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  };
  try {
    const [lsRes, diffRes, othersRes] = await Promise.all([
      execFileAsync('git', ['ls-files', '-s', '-z', '--', relRoot], gitOpts),
      execFileAsync(
        'git',
        ['diff-files', '--name-only', '-z', '--', relRoot],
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
