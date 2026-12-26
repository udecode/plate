#!/usr/bin/env node
// Guard Vitest browser configs against mid-run Vite optimizeDeps reloads and
// stale/unresolvable optimizeDeps.include entries.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const DEFAULT_CONFIG_PATHS = ['packages/playwright/vitest.config.ts'];
const RESOLVABLE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
const IGNORED_SPECIFIER_RE = /^(?:node:|vitest(?:\/|$)|@vitest\/)/u;
const REACT_JSX_RUNTIMES = new Set([
  'react/jsx-dev-runtime',
  'react/jsx-runtime',
]);

const unwrapExpr = (node) => {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
};

const propName = (name) => {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
};

const getObjProp = (obj, key) => {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && propName(prop.name) === key) {
      return unwrapExpr(prop.initializer);
    }
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === key) {
      return prop.name;
    }
  }
  return undefined;
};

const extractStringArray = (node, constBindings) => {
  const expr = unwrapExpr(node);
  if (!expr) return null;
  if (ts.isIdentifier(expr) && constBindings.has(expr.text)) {
    return constBindings.get(expr.text);
  }
  if (ts.isStringLiteralLike(expr)) {
    return [expr.text];
  }
  if (!ts.isArrayLiteralExpression(expr)) return null;
  const items = [];
  for (const element of expr.elements) {
    if (ts.isSpreadElement(element)) {
      const nested = extractStringArray(element.expression, constBindings);
      if (!nested) return null;
      items.push(...nested);
      continue;
    }
    const inner = unwrapExpr(element);
    if (!inner || !ts.isStringLiteralLike(inner)) return null;
    items.push(inner.text);
  }
  return items;
};

const isBrowserEnabledProject = (projectObj) => {
  const testObj = getObjProp(projectObj, 'test');
  const browserObj = getObjProp(testObj, 'browser');
  const enabled = getObjProp(browserObj, 'enabled');
  return enabled?.kind === ts.SyntaxKind.TrueKeyword;
};

export const parseVitestBrowserProjects = (fileName, text) => {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const constBindings = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const arr = extractStringArray(decl.initializer, constBindings);
      if (arr) constBindings.set(decl.name.text, arr);
    }
  }

  const projects = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node) && isBrowserEnabledProject(node)) {
      const testObj = getObjProp(node, 'test');
      const optimizeDepsObj = getObjProp(node, 'optimizeDeps');
      const nameExpr = getObjProp(testObj, 'name');
      const name =
        nameExpr && ts.isStringLiteralLike(nameExpr)
          ? nameExpr.text
          : 'browser';
      const testInclude =
        extractStringArray(getObjProp(testObj, 'include'), constBindings) ?? [];
      const entriesExpr = getObjProp(optimizeDepsObj, 'entries');
      const optimizeDepsEntries = entriesExpr
        ? extractStringArray(entriesExpr, constBindings)
        : null;
      const includeExpr = getObjProp(optimizeDepsObj, 'include');
      const optimizeDepsInclude = includeExpr
        ? extractStringArray(includeExpr, constBindings)
        : [];
      projects.push({
        name,
        optimizeDepsEntries,
        optimizeDepsInclude: optimizeDepsInclude ?? [],
        testInclude,
      });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return projects;
};

const globToRegExp = (pattern) => {
  const escaped = pattern
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replaceAll('**/', '@@GLOBSTAR_SLASH@@')
    .replaceAll('**', '@@GLOBSTAR@@')
    .replaceAll('*', '[^/]*')
    .replaceAll('?', '[^/]')
    .replaceAll('@@GLOBSTAR_SLASH@@', '(?:.*/)?')
    .replaceAll('@@GLOBSTAR@@', '.*');
  return new RegExp(`^${escaped}$`, 'u');
};

const expandGlob = (baseDir, pattern) => {
  const normalized = pattern.replaceAll('\\', '/');
  const firstMagic = normalized.search(/[*?]/u);
  if (firstMagic === -1) {
    const abs = path.resolve(baseDir, normalized);
    return existsSync(abs) ? [abs] : [];
  }
  const prefix = normalized.slice(0, firstMagic);
  const slashIdx = prefix.lastIndexOf('/');
  const rootRel = slashIdx === -1 ? '.' : prefix.slice(0, slashIdx) || '.';
  const restPattern =
    slashIdx === -1 ? normalized : normalized.slice(slashIdx + 1);
  const scanDir = path.resolve(baseDir, rootRel);
  if (!existsSync(scanDir)) return [];

  const matcher = globToRegExp(restPattern);
  const matches = [];
  const walk = (dir, relPrefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile() && matcher.test(rel)) {
        matches.push(abs);
      }
    }
  };
  walk(scanDir, '');
  return matches.sort((a, b) => a.localeCompare(b));
};

