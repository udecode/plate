import { execFile, spawnSync } from 'node:child_process';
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
import path from 'node:path';
import { promisify } from 'node:util';

import { commonDir } from './check-steps.mjs';
import {
  CACHE_VERSION,
  CONTAINER_ROOT_FILES_DEPS,
  GLOBAL_CONFIG_DIRS,
  GLOBAL_CONFIG_FILES,
  HASH_SKIP_DIRS,
  LINTABLE_FILE_RE,
  REPO_ROOT,
  ROOT_FILES_DEPS,
  TEST_FILE_RE,
  UNIT_DEPENDENCIES,
} from './lint-type-aware-units.mjs';

const execFileAsync = promisify(execFile);
const HASHABLE_FILE_RE = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml)$/u;
const DIST_TYPES_ONLY_FILE_RE = /(?:^|\/)(?:package\.json|[^/]+\.d\.[cm]?ts)$/u;
const IGNORED_SNAPSHOT_TOP_DIRS = new Set([
  '.agents',
  '.changeset',
  '.claude',
  '.codex',
  'content',
  'docs',
  'patches',
  'private-apps',
  'references',
  'skills',
]);

const NON_LINT_PACKAGE_JSON_KEYS = new Set([
  'author',
  'bugs',
  'description',
  'funding',
  'homepage',
  'keywords',
  'license',
  'publishConfig',
  'repository',
  'scripts',
  'version',
]);

const PACKAGE_DEP_FIELDS = new Set([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]);

const WORKSPACE_PACKAGE_RE = /^(?:platejs|@platejs\/)/u;
const CANONICAL_PACKAGE_JSON_RE =
  /^(?:package\.json|packages\/[^/]+\/package\.json)$/u;

const sortJsonValue = (value) => {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort((a, b) => a.localeCompare(b))) {
    out[key] = sortJsonValue(value[key]);
  }
  return out;
};

export const canonicalizePackageJson = (raw, relPath) => {
  if (!CANONICAL_PACKAGE_JSON_RE.test(relPath) || typeof raw !== 'string') {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const isWorkspacePackage = relPath !== 'package.json';
  const filtered = {};
  for (const key of Object.keys(parsed).sort((a, b) => a.localeCompare(b))) {
    if (NON_LINT_PACKAGE_JSON_KEYS.has(key)) continue;
    const val = parsed[key];
    if (
      isWorkspacePackage &&
      PACKAGE_DEP_FIELDS.has(key) &&
      val &&
      typeof val === 'object' &&
      !Array.isArray(val)
    ) {
      const deps = {};
      for (const dep of Object.keys(val).sort((a, b) => a.localeCompare(b))) {
        deps[dep] = WORKSPACE_PACKAGE_RE.test(dep) ? '*' : val[dep];
      }
      filtered[key] = deps;
      continue;
    }
    filtered[key] = sortJsonValue(val);
  }
  return JSON.stringify(filtered);
};

export const bunBin = (root = REPO_ROOT) => {
  const local = path.join(root, 'node_modules', '.bin', 'bun');
  if (existsSync(local)) return local;
  const repoLocal = path.join(REPO_ROOT, 'node_modules', '.bin', 'bun');
  return existsSync(repoLocal) ? repoLocal : 'bun';
};

let cachedBunVersion = null;
export const resolveBunVersion = (root = REPO_ROOT) => {
  if (cachedBunVersion !== null) return cachedBunVersion;
  const res = spawnSync(bunBin(root), ['--version'], { encoding: 'utf-8' });
  cachedBunVersion = res.status === 0 ? res.stdout.trim() : 'unknown';
  return cachedBunVersion;
};

const hashPathRecursive = (
  absPath,
  relPrefix,
  hasher,
  { allowSpecialDir = false, prodOnly = false, typesOnly = false } = {}
) => {
  let stat;
  try {
    stat = statSync(absPath);
  } catch {
    hasher.update(`missing:${relPrefix}\0`);
    return;
  }
  if (stat.isFile()) {
    if (prodOnly && TEST_FILE_RE.test(relPrefix)) return;
    if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(relPrefix)) return;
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
      if (prodOnly && entry.name === '__tests__') continue;
      hashPathRecursive(
        path.join(absPath, entry.name),
        relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
        hasher,
        { allowSpecialDir, prodOnly, typesOnly }
      );
      continue;
    }
    if (!entry.isFile() || !HASHABLE_FILE_RE.test(entry.name)) continue;
    const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (prodOnly && TEST_FILE_RE.test(childRel)) continue;
    if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(childRel)) continue;
    const childAbs = path.join(absPath, entry.name);
    hasher.update(`file:${childRel}\0`);
    hasher.update(readFileSync(childAbs));
    hasher.update('\0');
  }
};

