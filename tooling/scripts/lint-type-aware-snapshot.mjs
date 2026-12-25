import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  computeStatSignature,
  computeTreeHash,
  digestDirtyFile,
} from './lint-type-aware-cache.mjs';
import {
  GENERATED_HASH_RE,
  hasValidGeneratedDirHashes,
  IMPORT_LIKE_RE,
} from './lint-type-aware-generated.mjs';
import {
  GENERATED_SNAPSHOT_DIRS,
  LINTABLE_FILE_RE,
} from './lint-type-aware-units.mjs';

const EXT_STRIP_RE = /\.(?:[cm]?[jt]sx?|json)$/u;
const INDEX_FILE_RE = /\/index\.[cm]?[jt]sx?$/u;
const WORKSPACE_BARE_SPEC_RE = /^(?:platejs(?:\/|$)|@platejs\/|#|~\/)/u;

const computeGeneratedStatSig = (root) => {
  const hasher = createHash('sha256');
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    hasher.update(
      `${dir}=${computeStatSignature(root, dir, {
        typesOnly: dir.endsWith('/dist'),
      })}\0`
    );
  }
  return hasher.digest('hex');
};

const statHashPathFor = (cacheDir, globalHash, generatedStatSig) =>
  path.join(
    cacheDir,
    `stat-${globalHash.slice(0, 16)}-${generatedStatSig.slice(0, 16)}.hash`
  );

const writeStatHash = (
  cacheDir,
  globalHash,
  generatedStatSig,
  generatedHash,
  generatedDirHashes
) => {
  if (!cacheDir) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = statHashPathFor(cacheDir, globalHash, generatedStatSig);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      `${JSON.stringify({ generatedDirHashes, generatedHash })}\n`
    );
    renameSync(tmp, target);
  } catch {
    // Best-effort stat-index persistence.
  }
};

export const resolveGeneratedState = (
  root,
  treeCache,
  gitSnapshot,
  { cacheDir = null, globalHash = null, previousSnapshot = null } = {}
) => {
  const generatedStatSig = computeGeneratedStatSig(root);
  if (
    previousSnapshot &&
    typeof previousSnapshot.generatedStatSig === 'string' &&
    previousSnapshot.generatedStatSig === generatedStatSig &&
    typeof previousSnapshot.generatedHash === 'string' &&
    hasValidGeneratedDirHashes(previousSnapshot.generatedDirHashes)
  ) {
    return {
      generatedDirHashes: previousSnapshot.generatedDirHashes,
      generatedHash: previousSnapshot.generatedHash,
      generatedStatSig,
    };
  }
  if (cacheDir && globalHash) {
    const statFile = statHashPathFor(cacheDir, globalHash, generatedStatSig);
    if (existsSync(statFile)) {
      try {
        const parsed = JSON.parse(readFileSync(statFile, 'utf-8'));
        if (
          typeof parsed?.generatedHash === 'string' &&
          GENERATED_HASH_RE.test(parsed.generatedHash) &&
          hasValidGeneratedDirHashes(parsed.generatedDirHashes)
        ) {
          return {
            generatedDirHashes: parsed.generatedDirHashes,
            generatedHash: parsed.generatedHash,
            generatedStatSig,
          };
        }
      } catch {
        // Recompute hash below.
      }
    }
  }
  const generatedDirHashes = {};
  const genHasher = createHash('sha256');
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    const dirHash = computeTreeHash(root, dir, treeCache, gitSnapshot);
    generatedDirHashes[dir] = dirHash;
    genHasher.update(`${dir}=${dirHash}\0`);
  }
  const generatedHash = genHasher.digest('hex');
  writeStatHash(
    cacheDir,
    globalHash,
    generatedStatSig,
    generatedHash,
    generatedDirHashes
  );
  return { generatedDirHashes, generatedHash, generatedStatSig };
};

