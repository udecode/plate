import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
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

import {
  isWatchedSourcePath,
  tryDocCodeProgramDeltaHit,
  writeDocCodeProgramSnapshot,
} from './doc-code-typecheck-delta.mjs';
import {
  AMBIENT_DECLS_PATH,
  BASELINE_PATH,
  resolveTscBinary,
} from './doc-code-typecheck-paths.mjs';

export { tryDocCodeProgramDeltaHit, writeDocCodeProgramSnapshot };

const CACHE_VERSION = 'v1';
const MAX_PASS_ENTRIES = 64;

const PASS_GIT_PATHS = [
  'api/pro/registry',
  'apps/www/src/components',
  'apps/www/src/lib',
  'apps/www/src/registry',
  'apps/www/tsconfig.json',
  'business/src/registry',
  'content/docs',
  'packages/platejs/src',
  'packages/playwright/src',
  'skills/plate',
  AMBIENT_DECLS_PATH,
  'tooling/config/doc-code-external-modules.d.ts',
  BASELINE_PATH,
  'tooling/config/tsconfig.type-tests.json',
  'tooling/scripts/check-doc-code-typecheck.mjs',
  'tooling/scripts/doc-code-typecheck-cache.mjs',
  'tooling/scripts/doc-code-typecheck-compile.mjs',
  'tooling/scripts/doc-code-typecheck-delta.mjs',
  'tooling/scripts/doc-code-typecheck-fences.mjs',
  'tooling/scripts/doc-code-typecheck-paths.mjs',
  'tooling/scripts/doc-code-typecheck-prelude.mjs',
  'tooling/scripts/doc-fence-meta.mjs',
  'tooling/scripts/finding-baseline.mjs',
];

const IGNORED_PASS_RE =
  /(?:^|\/)(?:\.tmp|node_modules|__tests__)\/|apps\/www\/src\/registry\/changelog\/|^content\/docs\/(?:changelog|releases)\/|\.cn\.mdx$|\.(?:spec|test)\.[cm]?[jt]sx?$/u;

export function isDocCodeCacheDisabled(env = process.env) {
  return (
    Boolean(env.STEP_READS_LOG) ||
    env.PLATE_DOC_CODE_TYPECHECK_CACHE === '0' ||
    env.TURBO_FORCE === 'true' ||
    env.TURBO_FORCE === '1'
  );
}

