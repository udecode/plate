#!/usr/bin/env node
// Single-process type-aware linter runner backed by Bun 1.5 `bun lint --type-aware`,
// with fail-closed per-workspace-unit content-hashed caching across runs.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { commonDir } from './check-steps.mjs';

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const LINTABLE_FILE_RE = /\.[cm]?[jt]sx?$/u;
const CACHE_VERSION = 'v2';

const IGNORED_TOP_DIRS = new Set([
  'content',
  'docs',
  'execution',
  'node_modules',
  'patches',
  'private-apps',
  'public',
  'references',
  'skills',
  'src',
  'test-results',
  'tmp',
]);

const CONTAINER_DIRS = new Set(['apps', 'packages']);
const SUB_UNIT_CONTAINERS = new Set(['apps/www', 'packages/platejs']);

// Heaviest workspaces first (LPT) so concurrent runs finish with minimal tail.
const UNIT_WEIGHT = new Map([
  ['packages/platejs/src', 95],
  ['packages/platejs', 100],
  ['apps/www/src', 80],
  ['apps/www', 85],
  ['apps/plite', 25],
  ['api', 20],
  ['tooling', 18],
  ['apps/www/tests', 16],
  ['business', 14],
  ['packages/cli', 12],
  ['packages/test', 10],
  ['apps/www/scripts', 9],
  ['packages/platejs/test', 9],
  ['benchmarks', 8],
  ['plate-verify', 8],
]);

// Conservative workspace dependency graph for type-aware lint cache invalidation.
// Any unit not listed here bypasses the cache so unknown directories always run.
const UNIT_DEPENDENCIES = new Map([
  ['packages/platejs', []],
  [
    'packages/platejs/src',
    ['packages/platejs/tsconfig.json', 'packages/platejs/package.json'],
  ],
  [
    'packages/platejs/test',
    [
      'packages/platejs/src',
      'packages/test',
      'packages/platejs/tsconfig.json',
      'packages/platejs/package.json',
    ],
  ],
  [
    'packages/platejs/type-tests',
    [
      'packages/platejs/src',
      'packages/platejs/tsconfig.type-tests.json',
      'packages/platejs/package.json',
    ],
  ],
  [
    'packages/platejs/scripts',
    ['packages/platejs/src', 'packages/platejs/package.json'],
  ],
  ['packages/platejs/tsconfig.entrypoints', []],
  ['packages/test', ['packages/platejs']],
  ['packages/cli', ['packages/platejs']],
  ['api', ['packages/platejs', 'packages/platejs/dist', 'api/pnpm-lock.yaml']],
  ['business', ['packages/platejs', 'packages/test']],
  ['plate-verify', ['packages/platejs', 'packages/test']],
  ['benchmarks', ['packages/platejs', 'packages/test']],
  ['config', []],
  [
    'apps/www',
    [
      'packages/platejs',
      'packages/test',
      'apps/www/.next/types',
      'apps/www/.source',
    ],
  ],
  ['apps/www/docs', []],
  ['apps/www/types', []],
  [
    'apps/www/src',
    [
      'packages/platejs',
      'packages/test',
      'apps/www/.next/types',
      'apps/www/.source',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
    ],
  ],
  [
    'apps/www/tests',
    [
      'packages/platejs',
      'packages/test',
      'apps/www/src',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
      'apps/www/playwright.config.ts',
    ],
  ],
  [
    'apps/www/scripts',
    [
      'packages/platejs',
      'packages/test',
      'apps/www/src',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
    ],
  ],
  [
    'apps/plite',
    [
      'packages/platejs',
      'packages/test',
      'apps/www/tsconfig.json',
      'apps/www/src/types',
      'apps/plite/.next/types',
    ],
  ],
  [
    'tooling',
    ['packages/platejs', 'packages/test', 'apps/www/src', 'apps/www/scripts'],
  ],
]);

const HASH_SKIP_DIRS = new Set([
  '.git',
  '.next',
  '.next-plite-browser',
  '.next-plite-browser-prod',
  '.source',
  '.source-async',
  '.source-dev',
  '.tmp',
  '.turbo',
  '__registry__',
  'dist',
  'node_modules',
  'out',
  'public',
  'test-results',
  'tmp',
]);

const GLOBAL_CONFIG_FILES = [
  'oxlint.config.ts',
  'tsconfig.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
];

const GLOBAL_CONFIG_DIRS = [
  'tooling/oxlint',
  'tooling/config',
  'tooling/entrypoints',
  'config',
];

const weightOf = (unit) => {
  if (unit.length === 1 && UNIT_WEIGHT.has(unit[0])) {
    return UNIT_WEIGHT.get(unit[0]);
  }
  return 5;
};

