#!/usr/bin/env node
/**
 * Disjoint 9-lane write-set and cross-lane TypeScript type-drift gate for Wave 1.
 *
 * Usage:
 *   node tooling/scripts/check-lanes.mjs --verify-map
 *   node tooling/scripts/check-lanes.mjs --lane=<name> --base=<ref>
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);
let cachedTs = null;
const getTs = () => {
  cachedTs ??= require('@typescript/typescript6');
  return cachedTs;
};

/** Frozen Wave 0D contracts and benchmark harness (read-only for all Wave 1 lanes). */
export const FROZEN_PATTERNS = Object.freeze([
  'benchmarks/**',
  'packages/platejs/scripts/r2/contracts.spec.ts',
  'packages/platejs/src/core/contracts.ts',
  'packages/platejs/src/core/op-adapter.ts',
  'packages/platejs/src/core/op.ts',
  'packages/platejs/src/core/plugin-points.ts',
  'packages/platejs/src/core/ports.ts',
  'packages/platejs/src/core/public-types.ts',
  'packages/platejs/src/core/public.ts',
  'packages/platejs/src/core/types.ts',
  'packages/platejs/src/dom/contracts.ts',
  'packages/platejs/src/dom/index.ts',
  'packages/platejs/src/dom/types.ts',
  'packages/platejs/src/features/table/contracts.ts',
  'packages/platejs/src/react/contracts.ts',
  'packages/platejs/src/react/index.ts',
  'packages/platejs/src/react/plate-view.tsx',
  'tooling/scripts/check-lanes.mjs',
]);