export function resolveGitCommonDirFast(repoRoot) {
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

export function resolveDocCodeSharedCacheRoot(root, env = process.env) {
  if (isDocCodeCacheDisabled(env)) return null;
  if (env.PLATE_DOC_CODE_TYPECHECK_CACHE_DIR?.trim()) {
    return path.resolve(env.PLATE_DOC_CODE_TYPECHECK_CACHE_DIR.trim());
  }
  const commonDir = resolveGitCommonDirFast(root);
  if (!commonDir) return null;
  return path.join(commonDir, 'cache', 'doc-code-typecheck');
}

function readTscFingerprint(root, tscBinary) {
  const resolved = tscBinary ?? resolveTscBinary(root);
  try {
    const real = realpathSync(resolved);
    const stat = statSync(real);
    return `${real}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return resolved;
  }
}

function cloneTree(src, dest) {
  if (process.platform === 'darwin') {
    const res = spawnSync('cp', ['-cR', src, dest], { stdio: 'ignore' });
    if (res.status === 0) return;
    rmSync(dest, { force: true, recursive: true });
  }
  cpSync(src, dest, { recursive: true });
}

function removeSymlinksInTree(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      rmSync(full, { force: true });
    } else if (stat.isDirectory()) {
      removeSymlinksInTree(full);
    }
  }
}

export function seedDocCodeBuildCache({
  buildInfoPath,
  env = process.env,
  resolvedCacheDir,
  resolvedRoot,
}) {
  if (existsSync(buildInfoPath)) return false;
  const cacheRoot = resolveDocCodeSharedCacheRoot(resolvedRoot, env);
  if (!cacheRoot) return false;
  const buildDir = path.join(cacheRoot, 'build', CACHE_VERSION);
  if (!existsSync(path.join(buildDir, 'doc-code-typecheck.tsbuildinfo'))) {
    return false;
  }
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stageDir = `${resolvedCacheDir}.seed-${token}`;
  try {
    mkdirSync(path.dirname(resolvedCacheDir), { recursive: true });
    cloneTree(buildDir, stageDir);
    if (existsSync(resolvedCacheDir)) {
      rmSync(resolvedCacheDir, { force: true, recursive: true });
    }
    renameSync(stageDir, resolvedCacheDir);
    return existsSync(buildInfoPath);
  } catch {
    rmSync(stageDir, { force: true, recursive: true });
    return false;
  }
}

export function saveDocCodeBuildCache({
  buildInfoPath,
  env = process.env,
  resolvedCacheDir,
  resolvedRoot,
}) {
  if (!existsSync(buildInfoPath)) return false;
  const cacheRoot = resolveDocCodeSharedCacheRoot(resolvedRoot, env);
  if (!cacheRoot) return false;
  const buildRoot = path.join(cacheRoot, 'build');
  const targetDir = path.join(buildRoot, CACHE_VERSION);
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stageDir = path.join(buildRoot, `.tmp-${token}`);
  const oldDir = path.join(buildRoot, `.old-${token}`);
  try {
    mkdirSync(buildRoot, { recursive: true });
    mkdirSync(stageDir, { recursive: true });
    for (const name of [
      'doc-code-typecheck.tsbuildinfo',
      'tsconfig.json',
      'fence-meta-cache.json',
      'fences',
    ]) {
      const src = path.join(resolvedCacheDir, name);
      if (!existsSync(src)) continue;
      cloneTree(src, path.join(stageDir, name));
    }
    removeSymlinksInTree(path.join(stageDir, 'fences'));
    if (existsSync(targetDir)) renameSync(targetDir, oldDir);
    renameSync(stageDir, targetDir);
    rmSync(oldDir, { force: true, recursive: true });
    return true;
  } catch {
    rmSync(stageDir, { force: true, recursive: true });
    if (!existsSync(targetDir) && existsSync(oldDir)) {
      try {
        renameSync(oldDir, targetDir);
      } catch {
        // Best-effort rollback.
      }
    }
    return false;
  }
}

export function readFenceMetaCache(cachePath) {
  if (!existsSync(cachePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (parsed?.version === CACHE_VERSION && parsed.files) {
      return parsed.files;
    }
  } catch {
    // Ignore corrupt cache.
  }
  return {};
}

export function writeFenceMetaCache(cachePath, files) {
  const tmpPath = `${cachePath}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(tmpPath, JSON.stringify({ files, version: CACHE_VERSION }));
    renameSync(tmpPath, cachePath);
  } catch {
    rmSync(tmpPath, { force: true });
  }
}

export function collectDocCodeGitState(
  resolvedRoot,
  { env = process.env, tscBinary } = {}
) {
  if (isDocCodeCacheDisabled(env)) return null;
  if (!existsSync(path.join(resolvedRoot, '.git'))) return null;

  const gitOpts = {
    cwd: resolvedRoot,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  };
  const tracked = spawnSync(
    'git',
    ['ls-files', '-s', '-z', '--', ...PASS_GIT_PATHS],
    gitOpts
  );
  if (tracked.status !== 0) return null;
  const dirty = spawnSync(
    'git',
    ['diff-files', '--name-only', '-z', '--', ...PASS_GIT_PATHS],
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
      ...PASS_GIT_PATHS,
    ],
    gitOpts
  );
  if (dirty.status !== 0 || others.status !== 0) return null;

  const hasPrivate = existsSync(path.join(resolvedRoot, '.git-private'));
  let privateTracked = null;
  let privateDirty = null;
  if (hasPrivate) {
    privateTracked = spawnSync(
      'git',
      [
        '--git-dir=.git-private',
        '--work-tree=.',
        'ls-files',
        '-s',
        '-z',
        '--',
        ...PASS_GIT_PATHS,
      ],
      gitOpts
    );
    privateDirty = spawnSync(
      'git',
      [
        '--git-dir=.git-private',
        '--work-tree=.',
        'diff-files',
        '--name-only',
        '-z',
        '--',
        ...PASS_GIT_PATHS,
      ],
      gitOpts
    );
    if (privateTracked.status !== 0 || privateDirty.status !== 0) return null;
  }

  const tscFp = readTscFingerprint(resolvedRoot, tscBinary);
  const hasBusiness = existsSync(
    path.join(resolvedRoot, 'business/src/registry')
  );
  const hasPro = existsSync(path.join(resolvedRoot, 'api/pro/registry'));
  const hasNodeTypes = existsSync(
    path.join(resolvedRoot, 'node_modules/@types/node')
  );
  const header = `doc-code-pass:${CACHE_VERSION}\0tsc:${tscFp}\0biz:${hasBusiness}\0pro:${hasPro}\0nt:${hasNodeTypes}\0`;

  const dirtySet = new Set(
    [
      ...dirty.stdout.split('\0').filter(Boolean),
      ...others.stdout.split('\0').filter(Boolean),
      ...(privateDirty ? privateDirty.stdout.split('\0').filter(Boolean) : []),
    ].filter((rel) => !IGNORED_PASS_RE.test(rel))
  );

  const criticalHash = createHash('sha256');
  criticalHash.update(header);
  const sourceFiles = {};

  for (const stdout of [
    tracked.stdout,
    ...(privateTracked ? [privateTracked.stdout] : []),
  ]) {
    for (const entry of stdout.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const rel = entry.slice(tab + 1);
      if (IGNORED_PASS_RE.test(rel)) continue;
      if (isWatchedSourcePath(rel)) {
        const meta = entry.slice(0, tab).split(' ');
        const blobSha = meta[2] === '0' ? meta[1] : null;
        sourceFiles[rel] = {
          blobSha,
          hash: blobSha ? `b:${blobSha}` : `e:${entry}`,
        };
      } else {
        criticalHash.update(`${entry}\0`);
      }
    }
  }

  const sortedDirty = [...dirtySet].sort((a, b) => a.localeCompare(b));
  for (const rel of sortedDirty) {
    const full = path.join(resolvedRoot, rel);
    let dirtyDigest = null;
    try {
      const stat = statSync(full);
      if (!stat.isFile()) {
        dirtyDigest = `nonfile:${rel}`;
      } else {
        const buf = readFileSync(full);
        dirtyDigest = `d:${stat.size}:${createHash('sha1').update(buf).digest('hex')}`;
      }
    } catch {
      dirtyDigest = `deleted:${rel}`;
    }

    if (isWatchedSourcePath(rel)) {
      if (dirtyDigest.startsWith('deleted:')) {
        delete sourceFiles[rel];
      } else {
        sourceFiles[rel] = { blobSha: null, hash: dirtyDigest };
      }
    } else {
      criticalHash.update(`dirty:${rel}:${dirtyDigest}\0`);
    }
  }

  const criticalDigest = criticalHash.digest('hex');
  const passHash = createHash('sha256');
  passHash.update(`critical:${criticalDigest}\0`);
  for (const rel of Object.keys(sourceFiles).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    passHash.update(`${rel}:${sourceFiles[rel].hash}\0`);
  }

  return {
    criticalHash: criticalDigest,
    passHash: passHash.digest('hex'),
    sourceFiles,
  };
}