const isDirectory = (relPath, root = REPO_ROOT) => {
  try {
    return statSync(path.join(root, relPath)).isDirectory();
  } catch {
    return false;
  }
};

const expandSubUnits = (containerRel, root, units) => {
  const containerAbs = path.join(root, containerRel);
  const directFiles = [];
  for (const child of readdirSync(containerAbs, { withFileTypes: true })) {
    if (child.name.startsWith('.')) continue;
    if (child.isFile()) {
      if (LINTABLE_FILE_RE.test(child.name)) {
        directFiles.push(`${containerRel}/${child.name}`);
      }
      continue;
    }
    if (!child.isDirectory() || HASH_SKIP_DIRS.has(child.name)) continue;
    units.push([`${containerRel}/${child.name}`]);
  }
  if (directFiles.length > 0) {
    units.push(directFiles.sort((a, b) => a.localeCompare(b)));
  }
};

export const expandWorkspaceUnits = (root = REPO_ROOT) => {
  const units = [];
  const rootFiles = [];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile()) {
      if (LINTABLE_FILE_RE.test(entry.name)) {
        rootFiles.push(entry.name);
      }
      continue;
    }
    if (!entry.isDirectory() || IGNORED_TOP_DIRS.has(entry.name)) continue;

    if (CONTAINER_DIRS.has(entry.name)) {
      const containerAbs = path.join(root, entry.name);
      for (const child of readdirSync(containerAbs, { withFileTypes: true })) {
        if (!child.isDirectory() || child.name.startsWith('.')) continue;
        const unitRel = `${entry.name}/${child.name}`;
        if (SUB_UNIT_CONTAINERS.has(unitRel)) {
          expandSubUnits(unitRel, root, units);
        } else {
          units.push([unitRel]);
        }
      }
      continue;
    }

    units.push([entry.name]);
  }

  if (rootFiles.length > 0) {
    units.push(rootFiles.sort((a, b) => a.localeCompare(b)));
  }

  return units.sort(
    (a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0])
  );
};

export const planLintUnits = (rawTargets, root = REPO_ROOT) => {
  const cleaned = [
    ...new Set(
      rawTargets
        .map((target) => target.replace(/^\.\//u, '').replace(/\/+$/u, ''))
        .filter(Boolean)
    ),
  ];

  if (cleaned.length === 0 || cleaned.includes('.')) {
    return expandWorkspaceUnits(root);
  }

  const dirUnits = [];
  const files = [];
  for (const target of cleaned) {
    if (!existsSync(path.join(root, target))) continue;
    if (isDirectory(target, root)) {
      if (CONTAINER_DIRS.has(target)) {
        for (const child of readdirSync(path.join(root, target), {
          withFileTypes: true,
        })) {
          if (!child.isDirectory() || child.name.startsWith('.')) continue;
          const unitRel = `${target}/${child.name}`;
          if (SUB_UNIT_CONTAINERS.has(unitRel)) {
            expandSubUnits(unitRel, root, dirUnits);
          } else {
            dirUnits.push([unitRel]);
          }
        }
      } else if (SUB_UNIT_CONTAINERS.has(target)) {
        expandSubUnits(target, root, dirUnits);
      } else {
        dirUnits.push([target]);
      }
    } else {
      files.push(target);
    }
  }

  const units = [...dirUnits];
  if (files.length > 0) {
    units.push(files.sort((a, b) => a.localeCompare(b)));
  }

  return units.sort(
    (a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0])
  );
};

const parseArgs = (argv) => {
  let jobs = null;
  let noCache = false;
  let threads = null;
  const targets = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-cache') {
      noCache = true;
      continue;
    }
    if (arg === '--jobs' || arg.startsWith('--jobs=')) {
      let value;
      if (arg === '--jobs') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--jobs='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --jobs value: ${value}`);
      }
      jobs = parsed;
      continue;
    }
    if (arg === '--threads' || arg.startsWith('--threads=')) {
      let value;
      if (arg === '--threads') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--threads='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --threads value: ${value}`);
      }
      threads = parsed;
      continue;
    }
    if (arg === '--') {
      targets.push(...argv.slice(i + 1));
      break;
    }
    targets.push(arg);
  }

  return { jobs, noCache, targets, threads };
};

const bunBin = (root = REPO_ROOT) => {
  const local = path.join(root, 'node_modules', '.bin', 'bun');
  if (existsSync(local)) return local;
  const repoLocal = path.join(REPO_ROOT, 'node_modules', '.bin', 'bun');
  return existsSync(repoLocal) ? repoLocal : 'bun';
};