const hasSkippedDirSegment = (relPath) => {
  const parts = relPath.split('/');
  if (parts.length > 1 && IGNORED_SNAPSHOT_TOP_DIRS.has(parts[0])) return true;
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
    const stage = metaParts[2];
    if (
      blobSha &&
      HASHABLE_FILE_RE.test(filePath) &&
      !hasSkippedDirSegment(filePath)
    ) {
      map.set(filePath, stage === '0' ? blobSha : null);
    }
  }
};

const parseNulPaths = (stdout, dirtySet, { ignoreIn = null } = {}) => {
  for (const filePath of stdout.split('\0')) {
    if (!filePath) continue;
    if (ignoreIn !== null && ignoreIn.has(filePath)) continue;
    if (HASHABLE_FILE_RE.test(filePath) && !hasSkippedDirSegment(filePath)) {
      dirtySet.add(filePath);
    }
  }
};

const PUBLIC_OTHERS_PATHSPECS = [
  '--',
  '.',
  ':!private-apps',
  ':!.agents',
  ':!.changeset',
  ':!.claude',
  ':!.codex',
  ':!content',
  ':!docs',
  ':!patches',
  ':!references',
  ':!skills',
];

export const buildGitTreeSnapshot = async (root) => {
  if (!existsSync(path.join(root, '.git'))) return null;
  const gitOpts = { cwd: root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 };
  const hasPrivate = existsSync(path.join(root, '.git-private'));
  const privatePathspecs = ['--', '.', ':!private-apps', ':!.agents', ':!docs'];
  const tasks = [
    execFileAsync('git', ['ls-files', '-s', '-z'], gitOpts),
    execFileAsync('git', ['diff-files', '--name-only', '-z'], gitOpts),
    execFileAsync(
      'git',
      [
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        ...PUBLIC_OTHERS_PATHSPECS,
      ],
      gitOpts
    ),
  ];
  if (hasPrivate) {
    tasks.push(
      execFileAsync(
        'git',
        [
          '--git-dir=.git-private',
          '--work-tree=.',
          'ls-files',
          '-s',
          '-z',
          ...privatePathspecs,
        ],
        gitOpts
      ),
      execFileAsync(
        'git',
        [
          '--git-dir=.git-private',
          '--work-tree=.',
          'diff-files',
          '--name-only',
          '-z',
          ...privatePathspecs,
        ],
        gitOpts
      )
    );
  }
  if (cachedBunVersion === null) {
    tasks.push(
      execFileAsync(bunBin(root), ['--version'], {
        cwd: root,
        encoding: 'utf-8',
      }).catch(() => ({ stdout: 'unknown' }))
    );
  }
  try {
    const results = await Promise.all(tasks);
    if (cachedBunVersion === null) {
      const bunRes = results.at(-1);
      cachedBunVersion = bunRes?.stdout?.trim() || 'unknown';
    }
    const publicBlobs = new Map();
    const privateBlobs = new Map();
    const blobs = new Map();
    const dirty = new Set();
    parseGitLsFiles(results[0].stdout, publicBlobs);
    for (const [filePath, sha] of publicBlobs) blobs.set(filePath, sha);
    if (hasPrivate) {
      parseGitLsFiles(results[3].stdout, privateBlobs);
      for (const [filePath, sha] of privateBlobs) blobs.set(filePath, sha);
    }
    parseNulPaths(results[1].stdout, dirty);
    // Public `ls-files --others` lists clean private-tracked files; skip those
    // so they retain their `.git-private` index blob SHAs.
    parseNulPaths(results[2].stdout, dirty, {
      ignoreIn: hasPrivate ? privateBlobs : null,
    });
    if (hasPrivate) {
      parseNulPaths(results[4].stdout, dirty);
    }
    for (const filePath of dirty) {
      blobs.set(filePath, null);
    }
    const entries = [...blobs.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return { dirtyDigests: new Map(), entries };
  } catch {
    return null;
  }
};

const lowerBound = (entries, target) => {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid][0] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

export const digestDirtyFile = (root, filePath, snapshot) => {
  if (snapshot.dirtyDigests.has(filePath)) {
    return snapshot.dirtyDigests.get(filePath);
  }
  const absPath = path.join(root, filePath);
  let digest = null;
  try {
    const stat = statSync(absPath);
    if (stat.isFile()) {
      const buf = readFileSync(absPath);
      digest = `d:${stat.size}:${createHash('sha256').update(buf).digest('hex')}`;
    }
  } catch {
    digest = null;
  }
  snapshot.dirtyDigests.set(filePath, digest);
  return digest;
};

const hashFromGitSnapshot = (
  root,
  relPath,
  snapshot,
  hasher,
  { prodOnly = false } = {}
) => {
  const { entries } = snapshot;
  const prefix = `${relPath}/`;
  let matched = 0;
  const start = lowerBound(entries, relPath);
  for (let i = start; i < entries.length; i += 1) {
    const [filePath, blobSha] = entries[i];
    if (filePath !== relPath && !filePath.startsWith(prefix)) {
      if (filePath > prefix) break;
      continue;
    }
    matched += 1;
    if (prodOnly && TEST_FILE_RE.test(filePath)) continue;
    if (blobSha !== null) {
      hasher.update(`git:${filePath}:${blobSha}\0`);
      continue;
    }
    const digest = digestDirtyFile(root, filePath, snapshot);
    if (digest) {
      hasher.update(`dirty:${filePath}:${digest}\0`);
    } else {
      hasher.update(`deleted:${filePath}\0`);
    }
  }
  if (matched === 0) {
    const absPath = path.join(root, relPath);
    if (!existsSync(absPath)) {
      hasher.update(`missing:${relPath}\0`);
    } else {
      hashPathRecursive(absPath, relPath, hasher, { prodOnly });
    }
  }
};

export const computeStatSignature = (
  root,
  relPath,
  { typesOnly = false } = {}
) => {
  const hasher = createHash('sha256');
  const walk = (absPath, relPrefix) => {
    let stat;
    try {
      stat = statSync(absPath);
    } catch {
      hasher.update(`missing:${relPrefix}\0`);
      return;
    }
    if (stat.isFile()) {
      if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(relPrefix)) return;
      hasher.update(`stat:${relPrefix}:${stat.size}:${stat.mtimeMs}\0`);
      return;
    }
    if (!stat.isDirectory()) return;
    const entries = readdirSync(absPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.isDirectory()) {
        walk(
          path.join(absPath, entry.name),
          relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        );
        continue;
      }
      if (!entry.isFile() || !HASHABLE_FILE_RE.test(entry.name)) continue;
      const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(childRel)) continue;
      let childStat;
      try {
        childStat = statSync(path.join(absPath, entry.name));
      } catch {
        continue;
      }
      hasher.update(
        `stat:${childRel}:${childStat.size}:${childStat.mtimeMs}\0`
      );
    }
  };
  walk(path.join(root, relPath), relPath);
  return hasher.digest('hex');
};