/** Exact 9-lane disjoint write-set definitions for parallel Wave 1 execution. */
export const LANE_MAP = Object.freeze({
  codecs: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/conversion-*',
      'packages/platejs/scripts/markdown-*',
      'packages/platejs/src/html/**',
      'packages/platejs/src/interchange/**',
      'packages/platejs/src/markdown/**',
      'packages/platejs/src/static/**',
      'packages/platejs/src/subpaths/markdown/**',
      'packages/platejs/src/subpaths/root/**',
      'packages/platejs/test/core-markdown-*',
      'packages/platejs/test/editor-html-*',
      'packages/platejs/test/list-indent-html-*',
      'packages/platejs/test/markdown-*',
      'packages/platejs/test/parseHtmlSliceContent*',
    ]),
  }),
  input: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/input-*',
      'packages/platejs/scripts/native-*',
      'packages/platejs/src/dom/composing-key.ts',
      'packages/platejs/src/dom/editable-keydown.internal.ts',
      'packages/platejs/src/dom/host/**',
      'packages/platejs/src/dom/hotkey-match.internal.ts',
      'packages/platejs/src/dom/hotkeys.spec.tsx',
      'packages/platejs/src/dom/hotkeys.ts',
      'packages/platejs/src/dom/ime-runtime.ts',
      'packages/platejs/src/dom/input-helpers.ts',
      'packages/platejs/src/dom/input-host.ts',
      'packages/platejs/src/dom/input/**',
      'packages/platejs/src/dom/intents.ts',
      'packages/platejs/src/dom/pointer.ts',
      'packages/platejs/test/react-scattered-ime-*',
    ]),
  }),
  kits: Object.freeze({
    exclude: Object.freeze([
      'apps/www/src/registry/components/editor/book-studio*',
      'apps/www/src/registry/components/editor/page-chrome*',
      'apps/www/src/registry/components/editor/page-ruler*',
      'apps/www/src/registry/components/editor/page-setup*',
    ]),
    include: Object.freeze([
      'apps/www/src/registry/components/editor/*-static.tsx',
      'apps/www/src/registry/components/editor/code-block*',
      'apps/www/src/registry/components/editor/emoji*',
      'apps/www/src/registry/components/editor/equation-*',
      'apps/www/src/registry/components/editor/lazy-*',
      'apps/www/src/registry/components/editor/math*',
      'apps/www/src/registry/components/editor/plugins*',
      'apps/www/src/registry/components/editor/table*',
      'packages/platejs/scripts/code-block-*',
      'packages/platejs/src/features/code-block/**',
      'packages/platejs/src/features/math/**',
      'packages/platejs/src/subpaths/code-block-codemirror/**',
      'packages/platejs/src/subpaths/code-block/**',
    ]),
  }),
  log: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/op-*',
      'packages/platejs/scripts/persistence-*',
      'packages/platejs/src/authored/**',
      'packages/platejs/src/diff/**',
      'packages/platejs/src/e2ee-vault/**',
      'packages/platejs/src/history/**',
      'packages/platejs/src/lens/**',
      'packages/platejs/src/subpaths/authored/**',
      'packages/platejs/src/subpaths/history/**',
      'packages/platejs/src/subpaths/sync/**',
      'packages/platejs/src/subpaths/timeline/**',
      'packages/platejs/src/sync/**',
      'packages/platejs/src/timeline/**',
      'packages/platejs/test/diff-*',
      'packages/platejs/test/lens-*',
      'packages/platejs/test/linear-history*',
      'packages/platejs/test/local-sync-*',
      'packages/platejs/test/lock-sync-*',
      'packages/platejs/test/propose-only-*',
      'packages/platejs/test/sync-**',
      'packages/platejs/test/sync/**',
      'packages/platejs/test/undeclared-record-*',
      'packages/platejs/test/waitForSyncCondition*',
    ]),
  }),
  pagination: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'apps/plite/**',
      'apps/www/src/registry/blocks/editor-paged/**',
      'apps/www/src/registry/components/editor/book-studio*',
      'apps/www/src/registry/components/editor/page-chrome*',
      'apps/www/src/registry/components/editor/page-ruler*',
      'apps/www/src/registry/components/editor/page-setup*',
      'content/docs/guides/pagination.cn.mdx',
      'content/docs/guides/pagination.mdx',
      'packages/platejs/scripts/docx-*',
      'packages/platejs/scripts/pagination-*',
      'packages/platejs/src/docx/**',
      'packages/platejs/src/dom/fragments.ts',
      'packages/platejs/src/features/footnote/**',
      'packages/platejs/src/features/toc/**',
      'packages/platejs/src/page-chrome/**',
      'packages/platejs/src/pagination/**',
      'packages/platejs/src/react/pagination-*',
      'packages/platejs/src/subpaths/docx/**',
      'packages/platejs/src/subpaths/pagination/**',
      'packages/platejs/src/subpaths/toc/**',
      'packages/platejs/src/subpaths/virtualized/**',
      'packages/platejs/type-tests/pagination-*',
    ]),
  }),
  react: Object.freeze({
    exclude: Object.freeze(['packages/platejs/src/react/pagination-*']),
    include: Object.freeze([
      'packages/platejs/scripts/plate-react-*',
      'packages/platejs/src/react/**',
      'packages/platejs/src/subpaths/anchors/**',
      'packages/platejs/src/subpaths/decorations/**',
      'packages/platejs/src/subpaths/editor/**',
      'packages/platejs/src/subpaths/foreign-surface/**',
      'packages/platejs/src/subpaths/nodes/**',
      'packages/platejs/src/subpaths/preview/**',
      'packages/platejs/src/subpaths/resizable/**',
      'packages/platejs/src/subpaths/roots/**',
      'packages/platejs/src/subpaths/stats/**',
      'packages/platejs/src/subpaths/store/**',
      'packages/platejs/test/ax-w8-*',
      'packages/platejs/test/react-subpath-*',
      'packages/platejs/type-tests/external-text-*',
      'packages/platejs/type-tests/render-text-*',
      'packages/platejs/type-tests/root-slot-*',
    ]),
  }),
  state: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/editor-fsm-*',
      'packages/platejs/scripts/state-*',
      'packages/platejs/src/core/**',
      'packages/platejs/test/ax-w3-*',
      'packages/platejs/test/block-constraints*',
      'packages/platejs/test/compiled-elements*',
    ]),
  }),
  table: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/table-*',
      'packages/platejs/src/features/table/**',
      'packages/platejs/src/subpaths/table/**',
    ]),
  }),
  view: Object.freeze({
    exclude: Object.freeze([
      'packages/platejs/src/dom/composing-key.ts',
      'packages/platejs/src/dom/editable-keydown.internal.ts',
      'packages/platejs/src/dom/fragments.ts',
      'packages/platejs/src/dom/hotkey-match.internal.ts',
      'packages/platejs/src/dom/hotkeys.ts',
      'packages/platejs/src/dom/ime-runtime.ts',
      'packages/platejs/src/dom/input-helpers.ts',
      'packages/platejs/src/dom/input-host.ts',
      'packages/platejs/src/dom/intents.ts',
      'packages/platejs/src/dom/pointer.ts',
    ]),
    include: Object.freeze([
      'packages/platejs/scripts/geometry-*',
      'packages/platejs/scripts/view-*',
      'packages/platejs/src/dom/*.ts',
      'packages/platejs/src/dom/render/**',
      'packages/platejs/src/dom/roots/**',
    ]),
  }),
});