let cachedBunVersion = null;
const resolveBunVersion = (root) => {
  if (cachedBunVersion !== null) return cachedBunVersion;
  const res = spawnSync(bunBin(root), ['--version'], { encoding: 'utf-8' });
  cachedBunVersion = res.status === 0 ? res.stdout.trim() : 'unknown';
  return cachedBunVersion;
};

const HASHABLE_FILE_RE = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml)$/u;

const hashPathRecursive = (
  absPath,
  relPrefix,
  hasher,
  { allowSpecialDir = false } = {}
) => {
  let stat;
  try {
    stat = statSync(absPath);
  } catch {
    hasher.update(`missing:${relPrefix}\0`);
    return;
  }
  if (stat.isFile()) {
    hasher.update(`file:${relPrefix}:${stat.size}\0`);
    hasher.update(readFileSync(absPath));
    hasher.update('\0');
    return;
  }
  if (!stat.isDirectory()) return;

  const entries = readdirSync(absPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (
        !allowSpecialDir &&
        (HASH_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.next'))
      ) {
        continue;
      }
      hashPathRecursive(
        path.join(absPath, entry.name),
        relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
        hasher,
        { allowSpecialDir }
      );
      continue;
    }
    if (!entry.isFile() || !HASHABLE_FILE_RE.test(entry.name)) continue;
    const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const childAbs = path.join(absPath, entry.name);
    hasher.update(`file:${childRel}\0`);
    hasher.update(readFileSync(childAbs));
    hasher.update('\0');
  }
};

const hasSkippedDirSegment = (relPath) => {
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (HASH_SKIP_DIRS.has(seg) || seg.startsWith('.next')) return true;
  }
  return false;
};

const parseGitLsFiles = (stdout, map) => {
  for (const entry of stdout.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const filePath = entry.slice(tab + 1);
    const metaParts = entry.slice(0, tab).split(' ');
    const blobSha = metaParts[1];
    if (
      blobSha &&
      HASHABLE_FILE_RE.test(filePath) &&
      !hasSkippedDirSegment(filePath)
    ) {
      map.set(filePath, blobSha);
    }
  }
};

const parseGitStatus = (stdout, dirtySet) => {
  const parts = stdout.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (HASHABLE_FILE_RE.test(filePath) && !hasSkippedDirSegment(filePath)) {
      dirtySet.add(filePath);
    }
    if (xy[0] === 'R' || xy[0] === 'C') {
      i += 1;
      const oldPath = parts[i];
      if (
        oldPath &&
        HASHABLE_FILE_RE.test(oldPath) &&
        !hasSkippedDirSegment(oldPath)
      ) {
        dirtySet.add(oldPath);
      }
    }
  }
};

const buildGitTreeSnapshot = async (root) => {
  if (!existsSync(path.join(root, '.git'))) return null;
  const gitOpts = { cwd: root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 };
  const hasPrivate = existsSync(path.join(root, '.git-private'));
  const tasks = [
    execFileAsync('git', ['ls-files', '-s', '-z'], gitOpts),
    execFileAsync('git', ['status', '--porcelain=v1', '-z', '-uall'], gitOpts),
  ];
  if (hasPrivate) {
    tasks.push(
      execFileAsync(
        'git',
        ['--git-dir=.git-private', '--work-tree=.', 'ls-files', '-s', '-z'],
        gitOpts
      ),
      execFileAsync(
        'git',
        [
          '--git-dir=.git-private',
          '--work-tree=.',
          'status',
          '--porcelain=v1',
          '-z',
          '-uall',
        ],
        gitOpts
      )
    );
  }
  try {
    const results = await Promise.all(tasks);
    const blobs = new Map();
    const dirty = new Set();
    parseGitLsFiles(results[0].stdout, blobs);
    parseGitStatus(results[1].stdout, dirty);
    if (hasPrivate) {
      parseGitLsFiles(results[2].stdout, blobs);
      parseGitStatus(results[3].stdout, dirty);
    }
    for (const filePath of dirty) {
      blobs.set(filePath, null);
    }
    const entries = [...blobs.entries()].sort(([a], [b]) => a.localeCompare(b));
    return { entries };
  } catch {
    return null;
  }
};

