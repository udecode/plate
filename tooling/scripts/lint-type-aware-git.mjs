import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  HASH_SKIP_DIRS,
  REPO_ROOT,
  TEST_FILE_RE,
} from './lint-type-aware-units.mjs';

const execFileAsync = promisify(execFile);

export const HASHABLE_FILE_RE = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml)$/u;
export const DIST_TYPES_ONLY_FILE_RE =
  /(?:^|\/)(?:package\.json|[^/]+\.d\.[cm]?ts)$/u;
export const CANONICAL_PACKAGE_JSON_RE =
  /^(?:package\.json|(?:apps|packages)\/[^/]+\/(?:dist\/)?package\.json)$/u;

const IGNORED_SNAPSHOT_PREFIXES = ['apps/www/src/registry/changelog/'];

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

const PUBLIC_OTHERS_PATHSPECS = [
  '--',
  '.',
  ':!apps/www/src/registry/changelog',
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

const hasSkippedDirSegment = (relPath) => {
  if (IGNORED_SNAPSHOT_PREFIXES.some((prefix) => relPath.startsWith(prefix))) {
    return true;
  }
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
      digest = createHash('sha1')
        .update(`blob ${buf.length}\0`)
        .update(buf)
        .digest('hex');
    }
  } catch {
    digest = null;
  }
  snapshot.dirtyDigests.set(filePath, digest);
  return digest;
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

export const hashFromGitSnapshot = (
  root,
  relPath,
  snapshot,
  hasher,
  { hashFallback, prodOnly = false } = {}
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
      hasher.update(`git:${filePath}:${digest}\0`);
    } else {
      hasher.update(`deleted:${filePath}\0`);
    }
  }
  if (matched === 0) {
    const absPath = path.join(root, relPath);
    if (!existsSync(absPath)) {
      hasher.update(`missing:${relPath}\0`);
    } else {
      hashFallback(absPath, relPath, hasher, { prodOnly });
    }
  }
};
