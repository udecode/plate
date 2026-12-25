import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { GENERATED_SNAPSHOT_DIRS } from './lint-type-aware-units.mjs';

export const GENERATED_HASH_RE = /^[0-9a-f]{64}$/u;
export const AMBIENT_TYPE_RE = /\bdeclare\s+(?:global|module)\b/u;
export const IMPORT_LIKE_RE =
  /(?:(?:from|import)\s+|(?:import|require)\s*\(\s*)['"`]([^'"`\n]+)['"`]/gu;

const SERVER_IMPORT_RE =
  /^import\s+(?:(\*\s+as)\s+(__fd_glob_\d+)|\{\s*(default\s+as)\s+(__fd_glob_\d+)\s*\})\s+from\s+("[^"]+")\s*;?$/u;
const SERVER_MAP_RE = /\{([^{}]*__fd_glob_\d+[^{}]*)\}/gu;
const SERVER_ENTRY_RE = /("[^"]+")\s*:\s*(__fd_glob_\d+)/gu;
const BROWSER_DOC_RE = /create\.doc\(\s*("[^"]+")\s*,\s*\{([^{}]*)\}\s*\)/gu;
const BROWSER_ENTRY_RE =
  /("[^"]+")\s*:\s*\(\)\s*=>\s*import\(\s*("[^"]+")\s*\)/gu;
const TS_LIKE_RE = /\.[cm]?tsx?$/u;
const GENERATED_SOURCE_SPEC_RE =
  /^(?:collections\/(?:server|browser)|www\/\.source)(?:\/|$)/u;

export const hasValidGeneratedDirHashes = (map) => {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
  if (Object.keys(map).length !== GENERATED_SNAPSHOT_DIRS.length) return false;
  return GENERATED_SNAPSHOT_DIRS.every(
    (dir) => typeof map[dir] === 'string' && GENERATED_HASH_RE.test(map[dir])
  );
};

const canonicalizeFumadocsServer = (raw) => {
  const globMap = new Map();
  const restLines = [];
  for (const line of raw.split(/\r?\n/u)) {
    const match = SERVER_IMPORT_RE.exec(line);
    if (match) {
      const kind = match[1] ? 'ns' : 'default';
      const alias = match[2] ?? match[4];
      const spec = match[5];
      if (globMap.has(alias)) return null;
      globMap.set(alias, `${kind}:${spec}`);
      continue;
    }
    restLines.push(line);
  }
  if (globMap.size === 0) return null;

  let failed = false;
  const rewritten = restLines.map((line) => {
    if (!line.includes('__fd_glob_')) return line;
    return line.replace(SERVER_MAP_RE, (_full, inner) => {
      const entries = [];
      const leftover = inner
        .replace(SERVER_ENTRY_RE, (_m, key, alias) => {
          const target = globMap.get(alias);
          if (!target) {
            failed = true;
            return '';
          }
          entries.push([key, target]);
          return '';
        })
        .replace(/[,\s]/gu, '');
      if (failed || leftover.length > 0 || entries.length === 0) {
        failed = true;
        return '';
      }
      entries.sort(([a], [b]) => a.localeCompare(b));
      return `{${entries.map(([k, v]) => `${k}:${v}`).join(',')}}`;
    });
  });

  if (failed || rewritten.some((line) => line.includes('__fd_glob_'))) {
    return null;
  }
  return JSON.stringify({
    imports: [...globMap.values()].sort((a, b) => a.localeCompare(b)),
    rest: rewritten,
  });
};

const canonicalizeFumadocsBrowser = (raw) => {
  let matchCount = 0;
  let failed = false;
  const rewritten = raw.replace(BROWSER_DOC_RE, (_full, collection, inner) => {
    matchCount += 1;
    const entries = [];
    const leftover = inner
      .replace(BROWSER_ENTRY_RE, (_m, key, spec) => {
        entries.push([key, spec]);
        return '';
      })
      .replace(/[,\s]/gu, '');
    if (leftover.length > 0 || entries.length === 0) {
      failed = true;
      return '';
    }
    entries.sort(([a], [b]) => a.localeCompare(b));
    return `create.doc(${collection},{${entries.map(([k, s]) => `${k}:${s}`).join(',')}})`;
  });
  if (failed || matchCount === 0) return null;
  return rewritten;
};

export const canonicalizeFumadocsSource = (raw, relPath) => {
  if (typeof raw !== 'string') return null;
  if (relPath === 'apps/www/.source/server.ts') {
    return canonicalizeFumadocsServer(raw);
  }
  if (relPath === 'apps/www/.source/browser.ts') {
    return canonicalizeFumadocsBrowser(raw);
  }
  return null;
};

export const hasAmbientDeclInDir = (root, relDir) => {
  const absRoot = path.join(root, relDir);
  if (!existsSync(absRoot)) return false;
  const walk = (absDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const entry of entries) {
      const childAbs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (walk(childAbs)) return true;
        continue;
      }
      if (!entry.isFile() || !TS_LIKE_RE.test(entry.name)) continue;
      try {
        if (AMBIENT_TYPE_RE.test(readFileSync(childAbs, 'utf-8'))) {
          return true;
        }
      } catch {
        return true;
      }
    }
    return false;
  };
  return walk(absRoot);
};

export const readFileIfImportingGeneratedSource = (absPath, importerRel) => {
  let content;
  try {
    content = readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
  IMPORT_LIKE_RE.lastIndex = 0;
  for (const match of content.matchAll(IMPORT_LIKE_RE)) {
    const spec = match[1];
    if (GENERATED_SOURCE_SPEC_RE.test(spec)) return content;
    if (spec.startsWith('.')) {
      const joined = path.posix.normalize(
        path.posix.join(path.posix.dirname(importerRel), spec)
      );
      if (
        joined === 'apps/www/.source' ||
        joined.startsWith('apps/www/.source/')
      ) {
        return content;
      }
    }
  }
  return null;
};

export const planGeneratedDirInvalidation = ({
  changedGenDirs,
  rgSearch,
  root,
}) => {
  const dirTargets = new Set();
  const seedFiles = new Set();
  for (const dir of changedGenDirs) {
    if (dir === 'packages/platejs/dist') return null;
    if (dir === 'apps/www/.source') {
      if (hasAmbientDeclInDir(root, 'apps/www/.source')) return null;
      const hits = rgSearch(root, [
        'collections/server',
        'collections/browser',
        '/.source',
      ]);
      if (hits === null) return null;
      for (const hit of hits) {
        const content = readFileIfImportingGeneratedSource(
          path.join(root, hit),
          hit
        );
        if (content !== null) seedFiles.add(hit);
      }
      continue;
    }
    if (dir === 'apps/www/.next/types') {
      dirTargets.add('apps/www');
      continue;
    }
    if (dir === 'apps/plite/.next/types') {
      dirTargets.add('apps/plite');
      continue;
    }
    return null;
  }
  return { dirTargets, seedFiles };
};