const hashFromGitSnapshot = (root, relPath, snapshot, hasher) => {
  const { entries } = snapshot;
  const prefix = `${relPath}/`;
  let matched = 0;
  for (const [filePath, blobSha] of entries) {
    if (filePath !== relPath && !filePath.startsWith(prefix)) continue;
    matched += 1;
    if (blobSha !== null) {
      hasher.update(`git:${filePath}:${blobSha}\0`);
      continue;
    }
    const absPath = path.join(root, filePath);
    try {
      const stat = statSync(absPath);
      if (stat.isFile()) {
        hasher.update(`dirty:${filePath}:${stat.size}\0`);
        hasher.update(readFileSync(absPath));
        hasher.update('\0');
      }
    } catch {
      hasher.update(`deleted:${filePath}\0`);
    }
  }
  if (matched === 0) {
    const absPath = path.join(root, relPath);
    if (!existsSync(absPath)) {
      hasher.update(`missing:${relPath}\0`);
    } else {
      hashPathRecursive(absPath, relPath, hasher);
    }
  }
};

const computeTreeHash = (root, relPath, cache, gitSnapshot = null) => {
  if (cache.has(relPath)) return cache.get(relPath);
  const absPath = path.join(root, relPath);
  const hasher = createHash('sha256');
  const allowSpecialDir =
    relPath.endsWith('/dist') ||
    relPath.includes('/.next/') ||
    relPath.endsWith('/.source');
  if (gitSnapshot && !allowSpecialDir) {
    hashFromGitSnapshot(root, relPath, gitSnapshot, hasher);
  } else {
    hashPathRecursive(absPath, relPath, hasher, { allowSpecialDir });
  }
  const digest = hasher.digest('hex');
  cache.set(relPath, digest);
  return digest;
};

