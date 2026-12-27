import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { IMPORT_LIKE_RE } from './lint-type-aware-generated.mjs';
import { specMatchesTarget } from './lint-type-aware-importers.mjs';
import { LINTABLE_FILE_RE } from './lint-type-aware-units.mjs';

const IMPORT_INDEX_VERSION = 1;
const IMPORT_INDEX_FILE = 'import-index.json';
const DIR_INDEX_SPEC_RE = /^(?:\.\.?|.*\/\.\.?)$/u;

export const extractImportSpecifiers = (content) => {
  const specs = new Set();
  IMPORT_LIKE_RE.lastIndex = 0;
  for (const match of content.matchAll(IMPORT_LIKE_RE)) {
    const spec = match[1];
    if (spec) specs.add(spec);
  }
  return [...specs];
};

const readStoredImportIndex = (cacheDir) => {
  if (!cacheDir) return null;
  const file = path.join(cacheDir, IMPORT_INDEX_FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8'));
    if (
      parsed?.version === IMPORT_INDEX_VERSION &&
      parsed.entries &&
      typeof parsed.entries === 'object' &&
      !Array.isArray(parsed.entries)
    ) {
      return parsed.entries;
    }
  } catch {
    // Corrupt index fails closed and rebuilds from live files.
  }
  return null;
};

const writeStoredImportIndex = (cacheDir, entries) => {
  if (!cacheDir) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = path.join(cacheDir, IMPORT_INDEX_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ entries, version: IMPORT_INDEX_VERSION })
    );
    renameSync(tmp, target);
  } catch {
    // Best-effort cache persistence.
  }
};

/**
 * Loads or incrementally refreshes a content-hashed map of lintable files to
 * their extracted import specifiers, keyed by `currentState.files` hashes.
 * Returns null if any live file cannot be read so callers fail closed to `rg`.
 */
export const loadLintImportIndex = ({ cacheDir = null, files, root }) => {
  if (!files || typeof files !== 'object') return null;
  const prev = readStoredImportIndex(cacheDir);
  const next = {};
  const indexed = [];
  let dirty = prev === null;
  let reusedCount = 0;
  let scannedCount = 0;

  for (const [filePath, hash] of Object.entries(files)) {
    if (!LINTABLE_FILE_RE.test(filePath) || typeof hash !== 'string') continue;
    const cached = prev?.[filePath];
    if (
      Array.isArray(cached) &&
      cached[0] === hash &&
      Array.isArray(cached[1])
    ) {
      next[filePath] = cached;
      reusedCount += 1;
      if (cached[1].length) {
        indexed.push({ path: filePath, specs: cached[1] });
      }
      continue;
    }
    let content;
    try {
      content = readFileSync(path.join(root, filePath), 'utf-8');
    } catch {
      return null;
    }
    const specs = extractImportSpecifiers(content);
    next[filePath] = [hash, specs];
    dirty = true;
    scannedCount += 1;
    if (specs.length) {
      indexed.push({ path: filePath, specs });
    }
  }

  if (
    !dirty &&
    prev !== null &&
    Object.keys(prev).length !== Object.keys(next).length
  ) {
    dirty = true;
  }

  if (dirty && cacheDir) {
    writeStoredImportIndex(cacheDir, next);
  }

  return {
    findImporters: (needles, targetKeySet, options, closure) => {
      const hits = [];
      for (const entry of indexed) {
        if (closure.has(entry.path)) continue;
        for (const spec of entry.specs) {
          let maybe = DIR_INDEX_SPEC_RE.test(spec);
          if (!maybe) {
            for (const needle of needles) {
              if (spec.includes(needle)) {
                maybe = true;
                break;
              }
            }
          }
          if (
            maybe &&
            specMatchesTarget(entry.path, spec, needles, targetKeySet, options)
          ) {
            hits.push(entry.path);
            break;
          }
        }
      }
      return hits;
    },
    findSubtreeImporters: (relPath, stem, targetKeySet, searchDir, closure) => {
      const prefix = searchDir === '.' ? '' : `${searchDir}/`;
      const localNeedles = [`./${stem}`, `/${stem}`];
      const hits = [];
      for (const entry of indexed) {
        if (entry.path === relPath || closure.has(entry.path)) continue;
        if (prefix && !entry.path.startsWith(prefix)) continue;
        for (const spec of entry.specs) {
          if (specMatchesTarget(entry.path, spec, localNeedles, targetKeySet)) {
            hits.push(entry.path);
            break;
          }
        }
      }
      return hits;
    },
    reusedCount,
    scannedCount,
  };
};