const isTypeImportClause = (clause) =>
  clause.phaseModifier === ts.SyntaxKind.TypeKeyword;

const collectRuntimeSpecifiers = (fileName, text) => {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const specifiers = [];
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      if (!clause) {
        specifiers.push(node.moduleSpecifier.text);
      } else if (!isTypeImportClause(clause)) {
        const hasRuntime =
          Boolean(clause.name) ||
          (clause.namedBindings &&
            (ts.isNamespaceImport(clause.namedBindings) ||
              clause.namedBindings.elements.some((el) => !el.isTypeOnly)));
        if (hasRuntime) specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const hasRuntime =
        !node.exportClause ||
        ts.isNamespaceExport(node.exportClause) ||
        node.exportClause.elements.some((el) => !el.isTypeOnly);
      if (hasRuntime) specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
};

const resolveRelativeFile = (fromFile, specifier) => {
  const base = path.resolve(path.dirname(fromFile), specifier);
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of RESOLVABLE_EXTS) {
    if (existsSync(`${base}${ext}`) && statSync(`${base}${ext}`).isFile()) {
      return `${base}${ext}`;
    }
  }
  if (existsSync(base) && statSync(base).isDirectory()) {
    for (const ext of RESOLVABLE_EXTS) {
      const idx = path.join(base, `index${ext}`);
      if (existsSync(idx) && statSync(idx).isFile()) return idx;
    }
  }
  return null;
};

const readPackageImportsMap = (pkgDir, cache) => {
  if (cache.has(pkgDir)) return cache.get(pkgDir);
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  let importsMap = null;
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
      if (parsed && typeof parsed.imports === 'object' && parsed.imports) {
        importsMap = parsed.imports;
      }
    } catch {
      importsMap = null;
    }
  }
  cache.set(pkgDir, importsMap);
  return importsMap;
};

const findNearestPackageDir = (filePath, root) => {
  let dir = path.dirname(filePath);
  const resolvedRoot = path.resolve(root);
  while (dir.startsWith(resolvedRoot)) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
};

const resolveHashImport = (fromFile, specifier, root, pkgImportsCache) => {
  const pkgDir = findNearestPackageDir(fromFile, root);
  if (!pkgDir) return null;
  const importsMap = readPackageImportsMap(pkgDir, pkgImportsCache);
  if (!importsMap) return null;
  const entry = importsMap[specifier];
  if (!entry) return null;
  const target =
    typeof entry === 'string'
      ? entry
      : (entry.browser ?? entry.import ?? entry.default);
  if (typeof target !== 'string') return null;
  return resolveRelativeFile(path.join(pkgDir, 'package.json'), target);
};

const resolveOptimizeDepEntry = (configDir, entry) => {
  const parts = entry
    .split('>')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return { ok: false, reason: 'empty entry' };

  let currentDir = configDir;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const localRequire = createRequire(path.join(currentDir, 'package.json'));
    const isLast = i === parts.length - 1;
    try {
      const resolved = localRequire.resolve(
        isLast ? part : `${part}/package.json`
      );
      currentDir = path.dirname(resolved);
    } catch {
      if (!isLast) {
        try {
          const resolved = localRequire.resolve(part);
          currentDir = path.dirname(resolved);
          continue;
        } catch {
          return {
            ok: false,
            reason: `cannot resolve "${part}" from ${currentDir}`,
          };
        }
      }
      return {
        ok: false,
        reason: `cannot resolve "${part}" from ${currentDir}`,
      };
    }
  }
  return { ok: true };
};

const leafPackageSpecifier = (entry) => {
  const parts = entry
    .split('>')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.at(-1) ?? '';
};