const computeGlobalConfigHash = (root, treeCache, gitSnapshot = null) => {
  const hasher = createHash('sha256');
  hasher.update(`v:${CACHE_VERSION}\0`);
  hasher.update(`bun:${resolveBunVersion(root)}\0`);
  hasher.update(`platform:${process.platform}-${process.arch}\0`);
  hasher.update(`date:${new Date().toISOString().slice(0, 10)}\0`);
  for (const file of GLOBAL_CONFIG_FILES) {
    hasher.update(
      `${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
    );
  }
  for (const dir of GLOBAL_CONFIG_DIRS) {
    hasher.update(
      `${dir}=${computeTreeHash(root, dir, treeCache, gitSnapshot)}\0`
    );
  }
  return hasher.digest('hex');
};

export const resolveUnitCacheDir = (root = REPO_ROOT, env = process.env) => {
  const explicit = env.PLATE_LINT_CACHE_DIR?.trim();
  if (explicit) return explicit;
  const common = commonDir(root);
  if (!common) return null;
  return path.join(common, 'plate-lint-type-aware-cache', CACHE_VERSION);
};

export const isLintCacheDisabled = ({
  env = process.env,
  noCache = false,
} = {}) =>
  noCache ||
  env.PLATE_LINT_NO_CACHE === '1' ||
  env.PLATE_LINT_NO_CACHE === 'true' ||
  env.TURBO_FORCE === 'true' ||
  env.TURBO_FORCE === '1' ||
  env.FAST_CHECK_SEED === 'random';

const ROOT_FILES_DEPS = ['packages/platejs', 'apps/www/src', 'tooling'];

const CONTAINER_ROOT_FILES_DEPS = new Map([
  ['apps/www', ['packages/platejs', 'packages/test', 'apps/www/src']],
  ['packages/platejs', ['packages/platejs/src']],
]);

export const computeUnitCacheKey = (
  unit,
  { gitSnapshot = null, globalHash, root, treeCache }
) => {
  if (unit.length === 1 && UNIT_DEPENDENCIES.has(unit[0])) {
    const unitName = unit[0];
    const hasher = createHash('sha256');
    hasher.update(`unit:${unitName}\0global:${globalHash}\0`);
    hasher.update(
      `self=${computeTreeHash(root, unitName, treeCache, gitSnapshot)}\0`
    );
    for (const dep of UNIT_DEPENDENCIES.get(unitName)) {
      hasher.update(
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot)}\0`
      );
    }
    return `${unitName.replaceAll('/', '__')}-${hasher.digest('hex').slice(0, 32)}`;
  }
  if (
    unit.length > 0 &&
    unit.every((entry) => !entry.includes('/') && LINTABLE_FILE_RE.test(entry))
  ) {
    const hasher = createHash('sha256');
    hasher.update(`unit:__root__\0global:${globalHash}\0`);
    for (const file of unit) {
      hasher.update(
        `file:${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
      );
    }
    for (const dep of ROOT_FILES_DEPS) {
      hasher.update(
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot)}\0`
      );
    }
    return `__root__-${hasher.digest('hex').slice(0, 32)}`;
  }
  if (unit.length > 0) {
    for (const [container, deps] of CONTAINER_ROOT_FILES_DEPS) {
      const prefix = `${container}/`;
      if (
        unit.every(
          (entry) =>
            entry.startsWith(prefix) &&
            !entry.slice(prefix.length).includes('/') &&
            LINTABLE_FILE_RE.test(entry)
        )
      ) {
        const hasher = createHash('sha256');
        hasher.update(`unit:${container}__files\0global:${globalHash}\0`);
        for (const file of unit) {
          hasher.update(
            `file:${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
          );
        }
        for (const dep of deps) {
          hasher.update(
            `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot)}\0`
          );
        }
        return `${container.replaceAll('/', '__')}__files-${hasher.digest('hex').slice(0, 32)}`;
      }
    }
  }
  return null;
};

const writeCacheMarker = (cacheDir, key) => {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = path.join(cacheDir, `${key}.ok`);
    const tmp = path.join(cacheDir, `.${key}.${process.pid}.tmp`);
    writeFileSync(tmp, `${new Date().toISOString()}\n`);
    renameSync(tmp, target);
  } catch {
    // Cache writes are best-effort; never fail a passing lint run on cache I/O.
  }
};

const runBunLint = (targets, { root, threads }) =>
  new Promise((resolve, reject) => {
    const args = [
      'lint',
      '--no-script',
      '--disable-nested-config',
      '--type-aware',
      `--threads=${threads}`,
      '--report-unused-disable-directives-severity=error',
      '--no-error-on-unmatched-pattern',
      '--',
      ...targets,
    ];
    const child = spawn(bunBin(root), args, {
      cwd: root,
      env: process.env,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve(code ?? (signal ? 128 : 1));
    });
  });

export const MAX_DEFAULT_LINT_THREADS = 16;
export const FULL_BUDGET_CHECK_CORES = 8;

export const resolveLintThreads = ({
  checkCores = process.env.CHECK_CORES,
  cliThreads = null,
  cpuCount = availableParallelism(),
} = {}) => {
  if (cliThreads !== null && cliThreads !== undefined) {
    return cliThreads;
  }
  const parsedCheckCores = Number(checkCores);
  if (Number.isInteger(parsedCheckCores) && parsedCheckCores > 0) {
    const target =
      parsedCheckCores >= FULL_BUDGET_CHECK_CORES
        ? Math.max(parsedCheckCores, MAX_DEFAULT_LINT_THREADS)
        : parsedCheckCores;
    return Math.min(target, cpuCount);
  }
  return Math.min(MAX_DEFAULT_LINT_THREADS, cpuCount);
};

export const main = async (argv = process.argv.slice(2), root = REPO_ROOT) => {
  const { noCache, targets, threads: cliThreads } = parseArgs(argv);
  const units = planLintUnits(targets, root);
  if (units.length === 0) return 0;

  const threads = resolveLintThreads({ cliThreads });
  const hasKnownUnit = units.some(
    (unit) => unit.length === 1 && UNIT_DEPENDENCIES.has(unit[0])
  );
  const cacheDir =
    !hasKnownUnit || isLintCacheDisabled({ noCache })
      ? null
      : resolveUnitCacheDir(root);
  const hasCacheableUnit = Boolean(cacheDir) && hasKnownUnit;

  if (!hasCacheableUnit) {
    const flatTargets = units.flat();
    const exitCode = await runBunLint(flatTargets, { root, threads });
    if (exitCode !== 0) {
      process.stderr.write(
        `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
      );
    }
    return exitCode;
  }

  const treeCache = new Map();
  const gitSnapshot = await buildGitTreeSnapshot(root);
  const globalHash = computeGlobalConfigHash(root, treeCache, gitSnapshot);
  const dirtyTargets = [];
  const pendingCacheKeys = [];
  let cachedUnits = 0;

  for (const unit of units) {
    const key = computeUnitCacheKey(unit, {
      gitSnapshot,
      globalHash,
      root,
      treeCache,
    });
    if (key && existsSync(path.join(cacheDir, `${key}.ok`))) {
      cachedUnits += 1;
      continue;
    }
    dirtyTargets.push(...unit);
    if (key) pendingCacheKeys.push(key);
  }

  if (dirtyTargets.length === 0) {
    process.stdout.write(
      `✓ No problems (${cachedUnits} workspace units verified from cache)\n`
    );
    return 0;
  }

  const exitCode = await runBunLint(dirtyTargets, { root, threads });
  if (exitCode !== 0) {
    process.stderr.write(
      `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
    );
    return exitCode;
  }

  for (const key of pendingCacheKeys) {
    writeCacheMarker(cacheDir, key);
  }
  return 0;
};

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = await main();
}
