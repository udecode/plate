import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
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

import {
  isWwwTypecheckCacheDisabled,
  resolveWwwTypecheckCacheRoot,
} from './www-typecheck-cache.mjs';

const PASS_CACHE_VERSION = 'v1';
const MAX_PASS_ENTRIES = 64;

const PASS_GIT_PATHS = [
  '.agents/pstack/proof.mjs',
  'apps/www',
  'config/main-checkout.d.mts',
  'config/main-checkout.mjs',
  'config/workspace-source-entries.d.mts',
  'config/workspace-source-entries.mjs',
  'content/docs/meta.json',
  'package.json',
  'packages/platejs/package.json',
  'packages/platejs/src',
  'packages/playwright/package.json',
  'packages/playwright/src',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tooling/entrypoints/dag',
  'tooling/entrypoints/entrypoint-dag.mjs',
  'tooling/ime/macos-ime.mjs',
  'tooling/ime/native-chrome.mjs',
  'tooling/scripts/check-harness.ts',
  'tooling/scripts/docs-sources.mjs',
  'tooling/scripts/finding-baseline.mjs',
  'tooling/scripts/oracle-assertions.ts',
  'tooling/scripts/plate-public-exports.mjs',
  'tooling/scripts/plate-public-exports',
  'tooling/scripts/private-files.mjs',
  'tooling/scripts/private-files-git.mjs',
  'tooling/scripts/private-files-history.mjs',
  'tooling/scripts/private-files-pairs.mjs',
  'tooling/scripts/private-files-worktree.mjs',
  'tooling/scripts/serving-fingerprint.mjs',
  'tooling/scripts/shared-playwright-browser.d.mts',
  'tooling/scripts/shared-playwright-browser.mjs',
  'tooling/scripts/shared-playwright-browser',
  'tsconfig.json',
];

const IGNORED_PATH_RE =
  /(?:^|\/)(?:\.next|\.next-plite-browser[^/]*|\.registry-build|\.source[^/]*|\.tmp|__registry__|node_modules)\/|apps\/www\/public\/r\/|apps\/www\/src\/registry\/changelog\//u;

const GENERATED_FILES = [
  'public/r/registry.json',
  'registry.json',
  'registry-shadcn.json',
  'src/__registry__/index.tsx',
  'src/__registry__/registry-metadata.json',
  'src/__registry__/create-preview/index.js',
];

const GENERATED_DIRS = [
  '.next/types',
  '.source',
  'src/__registry__/create-preview/icons',
];

const hashDirRecursive = (absDir, relPrefix, hasher) => {
  if (!existsSync(absDir)) {
    hasher.update(`missing:${relPrefix}\0`);
    return;
  }
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const childAbs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      hashDirRecursive(childAbs, childRel, hasher);
    } else if (entry.isFile()) {
      hasher.update(`gen:${childRel}\0`);
      hasher.update(readFileSync(childAbs));
      hasher.update('\0');
    }
  }
};

const readBunBinFingerprint = (appRoot) => {
  const bunBin = path.join(appRoot, '../../node_modules/.bin/bun');
  const resolved = realpathSync(bunBin);
  const stat = statSync(resolved);
  const tsPkg = JSON.parse(
    readFileSync(
      path.join(appRoot, '../../node_modules/typescript/package.json'),
      'utf-8'
    )
  );
  return `${resolved}:${stat.size}:${stat.mtimeMs}:${tsPkg.version}`;
};

export function computeWwwTypecheckPassHash(
  appRoot,
  { env = process.env } = {}
) {
  if (isWwwTypecheckCacheDisabled(env)) return null;
  const repoRoot = path.resolve(appRoot, '../..');
  if (!existsSync(path.join(repoRoot, '.git'))) return null;

  const gitOpts = {
    cwd: repoRoot,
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

  const hasPrivate = existsSync(path.join(repoRoot, '.git-private'));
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

  let bunFp;
  try {
    bunFp = readBunBinFingerprint(appRoot);
  } catch {
    return null;
  }

  const hash = createHash('sha256');
  hash.update(`www-pass:${PASS_CACHE_VERSION}\0bun:${bunFp}\0`);
  for (const stdout of [
    tracked.stdout,
    ...(privateTracked ? [privateTracked.stdout] : []),
  ]) {
    for (const entry of stdout.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const rel = entry.slice(tab + 1);
      if (IGNORED_PATH_RE.test(rel)) continue;
      hash.update(`${entry}\0`);
    }
  }

  const dirtyPaths = [
    ...new Set([
      ...dirty.stdout.split('\0').filter(Boolean),
      ...others.stdout.split('\0').filter(Boolean),
      ...(privateDirty ? privateDirty.stdout.split('\0').filter(Boolean) : []),
    ]),
  ]
    .filter((rel) => !IGNORED_PATH_RE.test(rel))
    .sort((a, b) => a.localeCompare(b));

  for (const rel of dirtyPaths) {
    const full = path.join(repoRoot, rel);
    try {
      const stat = statSync(full);
      if (!stat.isFile()) {
        hash.update(`nonfile:${rel}\0`);
        continue;
      }
      hash.update(`dirty:${rel}:${stat.size}\0`);
      hash.update(readFileSync(full));
      hash.update('\0');
    } catch {
      hash.update(`deleted:${rel}\0`);
    }
  }

  for (const rel of GENERATED_FILES) {
    const full = path.join(appRoot, rel);
    if (!existsSync(full)) {
      hash.update(`missing:${rel}\0`);
      continue;
    }
    hash.update(`genfile:${rel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }

  for (const rel of GENERATED_DIRS) {
    hashDirRecursive(path.join(appRoot, rel), rel, hash);
  }

  return hash.digest('hex');
}

const prunePassEntries = (passDir, keepName) => {
  let names;
  try {
    names = readdirSync(passDir);
  } catch {
    return;
  }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith('.ok')) continue;
    const full = path.join(passDir, name);
    try {
      const stat = statSync(full);
      entries.push({ full, mtimeMs: stat.mtimeMs, name });
    } catch {
      // Ignore vanished temp files.
    }
  }
  if (entries.length <= MAX_PASS_ENTRIES) return;
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  for (const entry of entries.slice(MAX_PASS_ENTRIES)) {
    if (entry.name !== keepName) rmSync(entry.full, { force: true });
  }
};

export function hasWwwTypecheckPassCache(
  appRoot,
  hash,
  { env = process.env } = {}
) {
  if (!hash) return false;
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const marker = path.join(cacheRoot, 'pass', `${hash}.ok`);
  if (!existsSync(marker)) return false;
  try {
    const now = new Date();
    utimesSync(marker, now, now);
  } catch {
    // Best-effort LRU touch.
  }
  return true;
}

export function saveWwwTypecheckPassCache(
  appRoot,
  hash,
  { env = process.env } = {}
) {
  if (!hash) return false;
  const cacheRoot = resolveWwwTypecheckCacheRoot(appRoot, env);
  if (!cacheRoot) return false;
  const passDir = path.join(cacheRoot, 'pass');
  const fileName = `${hash}.ok`;
  const target = path.join(passDir, fileName);
  const tmp = path.join(passDir, `.${hash.slice(0, 12)}.${process.pid}.tmp`);
  try {
    mkdirSync(passDir, { recursive: true });
    writeFileSync(tmp, `${new Date().toISOString()}\n`);
    renameSync(tmp, target);
    prunePassEntries(passDir, fileName);
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}