const byLex = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const LANE_NAMES = Object.freeze(Object.keys(LANE_MAP).sort(byLex));

const globCache = new Map();

export function globToRegExp(pattern) {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let re = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  const compiled = new RegExp(re, 'u');
  globCache.set(pattern, compiled);
  return compiled;
}

export const toPosixPath = (p) => p.replaceAll('\\', '/').replace(/^\.\//u, '');

export function matchesAny(patterns, relPath) {
  const normalized = toPosixPath(relPath);
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized));
}

export function isFrozenPath(relPath, frozenPatterns = FROZEN_PATTERNS) {
  return matchesAny(frozenPatterns, relPath);
}

export function matchesLane(
  laneDef,
  relPath,
  frozenPatterns = FROZEN_PATTERNS
) {
  const normalized = toPosixPath(relPath);
  if (isFrozenPath(normalized, frozenPatterns)) return false;
  if (!matchesAny(laneDef.include, normalized)) return false;
  if (laneDef.exclude?.length && matchesAny(laneDef.exclude, normalized)) {
    return false;
  }
  return true;
}

function listTrackedFiles(rootDir) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

/**
 * Verifies pairwise write-set disjointness across all lanes (36 pairs for 9 lanes).
 */
export function verifyLaneMap({
  files,
  frozenPatterns = FROZEN_PATTERNS,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const allFiles = files ?? listTrackedFiles(rootDir);
  const laneNames = Object.keys(laneMap).sort();
  const filesByLane = new Map(laneNames.map((name) => [name, new Set()]));
  const frozenFiles = [];

  for (const rawFile of allFiles) {
    const rel = toPosixPath(rawFile);
    if (isFrozenPath(rel, frozenPatterns)) {
      frozenFiles.push(rel);
      continue;
    }
    for (const name of laneNames) {
      if (matchesLane(laneMap[name], rel, frozenPatterns)) {
        filesByLane.get(name).add(rel);
      }
    }
  }

  const overlaps = [];
  let pairCount = 0;
  for (let i = 0; i < laneNames.length; i += 1) {
    for (let j = i + 1; j < laneNames.length; j += 1) {
      pairCount += 1;
      const laneA = laneNames[i];
      const laneB = laneNames[j];
      const setA = filesByLane.get(laneA);
      const setB = filesByLane.get(laneB);
      const shared = [];
      for (const file of setA) {
        if (setB.has(file)) shared.push(file);
      }
      if (shared.length > 0) {
        overlaps.push({
          files: shared.sort(byLex),
          laneA,
          laneB,
        });
      }
    }
  }

  const counts = Object.fromEntries(
    laneNames.map((name) => [name, filesByLane.get(name).size])
  );

  return {
    counts,
    frozenCount: frozenFiles.length,
    ok: overlaps.length === 0,
    overlaps,
    pairCount,
    trackedCount: allFiles.length,
  };
}

function listChangedAndUntracked(rootDir, baseRef) {
  const diffOut = execFileSync(
    'git',
    ['diff', '--name-only', '-z', baseRef, '--'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  const untrackedOut = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  return [
    ...new Set([
      ...diffOut.split('\0').filter(Boolean),
      ...untrackedOut.split('\0').filter(Boolean),
    ]),
  ].sort();
}

/**
 * Invariant A: Every changed/added/deleted/untracked file is inside the lane's
 * exclusive write-set, not frozen, and does not escape via symlinks.
 */
export function checkLaneFiles({
  baseRef = 'origin/next',
  changedFiles,
  frozenPatterns = FROZEN_PATTERNS,
  lane,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const laneDef = laneMap[lane];
  if (!laneDef) {
    return {
      changedFiles: [],
      errors: [
        `Unknown lane "${lane}". Expected one of: ${Object.keys(laneMap).sort().join(', ')}`,
      ],
      ok: false,
    };
  }

  const files = changedFiles ?? listChangedAndUntracked(rootDir, baseRef);
  const realRoot = existsSync(rootDir)
    ? realpathSync(rootDir)
    : resolve(rootDir);
  const errors = [];

  for (const rawFile of files) {
    const rel = toPosixPath(rawFile);
    if (
      isAbsolute(rawFile) ||
      rel === '..' ||
      rel.startsWith('../') ||
      rel.includes('/../')
    ) {
      errors.push(`[${lane}] Path traversal rejected: ${rawFile}`);
      continue;
    }

    const absPath = resolve(realRoot, rel);
    if (existsSync(absPath)) {
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        let resolvedTarget;
        try {
          resolvedTarget = realpathSync(absPath);
        } catch {
          errors.push(`[${lane}] Broken symlink rejected: ${rel}`);
          continue;
        }
        const relTarget = toPosixPath(relative(realRoot, resolvedTarget));
        if (
          relTarget === '' ||
          relTarget === '..' ||
          relTarget.startsWith('../') ||
          isAbsolute(relTarget)
        ) {
          errors.push(
            `[${lane}] Symlink escape outside repo rejected: ${rel} -> ${resolvedTarget}`
          );
          continue;
        }
        if (isFrozenPath(relTarget, frozenPatterns)) {
          errors.push(
            `[${lane}] Symlink targeting frozen path rejected: ${rel} -> ${relTarget}`
          );
          continue;
        }
        if (!matchesLane(laneDef, relTarget, frozenPatterns)) {
          errors.push(
            `[${lane}] Symlink targeting foreign lane path rejected: ${rel} -> ${relTarget}`
          );
          continue;
        }
      }
    }

    if (isFrozenPath(rel, frozenPatterns)) {
      errors.push(`[${lane}] Frozen Wave 0D / benchmark file modified: ${rel}`);
      continue;
    }

    if (!matchesLane(laneDef, rel, frozenPatterns)) {
      const owners = Object.keys(laneMap)
        .filter((name) => matchesLane(laneMap[name], rel, frozenPatterns))
        .sort();
      const ownerHint =
        owners.length > 0
          ? ` (owned by ${owners.join(', ')})`
          : ' (unowned in Wave 1)';
      errors.push(`[${lane}] File outside lane write-set: ${rel}${ownerHint}`);
    }
  }

  return {
    changedFiles: files.map(toPosixPath),
    errors,
    ok: errors.length === 0,
  };
}

const TS_EXT_RE = /\.(?:[cm]?ts|tsx)$/u;
const RESOLVE_CANDIDATES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
];

function resolveRelativeTsImport(fromRel, spec, knownFiles) {
  if (!spec.startsWith('.')) return null;
  const baseDir = posix.dirname(toPosixPath(fromRel));
  const raw = posix.normalize(posix.join(baseDir, spec));
  const stripped = raw.replace(/\.(?:[cm]?js|jsx)$/u, '');
  for (const suffix of RESOLVE_CANDIDATES) {
    const candidate = `${stripped}${suffix}`;
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function collectStaticImportsFromSource(ts, fileName, sourceText) {
  const sf = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true
  );
  const imports = [];
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      const names = [];
      if (clause.name) names.push('default');
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          names.push('*');
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            names.push((el.propertyName ?? el.name).text);
          }
        }
      }
      if (names.length > 0) imports.push({ names, spec });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (!stmt.exportClause) {
        imports.push({ names: ['*'], spec });
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const names = stmt.exportClause.elements.map(
          (el) => (el.propertyName ?? el.name).text
        );
        if (names.length > 0) imports.push({ names, spec });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        imports.push({ names: ['*'], spec });
      }
    }
  }
  return imports;
}