export const computeTreeHash = (
  root,
  relPath,
  cache,
  gitSnapshot = null,
  { prodOnly = false } = {}
) => {
  const typesOnly = relPath.endsWith('/dist');
  const cacheKey = `${prodOnly ? 'prod:' : ''}${typesOnly ? 'dts:' : ''}${relPath}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const absPath = path.join(root, relPath);
  const hasher = createHash('sha256');
  if (CANONICAL_PACKAGE_JSON_RE.test(relPath) && existsSync(absPath)) {
    try {
      const canonical = canonicalizePackageJson(
        readFileSync(absPath, 'utf-8'),
        relPath
      );
      if (canonical !== null) {
        hasher.update(`pkg:${relPath}:${canonical}\0`);
        const digest = hasher.digest('hex');
        cache.set(cacheKey, digest);
        return digest;
      }
    } catch {
      // Fall through to standard raw hashing.
    }
  }
  const allowSpecialDir =
    typesOnly || relPath.includes('/.next/') || relPath.endsWith('/.source');
  if (gitSnapshot && !allowSpecialDir) {
    hashFromGitSnapshot(root, relPath, gitSnapshot, hasher, { prodOnly });
  } else {
    hashPathRecursive(absPath, relPath, hasher, {
      allowSpecialDir,
      prodOnly,
      typesOnly,
    });
  }
  const digest = hasher.digest('hex');
  cache.set(cacheKey, digest);
  return digest;
};

export const computeGlobalConfigHash = (
  root,
  treeCache,
  gitSnapshot = null
) => {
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
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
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
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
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
            `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
          );
        }
        return `${container.replaceAll('/', '__')}__files-${hasher.digest('hex').slice(0, 32)}`;
      }
    }
  }
  return null;
};

export const writeCacheMarker = (cacheDir, key) => {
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