export const buildFileFingerprintState = (
  root,
  gitSnapshot,
  treeCache,
  previousSnapshot = null,
  options = {}
) => {
  const files = {};
  for (const [filePath, blobSha] of gitSnapshot.entries) {
    if (blobSha !== null) {
      files[filePath] = blobSha;
    } else {
      const digest = digestDirtyFile(root, filePath, gitSnapshot);
      if (digest) files[filePath] = digest;
    }
  }
  const generated =
    options.generatedState ??
    resolveGeneratedState(root, treeCache, gitSnapshot, {
      cacheDir: options.cacheDir ?? null,
      globalHash: options.globalHash ?? null,
      previousSnapshot,
    });
  return { files, ...generated };
};

const snapshotPathFor = (cacheDir, globalHash, generatedHash = null) =>
  generatedHash
    ? path.join(
        cacheDir,
        `snapshot-${globalHash.slice(0, 16)}-${generatedHash.slice(0, 16)}.json`
      )
    : path.join(cacheDir, `snapshot-${globalHash.slice(0, 24)}.json`);

const parseSnapshotFile = (
  file,
  globalHash,
  expectedGeneratedHash = null,
  { allowDirDiffFallback = false } = {}
) => {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.globalHash === globalHash &&
      typeof parsed.generatedHash === 'string' &&
      parsed.files &&
      typeof parsed.files === 'object' &&
      (expectedGeneratedHash === null ||
        parsed.generatedHash === expectedGeneratedHash ||
        (allowDirDiffFallback &&
          hasValidGeneratedDirHashes(parsed.generatedDirHashes)))
    ) {
      return parsed;
    }
  } catch {
    // Corrupt snapshot fails closed to unit-level caching.
  }
  return null;
};

export const readCleanSnapshot = (
  cacheDir,
  globalHash,
  generatedHash = null
) => {
  if (generatedHash) {
    const keyed = parseSnapshotFile(
      snapshotPathFor(cacheDir, globalHash, generatedHash),
      globalHash,
      generatedHash
    );
    if (keyed) return keyed;
  }
  return parseSnapshotFile(
    snapshotPathFor(cacheDir, globalHash),
    globalHash,
    generatedHash,
    { allowDirDiffFallback: true }
  );
};

export const writeCleanSnapshot = (
  cacheDir,
  globalHash,
  { files, generatedDirHashes, generatedHash, generatedStatSig }
) => {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const payload = JSON.stringify({
      files,
      ...(generatedDirHashes ? { generatedDirHashes } : {}),
      generatedHash,
      generatedStatSig,
      globalHash,
    });
    const target = snapshotPathFor(cacheDir, globalHash, generatedHash);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, payload);
    renameSync(tmp, target);
    if (hasValidGeneratedDirHashes(generatedDirHashes)) {
      const latest = snapshotPathFor(cacheDir, globalHash);
      const latestTmp = `${latest}.${process.pid}.tmp`;
      writeFileSync(latestTmp, payload);
      renameSync(latestTmp, latest);
      writeStatHash(
        cacheDir,
        globalHash,
        generatedStatSig,
        generatedHash,
        generatedDirHashes
      );
    }
  } catch {
    // Best-effort snapshot persistence.
  }
};