export function computeDocCodePassHash(resolvedRoot, options = {}) {
  return collectDocCodeGitState(resolvedRoot, options)?.passHash ?? null;
}

function prunePassEntries(passDir, keepName) {
  let names;
  try {
    names = readdirSync(passDir);
  } catch {
    return;
  }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(passDir, name);
    try {
      const stat = statSync(full);
      entries.push({ full, mtimeMs: stat.mtimeMs, name });
    } catch {
      // Ignore vanished files.
    }
  }
  if (entries.length <= MAX_PASS_ENTRIES) return;
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  for (const entry of entries.slice(MAX_PASS_ENTRIES)) {
    if (entry.name !== keepName) rmSync(entry.full, { force: true });
  }
}

export function readDocCodePassCache(
  resolvedRoot,
  hash,
  { env = process.env } = {}
) {
  if (!hash) return null;
  const cacheRoot = resolveDocCodeSharedCacheRoot(resolvedRoot, env);
  if (!cacheRoot) return null;
  const marker = path.join(cacheRoot, 'pass', `${hash}.json`);
  if (!existsSync(marker)) return null;
  try {
    const parsed = JSON.parse(readFileSync(marker, 'utf-8'));
    if (parsed?.version !== CACHE_VERSION) return null;
    const now = new Date();
    utimesSync(marker, now, now);
    return parsed;
  } catch {
    return null;
  }
}

export function writeDocCodePassCache(
  resolvedRoot,
  hash,
  summary,
  { env = process.env } = {}
) {
  if (!hash) return false;
  const cacheRoot = resolveDocCodeSharedCacheRoot(resolvedRoot, env);
  if (!cacheRoot) return false;
  const passDir = path.join(cacheRoot, 'pass');
  const fileName = `${hash}.json`;
  const target = path.join(passDir, fileName);
  const tmp = path.join(passDir, `.${hash.slice(0, 12)}.${process.pid}.tmp`);
  try {
    mkdirSync(passDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify({ ...summary, version: CACHE_VERSION }));
    renameSync(tmp, target);
    prunePassEntries(passDir, fileName);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}