const walkBrowserRuntimeDeps = (entryFiles, root) => {
  const visited = new Set();
  const externalDeps = new Map();
  let sawTsxOrReact = false;
  const pkgImportsCache = new Map();
  const queue = [...entryFiles];

  while (queue.length > 0) {
    const current = queue.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    if (current.endsWith('.tsx') || current.endsWith('.jsx')) {
      sawTsxOrReact = true;
    }

    const text = readFileSync(current, 'utf-8');
    const specifiers = collectRuntimeSpecifiers(current, text);
    for (const specifier of specifiers) {
      if (IGNORED_SPECIFIER_RE.test(specifier)) continue;
      if (specifier.startsWith('.')) {
        const resolved = resolveRelativeFile(current, specifier);
        if (resolved && !visited.has(resolved)) queue.push(resolved);
        continue;
      }
      if (specifier.startsWith('#')) {
        const resolved = resolveHashImport(
          current,
          specifier,
          root,
          pkgImportsCache
        );
        if (resolved && !visited.has(resolved)) queue.push(resolved);
        continue;
      }
      if (specifier === 'react' || specifier.startsWith('react/')) {
        sawTsxOrReact = true;
      }
      if (!externalDeps.has(specifier)) {
        externalDeps.set(specifier, path.relative(root, current));
      }
    }
  }

  return { externalDeps, fileCount: visited.size, sawTsxOrReact };
};

export const checkVitestBrowserDeps = ({
  configPaths = DEFAULT_CONFIG_PATHS,
  root,
}) => {
  const problems = [];
  let checkedConfigs = 0;
  let checkedFiles = 0;

  for (const relConfig of configPaths) {
    const absConfig = path.resolve(root, relConfig);
    if (!existsSync(absConfig)) {
      problems.push(`${relConfig}: Vitest browser config does not exist.`);
      continue;
    }
    checkedConfigs += 1;
    const configDir = path.dirname(absConfig);
    const projects = parseVitestBrowserProjects(
      absConfig,
      readFileSync(absConfig, 'utf-8')
    );

    if (projects.length === 0) {
      problems.push(
        `${relConfig}: expected at least one Vitest project with test.browser.enabled: true.`
      );
      continue;
    }

    for (const project of projects) {
      const matchedEntries = new Set();
      for (const pattern of project.testInclude) {
        for (const file of expandGlob(configDir, pattern)) {
          matchedEntries.add(file);
        }
      }

      if (
        !project.optimizeDepsEntries ||
        project.optimizeDepsEntries.length === 0
      ) {
        problems.push(
          `${relConfig} (project "${project.name}"): missing optimizeDeps.entries. Share one array with test.include so Vite pre-bundles transitive workspace deps upfront instead of reloading tests mid-run.`
        );
      } else {
        const entrySet = new Set(project.optimizeDepsEntries);
        const missingPatterns = project.testInclude.filter(
          (pattern) => !entrySet.has(pattern)
        );
        if (missingPatterns.length > 0) {
          problems.push(
            `${relConfig} (project "${project.name}"): optimizeDeps.entries omits test.include pattern(s): ${missingPatterns.join(', ')}. Share one array between optimizeDeps.entries and test.include.`
          );
        }
      }

      const { externalDeps, fileCount, sawTsxOrReact } = walkBrowserRuntimeDeps(
        [...matchedEntries],
        root
      );
      checkedFiles += fileCount;

      for (const includeEntry of project.optimizeDepsInclude) {
        const resolution = resolveOptimizeDepEntry(configDir, includeEntry);
        if (!resolution.ok) {
          problems.push(
            `${relConfig} (project "${project.name}"): optimizeDeps.include entry "${includeEntry}" cannot resolve (${resolution.reason}). Remove stale entries or use Vite "pkg > dep" syntax / optimizeDeps.entries.`
          );
          continue;
        }
        const leaf = leafPackageSpecifier(includeEntry);
        const isReactRuntime = sawTsxOrReact && REACT_JSX_RUNTIMES.has(leaf);
        if (!isReactRuntime && !externalDeps.has(leaf)) {
          problems.push(
            `${relConfig} (project "${project.name}"): optimizeDeps.include entry "${includeEntry}" is not imported by any matched browser test. Remove stale entries from optimizeDeps.include.`
          );
        }
      }
    }
  }

  return { checkedConfigs, checkedFiles, problems };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = path.resolve(import.meta.dirname, '../..');
  const { checkedConfigs, checkedFiles, problems } = checkVitestBrowserDeps({
    root,
  });
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(
      `check-browser-test-deps: ${problems.length} finding(s). Fix packages/playwright/vitest.config.ts so optimizeDeps.entries matches test.include and optimizeDeps.include contains only resolvable, reachable runtime dependencies.`
    );
    process.exit(1);
  }
  console.info(
    `check-browser-test-deps: ${checkedConfigs} config(s) and ${checkedFiles} reachable browser test module(s) clean.`
  );
}
