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

import { computeTreeHash, digestDirtyFile } from './lint-type-aware-cache.mjs';
import {
  hasUnchangedExportSignature,
  importerLeaksTargetIntoExports,
} from './lint-type-aware-signature.mjs';
import {
  GENERATED_SNAPSHOT_DIRS,
  LINTABLE_FILE_RE,
  TEST_FILE_RE,
} from './lint-type-aware-units.mjs';

const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/u;
const AMBIENT_TYPE_RE = /\bdeclare\s+(?:global|module)\b/u;
const CONFIG_JSON_BASENAME_RE =
  /^(?:package|tsconfig(?:\.[^.]+)?|jsconfig|turbo|components|oxlintrc|\..+)\.json$/iu;
const NEXT_CONVENTION_STEMS = new Set([
  'default',
  'error',
  'global-error',
  'layout',
  'loading',
  'not-found',
  'page',
  'route',
  'template',
]);
const GENERIC_STEMS = new Set([
  'common',
  'config',
  'constants',
  'helpers',
  'index',
  'react',
  'root',
  'server',
  'shared',
  'static',
  'types',
  'utils',
]);
const MAX_DELTA_CHANGED = 25;
const MAX_DELTA_CLOSURE = 120;

export const buildFileFingerprintState = (root, gitSnapshot, treeCache) => {
  const files = {};
  for (const [filePath, blobSha] of gitSnapshot.entries) {
    if (blobSha !== null) {
      files[filePath] = blobSha;
    } else {
      const digest = digestDirtyFile(root, filePath, gitSnapshot);
      if (digest) files[filePath] = digest;
    }
  }
  const genHasher = createHash('sha256');
  for (const dir of GENERATED_SNAPSHOT_DIRS) {
    genHasher.update(
      `${dir}=${computeTreeHash(root, dir, treeCache, gitSnapshot)}\0`
    );
  }
  return { files, generatedHash: genHasher.digest('hex') };
};

const snapshotPathFor = (cacheDir, globalHash) =>
  path.join(cacheDir, `snapshot-${globalHash.slice(0, 24)}.json`);

export const readCleanSnapshot = (cacheDir, globalHash) => {
  const file = snapshotPathFor(cacheDir, globalHash);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.globalHash === globalHash &&
      typeof parsed.generatedHash === 'string' &&
      parsed.files &&
      typeof parsed.files === 'object'
    ) {
      return parsed;
    }
  } catch {
    // Corrupt snapshot fails closed to unit-level caching.
  }
  return null;
};

export const writeCleanSnapshot = (
  cacheDir,
  globalHash,
  { files, generatedHash }
) => {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = snapshotPathFor(cacheDir, globalHash);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ files, generatedHash, globalHash }));
    renameSync(tmp, target);
  } catch {
    // Best-effort snapshot persistence.
  }
};