function readGitFileAtRef(rootDir, baseRef, relPath) {
  try {
    return execFileSync('git', ['show', `${baseRef}:${relPath}`], {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function createVirtualHost(ts, compilerOptions, virtualFiles, rootDir) {
  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const normalizeKey = (fileName) => resolve(rootDir, fileName);
  const byAbs = new Map();
  for (const [absPath, content] of virtualFiles) {
    byAbs.set(normalizeKey(absPath), content);
  }
  return {
    ...baseHost,
    fileExists(fileName) {
      if (byAbs.has(normalizeKey(fileName))) return true;
      return baseHost.fileExists(fileName);
    },
    getCurrentDirectory: () => rootDir,
    getSourceFile(fileName, languageVersion, onError, shouldCreate) {
      const key = normalizeKey(fileName);
      if (byAbs.has(key)) {
        return ts.createSourceFile(
          fileName,
          byAbs.get(key),
          languageVersion,
          true
        );
      }
      return baseHost.getSourceFile(
        fileName,
        languageVersion,
        onError,
        shouldCreate
      );
    },
    readFile(fileName) {
      const key = normalizeKey(fileName);
      if (byAbs.has(key)) return byAbs.get(key);
      return baseHost.readFile(fileName);
    },
  };
}

function inspectExportedSymbols(ts, program, absFile) {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(absFile);
  if (!sf) return new Map();
  const modSym = checker.getSymbolAtLocation(sf);
  if (!modSym) return new Map();
  const out = new Map();
  for (const rawSym of checker.getExportsOfModule(modSym)) {
    const sym =
      rawSym.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(rawSym)
        : rawSym;
    const isValue = Boolean(
      sym.flags &
      (ts.SymbolFlags.Value |
        ts.SymbolFlags.Function |
        ts.SymbolFlags.Variable |
        ts.SymbolFlags.Class |
        ts.SymbolFlags.Enum)
    );
    const isType = Boolean(
      sym.flags &
      (ts.SymbolFlags.Type |
        ts.SymbolFlags.Interface |
        ts.SymbolFlags.TypeAlias |
        ts.SymbolFlags.Class |
        ts.SymbolFlags.Enum)
    );
    let typeParamCount = 0;
    for (const decl of sym.getDeclarations() ?? []) {
      if (
        (ts.isInterfaceDeclaration(decl) ||
          ts.isTypeAliasDeclaration(decl) ||
          ts.isClassDeclaration(decl)) &&
        decl.typeParameters?.length
      ) {
        typeParamCount = Math.max(typeParamCount, decl.typeParameters.length);
      }
    }
    out.set(rawSym.name, {
      isType,
      isValue,
      name: rawSym.name,
      typeParamCount,
    });
  }
  return out;
}

/**
 * Invariant B: Exported TypeScript types of symbols imported by OTHER lanes from
 * this lane's modified files have not drifted incompatibly (checked via TS compiler API).
 */
export function checkCrossLaneTypeDrift({
  allFiles,
  baseRef = 'origin/next',
  baseSources,
  changedFiles,
  frozenPatterns = FROZEN_PATTERNS,
  headSources,
  lane,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const ts = getTs();
  const realRoot = existsSync(rootDir)
    ? realpathSync(rootDir)
    : resolve(rootDir);
  const changedTsFiles = new Set(
    (changedFiles ?? listChangedAndUntracked(realRoot, baseRef))
      .map(toPosixPath)
      .filter((rel) => TS_EXT_RE.test(rel))
  );
  if (changedTsFiles.size === 0) {
    return { checkedSymbols: 0, errors: [], ok: true };
  }

  const repoFiles = allFiles ?? listTrackedFiles(realRoot);
  const knownFiles = new Set([
    ...repoFiles.map(toPosixPath),
    ...changedTsFiles,
  ]);
  const importedByOthers = new Map();

  for (const rawFile of repoFiles) {
    const rel = toPosixPath(rawFile);
    if (!TS_EXT_RE.test(rel)) continue;
    if (laneMap[lane] && matchesLane(laneMap[lane], rel, frozenPatterns)) {
      continue;
    }
    const isOtherLane = Object.entries(laneMap).some(
      ([otherName, def]) =>
        otherName !== lane && matchesLane(def, rel, frozenPatterns)
    );
    if (!isOtherLane) continue;

    const abs = resolve(realRoot, rel);
    const sourceText =
      headSources?.get(rel) ??
      (existsSync(abs) ? readFileSync(abs, 'utf-8') : null);
    if (!sourceText) continue;

    for (const entry of collectStaticImportsFromSource(ts, rel, sourceText)) {
      const target = resolveRelativeTsImport(rel, entry.spec, knownFiles);
      if (!target || !changedTsFiles.has(target)) continue;
      let symbolSet = importedByOthers.get(target);
      if (!symbolSet) {
        symbolSet = new Set();
        importedByOthers.set(target, symbolSet);
      }
      for (const name of entry.names) symbolSet.add(name);
    }
  }

  if (importedByOthers.size === 0) {
    return { checkedSymbols: 0, errors: [], ok: true };
  }

  const compilerOptions = {
    allowSyntheticDefaultImports: true,
    esModuleInterop: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  };

  const errors = [];
  let checkedSymbols = 0;

  for (const [targetRel, symbolNames] of importedByOthers) {
    const baseText = baseSources?.has(targetRel)
      ? baseSources.get(targetRel)
      : readGitFileAtRef(realRoot, baseRef, targetRel);
    if (baseText === null || baseText === undefined) {
      // Newly created file in this lane has no base contract to break.
      continue;
    }
    const targetAbs = resolve(realRoot, targetRel);
    const headText = headSources?.has(targetRel)
      ? headSources.get(targetRel)
      : existsSync(targetAbs)
        ? readFileSync(targetAbs, 'utf-8')
        : null;
    if (headText === null) {
      errors.push(
        `[${lane}] Deleted cross-lane imported file ${targetRel} (imported symbols: ${[...symbolNames].sort(byLex).join(', ')})`
      );
      continue;
    }

    const baseDir = dirname(targetAbs);
    const ext = targetRel.endsWith('.tsx') ? '.tsx' : '.ts';
    const baseVirtualAbs = join(baseDir, `__check_lanes_base__${ext}`);
    const headVirtualAbs = join(baseDir, `__check_lanes_head__${ext}`);
    const probeVirtualAbs = join(baseDir, '__check_lanes_probe__.ts');

    const virtualFiles = new Map([
      [baseVirtualAbs, baseText],
      [headVirtualAbs, headText],
    ]);
    if (baseSources) {
      for (const [rel, text] of baseSources) {
        if (rel !== targetRel) virtualFiles.set(resolve(realRoot, rel), text);
      }
    }
    if (headSources) {
      for (const [rel, text] of headSources) {
        if (rel !== targetRel) virtualFiles.set(resolve(realRoot, rel), text);
      }
    }

    const inspectHost = createVirtualHost(
      ts,
      compilerOptions,
      virtualFiles,
      realRoot
    );
    const inspectProgram = ts.createProgram(
      [baseVirtualAbs, headVirtualAbs],
      compilerOptions,
      inspectHost
    );
    const baseExports = inspectExportedSymbols(
      ts,
      inspectProgram,
      baseVirtualAbs
    );
    const headExports = inspectExportedSymbols(
      ts,
      inspectProgram,
      headVirtualAbs
    );

    const targets = symbolNames.has('*')
      ? [...baseExports.keys()].sort(byLex)
      : [...symbolNames].sort(byLex);

    const probeLines = [
      `import type * as BaseMod from './__check_lanes_base__';`,
      `import type * as HeadMod from './__check_lanes_head__';`,
      `declare const __assertAssign: <T>(value: T) => void;`,
    ];
    const probeSymbols = [];

    for (const symName of targets) {
      const baseSym = baseExports.get(symName);
      if (!baseSym) continue;
      checkedSymbols += 1;
      const headSym = headExports.get(symName);
      if (!headSym) {
        errors.push(
          `[${lane}] Removed cross-lane exported symbol "${symName}" in ${targetRel}`
        );
        continue;
      }
      const safeId = symName.replace(/[^a-zA-Z0-9_]/gu, '_');
      if (baseSym.isValue) {
        if (!headSym.isValue) {
          errors.push(
            `[${lane}] Exported value "${symName}" became type-only in ${targetRel}`
          );
          continue;
        }
        probeLines.push(
          `// @symbol:${symName}:value`,
          `__assertAssign<typeof BaseMod['${symName}']>(null as unknown as typeof HeadMod['${symName}']);`
        );
        probeSymbols.push({ kind: 'value', symName });
      }
      if (baseSym.isType) {
        if (!headSym.isType) {
          errors.push(
            `[${lane}] Exported type "${symName}" was removed in ${targetRel}`
          );
          continue;
        }
        const typeArgs =
          baseSym.typeParamCount > 0
            ? `<${Array.from({ length: baseSym.typeParamCount }, () => 'any').join(', ')}>`
            : '';
        probeLines.push(
          `// @symbol:${symName}:type-out`,
          `declare const __head_${safeId}: HeadMod.${symName}${typeArgs};`,
          `__assertAssign<BaseMod.${symName}${typeArgs}>(__head_${safeId});`,
          `// @symbol:${symName}:type-in`,
          `declare const __base_${safeId}: BaseMod.${symName}${typeArgs};`,
          `__assertAssign<HeadMod.${symName}${typeArgs}>(__base_${safeId});`
        );
        probeSymbols.push({ kind: 'type', symName });
      }
    }

    if (probeSymbols.length === 0) continue;

    virtualFiles.set(probeVirtualAbs, `${probeLines.join('\n')}\n`);
    const probeHost = createVirtualHost(
      ts,
      compilerOptions,
      virtualFiles,
      realRoot
    );
    const probeProgram = ts.createProgram(
      [baseVirtualAbs, headVirtualAbs, probeVirtualAbs],
      compilerOptions,
      probeHost
    );
    const probeSf = probeProgram.getSourceFile(probeVirtualAbs);
    const diagnostics = probeProgram.getSemanticDiagnostics(probeSf);
    for (const diag of diagnostics) {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      let culprit = targetRel;
      if (probeSf && diag.start !== undefined) {
        const { line } = probeSf.getLineAndCharacterOfPosition(diag.start);
        for (let i = line; i >= 0; i -= 1) {
          const textLine = probeLines[i] ?? '';
          const match = /^\/\/ @symbol:([^:]+):(.+)$/u.exec(textLine);
          if (match) {
            culprit = `${targetRel}#${match[1]} (${match[2]})`;
            break;
          }
        }
      }
      errors.push(
        `[${lane}] Incompatible cross-lane type drift at ${culprit}: ${msg}`
      );
    }
  }

  return {
    checkedSymbols,
    errors,
    ok: errors.length === 0,
  };
}

function parseArgs(argv) {
  /** @type {{ base: string; error?: string; help?: boolean; lane: string | null; verifyMap: boolean }} */
  const opts = {
    base: 'origin/next',
    lane: null,
    verifyMap: false,
  };
  for (const arg of argv) {
    if (arg === '--verify-map') {
      opts.verifyMap = true;
    } else if (arg.startsWith('--lane=')) {
      opts.lane = arg.slice('--lane='.length);
    } else if (arg.startsWith('--base=')) {
      opts.base = arg.slice('--base='.length);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      opts.error = `Unknown argument: ${arg}`;
    }
  }
  return opts;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.error || (!opts.verifyMap && !opts.lane)) {
    if (opts.error) console.error(opts.error);
    console.error(
      'Usage:\n' +
        '  node tooling/scripts/check-lanes.mjs --verify-map\n' +
        '  node tooling/scripts/check-lanes.mjs --lane=<name> --base=<ref>'
    );
    process.exit(opts.help ? 0 : 2);
  }

  if (opts.verifyMap) {
    const result = verifyLaneMap({ rootDir: REPO_ROOT });
    if (!result.ok) {
      console.error('[check-lanes] Map verification FAILED:');
      for (const overlap of result.overlaps) {
        console.error(
          `- Overlap (${overlap.laneA} <-> ${overlap.laneB}): ${overlap.files.slice(0, 10).join(', ')}`
        );
      }
      process.exit(1);
    }
    console.log(
      `[check-lanes] Map OK: ${LANE_NAMES.length} lanes, ${result.pairCount} pairs, 0 overlaps across ${result.trackedCount} tracked files (${result.frozenCount} frozen).`
    );
  }

  if (opts.lane) {
    const filesResult = checkLaneFiles({
      baseRef: opts.base,
      lane: opts.lane,
      rootDir: REPO_ROOT,
    });
    const driftResult = filesResult.ok
      ? checkCrossLaneTypeDrift({
          baseRef: opts.base,
          changedFiles: filesResult.changedFiles,
          lane: opts.lane,
          rootDir: REPO_ROOT,
        })
      : { checkedSymbols: 0, errors: [], ok: true };

    const allErrors = [...filesResult.errors, ...driftResult.errors];
    if (allErrors.length > 0) {
      console.error(`[check-lanes] Lane "${opts.lane}" FAILED:`);
      for (const err of allErrors) console.error(`- ${err}`);
      process.exit(1);
    }
    console.log(
      `[check-lanes] Lane "${opts.lane}" OK (${filesResult.changedFiles.length} changed files, ${driftResult.checkedSymbols} cross-lane imported symbols checked).`
    );
  }

  process.exit(0);
}