export const rgMentioningStems = (root, needles) => {
  if (needles.length === 0) return [];
  const args = [
    '-l',
    '-F',
    '--no-messages',
    '-g',
    '*.{ts,tsx,js,jsx,mts,mjs,cts,cjs}',
    '-g',
    '!.agents/**',
    '-g',
    '!.claude/**',
    '-g',
    '!.codex/**',
    '-g',
    '!content/**',
    '-g',
    '!docs/**',
    '-g',
    '!node_modules/**',
    '-g',
    '!patches/**',
    '-g',
    '!private-apps/**',
    '-g',
    '!references/**',
    '-g',
    '!skills/**',
    '-g',
    '!**/.next*/**',
    '-g',
    '!**/dist/**',
    '-g',
    '!**/__registry__/**',
  ];
  for (const needle of needles) args.push('-e', needle);
  args.push('.');
  try {
    const stdout = execFileSync('rg', args, {
      cwd: root,
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout
      .split('\n')
      .map((line) => line.replace(/^\.\//u, '').trim())
      .filter(Boolean);
  } catch (error) {
    if (error?.status === 1) return [];
    return null;
  }
};

export const targetImportKeysOf = (relPath) => {
  const keys = new Set([relPath, relPath.replace(EXT_STRIP_RE, '')]);
  if (INDEX_FILE_RE.test(relPath)) {
    keys.add(path.posix.dirname(relPath));
  }
  return keys;
};

const resolveRelativeOrAliasSpec = (importerRel, spec) => {
  if (spec.startsWith('.')) {
    const joined = path.posix.normalize(
      path.posix.join(path.posix.dirname(importerRel), spec)
    );
    return [joined, joined.replace(EXT_STRIP_RE, '')];
  }
  if (spec.startsWith('@/')) {
    const prefix = importerRel.startsWith('apps/plite/')
      ? 'apps/plite/src/'
      : 'apps/www/src/';
    const joined = `${prefix}${spec.slice(2)}`;
    return [joined, joined.replace(EXT_STRIP_RE, '')];
  }
  return null;
};

const workspacePackageRootOf = (relPath) => {
  const parts = relPath.split('/');
  if ((parts[0] === 'packages' || parts[0] === 'apps') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}/`;
  }
  return `${parts[0]}/`;
};

export const specMatchesTarget = (importerRel, spec, needles, targetKeySet) => {
  const resolved = resolveRelativeOrAliasSpec(importerRel, spec);
  if (resolved) {
    return resolved.some((candidate) => targetKeySet.has(candidate));
  }
  if (!WORKSPACE_BARE_SPEC_RE.test(spec)) return false;
  if (spec.startsWith('#')) {
    const pkgRoot = workspacePackageRootOf(importerRel);
    let hasEligibleTarget = false;
    for (const key of targetKeySet) {
      if (key.startsWith(pkgRoot) || key.startsWith('packages/platejs/')) {
        hasEligibleTarget = true;
        break;
      }
    }
    if (!hasEligibleTarget) return false;
  }
  for (const needle of needles) {
    if (spec.includes(needle)) return true;
  }
  return false;
};

export const readFileIfImportingTarget = (
  absPath,
  importerRel,
  needles,
  targetKeySet
) => {
  let content;
  try {
    content = readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
  IMPORT_LIKE_RE.lastIndex = 0;
  for (const match of content.matchAll(IMPORT_LIKE_RE)) {
    if (specMatchesTarget(importerRel, match[1], needles, targetKeySet)) {
      return content;
    }
  }
  return null;
};

export const subtreeImportersOf = (
  root,
  relPath,
  stem,
  targetKeySet,
  { searchDir = path.posix.dirname(relPath) } = {}
) => {
  const absDir = path.join(root, searchDir);
  if (!existsSync(absDir)) return [];
  const localNeedles = [`./${stem}`, `/${stem}`];
  const out = [];
  const walk = (curAbs, curRel) => {
    for (const entry of readdirSync(curAbs, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (
          entry.name === 'node_modules' ||
          entry.name === 'dist' ||
          entry.name.startsWith('.')
        ) {
          continue;
        }
        const nextRel = curRel === '.' ? entry.name : `${curRel}/${entry.name}`;
        walk(path.join(curAbs, entry.name), nextRel);
        continue;
      }
      if (!entry.isFile() || !LINTABLE_FILE_RE.test(entry.name)) continue;
      const candidateRel =
        curRel === '.' ? entry.name : `${curRel}/${entry.name}`;
      if (candidateRel === relPath) continue;
      const content = readFileIfImportingTarget(
        path.join(curAbs, entry.name),
        candidateRel,
        localNeedles,
        targetKeySet
      );
      if (content !== null) {
        out.push({ content, path: candidateRel });
      }
    }
  };
  walk(absDir, searchDir);
  return out;
};
