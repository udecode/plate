import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { importGraph } from './affected-package-tests.mjs';
import { PROSE, root, TEST, touches } from './affected-reach.mjs';
import { isVersionOnlyPackageJson } from './affected-tests.mjs';

const CODE_FILE_RE = /\.[cm]?[jt]sx?$/u;
const RESOLVE_EXTS = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.mjs',
  '.js',
  '.cjs',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
  '/index.mjs',
  '/index.js',
];

const INLINE_IMPORT_RE = /\b(?:from\s+|import\s*\(\s*)['"]([^'"\n]+)['"]/gu;
const CODECS_TS_PATH_RE = /['"]([a-z][a-z0-9/_-]*\.ts)['"]/gu;
const FAULT_PRODUCT_RE = /\bproduct\s*:\s*['"]([^'"\n]+)['"]/gu;
const FAULT_FILE_RE = /\bfile\s*:\s*['"]([^'"\n]+)['"]/gu;
const HASH_IMPORT_RE = /['"](#[a-z0-9_-]+)['"]/gu;
const SRC_ALIAS_RE = /['"](@src\/[^'"\n]+)['"]/gu;
const WWW_EDITOR_IMPORT_RE =
  /['"](@\/registry\/components\/editor\/[^'"\n]+)['"]/gu;

let subpathMapCache;
const platejsSubpathMap = () => {
  if (subpathMapCache) return subpathMapCache;
  subpathMapCache = new Map();
  const mapPath = join(
    root,
    'packages/platejs/scripts/subpath-source-map.json'
  );
  if (!existsSync(mapPath)) return subpathMapCache;
  const raw = JSON.parse(readFileSync(mapPath, 'utf-8'));
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    const specifier = key === '.' ? 'platejs' : `platejs/${key.slice(2)}`;
    subpathMapCache.set(
      specifier,
      join(root, 'packages/platejs/src', value.replace(/^\.\/src\//u, ''))
    );
  }
  return subpathMapCache;
};

const collectStringValues = (value, out) => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) {
      collectStringValues(child, out);
    }
  }
};

let hashImportsCache;
const platejsHashImports = () => {
  if (hashImportsCache) return hashImportsCache;
  hashImportsCache = new Map();
  const pkgPath = join(root, 'packages/platejs/package.json');
  if (!existsSync(pkgPath)) return hashImportsCache;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const imports = pkg.imports ?? {};
  for (const [key, value] of Object.entries(imports)) {
    const targets = new Set();
    const rawTargets = [];
    collectStringValues(value, rawTargets);
    if (!key.endsWith('-source') && imports[`${key}-source`]) {
      collectStringValues(imports[`${key}-source`], rawTargets);
    }
    for (const target of rawTargets) {
      if (!target.startsWith('./src/')) continue;
      const abs = join(root, 'packages/platejs', target);
      if (existsSync(abs)) targets.add(abs);
    }
    if (targets.size > 0) hashImportsCache.set(key, [...targets]);
  }
  return hashImportsCache;
};

const isRegularFile = (absPath) =>
  Boolean(statSync(absPath, { throwIfNoEntry: false })?.isFile());

const resolveFilePath = (absBase) => {
  const candidates = [];
  for (const ext of RESOLVE_EXTS) candidates.push(`${absBase}${ext}`);
  if (absBase.endsWith('.js')) {
    candidates.push(absBase.replace(/\.js$/u, '.ts'));
    candidates.push(absBase.replace(/\.js$/u, '.tsx'));
  } else if (absBase.endsWith('.mjs')) {
    candidates.push(absBase.replace(/\.mjs$/u, '.mts'));
  }
  for (const candidate of candidates) {
    if (isRegularFile(candidate)) return candidate;
  }
  return null;
};

const resolveKernelFaultPath = (name, plateSrc) => {
  const direct = resolveFilePath(join(plateSrc, name));
  if (direct) return direct;
  const [part, leaf] = name.split('/');
  if (!part || !leaf) return null;
  const isOutside =
    part === 'log' || ['index.public', 'overs', 'types'].includes(leaf);
  const rel = join(
    plateSrc,
    'kernel',
    isOutside ? '' : 'engine',
    part,
    `${leaf.replace('.public', '')}.ts`
  );
  return isRegularFile(rel) ? rel : null;
};

const resolveCustomSpecifier = (
  specifier,
  { fromDir, plateSrc, wwwRadixOverride, wwwSrc }
) => {
  const clean = specifier.split('?')[0];
  if (clean === 'platejs' || clean.startsWith('platejs/')) {
    const mapped = platejsSubpathMap().get(clean);
    return mapped && isRegularFile(mapped) ? [mapped] : [];
  }
  if (clean.startsWith('#')) {
    return platejsHashImports().get(clean) ?? [];
  }
  if (clean.startsWith('@src/')) {
    const hit = resolveFilePath(join(plateSrc, clean.slice(5)));
    return hit ? [hit] : [];
  }
  if (clean.startsWith('@/')) {
    const sub = clean.slice(2);
    const hits = [];
    if (wwwRadixOverride && sub.startsWith('registry/components/editor/')) {
      const name = sub.slice('registry/components/editor/'.length);
      const radixHit = resolveFilePath(
        join(wwwSrc, 'registry/bases/radix', name)
      );
      if (radixHit) hits.push(radixHit);
    }
    const directHit = resolveFilePath(join(wwwSrc, sub));
    if (directHit) hits.push(directHit);
    return hits;
  }
  if (clean.startsWith('./') || clean.startsWith('../')) {
    const hit = resolveFilePath(resolve(fromDir, clean));
    return hit ? [hit] : [];
  }
  return [];
};

const listDirCodeFiles = (dirAbs, out = []) => {
  if (!existsSync(dirAbs)) return out;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      listDirCodeFiles(full, out);
    } else if (entry.isFile() && CODE_FILE_RE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
};

const extractExtraDeps = (absPath, { plateSrc, wwwRadixOverride, wwwSrc }) => {
  let text;
  try {
    text = readFileSync(absPath, 'utf-8');
  } catch {
    return [];
  }
  const hits = [];
  const opts = {
    fromDir: dirname(absPath),
    plateSrc,
    wwwRadixOverride,
    wwwSrc,
  };
  if (text.includes('#')) {
    for (const [, spec] of text.matchAll(HASH_IMPORT_RE)) {
      hits.push(...resolveCustomSpecifier(spec, opts));
    }
  }
  if (text.includes('@src/')) {
    for (const [, spec] of text.matchAll(SRC_ALIAS_RE)) {
      hits.push(...resolveCustomSpecifier(spec, opts));
    }
  }
  if (wwwRadixOverride && text.includes('@/registry/components/editor/')) {
    for (const [, spec] of text.matchAll(WWW_EDITOR_IMPORT_RE)) {
      hits.push(...resolveCustomSpecifier(spec, opts));
    }
  }
  return hits;
};

const computeGauntletClosure = ({
  dir,
  entries,
  extraDirs,
  faultFiles,
  faultTargetsOnly,
  inlineScripts,
  productRoots,
  scanTsPathsInInline,
  wwwRadixOverride,
}) => {
  const { edgesOf, real, relPath } = importGraph();
  const plateSrc = join(real, 'packages/platejs/src');
  const wwwSrc = join(real, 'apps/www/src');
  const seedAbs = new Set();

  if (entries) {
    for (const entry of entries) {
      const abs = join(real, entry);
      if (isRegularFile(abs)) seedAbs.add(abs);
    }
  }
  if (dir) {
    for (const abs of listDirCodeFiles(join(real, dir))) {
      seedAbs.add(abs);
    }
  }
  if (extraDirs) {
    for (const { dir: extraDir, filter } of extraDirs) {
      for (const abs of listDirCodeFiles(join(real, extraDir))) {
        const rel = relPath(abs).replaceAll('\\', '/');
        if (!filter || filter(rel)) seedAbs.add(abs);
      }
    }
  }

  for (const scriptRel of inlineScripts) {
    const abs = join(real, scriptRel);
    if (!isRegularFile(abs)) continue;
    seedAbs.add(abs);
    const text = readFileSync(abs, 'utf-8');
    for (const [, spec] of text.matchAll(INLINE_IMPORT_RE)) {
      for (const hit of resolveCustomSpecifier(spec, {
        fromDir: plateSrc,
        plateSrc,
        wwwRadixOverride,
        wwwSrc,
      })) {
        seedAbs.add(hit);
      }
      if (spec.startsWith('./') || spec.startsWith('../')) {
        for (const hit of resolveCustomSpecifier(spec, {
          fromDir: dirname(abs),
          plateSrc,
          wwwRadixOverride,
          wwwSrc,
        })) {
          seedAbs.add(hit);
        }
      }
    }
    if (scanTsPathsInInline) {
      for (const [, relTs] of text.matchAll(CODECS_TS_PATH_RE)) {
        const hit = resolveFilePath(join(plateSrc, relTs));
        if (hit) seedAbs.add(hit);
      }
    }
  }

  for (const faultRel of faultFiles) {
    const abs = join(real, faultRel);
    if (!isRegularFile(abs)) continue;
    seedAbs.add(abs);
    const text = readFileSync(abs, 'utf-8');
    for (const [, prod] of text.matchAll(FAULT_PRODUCT_RE)) {
      const hit = resolveFilePath(join(plateSrc, prod));
      if (hit) seedAbs.add(hit);
    }
    for (const [, file] of text.matchAll(FAULT_FILE_RE)) {
      const hit = resolveKernelFaultPath(file, plateSrc);
      if (hit) seedAbs.add(hit);
    }
    for (const [, relTs] of text.matchAll(
      /['"]([a-z][a-z0-9/_-]*\.tsx?)['"]/gu
    )) {
      const hit = resolveFilePath(join(plateSrc, relTs));
      if (hit) seedAbs.add(hit);
    }
    for (const [, file] of text.matchAll(
      /\[\s*['"]([a-z]+\/[a-z0-9_.-]+)['"]\s*,/gu
    )) {
      const hit = resolveKernelFaultPath(file, plateSrc);
      if (hit) seedAbs.add(hit);
    }
  }

  const seen = new Set();
  if (faultTargetsOnly) {
    for (const abs of seedAbs) seen.add(abs);
  } else {
    const pending = [...seedAbs];
    while (pending.length > 0) {
      const current = pending.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      for (const dep of edgesOf(current)) {
        if (!seen.has(dep)) pending.push(dep);
      }
      for (const dep of extractExtraDeps(current, {
        plateSrc,
        wwwRadixOverride,
        wwwSrc,
      })) {
        if (!seen.has(dep)) pending.push(dep);
      }
    }
  }

  const files = new Set();
  const dirs = new Set();
  let productCount = 0;
  for (const abs of seen) {
    const rel = relPath(abs).replaceAll('\\', '/');
    files.add(rel);
    const dirOf = dirname(rel);
    dirs.add(dirOf);
    if (/(?:^|\/)index\.[cm]?[jt]sx?$/u.test(rel)) {
      dirs.add(dirname(dirOf));
    }
    if (productRoots.some((prefix) => rel.startsWith(prefix))) {
      productCount += 1;
    }
  }

  return { dirs, files, productCount };
};

/**
 * Dependency-derived affected predicate for gauntlets and bundle preflights.
 * Skips version-only package.json bumps, follows static imports, inline virtual
 * bundle entries, `#imports`, `@src` aliases, and planted fault targets, and
 * fails closed if no product files can be resolved.
 */
export const gauntletReach = ({
  dir,
  entries,
  extraDirs,
  extraMatch,
  extraPaths = [],
  faultFiles = [],
  faultTargetsOnly = false,
  inlineScripts = [],
  productRoots = ['packages/platejs/src/'],
  scanTsPathsInInline = false,
  wwwRadixOverride = false,
}) => {
  let closure;
  const ownTouches = extraPaths.length > 0 ? touches(...extraPaths) : null;
  const resolverTouches = touches(
    '.gitprivate',
    'packages/platejs/scripts/subpath-source-map.json',
    'packages/platejs/tsconfig.json',
    'tooling/scripts/import-graph-store.mjs',
    'tooling/scripts/import-graph.mjs',
    'tooling/scripts/import-graph/'
  );
  const isTrackedProduct = (file) =>
    !PROSE.test(file) &&
    !TEST.test(file) &&
    productRoots.some((prefix) => file.startsWith(prefix));

  return (files, retargeted = [], versions = null) => {
    const effective = files.filter(
      (file) => !isVersionOnlyPackageJson(file, versions)
    );
    if (effective.length === 0) return false;
    if (ownTouches?.(effective)) return true;
    if (resolverTouches(effective)) return true;
    if (extraMatch?.(effective, retargeted, versions)) return true;

    // A deleted product file disappears from the post-change graph, so fail closed.
    if (
      effective.some(
        (file) => isTrackedProduct(file) && !isRegularFile(join(root, file))
      ) ||
      retargeted.some(
        (file) => isTrackedProduct(file) && !isRegularFile(join(root, file))
      )
    ) {
      return true;
    }

    closure ??= computeGauntletClosure({
      dir,
      entries,
      extraDirs,
      faultFiles,
      faultTargetsOnly,
      inlineScripts,
      productRoots,
      scanTsPathsInInline,
      wwwRadixOverride,
    });

    if (closure.productCount === 0) {
      return effective.some(isTrackedProduct);
    }

    if (
      retargeted.some(
        (file) =>
          isTrackedProduct(file) &&
          (closure.files.has(file) || closure.dirs.has(dirname(file)))
      )
    ) {
      return true;
    }

    return effective.some((file) => closure.files.has(file));
  };
};
