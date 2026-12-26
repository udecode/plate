#!/usr/bin/env node
// Shrink-only dead-code baseline for published plitejs and platejs source.
// Usage:
//   node tooling/scripts/check-knip.mjs              (check against baseline)
//   node tooling/scripts/check-knip.mjs --lower      (drop fixed entries)
//   node tooling/scripts/check-knip.mjs --init       (seed new rules)
//   node tooling/scripts/check-knip.mjs --json       (emit summary JSON)
//   node tooling/scripts/check-knip.mjs --no-cache   (bypass content + file caches)
import { execFileSync, spawnSync } from 'node:child_process';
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

import { commonDir } from './check-steps.mjs';
import { enforceBaseline, groupFindings } from './finding-baseline.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const KNIP_BASELINE_FILE = 'tooling/scripts/knip-baseline.json';
const KNIP_CACHE_VERSION = 'v2';
const KNIP_RULES = [
  'knip/unused-dep',
  'knip/unused-export',
  'knip/unused-file',
  'knip/unused-type',
];
const KNIP_CONFIG_FILES = [
  'tooling/config/knip.config.mjs',
  'tooling/config/knip-platejs.config.mjs',
  'tooling/scripts/check-knip.mjs',
  'packages/platejs/scripts/build-vnext.mjs',
  'packages/platejs/scripts/platform-source-map.json',
  'packages/platejs/scripts/subpath-source-map.json',
  'packages/platejs/package.json',
  'packages/platejs/tsconfig.json',
  'tsconfig.json',
  'pnpm-workspace.yaml',
];
const PROD_TS_RE = /\.tsx?$/u;
const TEST_TS_RE = /(?:^|\/)__tests__\/|\.(?:spec|test)\./u;

export function isKnipCacheDisabled({
  env = process.env,
  noCache = false,
} = {}) {
  return Boolean(
    noCache ||
    env.PLATE_KNIP_NO_CACHE === '1' ||
    env.PLATE_KNIP_NO_CACHE === 'true' ||
    env.TURBO_FORCE === '1' ||
    env.TURBO_FORCE === 'true' ||
    env.FAST_CHECK_SEED === 'random' ||
    env.STEP_READS_LOG
  );
}

export function resolveKnipCacheDir(root = REPO_ROOT, env = process.env) {
  const explicit = env.PLATE_KNIP_CACHE_DIR?.trim();
  if (explicit) return explicit;
  const common = commonDir(root);
  if (!common) return null;
  return path.join(common, 'plate-knip-cache', KNIP_CACHE_VERSION);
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

const isProdPlateSource = (relPath) =>
  relPath.startsWith('packages/platejs/src/') &&
  PROD_TS_RE.test(relPath) &&
  !TEST_TS_RE.test(relPath);

const collectProdPlateFilesWalk = (root) => {
  const entries = new Map();
  const baseAbs = path.join(root, 'packages/platejs/src');
  if (!existsSync(baseAbs)) return entries;
  const walk = (absDir, relPrefix) => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const childRel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') {
          continue;
        }
        walk(path.join(absDir, entry.name), childRel);
        continue;
      }
      if (!entry.isFile() || !isProdPlateSource(childRel)) continue;
      const sha = gitBlobSha(path.join(absDir, entry.name));
      if (sha) entries.set(childRel, sha);
    }
  };
  walk(baseAbs, 'packages/platejs/src');
  return entries;
};

const collectProdPlateFiles = (root) => {
  if (!existsSync(path.join(root, '.git'))) {
    return collectProdPlateFilesWalk(root);
  }
  const gitOpts = { cwd: root, encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 };
  try {
    const lsOut = execFileSync(
      'git',
      ['ls-files', '-s', '-z', '--', 'packages/platejs/src'],
      gitOpts
    );
    const diffOut = execFileSync(
      'git',
      ['diff-files', '--name-only', '-z', '--', 'packages/platejs/src'],
      gitOpts
    );
    const othersOut = execFileSync(
      'git',
      [
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        'packages/platejs/src',
      ],
      gitOpts
    );
    const entries = new Map();
    for (const row of lsOut.split('\0')) {
      if (!row) continue;
      const tab = row.indexOf('\t');
      if (tab === -1) continue;
      const relPath = row.slice(tab + 1);
      if (!isProdPlateSource(relPath)) continue;
      const meta = row.slice(0, tab).split(' ');
      entries.set(relPath, meta[2] === '0' ? meta[1] : null);
    }
    for (const relPath of [...diffOut.split('\0'), ...othersOut.split('\0')]) {
      if (!relPath || !isProdPlateSource(relPath)) continue;
      entries.set(relPath, null);
    }
    for (const [relPath, sha] of entries) {
      if (sha !== null) continue;
      const diskSha = gitBlobSha(path.join(root, relPath));
      if (diskSha) entries.set(relPath, diskSha);
      else entries.delete(relPath);
    }
    return entries;
  } catch {
    return collectProdPlateFilesWalk(root);
  }
};