const rgMentioningStems = (root, needles) => {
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

const IMPORT_LIKE_RE =
  /(?:(?:from|import)\s+|(?:import|require)\s*\(\s*)['"`]([^'"`\n]+)['"`]/gu;
const EXT_STRIP_RE = /\.(?:[cm]?[jt]sx?|json)$/u;
const INDEX_FILE_RE = /\/index\.[cm]?[jt]sx?$/u;

const targetImportKeysOf = (relPath) => {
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

const specMatchesTarget = (importerRel, spec, needles, targetKeySet) => {
  const resolved = resolveRelativeOrAliasSpec(importerRel, spec);
  if (resolved) {
    return resolved.some((candidate) => targetKeySet.has(candidate));
  }
  for (const needle of needles) {
    if (spec.includes(needle)) return true;
  }
  return false;
};

const readFileIfImportingTarget = (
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

const siblingImportersOf = (root, relPath, stem) => {
  const dir = path.dirname(relPath);
  const absDir = path.join(root, dir);
  if (!existsSync(absDir)) return [];
  const localNeedles = [`./${stem}`, `/${stem}`];
  const out = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (!entry.isFile() || !LINTABLE_FILE_RE.test(entry.name)) continue;
    const candidateRel = dir === '.' ? entry.name : `${dir}/${entry.name}`;
    if (candidateRel === relPath) continue;
    if (
      readFileIfImportingTarget(
        path.join(absDir, entry.name),
        candidateRel,
        localNeedles,
        targetImportKeysOf(relPath)
      ) !== null
    ) {
      out.push(candidateRel);
    }
  }
  return out;
};

export const planIncrementalDeltaTargets = ({
  currentState,
  previousSnapshot,
  root,
}) => {
  if (!previousSnapshot) return null;
  if (currentState.generatedHash !== previousSnapshot.generatedHash) {
    return null;
  }
  const prevFiles = previousSnapshot.files;
  const curFiles = currentState.files;
  const changed = [];

  for (const [filePath, hash] of Object.entries(curFiles)) {
    if (prevFiles[filePath] !== hash) changed.push(filePath);
  }
  for (const filePath of Object.keys(prevFiles)) {
    if (!(filePath in curFiles)) {
      // File deletion may break unknown importers; fail closed to unit cache.
      return null;
    }
  }
  if (changed.length === 0) return [];
  if (changed.length > MAX_DELTA_CHANGED) return null;

  const closure = new Set();
  const queue = [];
  for (const filePath of changed) {
    const absPath = path.join(root, filePath);
    if (!existsSync(absPath)) return null;
    if (filePath.endsWith('.json')) {
      const base = path.basename(filePath);
      if (CONFIG_JSON_BASENAME_RE.test(base)) return null;
      // Non-config JSON data files (e.g. spec-evidence-manifest.json) are not
      // linted directly, but their TS/JS importers must be re-linted.
      queue.push(filePath);
      continue;
    }
    if (
      !LINTABLE_FILE_RE.test(filePath) ||
      DECLARATION_FILE_RE.test(filePath)
    ) {
      return null;
    }
    const curSource = readFileSync(absPath, 'utf-8');
    if (AMBIENT_TYPE_RE.test(curSource)) return null;
    closure.add(filePath);
    if (
      !TEST_FILE_RE.test(filePath) &&
      typeof prevFiles[filePath] === 'string' &&
      hasUnchangedExportSignature({
        curSource,
        filePath,
        prevHash: prevFiles[filePath],
        root,
      })
    ) {
      // Exported TS surface is provably unchanged; only this file needs re-linting.
      continue;
    }
    queue.push(filePath);
  }

  while (queue.length > 0) {
    const batch = queue.splice(0);
    const needles = new Set();
    const targetKeySet = new Set();
    for (const filePath of batch) {
      if (TEST_FILE_RE.test(filePath)) continue;
      if (
        /^packages\/[^/]+\/src\/(?:subpaths\/root\/|.*\/index\.[cm]?[jt]sx?$)/u.test(
          filePath
        )
      ) {
        return null;
      }
      for (const key of targetImportKeysOf(filePath)) targetKeySet.add(key);
      const ext = path.extname(filePath);
      const stem = path.basename(filePath, ext);
      if (NEXT_CONVENTION_STEMS.has(stem)) {
        const parentName = path.basename(path.dirname(filePath));
        for (const sib of siblingImportersOf(root, filePath, stem)) {
          if (!closure.has(sib)) {
            closure.add(sib);
            if (closure.size > MAX_DELTA_CLOSURE) return null;
            if (!TEST_FILE_RE.test(sib)) queue.push(sib);
          }
        }
        if (parentName && parentName !== '.' && !parentName.startsWith('(')) {
          needles.add(`${parentName}/${stem}`);
        }
        continue;
      }
      if (stem.length < 4 || GENERIC_STEMS.has(stem)) return null;
      needles.add(stem);
    }
    if (needles.size === 0) continue;
    const needleList = [...needles];
    const hits = rgMentioningStems(root, needleList);
    if (hits === null) return null;
    for (const hit of hits) {
      if (closure.has(hit)) continue;
      const hitAbs = path.join(root, hit);
      if (!existsSync(hitAbs)) continue;
      const hitContent = readFileIfImportingTarget(
        hitAbs,
        hit,
        needleList,
        targetKeySet
      );
      if (hitContent === null) {
        continue;
      }
      closure.add(hit);
      if (closure.size > MAX_DELTA_CLOSURE) return null;
      if (
        !TEST_FILE_RE.test(hit) &&
        importerLeaksTargetIntoExports({
          importerPath: hit,
          importerSource: hitContent,
          matchesSpec: (spec) =>
            specMatchesTarget(hit, spec, needleList, targetKeySet),
          root,
        })
      ) {
        queue.push(hit);
      }
    }
  }

  return [...closure].sort((a, b) => a.localeCompare(b));
};
