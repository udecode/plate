import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { IMPORT_LIKE_RE } from './lint-type-aware-generated.mjs';
import { LINTABLE_FILE_RE } from './lint-type-aware-units.mjs';

const EXT_STRIP_RE = /\.(?:[cm]?[jt]sx?|json)$/u;
const INDEX_FILE_RE = /\/index\.[cm]?[jt]sx?$/u;
const WORKSPACE_BARE_SPEC_RE = /^(?:platejs(?:\/|$)|@platejs\/|#|~\/)/u;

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
    const prefix = importerRel.startsWith('apps/browser-harness/')
      ? 'apps/browser-harness/src/'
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

const hasKeyWithPrefix = (targetKeySet, prefixes) => {
  for (const key of targetKeySet) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) return true;
  }
  return false;
};

const bareSpecRuleFor = (
  importerRel,
  spec,
  needles,
  pkgNeedles,
  tildeNeedles
) => {
  if (spec.startsWith('platejs')) {
    return {
      candidates: pkgNeedles ?? needles,
      prefixes: ['packages/platejs/', 'platejs'],
    };
  }
  if (spec.startsWith('@platejs/')) {
    return {
      candidates: pkgNeedles ?? needles,
      prefixes: ['packages/', '@platejs/'],
    };
  }
  if (spec.startsWith('#')) {
    return {
      candidates: needles,
      prefixes: [workspacePackageRootOf(importerRel), 'packages/platejs/', '#'],
    };
  }
  return {
    candidates: tildeNeedles ?? needles,
    prefixes: ['apps/'],
  };
};

export const specMatchesTarget = (
  importerRel,
  spec,
  needles,
  targetKeySet,
  { pkgNeedles = null, tildeNeedles = null } = {}
) => {
  const resolved = resolveRelativeOrAliasSpec(importerRel, spec);
  if (resolved) {
    return resolved.some((candidate) => targetKeySet.has(candidate));
  }
  if (!WORKSPACE_BARE_SPEC_RE.test(spec)) return false;
  if (targetKeySet.has(spec)) return true;

  const { candidates, prefixes } = bareSpecRuleFor(
    importerRel,
    spec,
    needles,
    pkgNeedles,
    tildeNeedles
  );
  if (!hasKeyWithPrefix(targetKeySet, prefixes)) return false;
  return candidates.some((needle) => spec.includes(needle));
};

export const readFileIfImportingTarget = (
  absPath,
  importerRel,
  needles,
  targetKeySet,
  options
) => {
  let content;
  try {
    content = readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
  IMPORT_LIKE_RE.lastIndex = 0;
  for (const match of content.matchAll(IMPORT_LIKE_RE)) {
    if (
      specMatchesTarget(importerRel, match[1], needles, targetKeySet, options)
    ) {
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