const readKnipVersion = (root) => {
  for (const candidate of [
    path.join(root, 'node_modules/knip/package.json'),
    path.join(REPO_ROOT, 'node_modules/knip/package.json'),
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

export function computeKnipFingerprint(root = REPO_ROOT) {
  const cfgHasher = createHash('sha256');
  cfgHasher.update(`v:${KNIP_CACHE_VERSION}\0`);
  cfgHasher.update(`knip:${readKnipVersion(root)}\0`);
  for (const rel of KNIP_CONFIG_FILES) {
    const abs = path.join(root, rel);
    if (!existsSync(abs)) {
      cfgHasher.update(`missing:${rel}\0`);
      continue;
    }
    cfgHasher.update(`cfg:${rel}\0`);
    cfgHasher.update(readFileSync(abs));
    cfgHasher.update('\0');
  }
  const configHash = cfgHasher.digest('hex');

  const files = collectProdPlateFiles(root);
  const sortedPaths = [...files.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  const inputHasher = createHash('sha256');
  inputHasher.update(`cfg:${configHash}\0`);
  for (const relPath of sortedPaths) {
    inputHasher.update(`f:${relPath}:${files.get(relPath)}\0`);
  }
  return {
    configHash,
    fileCount: sortedPaths.length,
    files,
    inputHash: inputHasher.digest('hex'),
  };
}

const writeJsonFileAtomic = (target, value) => {
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value)}\n`);
    renameSync(tmp, target);
  } catch {
    // Cache persistence is best-effort; never fail a valid check on cache I/O.
  }
};

const readCachedResult = (cacheDir, inputHash) => {
  const file = path.join(cacheDir, 'results', `${inputHash.slice(0, 32)}.json`);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.inputHash === inputHash &&
      Number.isSafeInteger(parsed?.counts?.total) &&
      parsed?.grouped &&
      typeof parsed.grouped === 'object'
    ) {
      return { counts: parsed.counts, grouped: parsed.grouped };
    }
  } catch {
    // Corrupt cache entry fails closed to live knip execution.
  }
  return null;
};

const prepareWorktreeKnipCache = (root, cacheDir, configHash, files) => {
  const rootKey = createHash('sha256')
    .update(path.resolve(root))
    .digest('hex')
    .slice(0, 12);
  const wtDir = path.join(
    cacheDir,
    'worktrees',
    `${rootKey}-${configHash.slice(0, 16)}`
  );
  const manifestPath = path.join(wtDir, 'manifest.json');
  let prevManifest = null;
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        prevManifest = parsed;
      }
    } catch {
      prevManifest = null;
    }
  }

  let collision = false;
  const nextManifest = {};
  for (const [relPath, sha] of files) {
    const prev = prevManifest?.[relPath];
    if (prev && prev[0] === sha) {
      nextManifest[relPath] = prev;
      continue;
    }
    try {
      const st = statSync(path.join(root, relPath));
      const mtimeMs = st.mtime.getTime();
      if (prev && Math.abs(prev[1] - mtimeMs) <= 2 && prev[2] === st.size) {
        collision = true;
      }
      nextManifest[relPath] = [sha, mtimeMs, st.size];
    } catch {
      collision = true;
    }
  }

  if (collision && existsSync(wtDir)) {
    rmSync(wtDir, { recursive: true });
  }
  return {
    cacheLocation: path.join(wtDir, 'knip'),
    commitManifest: () => writeJsonFileAtomic(manifestPath, nextManifest),
  };
};

export function collectKnipFindings(
  root = REPO_ROOT,
  { cacheDir = undefined, env = process.env, noCache = false } = {}
) {
  const bin = path.join(root, 'node_modules/.bin/knip');
  if (!existsSync(bin)) {
    throw new Error(`knip binary not found at ${bin}; run pnpm install first.`);
  }
  const disabled = isKnipCacheDisabled({ env, noCache });
  const resolvedCacheDir = disabled
    ? null
    : (cacheDir ?? resolveKnipCacheDir(root, env));

  let fingerprint = null;
  if (resolvedCacheDir) {
    fingerprint = computeKnipFingerprint(root);
    const cached = readCachedResult(resolvedCacheDir, fingerprint.inputHash);
    if (cached) {
      return {
        ...cached,
        cacheHit: true,
        fileCount: fingerprint.fileCount,
      };
    }
  }

  const wtCache =
    resolvedCacheDir && fingerprint
      ? prepareWorktreeKnipCache(
          root,
          resolvedCacheDir,
          fingerprint.configHash,
          fingerprint.files
        )
      : null;

  const directConfigPath = path.join(
    root,
    'tooling/config/knip-platejs.config.mjs'
  );
  const useDirectPackageMode = existsSync(directConfigPath);
  const args = useDirectPackageMode
    ? [
        '--config',
        directConfigPath,
        '--production',
        '--include',
        'files,exports,types,dependencies',
        '--no-config-hints',
        '--no-tag-hints',
        '--no-progress',
        '--reporter',
        'json',
        '--no-exit-code',
      ]
    : [
        '--config',
        path.join(root, 'tooling/config/knip.config.mjs'),
        '--production',
        '--workspace',
        'packages/platejs',
        '--include',
        'files,exports,types,dependencies',
        '--no-config-hints',
        '--no-tag-hints',
        '--no-progress',
        '--reporter',
        'json',
        '--no-exit-code',
      ];
  if (wtCache) {
    mkdirSync(wtCache.cacheLocation, { recursive: true });
    args.push('--cache', '--cache-location', wtCache.cacheLocation);
  }

  const run = spawnSync(bin, args, {
    cwd: useDirectPackageMode ? path.join(root, 'packages/platejs') : root,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(
      `knip failed (exit ${run.status}): ${(run.stderr || run.stdout).trim()}`
    );
  }
  const parsed = JSON.parse(run.stdout || '{}');
  const findings = [];
  for (const issue of parsed.issues ?? []) {
    const rawFile = String(issue.file ?? '').replaceAll(path.sep, '/');
    const file =
      useDirectPackageMode &&
      rawFile &&
      !rawFile.startsWith('packages/platejs/')
        ? `packages/platejs/${rawFile}`
        : rawFile;
    for (const item of issue.files ?? []) {
      findings.push({
        file,
        identity: typeof item === 'string' ? item : (item?.name ?? file),
        rule: 'knip/unused-file',
      });
    }
    for (const item of issue.exports ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-export',
      });
    }
    for (const item of issue.types ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-type',
      });
    }
    for (const item of issue.dependencies ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-dep',
      });
    }
  }
  const grouped = groupFindings(findings);
  const counts = {
    total: findings.length,
    unusedDeps: findings.filter((f) => f.rule === 'knip/unused-dep').length,
    unusedExports: findings.filter((f) => f.rule === 'knip/unused-export')
      .length,
    unusedFiles: findings.filter((f) => f.rule === 'knip/unused-file').length,
    unusedTypes: findings.filter((f) => f.rule === 'knip/unused-type').length,
  };
  if (resolvedCacheDir && fingerprint) {
    writeJsonFileAtomic(
      path.join(
        resolvedCacheDir,
        'results',
        `${fingerprint.inputHash.slice(0, 32)}.json`
      ),
      { counts, grouped, inputHash: fingerprint.inputHash }
    );
    wtCache?.commitManifest();
  }
  return {
    cacheHit: false,
    counts,
    fileCount: fingerprint?.fileCount ?? 0,
    grouped,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = new Set(process.argv.slice(2));
  const { counts, grouped } = collectKnipFindings(REPO_ROOT, {
    noCache: args.has('--no-cache'),
  });
  if (args.has('--json')) {
    console.log(
      JSON.stringify({ counts, rules: Object.keys(grouped) }, null, 2)
    );
    process.exit(0);
  }
  const mode = args.has('--init')
    ? 'init'
    : args.has('--lower')
      ? 'lower'
      : 'check';
  const code = enforceBaseline({
    file: KNIP_BASELINE_FILE,
    found: grouped,
    lowerCommand: 'node tooling/scripts/check-knip.mjs --lower',
    mode,
    newFindingsHelp:
      'Delete each new unused file, export, type, or dependency (or wire its consumer); never grow knip-baseline.json.',
    root: REPO_ROOT,
    rules: KNIP_RULES,
  });
  process.exit(code);
}
